import { Agent, fetch as undiciFetch, type Dispatcher } from 'undici'
import { parseContentType, type ParsedContentType } from './content'
import { defaultWebLookup, resolveWebTarget, type ResolvedAddress, type WebLookup, type WebTarget } from './url-safety'

export interface WebHttpResponse {
  body: Buffer
  finalUrl: string
  status: number
  statusText: string
  contentType: ParsedContentType
  redirects: string[]
}

export interface WebHttpRequestOptions {
  url: string
  timeoutMs: number
  maxBytes: number
  maxRedirects: number
  userAgent: string
  signal?: AbortSignal
  fetchImpl?: WebFetchImpl
  lookup?: WebLookup
}

export interface WebFetchRequestInit {
  method: 'GET'
  redirect: 'manual'
  signal: AbortSignal
  headers: Record<string, string>
  dispatcher?: Dispatcher
}

export type WebFetchImpl = (
  input: string,
  init?: WebFetchRequestInit
) => Promise<Response>

interface PinnedLookupOptions {
  all?: boolean
  family?: number | string
}

type PinnedLookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | ResolvedAddress[],
  family?: number
) => void

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const ACCEPT_HEADER = 'text/html,application/xhtml+xml,text/plain,text/markdown,application/json,application/xml;q=0.9,*/*;q=0.1'

/** 规范化主机名，便于固定 DNS 解析结果时做一致性校验。 */
function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

/** 创建只返回已校验地址的 DNS lookup，防止 fetch 再次解析时发生 DNS rebinding。 */
export function createPinnedLookup(
  expectedHostname: string,
  addresses: ResolvedAddress[]
): (hostname: string, options: PinnedLookupOptions, callback: PinnedLookupCallback) => void {
  const expected = normalizeHostname(expectedHostname)

  return (hostname, options, callback) => {
    if (normalizeHostname(hostname) !== expected) {
      const error = new Error(`Blocked DNS lookup for unexpected hostname: ${hostname}`) as NodeJS.ErrnoException
      error.code = 'ENOTFOUND'
      callback(error, '')
      return
    }

    const requestedFamily = typeof options.family === 'number' ? options.family : undefined
    let candidates = addresses
    if (requestedFamily === 4 || requestedFamily === 6) {
      candidates = addresses.filter(item => item.family === requestedFamily)
      if (candidates.length === 0) {
        const error = new Error(`No validated IPv${requestedFamily} address for ${hostname}`) as NodeJS.ErrnoException
        error.code = 'ENOTFOUND'
        callback(error, '')
        return
      }
    }

    if (options.all) {
      callback(null, candidates.map(item => ({ address: item.address, family: item.family })))
      return
    }

    const first = candidates[0]
    if (!first) {
      const error = new Error(`No validated address for ${hostname}`) as NodeJS.ErrnoException
      error.code = 'ENOTFOUND'
      callback(error, '')
      return
    }
    callback(null, first.address, first.family)
  }
}

/** 为单个目标创建绑定已校验 IP 的 undici Agent。 */
function createPinnedDispatcher(target: WebTarget): Dispatcher {
  return new Agent({
    connect: {
      lookup: createPinnedLookup(target.url.hostname, target.addresses),
      autoSelectFamily: false
    }
  })
}

/** 关闭请求使用的 dispatcher，失败时再强制销毁避免泄漏连接。 */
async function closeDispatcher(dispatcher: Dispatcher | undefined): Promise<void> {
  if (!dispatcher) return
  try {
    await dispatcher.close()
  } catch {
    try {
      await dispatcher.destroy()
    } catch {
      // 关闭和销毁都失败时不再抛出，保留当前请求的原始结果或错误。
    }
  }
}

/** 取消未消费的响应体，避免连接资源长期占用。 */
async function cancelResponseBody(
  response: Response
): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // 取消响应体失败不影响当前请求的错误处理。
  }
}

/** 流式读取响应体，并在超过字节上限时立即中止。 */
async function readResponseBody(
  response: Response,
  maxBytes: number
): Promise<Buffer> {
  const body = response.body
  if (!body) return Buffer.alloc(0)

  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue

      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        throw new Error(`Response body exceeds ${maxBytes} bytes limit.`)
      }
      chunks.push(value)
    }
  } catch (error) {
    try {
      await reader.cancel()
    } catch {
      // 读取失败时尽力取消流，保留原始异常。
    }
    throw error
  }

  return Buffer.concat(chunks, totalBytes)
}

/** 请求指定 URL，处理重定向、超时、取消、SSRF 校验和响应大小限制。 */
export async function fetchWebResource(
  options: WebHttpRequestOptions
): Promise<WebHttpResponse> {
  const { signal } = options
  if (signal?.aborted) throw new Error('Operation aborted')

  const fetchImpl = options.fetchImpl ?? (undiciFetch as unknown as WebFetchImpl)
  const lookup = options.lookup ?? defaultWebLookup
  const controller = new AbortController()
  let timedOut = false
  let currentUrl: URL | undefined

  // 外部取消信号统一转发到内部 controller，超时也通过它中止请求。
  const onExternalAbort = (): void => {
    controller.abort()
  }
  signal?.addEventListener('abort', onExternalAbort, { once: true })
  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, options.timeoutMs)

  try {
    const redirects: string[] = []
    let target = await resolveWebTarget(options.url, lookup, controller.signal)
    currentUrl = target.url

    while (true) {
      if (signal?.aborted) throw new Error('Operation aborted')
      if (timedOut) throw new Error(`Web fetch timed out after ${options.timeoutMs}ms.`)

      const dispatcher = options.fetchImpl ? undefined : createPinnedDispatcher(target)
      try {
        const response = await fetchImpl(currentUrl.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': options.userAgent,
            'Accept': ACCEPT_HEADER
          },
          ...(dispatcher ? { dispatcher } : {})
        })

        if (REDIRECT_STATUSES.has(response.status)) {
          const location = response.headers.get('location')
          await cancelResponseBody(response)
          if (!location) {
            throw new Error(`Redirect response ${response.status} is missing a Location header.`)
          }
          if (redirects.length >= options.maxRedirects) {
            throw new Error(`Too many redirects (maximum ${options.maxRedirects}).`)
          }

          let nextUrl: URL
          try {
            nextUrl = new URL(location, currentUrl)
          } catch {
            throw new Error(`Invalid redirect URL: ${location}`)
          }
          target = await resolveWebTarget(nextUrl.toString(), lookup, controller.signal)
          currentUrl = target.url
          redirects.push(currentUrl.toString())
          continue
        }

        if (!response.ok) {
          await cancelResponseBody(response)
          const statusSuffix = response.statusText ? ` ${response.statusText}` : ''
          throw new Error(`Web request failed with HTTP ${response.status}${statusSuffix}.`)
        }

        const contentType = parseContentType(response.headers.get('content-type'))
        const contentLength = response.headers.get('content-length')
        if (contentLength !== null) {
          const length = Number(contentLength)
          if (Number.isFinite(length) && length > options.maxBytes) {
            await cancelResponseBody(response)
            throw new Error(`Response body exceeds ${options.maxBytes} bytes limit.`)
          }
        }

        const body = await readResponseBody(response, options.maxBytes)
        return {
          body,
          finalUrl: currentUrl.toString(),
          status: response.status,
          statusText: response.statusText,
          contentType,
          redirects
        }
      } finally {
        await closeDispatcher(dispatcher)
      }
    }
  } catch (error) {
    if (signal?.aborted) throw new Error('Operation aborted')
    if (timedOut) throw new Error(`Web fetch timed out after ${options.timeoutMs}ms.`)
    if (error instanceof Error) {
      if (error.name === 'TypeError' || error.name === 'AbortError') {
        throw new Error(`Failed to fetch ${currentUrl?.toString() ?? options.url}: ${error.message}`)
      }
      throw error
    }
    throw new Error(String(error))
  } finally {
    clearTimeout(timeoutId)
    signal?.removeEventListener('abort', onExternalAbort)
  }
}

import { lookup as dnsLookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

export interface ResolvedAddress {
  address: string
  family: number
}

export interface WebTarget {
  url: URL
  addresses: ResolvedAddress[]
}

export type WebLookup = (hostname: string, signal?: AbortSignal) => Promise<ResolvedAddress[]>

const blockedAddresses = new BlockList()

/** 登记需要阻止访问的 IPv4 私网和保留网段。 */
function registerBlockedIpv4Ranges(): void {
  const ranges: Array<[string, number]> = [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4]
  ]
  for (const [network, prefix] of ranges) {
    blockedAddresses.addSubnet(network, prefix, 'ipv4')
    // 同步登记 IPv4-mapped IPv6 地址，避免通过映射地址绕过检查。
    blockedAddresses.addSubnet(`::ffff:${network}`, prefix + 96, 'ipv6')
  }
}

/** 登记需要阻止访问的 IPv6 本地、保留和映射网段。 */
function registerBlockedIpv6Ranges(): void {
  const ranges: Array<[string, number]> = [
    ['::', 128],
    ['::1', 128],
    ['64:ff9b::', 96],
    ['64:ff9b:1::', 48],
    ['100::', 64],
    ['2001::', 32],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['fc00::', 7],
    ['fe80::', 10],
    ['fec0::', 10],
    ['ff00::', 8]
  ]
  for (const [network, prefix] of ranges) {
    blockedAddresses.addSubnet(network, prefix, 'ipv6')
  }
}

registerBlockedIpv4Ranges()
registerBlockedIpv6Ranges()

/** 使用系统 DNS 解析域名返回全部地址。 */
export const defaultWebLookup: WebLookup = async (hostname) => {
  return await dnsLookup(hostname, { all: true, verbatim: true })
}

/** 创建取消错误，供中止信号统一处理。 */
function createAbortError(): Error {
  const error = new Error('Operation aborted')
  error.name = 'AbortError'
  return error
}

/** 执行 DNS 查询，并在外部取消或超时时立即结束等待。 */
async function lookupWithSignal(
  lookup: WebLookup,
  hostname: string,
  signal?: AbortSignal
): Promise<ResolvedAddress[]> {
  if (signal?.aborted) throw createAbortError()

  const lookupPromise = Promise.resolve().then(() => lookup(hostname, signal))
  if (!signal) return await lookupPromise

  return await new Promise<ResolvedAddress[]>((resolve, reject) => {
    let settled = false
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(createAbortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    lookupPromise.then(
      addresses => {
        if (settled) return
        settled = true
        cleanup()
        resolve(addresses)
      },
      error => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
    )
  })
}

/** 判断 IP 地址是否属于私网、本地或保留地址。 */
export function isBlockedAddress(address: string): boolean {
  const normalized = address.trim()
  if (!normalized || normalized.includes('%')) return true
  const family = isIP(normalized)
  if (family === 4) return blockedAddresses.check(normalized, 'ipv4')
  if (family === 6) return blockedAddresses.check(normalized, 'ipv6')
  return true
}

/** 判断主机名是否明确指向本地或内部域名。 */
function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, '')
  return normalized === 'localhost'
    || normalized.endsWith('.localhost')
    || normalized.endsWith('.local')
    || normalized.endsWith('.internal')
}

/** 从 URL 主机名中移除 IPv6 方括号。 */
function normalizeUrlHostname(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname
}

/** 校验 URL 指向公共地址，并在解析域名时检查全部目标 IP。 */
async function resolvePublicHost(
  hostname: string,
  lookup: WebLookup,
  signal?: AbortSignal
): Promise<ResolvedAddress[]> {
  const normalized = normalizeUrlHostname(hostname)
  if (!normalized || isBlockedHostname(normalized)) {
    throw new Error(`Blocked local or internal hostname: ${hostname}`)
  }

  const literalFamily = isIP(normalized)
  if (literalFamily !== 0) {
    if (isBlockedAddress(normalized)) {
      throw new Error(`Blocked private or local IP address: ${normalized}`)
    }
    return [{ address: normalized, family: literalFamily }]
  }

  let addresses: ResolvedAddress[]
  try {
    addresses = await lookupWithSignal(lookup, normalized, signal)
  } catch (error) {
    if (signal?.aborted) throw error
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Unable to resolve hostname ${hostname}: ${message}`)
  }

  if (addresses.length === 0) {
    throw new Error(`Hostname ${hostname} did not resolve to any address.`)
  }
  if (addresses.some(item => isBlockedAddress(item.address))) {
    throw new Error(`Blocked hostname ${hostname}: it resolves to a private or local address.`)
  }
  return addresses
}

/** 校验 URL 格式并拒绝本地主机名和私网 IP 字面量，不执行 DNS 查询。 */
export function validateWebUrlSyntax(rawUrl: string): URL {
  const value = rawUrl.trim()
  if (!value) throw new Error('URL is required.')

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Invalid URL. Use a full http:// or https:// URL.')
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${url.protocol}". Only http and https are supported.`)
  }
  if (url.username || url.password) {
    throw new Error('URLs with embedded credentials are not supported.')
  }
  if (!url.hostname) {
    throw new Error('URL must include a hostname.')
  }

  const normalized = normalizeUrlHostname(url.hostname)
  if (!normalized || isBlockedHostname(normalized)) {
    throw new Error(`Blocked local or internal hostname: ${url.hostname}`)
  }
  if (isIP(normalized) !== 0 && isBlockedAddress(normalized)) {
    throw new Error(`Blocked private or local IP address: ${normalized}`)
  }
  return url
}

/** 解析并校验用户提供的 http/https URL，同时返回已校验的目标地址列表。 */
export async function resolveWebTarget(
  rawUrl: string,
  lookup: WebLookup = defaultWebLookup,
  signal?: AbortSignal
): Promise<WebTarget> {
  const url = validateWebUrlSyntax(rawUrl)
  const addresses = await resolvePublicHost(url.hostname, lookup, signal)
  return { url, addresses }
}

/** 解析并校验用户提供的 http/https URL。 */
export async function validateWebUrl(
  rawUrl: string,
  lookup: WebLookup = defaultWebLookup,
  signal?: AbortSignal
): Promise<URL> {
  return (await resolveWebTarget(rawUrl, lookup, signal)).url
}

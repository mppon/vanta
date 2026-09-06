import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import { request as httpsRequest } from 'node:https'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { aggregateLoggedResponse } from './aggregation/sdk-sse'
import { loadObservabilityConfig } from './config'
import { FileLogStore, type FileExchangeRecorder } from './storage/file-store'
import type { ExchangeStatus, LlmProvider, ObservabilityConfig } from './types'

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
])

const STATIC_CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
}

function json(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store'
  })
  res.end(payload)
}

function providerFromPath(pathname: string): LlmProvider | undefined {
  if (pathname === '/openai' || pathname.startsWith('/openai/')) return 'openai'
  if (pathname === '/anthropic' || pathname.startsWith('/anthropic/')) return 'anthropic'
  return undefined
}

function upstreamUrlFor(requestUrl: URL, provider: LlmProvider, config: ObservabilityConfig): URL {
  const prefix = `/${provider}`
  const requestPath = requestUrl.pathname.slice(prefix.length) || '/'
  const upstream = new URL(config.upstreams[provider])
  const upstreamPath = upstream.pathname.replace(/\/$/, '')

  if (upstreamPath && upstreamPath !== '/' && !requestPath.startsWith(`${upstreamPath}/`) && requestPath !== upstreamPath) {
    upstream.pathname = `${upstreamPath}${requestPath}`
  } else {
    upstream.pathname = requestPath
  }
  upstream.search = requestUrl.search
  return upstream
}

function headersForUpstream(headers: IncomingHttpHeaders): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    const normalizedName = name.toLowerCase()
    if (value === undefined || normalizedName === 'host' || HOP_BY_HOP_HEADERS.has(normalizedName)) continue
    if (normalizedName.startsWith('x-vanta-')) continue
    result[name] = value
  }
  return result
}

function headersForClient(headers: IncomingHttpHeaders): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue
    result[name] = value
  }
  return result
}

async function writeChunk(target: { write(chunk: Buffer): boolean }, chunk: Buffer, drainTarget: NodeJS.EventEmitter): Promise<void> {
  if (!target.write(chunk)) await once(drainTarget, 'drain')
}

async function handleProxy(
  req: IncomingMessage,
  res: ServerResponse,
  provider: LlmProvider,
  requestUrl: URL,
  config: ObservabilityConfig,
  store: FileLogStore
): Promise<void> {
  const upstreamUrl = upstreamUrlFor(requestUrl, provider, config)
  let recorder: FileExchangeRecorder | undefined

  try {
    recorder = await store.createRecorder({
      provider,
      method: req.method ?? 'GET',
      requestPath: `${requestUrl.pathname}${requestUrl.search}`,
      upstreamUrl: upstreamUrl.toString(),
      headers: req.headers
    })
  } catch (error) {
    console.error('[observability] 无法创建日志记录，将继续转发请求。', error)
  }

  const makeRequest = upstreamUrl.protocol === 'https:' ? httpsRequest : httpRequest
  let responseFinished = false
  let finalized = false

  const finish = async (status: ExchangeStatus, error?: unknown): Promise<void> => {
    if (finalized) return
    finalized = true
    await recorder?.finish(status, error)
  }

  const upstreamRequest = makeRequest(upstreamUrl, {
    method: req.method,
    headers: headersForUpstream(req.headers)
  })

  const requestPump = (async () => {
    try {
      for await (const rawChunk of req) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
        await Promise.all([
          writeChunk(upstreamRequest, chunk, upstreamRequest),
          recorder?.writeRequest(chunk)
        ])
      }
      recorder?.markRequestComplete()
      upstreamRequest.end()
    } catch (error) {
      upstreamRequest.destroy(error instanceof Error ? error : new Error(String(error)))
      throw error
    }
  })()

  upstreamRequest.on('response', (upstreamResponse) => {
    void (async () => {
      const statusCode = upstreamResponse.statusCode ?? 502
      recorder?.setResponse(statusCode, upstreamResponse.headers)
      res.writeHead(statusCode, headersForClient(upstreamResponse.headers))

      try {
        for await (const rawChunk of upstreamResponse) {
          const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
          await Promise.all([
            writeChunk(res, chunk, res),
            recorder?.writeResponse(chunk)
          ])
        }
        await requestPump.catch(() => undefined)
        responseFinished = true
        await finish('completed')
        res.end()
      } catch (error) {
        upstreamResponse.destroy()
        if (!res.destroyed) res.destroy(error instanceof Error ? error : undefined)
        await finish(res.destroyed ? 'aborted' : 'failed', error)
      }
    })()
  })

  upstreamRequest.on('error', (error) => {
    void (async () => {
      if (!res.headersSent) {
        json(res, 502, { error: 'upstream_request_failed', message: error.message })
      } else if (!res.destroyed) {
        res.destroy(error)
      }
      await finish(req.aborted || res.destroyed ? 'aborted' : 'failed', error)
    })()
  })

  req.on('aborted', () => {
    upstreamRequest.destroy(new Error('client request aborted'))
  })

  res.on('close', () => {
    if (responseFinished) return
    upstreamRequest.destroy(new Error('client response closed'))
    void finish('aborted', new Error('client response closed'))
  })

  requestPump.catch(() => undefined)
}

/** 仅允许读取 Dashboard 构建目录内部的文件，防止 URL 路径穿越。 */
function dashboardFilePath(dashboardDir: string, pathname: string): string | undefined {
  let decodedPath: string
  try {
    decodedPath = decodeURIComponent(pathname)
  } catch {
    return undefined
  }

  const root = path.resolve(dashboardDir)
  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '')
  const filePath = path.resolve(root, relativePath)
  if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) return undefined
  return filePath
}

async function serveStatic(req: IncomingMessage, res: ServerResponse, config: ObservabilityConfig, pathname: string): Promise<boolean> {
  const filePath = dashboardFilePath(config.dashboardDir, pathname)
  if (!filePath) return false
  try {
    const fileStat = await stat(filePath)
    if (!fileStat.isFile()) return false
    const contentType = STATIC_CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
    res.writeHead(200, {
      'content-type': contentType,
      'content-length': fileStat.size,
      'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-store',
      'content-security-policy': "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'"
    })
    if (req.method === 'HEAD') {
      res.end()
      return true
    }
    createReadStream(filePath).pipe(res)
  } catch {
    return false
  }
  return true
}

async function pipePayload(res: ServerResponse, payload: { size: number, stream: Readable } | undefined): Promise<void> {
  if (!payload) {
    json(res, 404, { error: 'payload_not_found' })
    return
  }
  res.writeHead(200, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': payload.size,
    'cache-control': 'no-store'
  })
  payload.stream.pipe(res)
}

async function handleApi(res: ServerResponse, requestUrl: URL, store: FileLogStore): Promise<boolean> {
  if (requestUrl.pathname === '/api/health') {
    json(res, 200, { status: 'ok' })
    return true
  }

  if (requestUrl.pathname === '/api/exchanges') {
    const requestedLimit = Number.parseInt(requestUrl.searchParams.get('limit') ?? '100', 10)
    const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 500) : 100
    json(res, 200, { items: await store.list(limit) })
    return true
  }

  const aggregateMatch = requestUrl.pathname.match(/^\/api\/exchanges\/([^/]+)\/response\/aggregate$/)
  if (aggregateMatch) {
    const id = aggregateMatch[1]
    const [exchange, responseBody] = await Promise.all([
      store.get(id),
      store.readPayload(id, 'response')
    ])
    if (!exchange || !responseBody) {
      json(res, 404, { error: 'response_not_found' })
      return true
    }
    try {
      json(res, 200, await aggregateLoggedResponse(exchange, responseBody))
    } catch (error) {
      json(res, 422, {
        error: 'response_aggregation_failed',
        message: error instanceof Error ? error.message : String(error)
      })
    }
    return true
  }

  const match = requestUrl.pathname.match(/^\/api\/exchanges\/([^/]+)(?:\/(request|response))?$/)
  if (!match) return false

  const id = match[1]
  const payloadKind = match[2] as 'request' | 'response' | undefined
  if (payloadKind) {
    await pipePayload(res, await store.payload(id, payloadKind))
    return true
  }

  const exchange = await store.get(id)
  if (!exchange) {
    json(res, 404, { error: 'exchange_not_found' })
    return true
  }
  json(res, 200, exchange)
  return true
}

export function createObservabilityServer(config: ObservabilityConfig = loadObservabilityConfig()): Server {
  const store = new FileLogStore(config.logDir)
  return createServer((req, res) => {
    void (async () => {
      try {
        const requestUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
        if (requestUrl.pathname.startsWith('/api/') && await handleApi(res, requestUrl, store)) return
        if ((req.method === 'GET' || req.method === 'HEAD') && await serveStatic(req, res, config, requestUrl.pathname)) return

        const provider = providerFromPath(requestUrl.pathname)
        if (provider) {
          await handleProxy(req, res, provider, requestUrl, config, store)
          return
        }
        json(res, 404, { error: 'route_not_found' })
      } catch (error) {
        if (!res.headersSent) {
          json(res, 500, { error: 'proxy_internal_error', message: error instanceof Error ? error.message : String(error) })
        } else if (!res.destroyed) {
          res.destroy(error instanceof Error ? error : undefined)
        }
      }
    })()
  })
}

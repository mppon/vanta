import type { ExchangeMeta } from './types'

async function assertResponse(response: Response): Promise<Response> {
  if (response.ok) return response
  let detail = ''
  try {
    const body = await response.json() as { message?: string }
    detail = body?.message ? `：${body.message}` : ''
  } catch {
    // 非 JSON 错误响应只展示 HTTP 状态。
  }
  throw new Error(`HTTP ${response.status}${detail}`)
}

export async function listExchanges(signal?: AbortSignal): Promise<ExchangeMeta[]> {
  const response = await assertResponse(await fetch('/api/exchanges?limit=200', {
    cache: 'no-store',
    signal
  }))
  const body = await response.json() as { items?: ExchangeMeta[] }
  return Array.isArray(body?.items) ? body.items : []
}

export async function getExchange(id: string, signal?: AbortSignal): Promise<ExchangeMeta> {
  const response = await assertResponse(await fetch(`/api/exchanges/${encodeURIComponent(id)}`, {
    cache: 'no-store',
    signal
  }))
  return response.json() as Promise<ExchangeMeta>
}

export async function getPayload(id: string, kind: 'request' | 'response', signal?: AbortSignal): Promise<string> {
  const response = await assertResponse(await fetch(`/api/exchanges/${encodeURIComponent(id)}/${kind}`, {
    cache: 'no-store',
    signal
  }))
  return response.text()
}

/** 获取服务端通过官方 SDK 重放并聚合后的最终响应。 */
export async function getAggregatedResponse(id: string, signal?: AbortSignal): Promise<object | unknown[]> {
  const response = await assertResponse(await fetch(`/api/exchanges/${encodeURIComponent(id)}/response/aggregate`, {
    cache: 'no-store',
    signal
  }))
  const body = await response.json() as unknown
  if (Array.isArray(body)) return body
  if (typeof body === 'object' && body !== null) return body
  return { value: body }
}

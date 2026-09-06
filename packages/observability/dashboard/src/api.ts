import type { ExchangeMeta } from './types'

async function assertResponse(response: Response): Promise<Response> {
  if (response.ok) return response
  throw new Error(`HTTP ${response.status}`)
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

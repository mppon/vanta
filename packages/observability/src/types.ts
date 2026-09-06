import type { IncomingHttpHeaders } from 'node:http'

export type LlmProvider = 'openai' | 'anthropic'

export type ExchangeStatus = 'recording' | 'completed' | 'aborted' | 'failed'

export interface ObservabilityConfig {
  host: string
  port: number
  logDir: string
  dashboardDir: string
  upstreams: Record<LlmProvider, string>
}

export interface ExchangePayloadMeta {
  file: string
  bytes: number
  sha256?: string
  complete: boolean
  headers: Record<string, string | string[]>
}

export interface ExchangeMeta {
  schemaVersion: 1
  id: string
  callId: string
  sessionId?: string
  runId?: string
  provider: LlmProvider
  method: string
  requestPath: string
  upstreamUrl: string
  model?: string
  stream?: boolean
  status: ExchangeStatus
  upstreamStatus?: number
  startedAt: string
  firstByteAt?: string
  completedAt?: string
  durationMs?: number
  ttftMs?: number
  request: ExchangePayloadMeta
  response: ExchangePayloadMeta
  loggingErrors?: string[]
  error?: {
    name: string
    message: string
  }
}

export interface ExchangeStartInput {
  provider: LlmProvider
  method: string
  requestPath: string
  upstreamUrl: string
  headers: IncomingHttpHeaders
}

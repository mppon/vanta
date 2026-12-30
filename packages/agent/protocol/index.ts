/** 模型客户端在 Agent 内部使用的统一协议名称。 */
export type ClientProtocol = 'anthropic-messages' | 'openai-responses'

/** Provider 无关的停止原因。 */
export type StopReason =
  | 'end_turn'
  | 'tool_use'
  | 'max_tokens'
  | 'stop_sequence'
  | 'content_filter'
  | 'incomplete'
  | 'unknown'

/** Provider 返回的 token 使用量。 */
export interface Usage {
  totalTokens?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

/** 文本内容块。 */
export interface TextContentBlock {
  type: 'text'
  text: string
}

/** 图片内容块，data 使用 base64 编码。 */
export interface ImageContentBlock {
  type: 'image'
  data: string
  mimeType: string
}

/** 用于保留同一 Provider 原始载荷的统一包装，带协议标识避免跨 Provider 误用。 */
export interface ProviderMessageData {
  protocol: ClientProtocol
  value: unknown
}

/** 思考内容块；providerData 用于保留目标协议要求的签名或加密字段。 */
export interface ThinkingContentBlock {
  type: 'thinking'
  text: string
  providerData?: ProviderMessageData
}

/** 工具调用内容块。 */
export interface ToolCallContentBlock {
  type: 'tool_call'
  id: string
  name: string
  arguments: unknown
}

/** 拒答内容块。 */
export interface RefusalContentBlock {
  type: 'refusal'
  text: string
}

/** 无法映射的 Provider 内容块，保留在同一 Provider 内继续对话。 */
export interface ProviderContentBlock {
  type: 'provider'
  providerData: ProviderMessageData
}

export type ContentBlock =
  | TextContentBlock
  | ImageContentBlock
  | ThinkingContentBlock
  | ToolCallContentBlock
  | RefusalContentBlock
  | ProviderContentBlock

/** 统一的工具调用。 */
export interface ToolCall {
  id: string
  name: string
  arguments: unknown
}

/** 统一的工具结果。 */
export interface ToolResult {
  id: string
  content: string
  isError: boolean
  images?: ImageContentBlock[]
}

export interface UserMessage {
  role: 'user'
  content: string
  images?: ImageContentBlock[]
  entryId?: string
}

export interface SystemMessage {
  role: 'system'
  content: string
  entryId?: string
}

export interface ToolMessage {
  role: 'tool'
  toolResults: ToolResult[]
  entryId?: string
}

export interface AssistantMessage {
  role: 'assistant'
  content: ContentBlock[]
  entryId?: string
  stopReason: StopReason
  rawStopReason?: string
  usage: Usage
  providerData?: ProviderMessageData
}

export type ConversationMessage =
  | UserMessage
  | SystemMessage
  | AssistantMessage
  | ToolMessage

/** 从 assistant 内容块中提取工具调用，content 是工具调用的唯一真源。 */
export function getToolCalls(message: AssistantMessage): ToolCall[] {
  return message.content
    .filter((block): block is ToolCallContentBlock => block.type === 'tool_call')
    .map(block => ({
      id: block.id,
      name: block.name,
      arguments: block.arguments
    }))
}

export interface ModelStartEvent {
  type: 'start'
}

export interface ModelContentDeltaEvent {
  type: 'text_delta' | 'thinking_delta'
  blockId: string | number
  delta: string
  partial: string
}

export interface ModelEndEvent {
  type: 'end'
  message: AssistantMessage
}

export type ModelEvent = ModelStartEvent | ModelContentDeltaEvent | ModelEndEvent

export type AgentErrorCode =
  | 'cancelled'
  | 'authentication'
  | 'rate_limit'
  | 'timeout'
  | 'network'
  | 'stream'
  | 'conflict'
  | 'invalid_request'
  | 'server'
  | 'protocol'
  | 'unknown'

export interface AgentErrorOptions {
  code: AgentErrorCode
  retryable: boolean
  provider?: ClientProtocol
  cause?: unknown
  status?: number
  retryAfterAt?: number
}

/** Agent 边界上的统一错误基类。 */
export class AgentError extends Error {
  readonly code: AgentErrorCode
  readonly retryable: boolean
  readonly provider?: ClientProtocol
  readonly status?: number
  /** 服务端 Retry-After 计算出的绝对截止时间，单位毫秒。 */
  readonly retryAfterAt?: number

  /** 保存错误分类、Provider 信息和可选的服务端重试截止时间。 */
  constructor(message: string, options: AgentErrorOptions) {
    super(message, { cause: options.cause })
    this.name = 'AgentError'
    this.code = options.code
    this.retryable = options.retryable
    this.provider = options.provider
    this.status = options.status
    this.retryAfterAt = options.retryAfterAt
  }
}

/** Provider 请求或流处理失败。 */
export class ModelError extends AgentError {
  constructor(message: string, options: Omit<AgentErrorOptions, 'code'> & { code?: AgentErrorCode }) {
    super(message, {
      ...options,
      code: options.code ?? 'unknown'
    })
    this.name = 'ModelError'
  }
}

/** Provider 响应无法转换为统一协议时抛出。 */
export class ProtocolError extends AgentError {
  constructor(message: string, options: { provider?: ClientProtocol, cause?: unknown } = {}) {
    super(message, {
      code: 'protocol',
      retryable: false,
      ...options
    })
    this.name = 'ProtocolError'
  }
}

/** 用户取消当前请求。 */
export class CancellationError extends AgentError {
  constructor(message = 'Operation cancelled.', options: { provider?: ClientProtocol, cause?: unknown } = {}) {
    super(message, {
      code: 'cancelled',
      retryable: false,
      ...options
    })
    this.name = 'CancellationError'
  }
}

function getErrorProperty(error: unknown, property: string): unknown {
  if (!error || typeof error !== 'object') return undefined
  return property in error ? (error as Record<string, unknown>)[property] : undefined
}

function getErrorStatus(error: unknown): number | undefined {
  const status = getErrorProperty(error, 'status')
  return typeof status === 'number' ? status : undefined
}

/** 读取错误的构造函数名，用于识别 SDK 的连接和取消错误类型。 */
function getErrorConstructorName(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  return error.constructor?.name
}

/** 按大小写不敏感的方式读取响应头字段，兼容 Headers 对象和普通对象。 */
function getErrorHeader(error: unknown, name: string): string | undefined {
  const headers = getErrorProperty(error, 'headers')
  if (!headers || typeof headers !== 'object') return undefined
  const maybeHeaders = headers as { get?: (key: string) => unknown }
  if (typeof maybeHeaders.get === 'function') {
    const value = maybeHeaders.get(name)
    return typeof value === 'string' ? value : undefined
  }
  const record = headers as Record<string, unknown>
  const key = Object.keys(record).find(item => item.toLowerCase() === name.toLowerCase())
  if (!key) return undefined
  const value = record[key]
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

/** 解析 Retry-After 或 retry-after-ms 响应头为绝对截止时间。 */
function getRetryAfterAt(error: unknown): number | undefined {
  const now = Date.now()
  const millisecondsHeader = getErrorHeader(error, 'retry-after-ms')?.trim()
  if (millisecondsHeader && /^\d+$/.test(millisecondsHeader)) {
    return now + Number(millisecondsHeader)
  }
  const header = getErrorHeader(error, 'retry-after')?.trim()
  if (!header) return undefined
  if (/^\d+$/.test(header)) {
    return now + Number(header) * 1000
  }
  const deadline = Date.parse(header)
  if (Number.isNaN(deadline)) return undefined
  return Math.max(now, deadline)
}

/** 判断错误是否属于用户取消，取消永远不参与重试。 */
function isAbortLikeError(error: unknown): boolean {
  if (getErrorConstructorName(error) === 'APIUserAbortError') return true
  const name = getErrorProperty(error, 'name')
  if (name === 'AbortError' || name === 'CancellationError') return true
  const message = getErrorProperty(error, 'message')
  return typeof message === 'string' && /aborted|cancelled|canceled/i.test(message)
}

/** 只将明确的底层网络错误标记为可重试，避免把未知错误误判为网络错误。 */
function isNetworkLikeError(error: unknown): boolean {
  const visited = new Set<unknown>()
  let current: unknown = error
  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current)
    const constructorName = getErrorConstructorName(current)
    if (constructorName === 'APIConnectionError' || constructorName === 'APIConnectionTimeoutError') {
      return true
    }
    const name = getErrorProperty(current, 'name')
    if (name === 'FetchError' || name === 'NetworkError') return true

    const code = getErrorProperty(current, 'code')
    if (typeof code === 'string' && [
      'ECONNRESET',
      'ECONNREFUSED',
      'ECONNABORTED',
      'ENOTFOUND',
      'ENETUNREACH',
      'EHOSTUNREACH',
      'EPIPE',
      'EAI_AGAIN',
      'ETIMEDOUT',
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_HEADERS_TIMEOUT',
      'UND_ERR_BODY_TIMEOUT',
      'UND_ERR_SOCKET'
    ].includes(String(code).toUpperCase())) return true

    const message = getErrorProperty(current, 'message')
    if (typeof message === 'string' && /fetch failed|network error|connection error|socket hang up/i.test(message)) {
      return true
    }
    current = getErrorProperty(current, 'cause')
  }
  return false
}

/** 将 SDK 或网络错误转换为 Agent 边界上的统一错误。 */
export function normalizeModelError(error: unknown, provider?: ClientProtocol): ModelError | CancellationError {
  if (error instanceof CancellationError) return error
  if (error instanceof ModelError) return error
  if (isAbortLikeError(error)) {
    return new CancellationError('Operation cancelled.', { provider, cause: error })
  }

  const status = getErrorStatus(error)
  const retryAfterAt = getRetryAfterAt(error)
  const message = error instanceof Error ? error.message : String(error)
  // 401 和 403 表示认证或权限失败，不重试。
  if (status === 401 || status === 403) {
    return new ModelError(message, { code: 'authentication', retryable: false, provider, cause: error, status })
  }
  // 408 请求超时和 425 请求过早，服务端状态可能恢复，可重试。
  if (status === 408 || status === 425) {
    return new ModelError(message, { code: 'timeout', retryable: true, provider, cause: error, status, retryAfterAt })
  }
  // 409 表示服务端资源冲突，通常是暂时状态，可重试。
  if (status === 409) {
    return new ModelError(message, { code: 'conflict', retryable: true, provider, cause: error, status, retryAfterAt })
  }
  // 429 表示触发限流，按服务端建议等待后重试。
  if (status === 429) {
    return new ModelError(message, { code: 'rate_limit', retryable: true, provider, cause: error, status, retryAfterAt })
  }
  // 5xx 表示服务端内部错误，可重试。
  if (status !== undefined && status >= 500) {
    return new ModelError(message, { code: 'server', retryable: true, provider, cause: error, status, retryAfterAt })
  }
  // 其余 4xx 属于请求本身的问题，不重试。
  if (status !== undefined && status >= 400) {
    return new ModelError(message, { code: 'invalid_request', retryable: false, provider, cause: error, status })
  }
  // 明确的连接或网络错误可重试。
  if (isNetworkLikeError(error)) {
    return new ModelError(message, { code: 'network', retryable: true, provider, cause: error, retryAfterAt })
  }
  // 无法归类的错误保持不可重试，避免误判。
  return new ModelError(message, { code: 'unknown', retryable: false, provider, cause: error })
}

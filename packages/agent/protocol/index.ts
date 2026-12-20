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
  | 'cancelled'
  | 'error'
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

/** 思考内容块；providerData 用于保留目标协议要求的签名或加密字段。 */
export interface ThinkingContentBlock {
  type: 'thinking'
  text: string
  providerData?: unknown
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
  provider: ClientProtocol
  data: unknown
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

/** 兼容旧名称；新代码使用 ToolResult。 */
export type MessageToolResult = ToolResult

/** 用于保留同一 Provider 继续请求所需的原始消息数据。 */
export interface ProviderMessageData {
  protocol: ClientProtocol
  value: unknown
}

export interface UserMessage {
  role: 'user'
  content: string
  images?: ImageContentBlock[]
  entryId?: string
  compaction?: boolean
  summary?: string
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
  toolCalls: ToolCall[]
  stopReason: StopReason
  rawStopReason?: string
  canExecuteToolCalls: boolean
  usage: Usage
  providerData?: ProviderMessageData
}

export type ConversationMessage =
  | UserMessage
  | SystemMessage
  | AssistantMessage
  | ToolMessage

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
  | 'invalid_request'
  | 'server'
  | 'protocol'
  | 'unknown'

export interface AgentErrorOptions {
  code: AgentErrorCode
  retryable: boolean
  provider?: ClientProtocol
  cause?: unknown
}

/** Agent 边界上的统一错误基类。 */
export class AgentError extends Error {
  readonly code: AgentErrorCode
  readonly retryable: boolean
  readonly provider?: ClientProtocol

  constructor(message: string, options: AgentErrorOptions) {
    super(message, { cause: options.cause })
    this.name = 'AgentError'
    this.code = options.code
    this.retryable = options.retryable
    this.provider = options.provider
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

function isAbortLikeError(error: unknown): boolean {
  const name = getErrorProperty(error, 'name')
  if (name === 'AbortError' || name === 'CancellationError') return true
  const message = getErrorProperty(error, 'message')
  return typeof message === 'string' && /aborted|cancelled|canceled/i.test(message)
}

/** 只将明确的底层网络错误标记为可重试，避免把未知错误误判为网络错误。 */
function isNetworkLikeError(error: unknown): boolean {
  const name = getErrorProperty(error, 'name')
  if (name === 'FetchError' || name === 'NetworkError') return true

  const code = getErrorProperty(error, 'code')
  if (typeof code === 'string' && [
    'ECONNRESET',
    'ECONNREFUSED',
    'ENOTFOUND',
    'ENETUNREACH',
    'EAI_AGAIN',
    'ETIMEDOUT'
  ].includes(code.toUpperCase())) return true

  const message = getErrorProperty(error, 'message')
  return typeof message === 'string' && /fetch failed|network error/i.test(message)
}

/** 将 SDK 或网络错误转换为 Agent 边界上的统一错误。 */
export function normalizeModelError(error: unknown, provider?: ClientProtocol): ModelError | CancellationError {
  if (error instanceof CancellationError) return error
  if (error instanceof ModelError) return error
  if (isAbortLikeError(error)) {
    return new CancellationError('Operation cancelled.', { provider, cause: error })
  }

  const status = getErrorStatus(error)
  const message = error instanceof Error ? error.message : String(error)
  if (status === 401 || status === 403) {
    return new ModelError(message, { code: 'authentication', retryable: false, provider, cause: error })
  }
  if (status === 408 || status === 429) {
    return new ModelError(message, { code: status === 429 ? 'rate_limit' : 'timeout', retryable: true, provider, cause: error })
  }
  if (status !== undefined && status >= 500) {
    return new ModelError(message, { code: 'server', retryable: true, provider, cause: error })
  }
  if (status !== undefined && status >= 400) {
    return new ModelError(message, { code: 'invalid_request', retryable: false, provider, cause: error })
  }
  if (isNetworkLikeError(error)) {
    return new ModelError(message, { code: 'network', retryable: true, provider, cause: error })
  }
  return new ModelError(message, { code: 'unknown', retryable: false, provider, cause: error })
}

/** 将统一消息序列化为压缩模型可读的文本。 */
export function formatConversationToText(messages: ConversationMessage[]): string {
  return messages.map(message => {
    if (message.role === 'system') return `\n\n System: ${message.content}`
    if (message.role === 'user') {
      const imageHint = message.images?.length ? ` [${message.images.length} image attachment(s)]` : ''
      return `\n\n User: ${message.content}${imageHint}`
    }
    if (message.role === 'tool') {
      return message.toolResults
        .map(result => `\n\n Tool Call Output: ${JSON.stringify({ id: result.id, content: result.content, isError: result.isError, images: result.images?.map(image => ({ mimeType: image.mimeType })) })}`)
        .join('')
    }

    const content = message.content.map(block => {
      if (block.type === 'text' || block.type === 'thinking' || block.type === 'refusal') {
        return block.text
      }
      if (block.type === 'tool_call') {
        return `Tool Call: ${JSON.stringify({ id: block.id, name: block.name, arguments: block.arguments })}`
      }
      if (block.type === 'image') return `Image (${block.mimeType})`
      return `Provider Content (${block.provider})`
    }).join('\n')
    return `\n\n Assistant: ${content}`
  }).join('')
}

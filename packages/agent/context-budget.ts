import type { ToolDefinition } from '../tool/base'
import type { ConversationMessage, Usage } from './protocol'

/** 为 token 估算误差、协议包装和模型输出预留的安全空间。 */
export const CONTEXT_SAFETY_TOKENS = 4096

const MIN_MAX_OUTPUT_TOKENS = 1
const APPROXIMATE_CHARS_PER_TOKEN = 4
const APPROXIMATE_IMAGE_TOKENS = 1024

export interface ContextTokenEstimate {
  tokens: number
  usageTokens: number
  trailingTokens: number
  /** 最近一次有效请求的缓存命中率，取值 0-100；无有效 usage 时为 0。 */
  cacheHitPercent: number
}

/** 计算缓存读取 token 占总输入 token 的比例，作为缓存命中率。 */
function calculateCacheHitPercent(usage: Usage): number {
  const inputTokens = usage.inputTokens ?? 0
  const readCacheTokens = usage.cacheReadTokens ?? 0
  if (inputTokens <= 0) return 0

  /** 防御服务端返回异常数据，命中率始终收敛到 0-100。 */
  const percent = Math.round((readCacheTokens / inputTokens) * 100)
  return Math.min(100, Math.max(0, percent))
}

/** 将未知类型的内容稳定地转换成可用于估算 token 的文本。 */
function stringifyContent(content: unknown): string {
  if (typeof content === 'string') return content

  try {
    return JSON.stringify(content) ?? String(content)
  } catch {
    return String(content)
  }
}

/** 按每四个字符约一个 token 粗略估算文本占用。 */
function estimateTextTokens(text: string): number {
  if (text.length === 0) return 0
  return Math.ceil(text.length / APPROXIMATE_CHARS_PER_TOKEN)
}

/** 根据消息类型估算一条尚未被服务端 usage 覆盖的消息。 */
export function estimateMessageTokens(message: ConversationMessage): number {
  switch (message.role) {
    case 'system':
      return estimateTextTokens(message.content)
    case 'user':
      return estimateTextTokens(message.content) + (message.images?.length ?? 0) * APPROXIMATE_IMAGE_TOKENS
    case 'assistant':
      return estimateTextTokens(stringifyContent(message.content))
    case 'tool':
      return message.toolResults.reduce(
        (tokens, result) => tokens + estimateTextTokens(stringifyContent(result.content)),
        0
      )
  }
}

/**
 * 估算当前请求已占用的上下文。
 *
 * 优先使用最近一次响应返回的准确 usage，再只估算它之后新增的消息；首次调用
 * 或 usage 不可用时，则估算完整消息和工具定义。缓存命中率同样取自这一条
 * usage，避免两者来自不同时间点的请求。
 */
export function estimateContextTokens(
  messages: ConversationMessage[],
  tools: ToolDefinition[]
): ContextTokenEstimate {
  let lastUsageIndex = -1
  let usageTokens = 0
  let cacheHitPercent = 0

  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role !== 'assistant') continue

    const totalTokens = message.role === 'assistant' ? message.usage.totalTokens : undefined
    if (typeof totalTokens === 'number' && Number.isFinite(totalTokens) && totalTokens > 0) {
      lastUsageIndex = index
      usageTokens = totalTokens
      cacheHitPercent = calculateCacheHitPercent(message.usage)
      break
    }
  }

  let trailingTokens = 0
  for (let index = lastUsageIndex + 1; index < messages.length; index++) {
    trailingTokens += estimateMessageTokens(messages[index])
  }

  if (lastUsageIndex === -1 && tools.length > 0) {
    trailingTokens += estimateTextTokens(stringifyContent(tools))
  }

  return {
    tokens: usageTokens + trailingTokens,
    usageTokens,
    trailingTokens,
    cacheHitPercent
  }
}

/** 根据剩余上下文和模型输出上限，计算本次请求可使用的最大输出 token。 */
export function calculateMaxOutputTokens(
  contextWindow: number,
  modelMaxOutputTokens: number,
  usedTokens: number
): number {
  const outputLimit = Number.isFinite(modelMaxOutputTokens) && modelMaxOutputTokens > 0
    ? Math.floor(modelMaxOutputTokens)
    : MIN_MAX_OUTPUT_TOKENS

  if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
    return outputLimit
  }

  const normalizedUsedTokens = Number.isFinite(usedTokens)
    ? Math.max(0, Math.ceil(usedTokens))
    : 0
  const availableTokens = Math.floor(contextWindow) - normalizedUsedTokens - CONTEXT_SAFETY_TOKENS

  return Math.min(outputLimit, Math.max(MIN_MAX_OUTPUT_TOKENS, availableTokens))
}

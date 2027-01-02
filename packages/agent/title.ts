/** 根据首轮对话让模型生成会话短标题，失败时由调用方回退到 preview。 */
import type { ModelClient } from './client'
import { ModelError, type AssistantMessage, type ConversationMessage, type UserMessage } from './protocol'
import { retryModelRequest } from './retry'

const TITLE_MAX_LENGTH = 60
const SOURCE_MAX_LENGTH = 1500
const TITLE_MAX_OUTPUT_TOKENS = 1024
const TITLE_MAX_RETRIES = 2

const TITLE_PROMPT = [
  '为下面的对话生成一个会话标题，要求：',
  '- 不超过 6 个词，使用对话本身的语言',
  '- 只输出标题文本，不要引号、不要解释'
].join('\n')

/** 压缩空白并截断过长的对话片段。 */
function clip(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length > SOURCE_MAX_LENGTH
    ? `${normalized.slice(0, SOURCE_MAX_LENGTH)}…`
    : normalized
}

/** 取首条用户消息和首条带文本的助手消息作为标题生成的素材。 */
function buildTitleSource(messages: ConversationMessage[]): string {
  const parts: string[] = []
  const user = messages.find((message): message is UserMessage => message.role === 'user')
  if (user) parts.push(`User: ${clip(user.content)}`)
  const assistant = messages.find((message): message is AssistantMessage => (
    message.role === 'assistant' && message.content.some(block => block.type === 'text' && block.text.trim() !== '')
  ))
  if (assistant) {
    const text = assistant.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join(' ')
    parts.push(`Assistant: ${clip(text)}`)
  }
  return parts.join('\n')
}

/** 清理模型输出，只保留一行可直接展示的标题文本。 */
function sanitizeTitle(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const line = raw.split('\n').map(item => item.trim()).find(Boolean)
  if (!line) return undefined
  const cleaned = line
    .replace(/^(标题|title)\s*[:：]\s*/i, '')
    .replace(/^["'`“”‘’「」]+|["'`“”‘’「」]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return undefined
  return cleaned.length > TITLE_MAX_LENGTH
    ? `${cleaned.slice(0, TITLE_MAX_LENGTH - 1)}…`
    : cleaned
}

/** 用当前模型生成会话标题，素材为空时返回 undefined。 */
export async function generateSessionTitle(
  messages: ConversationMessage[],
  client: ModelClient,
  signal?: AbortSignal
): Promise<string | undefined> {
  const source = buildTitleSource(messages)
  if (!source) return undefined
  // 标题属于后台补全，失败重试少量次数且不打断界面的运行状态。
  const result = await retryModelRequest(
    async () => {
      const response = await client.sendPromptToLlm(`${TITLE_PROMPT}\n\n${source}`, {
        // 推理模型会先消耗思考 token，这里预留足够上限避免标题被截断。
        maxOutputTokens: Math.min(client.reserveTokens, TITLE_MAX_OUTPUT_TOKENS),
        signal
      })
      // 上游限流或截断时会返回不含文本的响应，按可重试错误处理。
      if (!response?.text?.trim()) {
        throw new ModelError('Model returned an empty title response.', {
          code: 'stream',
          retryable: true,
          provider: client.protocol
        })
      }
      return response
    },
    { maxRetries: TITLE_MAX_RETRIES, signal }
  )
  return sanitizeTitle(result.text)
}

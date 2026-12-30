// https://platform.claude.com/docs/zh-CN/api/typescript/beta/messages/create
import Anthropic from '@anthropic-ai/sdk'
import type { ContentBlockParam, MessageParam, Tool, ToolResultBlockParam } from '@anthropic-ai/sdk/resources'
import type {
  AssistantMessage,
  ContentBlock,
  ConversationMessage,
  ModelEvent,
  StopReason,
  Usage
} from '../protocol'
import { ModelError, normalizeModelError, ProtocolError } from '../protocol'
import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_REASONING_EFFORT,
  DEFAULT_RESERVE_TOKENS,
  type ClientProfile,
  type ModelClient,
  type ModelRequestOptions,
  type ReasoningEffort
} from './types'

const PROTOCOL = 'anthropic-messages' as const

class AnthropicClient implements ModelClient {
  public readonly id: string
  public readonly protocol = PROTOCOL
  public readonly model: string
  public readonly contextWindow: number
  public readonly reserveTokens: number
  public readonly maxOutputTokens: number

  private currentReasoningEffort: ReasoningEffort
  private client: Anthropic

  public get reasoningEffort() {
    return this.currentReasoningEffort
  }

  constructor(profile: ClientProfile) {
    this.id = profile.id
    this.model = profile.model
    this.contextWindow = profile.contextWindow ?? DEFAULT_CONTEXT_WINDOW
    this.maxOutputTokens = profile.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS
    this.reserveTokens = profile.reserveTokens ?? DEFAULT_RESERVE_TOKENS
    /** 未配置思考级别时统一使用中等级别。 */
    this.currentReasoningEffort = profile.reasoningEffort ?? DEFAULT_REASONING_EFFORT
    this.client = new Anthropic({
      apiKey: profile.apiKey,
      baseURL: profile.baseURL,
      // 重试统一由 Agent 的重试包装负责，避免 SDK 内部重试重复计数。
      maxRetries: 0
    })
  }

  public setReasoningEffort(effort: ReasoningEffort) {
    this.currentReasoningEffort = effort
  }

  /** 将统一助手消息转换成 Anthropic 内容块。 */
  private formatCanonicalAssistant(message: AssistantMessage): ContentBlockParam[] {
    const content: ContentBlockParam[] = []
    for (const block of message.content) {
      if (block.type === 'text' || block.type === 'refusal') {
        content.push({ type: 'text', text: block.text })
        continue
      }

      // 思考块携带的签名只对原 Provider 有效，跨 Provider 时忽略该块。
      if (block.type === 'thinking') continue

      if (block.type === 'tool_call') {
        content.push({
          type: 'tool_use',
          id: block.id,
          name: block.name,
          input: block.arguments
        } as ContentBlockParam)
        continue
      }

      if (block.type === 'image') {
        content.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: block.mimeType,
            data: block.data
          }
        } as ContentBlockParam)
        continue
      }

      if (block.providerData?.protocol === PROTOCOL) {
        content.push(block.providerData.value as ContentBlockParam)
      }
    }
    return content
  }

  /** 将统一会话消息转换成 Anthropic 请求消息。 */
  private formatMessagesToAnthropic(messages: ConversationMessage[]): {
    system: string
    apiMessages: MessageParam[]
  } {
    let system = ''
    const apiMessages: MessageParam[] = []
    for (const message of messages) {
      if (message.role === 'system') {
        system += message.content
        continue
      }

      if (message.role === 'user') {
        const content = message.images?.length
          ? [
              { type: 'text', text: message.content },
              ...message.images.map(image => ({
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: image.mimeType,
                  data: image.data
                }
              }))
            ] as ContentBlockParam[]
          : message.content
        apiMessages.push({
          role: 'user',
          content
        })
        continue
      }

      if (message.role === 'assistant') {
        const providerData = message.providerData
        const content = providerData?.protocol === PROTOCOL && Array.isArray(providerData.value)
          ? providerData.value as ContentBlockParam[]
          : this.formatCanonicalAssistant(message)
        apiMessages.push({ role: 'assistant', content })
        continue
      }

      const content: ToolResultBlockParam[] = message.toolResults.map(result => ({
        type: 'tool_result',
        tool_use_id: result.id,
        content: result.images?.length
          ? [
              { type: 'text', text: result.content },
              ...result.images.map(image => ({
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: image.mimeType,
                  data: image.data
                }
              }))
            ] as ToolResultBlockParam['content']
          : result.content,
        is_error: result.isError
      }))
      apiMessages.push({
        role: 'user',
        content
      })
    }
    return { system, apiMessages }
  }

  private getContentBlocks(content: Anthropic.Messages.ContentBlock[]): ContentBlock[] {
    return content.map(block => {
      if (block.type === 'text') {
        return { type: 'text', text: block.text }
      }
      if (block.type === 'thinking') {
        return {
          type: 'thinking',
          text: block.thinking,
          providerData: { protocol: PROTOCOL, value: block }
        }
      }
      if (block.type === 'redacted_thinking') {
        return {
          type: 'thinking',
          text: '',
          providerData: { protocol: PROTOCOL, value: block }
        }
      }
      if (block.type === 'tool_use') {
        return {
          type: 'tool_call',
          id: block.id,
          name: block.name,
          arguments: block.input
        }
      }
      return {
        type: 'provider',
        providerData: { protocol: PROTOCOL, value: block }
      }
    })
  }

  private getStopReason(value: string | null | undefined): {
    reason: StopReason
    raw?: string
  } {
    const raw = value ?? 'end_turn'
    switch (raw) {
      case 'end_turn':
        return { reason: 'end_turn', raw }
      case 'tool_use':
        return { reason: 'tool_use', raw }
      case 'max_tokens':
        return { reason: 'max_tokens', raw }
      case 'stop_sequence':
        return { reason: 'stop_sequence', raw }
      case 'refusal':
        return { reason: 'content_filter', raw }
      default:
        return { reason: 'incomplete', raw }
    }
  }

  private getUsage(message: Anthropic.Message): Usage {
    const usage = message.usage
    const cacheReadTokens = usage.cache_read_input_tokens
    const cacheWriteTokens = usage.cache_creation_input_tokens
    const inputTokens = usage.input_tokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
    return {
      totalTokens: inputTokens + usage.output_tokens,
      inputTokens,
      outputTokens: usage.output_tokens,
      cacheReadTokens: cacheReadTokens ?? undefined,
      cacheWriteTokens: cacheWriteTokens ?? undefined
    }
  }

  private formatMessageStop(message: Anthropic.Message): ModelEvent {
    const stopReason = this.getStopReason(message.stop_reason)
    const assistantMessage: AssistantMessage = {
      role: 'assistant',
      content: this.getContentBlocks(message.content),
      stopReason: stopReason.reason,
      rawStopReason: stopReason.raw,
      usage: this.getUsage(message),
      providerData: {
        protocol: PROTOCOL,
        value: message.content
      }
    }
    return { type: 'end', message: assistantMessage }
  }

  public async *sendMessages(
    messages: ConversationMessage[],
    tools: Array<Tool> = [],
    options: ModelRequestOptions
  ): AsyncGenerator<ModelEvent> {
    try {
      // https://platform.claude.com/docs/zh-CN/build-with-claude/streaming
      const { system, apiMessages } = this.formatMessagesToAnthropic(messages)
      const stream = this.client.messages.stream({
        model: this.model,
        messages: apiMessages,
        max_tokens: options.maxOutputTokens,
        tools,
        system,
        cache_control: { type: 'ephemeral' },
        output_config: { effort: this.currentReasoningEffort }
      },
        {
          signal: options.signal
        }
      )

      const textPartials = new Map<number, string>()
      const thinkingPartials = new Map<number, string>()
      let receivedMessageStop = false

      for await (const chunk of stream) {
        if (chunk.type === 'message_stop') {
          receivedMessageStop = true
          continue
        }

        if (chunk.type === 'message_start') {
          yield { type: 'start' }
          continue
        }

        if (chunk.type === 'content_block_start') {
          if (chunk.content_block.type === 'text') {
            textPartials.set(chunk.index, chunk.content_block.text)
          } else if (chunk.content_block.type === 'thinking') {
            thinkingPartials.set(chunk.index, chunk.content_block.thinking)
          }
          continue
        }

        if (chunk.type !== 'content_block_delta') continue

        if (chunk.delta.type === 'thinking_delta') {
          const partial = (thinkingPartials.get(chunk.index) ?? '') + chunk.delta.thinking
          thinkingPartials.set(chunk.index, partial)
          yield {
            type: 'thinking_delta',
            blockId: chunk.index,
            delta: chunk.delta.thinking,
            partial
          }
        } else if (chunk.delta.type === 'text_delta') {
          const partial = (textPartials.get(chunk.index) ?? '') + chunk.delta.text
          textPartials.set(chunk.index, partial)
          yield {
            type: 'text_delta',
            blockId: chunk.index,
            delta: chunk.delta.text,
            partial
          }
        }
      }

      if (!receivedMessageStop && !options.signal?.aborted) {
        throw new ModelError(
          'Anthropic stream ended without a message_stop event.',
          { code: 'stream', retryable: true, provider: PROTOCOL }
        )
      }

      /** 由 SDK 合并完整内容、工具参数、停止原因和 usage，避免重复实现流聚合。 */
      const message = await stream.finalMessage()
      yield this.formatMessageStop(message)
    } catch (error) {
      if (error instanceof ProtocolError || error instanceof ModelError) throw error
      throw normalizeModelError(error, PROTOCOL)
    }
  }

  public async sendPromptToLlm(prompt: string, options: ModelRequestOptions) {
    try {
      const message = await this.client.messages.create({
        model: this.model,
        messages: [{
          role: 'user',
          content: prompt
        }],
        output_config: { effort: this.currentReasoningEffort },
        max_tokens: options.maxOutputTokens
      },
        {
          signal: options.signal
        }
      )

      const text = message.content
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('\n')
        .trim()

      return { text }
    } catch (error) {
      throw normalizeModelError(error, PROTOCOL)
    }
  }
}

export {
  AnthropicClient
}

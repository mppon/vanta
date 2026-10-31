// https://platform.claude.com/docs/zh-CN/api/typescript/beta/messages/create
import Anthropic from '@anthropic-ai/sdk';
import type { ContentBlockParam, MessageParam, Tool, ToolResultBlockParam } from '@anthropic-ai/sdk/resources';
import type { AgentMessage } from '../types';
import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_REASONING_EFFORT,
  DEFAULT_RESERVE_TOKENS,
  type ClientProfile,
  type MessageYieldBlocks,
  type ModelClient,
  type ModelRequestOptions,
  type ReasoningEffort,
  type YieldBlocks
} from './types'

class AnthropicClient implements ModelClient {
  public readonly id: string
  public readonly model: string
  public readonly contextWindow: number
  public readonly reserveTokens: number
  public readonly maxOutputTokens: number

  private currentReasoningEffort: ReasoningEffort
  private client: Anthropic;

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
    })
  }

  public setReasoningEffort(effort: ReasoningEffort) {
    this.currentReasoningEffort = effort
  }

  private formatMessagesToAnthropic(messages: AgentMessage[]): {
    system: string, api_messages: MessageParam[]
  } {
    let system = ''
    const api_messages: MessageParam[] = []
    for (const msg of messages) {
      if (msg.role === 'system') {
        system += msg.content
        continue
      }
      if (msg.role === 'user') {
        api_messages.push({
          role: 'user',
          content: msg.content
        })
        continue
      }
      if (msg.role === 'assistant') {
        api_messages.push({
          role: 'assistant',
          content: msg.content_blocks as ContentBlockParam[]
        })
        continue
      }
      if (msg.role === 'tool') {
        const content: ToolResultBlockParam[] = []
        for (const res of msg.tool_results) {
          content.push({
            type: 'tool_result',
            tool_use_id: res.tool_use_id,
            content: res.content,
            is_error: res.is_error
          })
        }

        api_messages.push({
          role: 'user',
          content
        })
      }
    }
    return { system, api_messages }
  }

  public async *sendMessages(
    messages: AgentMessage[],
    tools: Array<Tool> = [],
    options: ModelRequestOptions
  ): AsyncGenerator<YieldBlocks> {
    // https://platform.claude.com/docs/zh-CN/build-with-claude/streaming
    const { system, api_messages } = this.formatMessagesToAnthropic(messages)
    const stream = this.client.messages.stream({
      model: this.model,
      messages: api_messages,
      max_tokens: options.maxOutputTokens,
      tools: tools,
      system,
      cache_control: { type: 'ephemeral' },
      output_config: { effort: this.currentReasoningEffort }
    },
      {
        signal: options.signal
      }
    );

    const textPartials = new Map<number, string>()
    const thinkingPartials = new Map<number, string>()

    for await (const chunk of stream) {
      if (chunk.type === 'message_start') {
        yield {
          type: 'start'
        }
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
          content: chunk.delta.thinking,
          partial
        }
      } else if (chunk.delta.type === 'text_delta') {
        const partial = (textPartials.get(chunk.index) ?? '') + chunk.delta.text
        textPartials.set(chunk.index, partial)
        yield {
          type: 'text_delta',
          blockId: chunk.index,
          content: chunk.delta.text,
          partial
        }
      }
    }

    /** 由 SDK 合并完整内容、工具参数、停止原因和 usage，避免重复实现流聚合。 */
    const message = await stream.finalMessage()
    const usage = message.usage
    const readCacheTokens = usage.cache_read_input_tokens ?? 0
    const writeCacheTokens = usage.cache_creation_input_tokens ?? 0
    const inputTokens = usage.input_tokens + readCacheTokens + writeCacheTokens
    const toolCalls = message.content
      .filter((block): block is Anthropic.Messages.ToolUseBlock => block.type === 'tool_use')
      .map(block => ({
        id: block.id,
        name: block.name,
        arguments: block.input
      }))

    const out: MessageYieldBlocks['out'] = {
      stop_reason: message.stop_reason ?? 'end_turn',
      canExecuteToolCalls: message.stop_reason === 'tool_use',
      toolCalls,
      usage: {
        total_tokens: inputTokens + usage.output_tokens,
        input_tokens: inputTokens,
        output_tokens: usage.output_tokens,
        read_cache_tokens: readCacheTokens,
        write_cache_tokens: writeCacheTokens
      }
    }

    yield {
      type: 'end',
      content_blocks: message.content,
      out
    }
  }

  public formatMessagesToText(messages: AgentMessage[]) {
    const { api_messages } = this.formatMessagesToAnthropic(messages)
    let text = ``
    for (const msg of api_messages) {
      if (msg.role === 'user') {
        const content = Array.isArray(msg.content) ? JSON.stringify(msg.content) : msg.content
        text += `\n\n User: ${content}`
      }
      if (msg.role === 'assistant') {
        const content = Array.isArray(msg.content) ? JSON.stringify(msg.content) : msg.content
        text += `\n\n Assistant: ${content}`
      }
    }
    return text
  }

  public async sendPromptToLlm(prompt: string, options: ModelRequestOptions) {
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

    return {
      text
    }
  }
}

export {
  AnthropicClient
}

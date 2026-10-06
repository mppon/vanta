// https://platform.claude.com/docs/zh-CN/api/typescript/beta/messages/create
import Anthropic from '@anthropic-ai/sdk';
import type { ContentBlockParam, MessageParam, Tool, ToolResultBlockParam } from '@anthropic-ai/sdk/resources';
import type { AgentMessage } from '../types';
import { parseStreamingJson } from '../utils/json-parse'
import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_REASONING_EFFORT,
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

  private initializeBlocks(chunk: Anthropic.Messages.RawMessageStreamEvent, Blocks: ContentBlockParam[]) {
    if (chunk.type !== 'content_block_start') return
    const type = chunk.content_block.type
    if (type === 'tool_use') {
      Blocks[chunk.index] = {
        type: 'tool_use',
        input: '',
        id: chunk.content_block.id,
        name: chunk.content_block.name
      }
    }
    else if (type === 'text') {
      Blocks[chunk.index] = {
        type: 'text',
        text: chunk.content_block.text,
      }
    } else if (type === 'thinking') {
      Blocks[chunk.index] = {
        type: 'thinking',
        thinking: chunk.content_block.thinking,
        signature: chunk.content_block.signature
      }
    } else if (type === 'redacted_thinking') {
      Blocks[chunk.index] = {
        type: 'redacted_thinking',
        data: chunk.content_block.data
      }
    }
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
      output_config: { effort: this.currentReasoningEffort }
    },
      {
        signal: options.signal
      }
    );

    const blocks: ContentBlockParam[] = []
    const out: MessageYieldBlocks['out'] = {
      stop_reason: 'pending',
      toolCalls: [],
      usage: {
        total_tokens: 0,
        input_tokens: 0,
        output_tokens: 0,
        read_cache_tokens: 0,
        write_cache_tokens: 0
      }
    }
    for await (const chunk of stream) {
      if (chunk.type === 'message_start') {
        yield {
          type: 'message_start'
        }
      }

      if (chunk.type === 'content_block_start') {
        this.initializeBlocks(chunk, blocks)
      }

      if (chunk.type === 'content_block_delta') {
        const block = blocks[chunk.index]
        if (chunk.delta.type === 'thinking_delta') {
          if (block?.type !== 'thinking') continue
          block.thinking += chunk.delta.thinking
          yield {
            type: 'thinking',
            content: chunk.delta.thinking,
            partial: block.thinking
          }
        } else if (chunk.delta.type === 'text_delta') {
          if (block?.type !== 'text') continue
          block.text += chunk.delta.text
          yield {
            type: 'text',
            content: chunk.delta.text,
            partial: block.text
          }
        } else if (chunk.delta.type === 'input_json_delta') {
          if (block?.type !== 'tool_use') continue
          block.input += chunk.delta.partial_json
        } else if (chunk.delta.type === 'signature_delta') {
          if (block?.type !== 'thinking') continue
          block.signature = chunk.delta.signature
        }
      }

      if (chunk.type === 'content_block_stop') {
        // handle tool_use 
        const block = blocks[chunk.index]
        if (block?.type === 'tool_use') {
          block.input = parseStreamingJson(block.input as string)
          out.toolCalls.push({
            name: block.name,
            id: block.id,
            arguments: block.input
          })
        }
      }

      if (chunk.type === 'message_delta') {
        if (chunk.delta.stop_reason) {
          out.stop_reason = chunk.delta.stop_reason
        }
        if (chunk.usage) {
          if (chunk.usage.input_tokens) {
            out.usage.input_tokens = chunk.usage.input_tokens
          }
          if (chunk.usage.output_tokens) {
            out.usage.output_tokens = chunk.usage.output_tokens
          }
          if (chunk.usage.cache_read_input_tokens) {
            out.usage.read_cache_tokens = chunk.usage.cache_read_input_tokens
          }
          if (chunk.usage.cache_creation_input_tokens) {
            out.usage.write_cache_tokens = chunk.usage.cache_creation_input_tokens
          }
        }
        out.usage.total_tokens = (out.usage.input_tokens || 0) + (out.usage.output_tokens || 0) + (out.usage.read_cache_tokens || 0) + (out.usage.write_cache_tokens || 0)
      }

      if (chunk.type === 'message_stop') {
        yield {
          type: 'message_stop',
          content_blocks: blocks,
          out
        }
      }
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

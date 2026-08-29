// https://platform.claude.com/docs/en/api/typescript/beta/messages/create
import Anthropic from '@anthropic-ai/sdk';
import type { ContentBlockParam, MessageParam, Tool, ToolResultBlockParam } from '@anthropic-ai/sdk/resources';
import type { AgentMessage } from '../types';
import { parseStreamingJson } from '../utils/json-parse'
// import { appendFileSync } from "fs";
export interface MessageFlagBlocks {
  type: 'message_start'
}

export interface ContentYieldBlocks {
  type: 'text' | 'thinking'
  partial: string
  content: string
}

interface ToolCallYieldBlocks {
  type: 'tool_call'
  tools: Array<{
    id: string
    name: string
    arguments: unknown
  }>
}

interface MessageYieldBlocks {
  type: 'message_stop'
  content_blocks: ContentBlockParam[]
  out: {
    stop_reason: string
    toolCalls: ToolCallYieldBlocks['tools']
  }
}

export type YieldBlocks = ContentYieldBlocks | ToolCallYieldBlocks | MessageYieldBlocks | MessageFlagBlocks

interface AnthropicClientOptions {
  apiKey: string;
  baseURL: string;
  model: string;
}

class AnthropicClient {
  private apiKey: string;
  private baseURL: string;
  private model: string;
  private client: Anthropic;

  constructor(options: AnthropicClientOptions) {
    this.apiKey = options.apiKey;
    this.baseURL = options.baseURL;
    this.model = options.model;
    this.client = this.initializeClient();
  }

  private initializeClient() {
    return new Anthropic({
      apiKey: this.apiKey,
      baseURL: this.baseURL,
    });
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
          content: msg.content_blocks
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

  public async *sendMessage(messages: AgentMessage[], tools?: Array<Tool>): AsyncGenerator<YieldBlocks> {
    // https://platform.claude.com/docs/zh-CN/build-with-claude/streaming
    const { system, api_messages } = this.formatMessagesToAnthropic(messages)
    const stream = this.client.messages.stream({
      model: this.model,
      messages: api_messages,
      max_tokens: 4096,
      tools: tools,
      system
    });

    const blocks: ContentBlockParam[] = []
    const out: MessageYieldBlocks['out'] = {
      stop_reason: 'pending',
      toolCalls: []
    }
    for await (const chunk of stream) {
      // appendFileSync("./stream.log", JSON.stringify(chunk) + "\n");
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
}

export {
  AnthropicClient,
  type AnthropicClientOptions
}

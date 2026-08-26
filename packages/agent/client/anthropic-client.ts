// https://platform.claude.com/docs/en/api/typescript/beta/messages/create
import Anthropic from '@anthropic-ai/sdk';
import type { ContentBlockParam, MessageParam, Tool, ToolResultBlockParam } from '@anthropic-ai/sdk/resources';
import type { AgentMessage } from '../types';

export interface ContentYieldBlocks {
  type: 'text' | 'thinking'
  partial: string
  content: string
}

interface ToolCallYieldBlocks {
  type: 'tool_call'
  id: string
  name: string
  arguments: any
}

interface MessageYieldBlocks {
  type: 'message'
  content_blocks: ContentBlockParam[]
}

export type YieldBlocks = ContentYieldBlocks | ToolCallYieldBlocks | MessageYieldBlocks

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
    system: string
    api_messages: MessageParam[]
  } {
    let system = ''
    const api_messages: MessageParam[] = []
    for (const msg of messages) {
      if (msg.role === 'system') {
        system = msg.content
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
    return {
      system,
      api_messages
    }
  }

  private initializeBlocks(chunk: Anthropic.Messages.RawMessageStreamEvent, Blocks: any[]) {
    if (chunk.type !== 'content_block_start') return
    const type = chunk.content_block.type
    if (type === 'tool_use') {
      Blocks[chunk.index] = {
        type: 'tool_use',
        content: '',
        id: chunk.content_block.id,
        name: chunk.content_block.name
      }
    }
    else if (type === 'text') {
      Blocks[chunk.index] = {
        type: type,
        content: chunk.content_block.text,
      }
    } else if (type === 'thinking') {
      Blocks[chunk.index] = {
        type: type,
        content: chunk.content_block.thinking,
        signature: chunk.content_block.signature
      }
    } else if (type === 'redacted_thinking') {
      Blocks[chunk.index] = {
        type,
        data: chunk.content_block.data
      }
    }
  }

  private packageBlocks(Blocks: any[]) {
    const content_blocks: ContentBlockParam[] = []
    for (const block of Blocks) {
      if (block.type === 'text') {
        content_blocks.push({
          type: 'text',
          text: block.content
        })
      }
      if (block.type === 'thinking') {
        content_blocks.push({
          type: 'thinking',
          thinking: block.content,
          signature: block.signature
        })
      }
      if (block.type === 'redacted_thinking') {
        content_blocks.push({
          type: 'redacted_thinking',
          data: block.data
        })
      }
      if (block.type === 'tool_use') {
        content_blocks.push({
          type: 'tool_use',
          name: block.name,
          input: JSON.parse(block.content),
          id: block.id
        })
      }
    }
    return content_blocks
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

    const Blocks: any[] = []
    for await (const chunk of stream) {
      if (chunk.type === 'content_block_start') {
        this.initializeBlocks(chunk, Blocks)
      }

      if (chunk.type === 'content_block_delta') {
        if (chunk.delta.type === 'thinking_delta') {
          Blocks[chunk.index].content += chunk.delta.thinking
          yield {
            type: 'thinking',
            content: chunk.delta.thinking,
            partial: Blocks[chunk.index].content
          }
        } else if (chunk.delta.type === 'text_delta') {
          Blocks[chunk.index].content += chunk.delta.text
          yield {
            type: 'text',
            content: chunk.delta.text,
            partial: Blocks[chunk.index].content
          }
        }
        else if (chunk.delta.type === 'input_json_delta') {
          Blocks[chunk.index].content += chunk.delta.partial_json
        } else if (chunk.delta.type === 'signature_delta') {
          Blocks[chunk.index].signature = chunk.delta.signature
        }
      }

      if (chunk.type === 'content_block_stop') {
        // handle tool_use
        const index = chunk.index
        if (Blocks[index].type === 'tool_use') {
          yield {
            type: 'tool_call',
            name: Blocks[index].name,
            id: Blocks[index].id,
            arguments: JSON.parse(Blocks[index].content)
          }
        }
      }

      if (chunk.type === 'message_stop') {
        // handle messages
        yield {
          type: 'message',
          content_blocks: this.packageBlocks(Blocks)
        }
      }
    }
  }
}

export {
  AnthropicClient,
  type AnthropicClientOptions
}

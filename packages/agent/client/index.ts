import type { ToolDefinition } from '../../tool/base';
import type { AgentMessage } from '../types';
import { AnthropicClient, type YieldBlocks } from './anthropic-client'

interface ClientOptions {
  provider: 'anthropic' | 'openai'
  apiKey: string;
  baseURL: string;
  model: string;
}
class Client {
  private client: AnthropicClient | undefined
  constructor(options: ClientOptions) {
    const { provider, ...rest } = options
    if (provider === 'anthropic') {
      this.client = new AnthropicClient({
        ...rest
      })
    }
  }

  public sendMessages(messages: AgentMessage[], tools: ToolDefinition[]): AsyncGenerator<YieldBlocks> {
    return this.client!.sendMessage(messages, tools)
  }
}
export {
  Client,
  type ClientOptions
}
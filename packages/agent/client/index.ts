import type { ToolDefinition } from '../../tool/base';
import type { AgentMessage } from '../types';
import { AnthropicClient } from './anthropic-client'
import { OpenAIResponsesClient } from './openai-responses-client'
import type { YieldBlocks } from './types'

interface ClientOptions {
  provider: 'anthropic' | 'openai'
  apiKey: string;
  baseURL: string;
  model: string;
}
class Client {
  private client: AnthropicClient | OpenAIResponsesClient
  constructor(options: ClientOptions) {
    const { provider, ...rest } = options
    if (provider === 'anthropic') {
      this.client = new AnthropicClient({
        ...rest
      })
    } else {
      this.client = new OpenAIResponsesClient({
        ...rest
      })
    }
  }

  public sendMessages(messages: AgentMessage[], tools: ToolDefinition[], signal?: AbortSignal): AsyncGenerator<YieldBlocks> {
    return this.client.sendMessage(messages, tools, signal)
  }
}
export {
  Client,
  type ClientOptions
}

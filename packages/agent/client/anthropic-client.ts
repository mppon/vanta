// https://platform.claude.com/docs/en/api/typescript/beta/messages/create
import Anthropic from '@anthropic-ai/sdk';
import { MessageParam } from '@anthropic-ai/sdk/resources';
interface AnthropicClientOptions {
  apiKey: string;
  baseURL: string;
  model: string;
  tools?: string[];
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
    this.client = this.InitializeClient();
  }

  private InitializeClient() {
    return new Anthropic({
      apiKey: this.apiKey,
      baseURL: this.baseURL,
    });
  }

  public sendMessage(messages: MessageParam[]) {
    // https://platform.claude.com/docs/en/build-with-claude/streaming#full-http-stream-response
    const stream = this.client.messages.stream({
      model: this.model,
      messages: messages,
      max_tokens: 4096,
    });
  }
}

export {
  AnthropicClient,
  AnthropicClientOptions
}
import OpenAI from 'openai'
import type {
  FunctionTool,
  Response,
  ResponseInput,
  ResponseInputItem,
  ResponseOutputItem
} from 'openai/resources/responses/responses'
import type { ToolDefinition } from '../../tool/base'
import type { AgentMessage, MessageToolResult } from '../types'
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

class OpenAIResponsesClient implements ModelClient {
  public readonly id: string
  public readonly model: string
  public readonly contextWindow: number
  public readonly maxOutputTokens: number
  public readonly reserveTokens: number
  private currentReasoningEffort: ReasoningEffort
  private client: OpenAI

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
    this.client = new OpenAI({
      apiKey: profile.apiKey,
      baseURL: profile.baseURL
    })
  }

  public setReasoningEffort(effort: ReasoningEffort) {
    this.currentReasoningEffort = effort
  }

  private formatToolResult(result: MessageToolResult): string {
    const content = typeof result.content === 'string'
      ? result.content
      : JSON.stringify(result.content) ?? String(result.content)

    if (!result.is_error) return content
    return JSON.stringify({ error: content })
  }

  private formatMessagesToOpenAI(messages: AgentMessage[]): {
    instructions?: string
    input: ResponseInput
  } {
    let instructions = ''
    const input: ResponseInput = []

    for (const message of messages) {
      if (message.role === 'system') {
        instructions += message.content
        continue
      }

      if (message.role === 'user') {
        input.push({
          role: 'user',
          type: 'message',
          content: message.content
        })
        continue
      }

      if (message.role === 'assistant') {
        input.push(...message.content_blocks as ResponseInputItem[])
        continue
      }

      for (const result of message.tool_results) {
        input.push({
          type: 'function_call_output',
          call_id: result.tool_use_id,
          output: this.formatToolResult(result)
        })
      }
    }

    return {
      instructions: instructions,
      input
    }
  }

  private formatToolsToOpenAI(tools: ToolDefinition[] = []): FunctionTool[] {
    return tools.map(tool => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.input_schema ?? null,
      strict: false
    }))
  }

  private getToolCalls(output: ResponseOutputItem[]): MessageYieldBlocks['out']['toolCalls'] {
    return output
      .filter(item => item.type === 'function_call')
      .map(item => ({
        id: item.call_id,
        name: item.name,
        arguments: item.arguments
      }))
  }

  private getStopReason(response: Response, hasToolCalls: boolean): string {
    if (response.status === 'incomplete') {
      if (response.incomplete_details?.reason === 'max_output_tokens') return 'max_tokens'
      return response.incomplete_details?.reason ?? 'incomplete'
    }
    if (response.status === 'completed') return hasToolCalls ? 'tool_use' : 'end_turn'
    return response.status ?? 'pending'
  }

  private formatMessageStop(response: Response): MessageYieldBlocks {
    const toolCalls = this.getToolCalls(response.output)
    const canExecuteToolCalls = response.status === 'completed'
      && response.output.every(item => item.type !== 'function_call'
        || item.status === undefined
        || item.status === 'completed')
    const usage = response.usage
    return {
      type: 'end',
      content_blocks: response.output,
      out: {
        stop_reason: this.getStopReason(response, toolCalls.length > 0),
        canExecuteToolCalls,
        toolCalls,
        usage: {
          total_tokens: usage?.total_tokens || 0,
          input_tokens: usage?.input_tokens || 0,
          output_tokens: usage?.output_tokens || 0,
          read_cache_tokens: usage?.input_tokens_details?.cached_tokens || 0,
          write_cache_tokens: usage?.input_tokens_details?.cache_write_tokens || 0
        }
      }
    }
  }

  public async *sendMessages(
    messages: AgentMessage[],
    tools: ToolDefinition[] = [],
    options: ModelRequestOptions
  ): AsyncGenerator<YieldBlocks> {
    // https://developers.openai.com/api/docs/guides/streaming-responses?api-mode=responses
    // https://developers.openai.com/api/reference/resources/responses/methods/create
    const { instructions, input } = this.formatMessagesToOpenAI(messages)
    const stream = await this.client.responses.create({
      model: this.model,
      input,
      instructions,
      max_output_tokens: options.maxOutputTokens,
      tools: this.formatToolsToOpenAI(tools),
      include: ['reasoning.encrypted_content'],
      store: false,
      stream: true,
      reasoning: { effort: this.currentReasoningEffort }
    },
      {
        signal: options.signal
      }
    )

    const textPartials = new Map<string, string>()
    const thinkingPartials = new Map<string, string>()
    let receivedTerminalResponse = false

    for await (const event of stream) {
      if (event.type === 'response.created') {
        yield { type: 'start' }
        continue
      }

      if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') {
        const key = `${event.item_id}:${event.content_index}`
        const partial = (textPartials.get(key) ?? '') + event.delta
        textPartials.set(key, partial)
        yield {
          type: 'text_delta',
          blockId: key,
          content: event.delta,
          partial
        }
        continue
      }

      if (event.type === 'response.reasoning_summary_text.delta') {
        const key = `${event.item_id}:summary:${event.summary_index}`
        const partial = (thinkingPartials.get(key) ?? '') + event.delta
        thinkingPartials.set(key, partial)
        yield {
          type: 'thinking_delta',
          blockId: key,
          content: event.delta,
          partial
        }
        continue
      }

      if (event.type === 'response.reasoning_text.delta') {
        const key = `${event.item_id}:content:${event.content_index}`
        const partial = (thinkingPartials.get(key) ?? '') + event.delta
        thinkingPartials.set(key, partial)
        yield {
          type: 'thinking_delta',
          blockId: key,
          content: event.delta,
          partial
        }
        continue
      }

      if (event.type === 'response.completed'
        || event.type === 'response.incomplete') {
        receivedTerminalResponse = true
        yield this.formatMessageStop(event.response)
        continue
      }

      if (event.type === 'response.failed') {
        throw new Error(event.response.error?.message ?? 'OpenAI response failed')
      }

      if (event.type === 'error') {
        throw new Error(event.message)
      }
    }

    if (!receivedTerminalResponse && !options.signal?.aborted) {
      throw new Error('OpenAI Responses stream ended without a terminal response event.')
    }
  }
  public formatMessagesToText(messages: AgentMessage[]) {
    const { input } = this.formatMessagesToOpenAI(messages)
    let text = ``
    for (const msg of input) {
      if (msg.type === 'message' && msg.role === 'user') {
        const content = Array.isArray(msg.content) ? JSON.stringify(msg.content) : msg.content
        text += `\n\n User: ${content}`
      }
      if (msg.type === 'message' && msg.role === 'assistant') {
        const content = Array.isArray(msg.content) ? JSON.stringify(msg.content) : msg.content
        text += `\n\n Assistant: ${content}`
      }
      if (msg.type === 'function_call') {
        text += `\n\n Tool Call: ${JSON.stringify(msg)}`
      }
      if (msg.type === 'function_call_output') {
        text += `\n\n Tool Call Output: ${JSON.stringify(msg)}`
      }
    }
    return text
  }
  public async sendPromptToLlm(prompt: string, options: ModelRequestOptions) {
    const response = await this.client.responses.create({
      model: this.model,
      input: [{
        role: 'user',
        content: prompt
      }],
      reasoning: { effort: this.currentReasoningEffort },
      max_output_tokens: options.maxOutputTokens,
      store: false,
      stream: false
    },
      {
        signal: options.signal
      }
    )
    return {
      text: response.output_text
    }
  }
}

export {
  OpenAIResponsesClient
}

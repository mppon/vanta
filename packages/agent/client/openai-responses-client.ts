import OpenAI from 'openai'
import type {
  FunctionTool,
  Response,
  ResponseInput,
  ResponseInputItem,
  ResponseOutputItem
} from 'openai/resources/responses/responses'
import type { ToolDefinition } from '../../tool/base'
import type {
  AssistantMessage,
  ContentBlock,
  ConversationMessage,
  ModelEvent,
  ToolResult,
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

const PROTOCOL = 'openai-responses' as const

function parseToolArguments(argumentsText: string): unknown {
  try {
    return JSON.parse(argumentsText)
  } catch {
    return argumentsText
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? value as Record<string, unknown>
    : undefined
}

class OpenAIResponsesClient implements ModelClient {
  public readonly id: string
  public readonly protocol = PROTOCOL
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

  /** 将统一工具结果转换成 OpenAI function_call_output。 */
  private formatToolResult(result: ToolResult): string | ResponseInputItem.FunctionCallOutput['output'] {
    const text = result.isError ? JSON.stringify({ error: result.content }) : result.content
    if (!result.images?.length) return text
    return [
      { type: 'input_text', text },
      ...result.images.map(image => ({
        type: 'input_image' as const,
        image_url: `data:${image.mimeType};base64,${image.data}`
      }))
    ]
  }

  /**
   * 跨协议时由统一内容块重建 OpenAI assistant 输入。
   * 单个响应只输出一条 message：合并所有文本块并跳过空文本，
   * reasoning 置于最前，工具调用置于最后，确保 function_call 与后续的 function_call_output 相邻。
   */
  private formatCanonicalAssistant(message: AssistantMessage): ResponseInputItem[] {
    const reasoningItems: ResponseInputItem[] = []
    const otherItems: ResponseInputItem[] = []
    const texts: string[] = []

    for (const block of message.content) {
      if (block.type === 'text' || block.type === 'refusal') {
        if (block.text.length > 0) texts.push(block.text)
        continue
      }

      if (block.type === 'thinking') {
        if (
          block.providerData?.protocol === PROTOCOL
          && asRecord(block.providerData.value)?.type === 'reasoning'
        ) {
          reasoningItems.push(block.providerData.value as ResponseInputItem)
        }
        continue
      }

      if (block.type === 'tool_call') {
        otherItems.push({
          type: 'function_call',
          call_id: block.id,
          name: block.name,
          arguments: typeof block.arguments === 'string'
            ? block.arguments
            : JSON.stringify(block.arguments)
        } as ResponseInputItem)
        continue
      }

      if (block.type === 'image') {
        otherItems.push({
          type: 'message',
          role: 'user',
          content: [{
            type: 'input_image',
            image_url: `data:${block.mimeType};base64,${block.data}`
          }]
        } as ResponseInputItem)
        continue
      }

      if (block.providerData?.protocol === PROTOCOL) {
        otherItems.push(block.providerData.value as ResponseInputItem)
      }
    }

    const input: ResponseInputItem[] = [...reasoningItems]
    const text = texts.join('\n')
    if (text.length > 0) {
      input.push({
        type: 'message',
        role: 'assistant',
        content: text
      } as ResponseInputItem)
    }
    input.push(...otherItems)
    return input
  }

  /** 将统一会话消息转换成 OpenAI Responses 请求输入。 */
  private formatMessagesToOpenAI(messages: ConversationMessage[]): {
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
        const content = message.images?.length
          ? [
              { type: 'input_text' as const, text: message.content },
              ...message.images.map(image => ({
                type: 'input_image' as const,
                detail: 'auto' as const,
                image_url: `data:${image.mimeType};base64,${image.data}`
              }))
            ]
          : message.content
        input.push({
          role: 'user',
          type: 'message',
          content
        })
        continue
      }

      if (message.role === 'assistant') {
        const providerData = message.providerData
        if (providerData?.protocol === PROTOCOL && Array.isArray(providerData.value)) {
          input.push(...providerData.value as ResponseInputItem[])
        } else {
          input.push(...this.formatCanonicalAssistant(message))
        }
        continue
      }

      for (const result of message.toolResults) {
        input.push({
          type: 'function_call_output',
          call_id: result.id,
          output: this.formatToolResult(result)
        })
      }
    }

    return {
      instructions,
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

  private getToolCalls(output: ResponseOutputItem[]): AssistantMessage['toolCalls'] {
    return output
      .filter(item => item.type === 'function_call')
      .map(item => ({
        id: item.call_id,
        name: item.name,
        arguments: parseToolArguments(item.arguments)
      }))
  }

  private getContentBlocks(output: ResponseOutputItem[]): ContentBlock[] {
    const blocks: ContentBlock[] = []
    for (const item of output) {
      if (item.type === 'message') {
        for (const content of item.content) {
          if (content.type === 'output_text') {
            blocks.push({ type: 'text', text: content.text })
          } else if (content.type === 'refusal') {
            blocks.push({ type: 'refusal', text: content.refusal })
          } else {
            blocks.push({
              type: 'provider',
              providerData: { protocol: PROTOCOL, value: item }
            })
          }
        }
        continue
      }

      if (item.type === 'function_call') {
        blocks.push({
          type: 'tool_call',
          id: item.call_id,
          name: item.name,
          arguments: parseToolArguments(item.arguments)
        })
        continue
      }

      if (item.type === 'reasoning') {
        const record = asRecord(item)
        const summary = Array.isArray(record?.summary) ? record.summary : []
        const content = Array.isArray(record?.content) ? record.content : []
        const text = [...summary, ...content]
          .map(part => asRecord(part)?.text)
          .filter((part): part is string => typeof part === 'string')
          .join('\n')
        blocks.push({
          type: 'thinking',
          text,
          providerData: { protocol: PROTOCOL, value: item }
        })
        continue
      }

      blocks.push({
        type: 'provider',
        providerData: { protocol: PROTOCOL, value: item }
      })
    }
    return blocks
  }

  private getStopReason(response: Response, hasToolCalls: boolean): {
    reason: StopReason
    raw?: string
  } {
    if (response.status === 'incomplete') {
      const raw = response.incomplete_details?.reason
      if (raw === 'max_output_tokens') return { reason: 'max_tokens', raw }
      if (raw === 'content_filter') return { reason: 'content_filter', raw }
      return { reason: 'incomplete', raw: raw ?? 'incomplete' }
    }
    if (response.status === 'completed') {
      return { reason: hasToolCalls ? 'tool_use' : 'end_turn', raw: response.status }
    }
    return { reason: 'unknown', raw: response.status ?? 'pending' }
  }

  private getUsage(response: Response): Usage {
    const usage = response.usage
    if (!usage) return {}
    return {
      totalTokens: usage.total_tokens,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      cacheReadTokens: usage.input_tokens_details?.cached_tokens,
      cacheWriteTokens: usage.input_tokens_details?.cache_write_tokens
    }
  }

  private formatMessageStop(response: Response): ModelEvent {
    const toolCalls = this.getToolCalls(response.output)
    const stopReason = this.getStopReason(response, toolCalls.length > 0)
    const message: AssistantMessage = {
      role: 'assistant',
      content: this.getContentBlocks(response.output),
      toolCalls,
      stopReason: stopReason.reason,
      rawStopReason: stopReason.raw,
      canExecuteToolCalls: response.status === 'completed'
        && response.output.every(item => item.type !== 'function_call'
          || item.status === undefined
          || item.status === 'completed'),
      usage: this.getUsage(response),
      providerData: {
        protocol: PROTOCOL,
        value: response.output
      }
    }
    return { type: 'end', message }
  }

  public async *sendMessages(
    messages: ConversationMessage[],
    tools: ToolDefinition[] = [],
    options: ModelRequestOptions
  ): AsyncGenerator<ModelEvent> {
    try {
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
            delta: event.delta,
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
            delta: event.delta,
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
            delta: event.delta,
            partial
          }
          continue
        }

        if (event.type === 'response.completed' || event.type === 'response.incomplete') {
          receivedTerminalResponse = true
          yield this.formatMessageStop(event.response)
          continue
        }

        if (event.type === 'response.failed') {
          throw new ModelError(event.response.error?.message ?? 'OpenAI response failed', {
            code: 'server',
            retryable: true,
            provider: PROTOCOL
          })
        }

        if (event.type === 'error') {
          throw new ModelError(event.message, {
            code: 'unknown',
            retryable: true,
            provider: PROTOCOL
          })
        }
      }

      if (!receivedTerminalResponse && !options.signal?.aborted) {
        throw new ProtocolError(
          'OpenAI Responses stream ended without a terminal response event.',
          { provider: PROTOCOL }
        )
      }
    } catch (error) {
      if (error instanceof ProtocolError || error instanceof ModelError) throw error
      throw normalizeModelError(error, PROTOCOL)
    }
  }

  public async sendPromptToLlm(prompt: string, options: ModelRequestOptions) {
    try {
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
    } catch (error) {
      throw normalizeModelError(error, PROTOCOL)
    }
  }
}

export {
  OpenAIResponsesClient
}

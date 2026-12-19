import { ToolManage } from '../tool'
import { type ToolDefinition } from '../tool/base'
import type { ModelClient, ReasoningEffort } from './client'
import { calculateMaxOutputTokens, estimateContextTokens } from './context-budget'
import {
  type ConversationMessage,
  type StopReason,
  type ToolCall,
  type UserMessage,
  ProtocolError
} from './protocol'
import { compactionMessages } from './compaction'
import { AgentState } from './state'

type VantAgentOptions = {
  client: ModelClient
  toolManage: ToolManage
  systemPrompt: string
}

type ToolStartEvent = {
  name: string
  displayName: string
}

/** 工具调用事件直接复用统一协议中的 ToolCall。 */
type ToolCallEvent = ToolCall

interface AgentListener {
  onStart: () => void
  onTexting: (content: string, blockId: string | number) => void
  onThinking: (content: string, blockId: string | number) => void
  onToolCall: (event: ToolCallEvent) => void
  onToolStart: (event: ToolStartEvent) => void
}

class VantaAgent {
  private client: ModelClient
  private messages: ConversationMessage[]
  private toolManage: ToolManage
  private tools: ToolDefinition[]
  private listeners: AgentListener[]
  private contextSize: number
  private state: AgentState
  private controller?: AbortController
  constructor(options: VantAgentOptions) {
    this.client = options.client
    this.messages = []
    this.toolManage = options.toolManage
    this.tools = this.toolManage.getAllToolsDefinition()
    this.listeners = []
    this.state = new AgentState()
    this.contextSize = this.client.contextWindow
    this.messages.push({
      role: 'system',
      content: options.systemPrompt
    })
  }

  public createUserMessages(content: string): UserMessage {
    return {
      role: 'user',
      content
    }
  }

  public subscribe(listener: AgentListener) {
    this.listeners.push(listener)
    return () => {
      this.listeners = this.listeners.filter(ler => ler !== listener)
    }
  }

  public getContextUsage() {
    /** 缓存命中率与 token 占用取自同一条 usage，压缩后失效的 usage 会被同时跳过。 */
    const { tokens, cacheHitPercent } = estimateContextTokens(this.messages, this.tools)

    return {
      tokens,
      percent: Math.ceil((tokens / this.contextSize) * 100),
      cacheHitPercent
    }
  }

  public get isRunning() {
    return this.state.isRunning
  }

  public abort() {
    this.controller?.abort()
  }

  public getModelSettings() {
    return {
      id: this.client.id,
      model: this.client.model,
      reasoningEffort: this.client.reasoningEffort
    }
  }

  public setReasoningEffort(effort: ReasoningEffort) {
    this.client.setReasoningEffort(effort)
  }

  /** 每次请求模型前检查上下文，覆盖同一轮中的连续工具调用。 */
  private async compactContextIfNeeded(signal: AbortSignal) {
    const { tokens } = this.getContextUsage()
    if (tokens < this.client.contextWindow - this.client.reserveTokens) return

    this.listeners.forEach(listener => listener.onToolStart({
      name: 'context_compaction',
      displayName: 'Compacting'
    }))
    this.messages = await compactionMessages(this.messages, this.client, signal)
  }

  /** 手动压缩已完成的会话，沿用自动压缩的近期上下文保留策略。 */
  public async compact(): Promise<boolean> {
    this.state.start()
    const controller = new AbortController()
    this.controller = controller
    try {
      const compacted = await compactionMessages(this.messages, this.client, controller.signal)
      if (controller.signal.aborted) return false
      if (compacted === this.messages) return false
      this.messages = compacted
      return true
    } finally {
      this.controller = undefined
      this.state.finish()
    }
  }

  /** 仅允许在空闲时切换 client；历史消息由统一协议保留并交给新 Provider 转换。 */
  public switchClient(client: ModelClient) {
    if (this.state.isRunning) {
      throw new Error('Cannot switch client while the agent is running.')
    }

    this.client = client
    this.contextSize = client.contextWindow
  }

  public async run(message: ConversationMessage) {
    if (!this.client) return
    this.state.start()
    const controller = new AbortController()
    const signal = controller.signal
    this.controller = controller
    try {
      this.messages.push(message)

      while (true) {
        await this.compactContextIfNeeded(signal)

        const toolCalls: ToolCall[] = []
        let stopReason: StopReason | undefined
        let receivedEnd = false
        const { tokens: usedTokens } = estimateContextTokens(this.messages, this.tools)
        const maxOutputTokens = calculateMaxOutputTokens(
          this.client.contextWindow,
          this.client.maxOutputTokens,
          usedTokens
        )
        for await (const event of this.client.sendMessages(this.messages, this.tools, {
          maxOutputTokens,
          signal
        })) {
          if (event.type === 'start') {
            this.listeners.forEach(listener => listener.onStart())
          }
          if (event.type === 'thinking_delta') {
            this.listeners.forEach(listener => listener.onThinking(event.partial, event.blockId))
          }
          if (event.type === 'text_delta') {
            this.listeners.forEach(listener => listener.onTexting(event.partial, event.blockId))
          }
          if (event.type === 'end') {
            receivedEnd = true
            stopReason = event.message.stopReason
            this.messages.push(event.message)

            for (const toolCall of event.message.toolCalls) {
              toolCalls.push(toolCall)
              this.listeners.forEach(listener => listener.onToolCall(toolCall))
            }

            if (toolCalls.length > 0) {
              const results = event.message.canExecuteToolCalls && stopReason === 'tool_use'
                ? await this.toolManage.executeAll(toolCalls, { signal }, name => {
                  const toolEvent: ToolStartEvent = {
                    name,
                    displayName: this.toolManage.getToolDisplayName(name)
                  }
                  this.listeners.forEach(listener => listener.onToolStart(toolEvent))
                })
                : this.toolManage.rejectAll(toolCalls, stopReason)
              const content = results.map(result => ({
                id: result.tool_use_id,
                content: result.content,
                isError: result.is_error
              }))
              this.messages.push({
                role: 'tool',
                toolResults: content
              })
            }
          }
        }

        if (signal.aborted) break
        if (!receivedEnd) {
          throw new ProtocolError('Model stream ended without a terminal response.', {
            provider: this.client.protocol
          })
        }

        // 响应达到 token 上限时额外尝试一次压缩，为后续请求释放上下文。
        if (stopReason === 'max_tokens') {
          await this.compactContextIfNeeded(signal)
        }

        if (toolCalls.length === 0) {
          break
        }
      }
    } finally {
      this.controller = undefined
      this.state.finish()
    }
  }
}

export {
  VantaAgent,
  type ToolCallEvent,
  type ToolStartEvent
}

export {
  AgentError,
  CancellationError,
  ModelError,
  ProtocolError,
  normalizeModelError
} from './protocol'

export type {
  AssistantMessage,
  ClientProtocol,
  ContentBlock,
  ConversationMessage,
  ModelEvent,
  ProviderContentBlock,
  ProviderMessageData,
  StopReason,
  SystemMessage,
  ThinkingContentBlock,
  TextContentBlock,
  ToolCall,
  ToolCallContentBlock,
  ToolMessage,
  ToolResult,
  Usage,
  UserMessage
} from './protocol'

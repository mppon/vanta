import { ToolManage, type ToolCall } from '../tool'
import { type ToolDefinition } from '../tool/base'
import type { ModelClient, ReasoningEffort } from './client'
import { calculateMaxOutputTokens, estimateContextTokens } from './context-budget'
import { type AgentMessage, type UserMessages } from './types'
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

/** 工具调用的载荷直接复用 tool 包的 ToolCall，避免两处结构定义漂移。 */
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
  private messages: AgentMessage[]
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

  public createUserMessages(content: string): UserMessages {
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

  /**仅允许在空闲时切换 client；旧上下文不可跨协议复用，因此只保留 system 消息。*/
  public switchClient(client: ModelClient) {
    if (this.state.isRunning) {
      throw new Error('Cannot switch client while the agent is running.')
    }

    this.client = client
    this.contextSize = client.contextWindow
    this.messages = this.messages.filter(message => message.role === 'system')
  }

  public async run(message: AgentMessage) {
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
        let stopReason: string | undefined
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
            stopReason = event.out.stop_reason
            this.messages.push({
              role: 'assistant',
              content_blocks: event.content_blocks,
              out: event.out
            })

            for (const toolCall of event.out.toolCalls) {
              toolCalls.push(toolCall)
              this.listeners.forEach(listener => listener.onToolCall(toolCall))
            }

            if (toolCalls.length > 0) {
              const content = event.out.canExecuteToolCalls && stopReason === 'tool_use'
                ? await this.toolManage.executeAll(toolCalls, { signal }, name => {
                  const toolEvent: ToolStartEvent = {
                    name,
                    displayName: this.toolManage.getToolDisplayName(name)
                  }
                  this.listeners.forEach(listener => listener.onToolStart(toolEvent))
                })
                : this.toolManage.rejectAll(toolCalls, stopReason)
              this.messages.push({
                role: 'tool',
                tool_results: content
              })
            }
          }
        }

        if (signal.aborted) break
        if (!receivedEnd) {
          throw new Error('Model stream ended without a terminal response.')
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

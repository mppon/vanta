import { ToolManage } from '../tool'
import { type ToolDefinition } from '../tool/base'
import type { ModelClient, ReasoningEffort } from './client'
import { calculateMaxOutputTokens, estimateContextTokens } from './context-budget'
import { type AgentMessage, type MessageToolResult, type UserMessages } from './types'
import { compactionMessages } from './compaction'

type VantAgentOptions = {
  client: ModelClient
  toolManage: ToolManage
  systemPrompt: string
}

type ToolStartEvent = {
  name: string
  displayName: string
}

interface AgentListener {
  onStart: () => void
  onTexting: (content: string) => void
  onThinking: (content: string) => void
  onToolStart: (event: ToolStartEvent) => void
  onStop: (stopReason: string) => void
}

class VantaAgent {
  private client: ModelClient
  private messages: AgentMessage[]
  private toolManage: ToolManage
  private tools: ToolDefinition[]
  private listeners: AgentListener[]
  private contextSize: number
  private controller?: AbortController
  constructor(options: VantAgentOptions) {
    this.client = options.client
    this.messages = []
    this.toolManage = options.toolManage
    this.tools = this.toolManage.getAllToolsDefinition()
    this.listeners = []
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

  public abort() {
    this.controller?.abort()
  }

  public getModelSettings() {
    return {
      model: this.client.model,
      reasoningEffort: this.client.reasoningEffort
    }
  }

  public setReasoningEffort(effort: ReasoningEffort) {
    this.client.setReasoningEffort(effort)
  }

  /** 每次请求模型前检查上下文，覆盖同一轮中的连续工具调用。 */
  private async compactContextIfNeeded(signal: AbortSignal) {
    const { percent } = this.getContextUsage()
    if (percent <= 70) return

    this.listeners.forEach(listener => listener.onToolStart({
      name: 'context_compaction',
      displayName: 'Context exceeded 70%, compacting'
    }))
    this.messages = await compactionMessages(this.messages, this.client, signal)
  }

  /**仅允许在空闲时切换 client；旧上下文不可跨协议复用，因此只保留 system 消息。*/
  public switchClient(client: ModelClient) {
    if (this.controller) {
      throw new Error('Cannot switch client while the agent is running.')
    }

    this.client = client
    this.contextSize = client.contextWindow
    this.messages = this.messages.filter(message => message.role === 'system')
  }

  public async run(message: AgentMessage) {
    if (!this.client) return
    const controller = new AbortController()
    const signal = controller.signal
    this.controller = controller
    try {
      this.messages.push(message)

      while (true) {
        await this.compactContextIfNeeded(signal)

        const toolCalls = []
        let stopReason: string | undefined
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
          if (event.type === 'message_start') {
            this.listeners.forEach(listener => listener.onStart())
          }
          if (event.type === 'thinking') {
            this.listeners.forEach(listener => listener.onThinking(event.partial))
          }
          if (event.type === 'text') {
            this.listeners.forEach(listener => listener.onTexting(event.partial))
          }
          if (event.type === 'message_stop') {
            stopReason = event.out.stop_reason
            this.messages.push({
              role: 'assistant',
              content_blocks: event.content_blocks,
              out: event.out
            })

            if (event.out.toolCalls.length > 0) {
              toolCalls.push(...event.out.toolCalls)
            }

            if (toolCalls.length > 0) {
              const content: Array<MessageToolResult> = []
              for (const tool of toolCalls) {
                const toolStartEvent: ToolStartEvent = {
                  name: tool.name,
                  displayName: this.toolManage.getToolDisplayName(tool.name)
                }
                this.listeners.forEach(listener => listener.onToolStart(toolStartEvent))
                const caller = await this.toolManage.execute(
                  tool.name,
                  tool.arguments,
                  { signal }
                )
                content.push({
                  content: caller.content,
                  tool_use_id: tool.id,
                  is_error: !caller.success
                })
              }
              this.messages.push({
                role: 'tool',
                tool_results: content
              })
            }
          }
        }

        // 响应达到 token 上限时额外尝试一次压缩，为后续请求释放上下文。
        if (stopReason === 'max_tokens') {
          await this.compactContextIfNeeded(signal)
        }

        if (toolCalls.length === 0) {
          if (stopReason) {
            this.listeners.forEach(listener => listener.onStop(stopReason))
          }
          break
        }
      }
    } finally {
      if (this.controller === controller) {
        this.controller = undefined
      }
    }
  }
}

export {
  VantaAgent,
  type ToolStartEvent
}

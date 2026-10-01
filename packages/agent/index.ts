import { ToolManage } from '../tool'
import { type ToolDefinition, type ToolExecutionContext } from '../tool/base'
import type { ModelClient, ReasoningEffort } from './client'
import { type AgentMessage, type MessageToolResult, type UserMessages } from './types'

type VantAgentOptions = {
  client: ModelClient
  toolManage: ToolManage
  systemPrompt?: string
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
    if (options?.systemPrompt) {
      this.messages.push({
        role: 'system',
        content: options?.systemPrompt
      })
    }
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

  /**从后往前找最后一个assistant消息 */
  public getLastAssistantMessage() {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const msg = this.messages[i]
      if (msg.role === 'assistant') {
        return { usage: msg.out.usage, index: i }
      }
    }
    return { usage: undefined, index: -1 }
  }

  /**根据消息类型计算tokens，粗略估算每4个字符约等于1个token */
  public caculateTokens(msg: AgentMessage) {
    let chars = 0
    switch (msg.role) {
      case 'user':
        chars = msg.content.length
        break
      case 'tool':
        chars = msg.tool_results.map(res => res.content).join('').length
        break
      default:
        return 0
    }
    return Math.ceil(chars / 4)
  }

  public getContextUsage() {
    const { usage, index } = this.getLastAssistantMessage()
    /**assistant后续的消息tokens */
    let afterTokens = 0
    for (let i = index + 1; i < this.messages.length; i++) {
      const msg = this.messages[i]
      afterTokens += this.caculateTokens(msg)
    }

    const tokens = (usage?.total_tokens || 0) + afterTokens
    return {
      tokens: tokens,
      percent: Math.ceil((tokens / this.contextSize) * 100)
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

  /**仅允许在空闲时切换 client；旧上下文不可跨协议复用，因此只保留 system 消息。*/
  public switchClient(client: ModelClient) {
    if (this.controller) {
      throw new Error('Cannot switch client while the agent is running.')
    }

    this.client = client
    this.contextSize = client.contextWindow
    this.messages = this.messages.filter(message => message.role === 'system')
  }

  public async run(message: AgentMessage, context: ToolExecutionContext = {}) {
    if (!this.client) return
    const controller = new AbortController()
    this.controller = controller
    this.messages.push(message)
    try {
      while (true) {
        const toolCalls = []
        let stopReason: string | undefined
        for await (const event of this.client.sendMessages(this.messages, this.tools, controller.signal)) {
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
                const caller = await this.toolManage.execute(tool.name, tool.arguments, context)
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

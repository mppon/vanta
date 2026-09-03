import { ToolManage } from '../tool'
import { type ToolDefinition, type ToolExecutionContext } from '../tool/base'
import { Client, type ClientOptions } from './client'
import { type AgentMessage, type MessageToolResult, type UserMessages } from './types'

type VantAgentOptions = ClientOptions & {
  toolManage: ToolManage
  systemPrompt?: string
}

interface AgentListener {
  onStart: () => void
  onTexting: (content: string) => void
  onThinking: (content: string) => void
  onStop: (stopReason: string) => void
}

class VantaAgent {
  private client: Client
  private messages: AgentMessage[]
  private toolManage: ToolManage
  private tools: ToolDefinition[]
  private listeners: AgentListener[]
  constructor(options: VantAgentOptions) {
    this.client = new Client(options)
    this.messages = []
    this.toolManage = options.toolManage
    this.tools = this.toolManage.getAllToolsDefinition()
    if (options?.systemPrompt) {
      this.messages.push({
        role: 'system',
        content: options?.systemPrompt
      })
    }
    this.listeners = []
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

  public async run(message: AgentMessage, context: ToolExecutionContext = {}) {
    if (!this.client) return
    this.messages.push(message)
    while (true) {
      const toolCalls = []
      for await (const event of this.client.sendMessages(this.messages, this.tools)) {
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
          this.listeners.forEach(listener => listener.onStop(event.out.stop_reason))
          this.messages.push({
            role: 'assistant',
            content_blocks: event.content_blocks
          })

          if (event.out.toolCalls.length > 0) {
            toolCalls.push(...event.out.toolCalls)
          }

          if (toolCalls.length > 0) {
            const content: Array<MessageToolResult> = []
            for (const tool of toolCalls) {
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
        break
      }
    }
  }
}

export {
  VantaAgent
}

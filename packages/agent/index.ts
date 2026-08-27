import { ToolManage } from '../tool'
import { type ToolDefinition, type ToolExecutionContext } from '../tool/base'
import { Client, type ClientOptions } from './client'
import type { ContentYieldBlocks, MessageFlagBlocks } from './client/anthropic-client'
import { type AgentMessage, type MessageToolResult, type UserMessages } from './types'

type VantAgentOptions = ClientOptions & {
  toolManage: ToolManage
  systemPrompt?: string
}

class VantaAgent {
  private client: Client
  private messages: AgentMessage[]
  private toolManage: ToolManage
  private tools: ToolDefinition[]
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
  }

  public createUserMessages(content: string): UserMessages {
    return {
      role: 'user',
      content
    }
  }

  public async *run(
    message: AgentMessage,
    context: ToolExecutionContext = {}
  ): AsyncGenerator<ContentYieldBlocks | MessageFlagBlocks> {
    if (!this.client) return
    this.messages.push(message)
    while (true) {
      const toolCalls = []
      for await (const event of this.client.sendMessages(this.messages, this.tools)) {
        if (event.type === 'message_start') {
          yield event
        }
        if (event.type === 'text' || event.type === 'thinking') {
          yield event
        }
        if (event.type === 'tool_call' && event.tools.length > 0) {
          toolCalls.push(...event.tools)
        }
        if (event.type === 'message_stop') {
          this.messages.push({
            role: 'assistant',
            content_blocks: event.content_blocks
          })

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

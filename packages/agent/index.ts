import { ToolManage } from '../tool'
import { type ToolDefinition, type ToolExecutionContext, type ToolResult } from '../tool/base'
import { Client, type ClientOptions } from './client'
import type { ContentYieldBlocks } from './client/anthropic-client'
import { type AgentMessage, type MessageToolResult, type UserMessages } from './types'

type VantAgentOptions = ClientOptions & {
  toolManage: ToolManage
}

class VantaAgent {
  private client: Client
  private Messages: AgentMessage[]
  private toolManage: ToolManage
  private tools: ToolDefinition[]
  constructor(options: VantAgentOptions) {
    this.client = new Client(options)
    this.Messages = []
    this.toolManage = options.toolManage
    this.tools = this.toolManage.getAllToolsDefinition()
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
  ): AsyncGenerator<ContentYieldBlocks> {
    if (!this.client) return
    this.Messages.push(message)
    while (true) {
      let haveToolCall = false
      const tool_calls = new Map<string, Promise<ToolResult>>()
      for await (const event of this.client.sendMessages(this.Messages, this.tools)) {
        if (event.type === 'text' || event.type === 'thinking') {
          yield event
        }
        if (event.type === 'tool_call') {
          haveToolCall = true
          const caller = this.toolManage.execute(event.name, event.arguments, context)
          tool_calls.set(event.id, caller)
        }
        if (event.type === 'message') {
          const { type, ...rest } = event
          this.Messages.push({
            role: 'assistant',
            ...rest
          })

          if (tool_calls.size > 0) {
            const results = await Promise.allSettled(Array.from(tool_calls.values()))
            const keys = Array.from(tool_calls.keys())
            const content: Array<MessageToolResult> = []
            results.map((res, index) => {
              if (res.status === 'fulfilled') {
                content.push({
                  content: res.value.content,
                  tool_use_id: keys[index],
                  is_error: !res.value.success
                })
              } else {
                content.push({
                  content: 'TOOL_EXECUTION_FAILED: The tool failed unexpectedly.',
                  tool_use_id: keys[index],
                  is_error: true
                })
              }
            })
            this.Messages.push({
              role: 'tool',
              tool_results: content
            })
          }
        }
      }

      if (!haveToolCall) {
        break
      }
    }
  }
}

export {
  VantaAgent
}

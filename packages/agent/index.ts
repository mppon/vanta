import { ToolManage } from '../tool'
import { type ToolDefinition, type ToolExecutionContext, type ToolResult } from '../tool/base'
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
      let haveToolCall = false
      const tool_calls = new Map<string, Promise<ToolResult>>()
      for await (const event of this.client.sendMessages(this.messages, this.tools)) {
        if (event.type === 'message_start') {
          yield event
        }
        if (event.type === 'text' || event.type === 'thinking') {
          yield event
        }
        if (event.type === 'tool_call') {
          haveToolCall = true
          const caller = this.toolManage.execute(event.name, event.arguments, context)
          tool_calls.set(event.id, caller)
        }
        if (event.type === 'message_stop') {
          this.messages.push({
            role: 'assistant',
            content_blocks: event.content_blocks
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
            this.messages.push({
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

import type { ContentBlockParam } from '@anthropic-ai/sdk/resources'

export interface UserMessages {
  role: 'user',
  content: string
}

export interface SystemMessages {
  role: 'system',
  content: string
}
export interface MessageToolResult {
  tool_use_id: string
  content: any
  is_error?: boolean
}
export interface ToolMessages {
  role: 'tool'
  tool_results: Array<MessageToolResult>
}

export interface AssistantMessages {
  role: 'assistant'
  content_blocks: ContentBlockParam[]
}

export type AgentMessage = UserMessages | SystemMessages | ToolMessages | AssistantMessages

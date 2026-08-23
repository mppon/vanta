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
  content: string
  thinking?: {
    content: string
    signature: string
  }
  tool_calls?: Array<{
    name: string
    id: string
    arguments: Object
  }>
}

export type AgentMessage = UserMessages | SystemMessages | ToolMessages | AssistantMessages

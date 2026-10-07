export interface UserMessages {
  role: 'user',
  content: string,
  compaction?: boolean,
  summary?: string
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
  content_blocks: unknown[],
  out: {
    stop_reason: string
    toolCalls: unknown[],
    usage: {
      total_tokens?: number
      input_tokens?: number
      output_tokens?: number
      read_cache_tokens?: number
      write_cache_tokens?: number
    }
  }
}

export type AgentMessage = UserMessages | SystemMessages | ToolMessages | AssistantMessages

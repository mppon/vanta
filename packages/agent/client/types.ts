export interface MessageFlagBlocks {
    type: 'message_start'
}

export interface ContentYieldBlocks {
    type: 'text' | 'thinking'
    partial: string
    content: string
}

export interface ToolCallYieldBlocks {
    type: 'tool_call'
    tools: Array<{
        id: string
        name: string
        arguments: unknown
    }>
}

export interface MessageYieldBlocks {
    type: 'message_stop'
    content_blocks: unknown[]
    out: {
        stop_reason: string
        toolCalls: ToolCallYieldBlocks['tools']
        usage: {
            total_tokens?: number
            input_tokens?: number
            output_tokens?: number
            read_cache_tokens?: number
            write_cache_tokens?: number
        }
    }
}

export type YieldBlocks = ContentYieldBlocks | ToolCallYieldBlocks | MessageYieldBlocks | MessageFlagBlocks
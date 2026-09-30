import type { ToolDefinition } from '../../tool/base'
import type { AgentMessage } from '../types'

export type ClientProtocol = 'anthropic-messages' | 'openai-responses'

export const REASONING_EFFORTS = [
    'low',
    'medium',
    'high',
    'xhigh',
    'max'
] as const

export type ReasoningEffort = typeof REASONING_EFFORTS[number]

export const DEFAULT_REASONING_EFFORT: ReasoningEffort = 'medium'

export interface ClientProfile {
    id: string
    protocol: ClientProtocol
    apiKey: string
    baseURL?: string
    model: string
    contextWindow?: number
    maxOutputTokens?: number
    reasoningEffort?: ReasoningEffort
}

export interface ModelClient {
    readonly id: string
    readonly model: string
    readonly contextWindow: number
    readonly reasoningEffort: ReasoningEffort

    setReasoningEffort(effort: ReasoningEffort): void

    sendMessages(
        messages: AgentMessage[],
        tools: ToolDefinition[],
        signal?: AbortSignal
    ): AsyncGenerator<YieldBlocks>
}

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

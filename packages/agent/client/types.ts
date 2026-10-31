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

/** 未提供模型元数据时使用的默认上下文窗口。 */
export const DEFAULT_CONTEXT_WINDOW = 200_000

/** 未提供模型元数据时使用的默认单次输出上限。 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 128_000

/**reserveTokens */
export const DEFAULT_RESERVE_TOKENS = 16_384

export interface ClientProfile {
    id: string
    protocol: ClientProtocol
    apiKey: string
    baseURL?: string
    model: string
    contextWindow?: number
    maxOutputTokens?: number
    reserveTokens?: number
    reasoningEffort?: ReasoningEffort
}

export interface ModelClient {
    readonly id: string
    readonly model: string
    readonly contextWindow: number
    readonly maxOutputTokens: number
    readonly reserveTokens: number
    readonly reasoningEffort: ReasoningEffort

    setReasoningEffort(effort: ReasoningEffort): void

    sendMessages(
        messages: AgentMessage[],
        tools: ToolDefinition[],
        options: ModelRequestOptions
    ): AsyncGenerator<YieldBlocks>

    formatMessagesToText(messages: AgentMessage[]): string

    sendPromptToLlm(
        prompt: string,
        options: ModelRequestOptions
    ): Promise<{ text: string }>
}

/** 每次模型调用时由 Agent 传入的请求参数。 */
export interface ModelRequestOptions {
    maxOutputTokens: number
    signal?: AbortSignal
}

export interface MessageFlagBlocks {
    type: 'start'
}

export interface ContentYieldBlocks {
    type: 'text_delta' | 'thinking_delta'
    blockId: string | number
    partial: string
    content: string
}

export interface ModelToolCall {
    id: string
    name: string
    arguments: unknown
}

export interface MessageYieldBlocks {
    type: 'end'
    content_blocks: unknown[]
    out: {
        stop_reason: string
        /** 仅完整结束且允许执行工具的响应为 true。 */
        canExecuteToolCalls: boolean
        toolCalls: ModelToolCall[]
        usage: {
            total_tokens?: number
            input_tokens?: number
            output_tokens?: number
            read_cache_tokens?: number
            write_cache_tokens?: number
        }
    }
}

export type YieldBlocks = ContentYieldBlocks | MessageYieldBlocks | MessageFlagBlocks

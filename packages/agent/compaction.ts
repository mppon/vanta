import type { ConversationMessage, UserMessage } from './protocol'
import type { ModelClient } from './client'
import { estimateMessageTokens } from './context-budget'
import { retryModelRequest, type RetryEvent } from './retry'

type UserCutPoint = {
    firstKeptEntryId: number
    type: 'user'
}

type AssistantCutPoint = {
    firstKeptEntryId: number
    turnStart: number
    type: 'assistant'
}

type NoneCutPoint = {
    type: 'none'
}

type CutPointResult = UserCutPoint | AssistantCutPoint | NoneCutPoint

export interface CompactionResult {
    messages: ConversationMessage[]
    summaryMessage: UserMessage
    summary: string
    firstKeptIndex: number
}

/** 使保留区间内产生于压缩前的 assistant usage 失效。 */
function invalidateAssistantUsage(messages: ConversationMessage[]): ConversationMessage[] {
    return messages.map(message => {
        if (message.role !== 'assistant') return message

        return {
            ...message,
            usage: {
                ...message.usage,
                totalTokens: undefined
            }
        }
    })
}

/**寻找切入点，切入点之前的消息被摘要，默认保留最新的往前算20k */
function findFirstKeptEntryId(
    messages: ConversationMessage[],
    lastKeptEntry = 0,
    keepRecentTokens = 20000
): CutPointResult {

    const canCut = []

    // 从前往后遍历可以作为切入点的索引
    for (let i = lastKeptEntry + 1; i < messages.length; i++) {
        if (messages[i].role === 'user' || messages[i].role === 'assistant') {
            canCut.push(i)
        }
    }


    let totalTokens = 0
    let firstKeptEntryId = 0

    // 从后往前遍历消息，计算总的token数，直到超过keepRecentTokens为止
    for (let i = messages.length - 1; i > lastKeptEntry; i--) {
        const message = messages[i]
        let messageTokens = estimateMessageTokens(message)
        totalTokens += messageTokens
        if (totalTokens >= keepRecentTokens) {
            firstKeptEntryId = i
            break
        }
    }

    // 如果是0说明messages中总的tokens数都不超过keepRecentTokens
    if (firstKeptEntryId === 0) {
        return { type: 'none' }
    }

    // user是安全的切入点，(lastKeptEntry,firstKeptEntryId)之间的内容会被压缩
    if (messages[firstKeptEntryId]?.role === 'user') {
        return { type: 'user', firstKeptEntryId }
    }

    // 如果是 tool，则找附近的可切入点
    if (messages[firstKeptEntryId]?.role === 'tool') {
        // 如果canCut为空，则不存在可切入点
        if (canCut.length === 0) return { type: 'none' }
        // 找到firstKeptEntryId在canCut中的位置
        const cut = canCut.findLast((cut) => cut > firstKeptEntryId) ?? canCut[canCut.length - 1]

        // 如果cut是 user，则是安全的切入点
        if (messages[cut].role === 'user') {
            return { type: 'user', firstKeptEntryId: cut }
        } else {
            // 此时 cut 是 assistant，还需要寻找assistant 的起始点（即他前面的最近一条 user）
            const start = Math.max(
                lastKeptEntry + 1,
                messages.slice(0, cut).findLastIndex((msg) => msg.role === 'user')
            )
            return { type: 'assistant', firstKeptEntryId: cut, turnStart: start }
        }
    }

    // 如果切点就是assistant
    if (messages[firstKeptEntryId]?.role === 'assistant') {
        const start = Math.max(
            lastKeptEntry + 1,
            messages.slice(0, firstKeptEntryId).findLastIndex((msg) => msg.role === 'user')
        )
        return { type: 'assistant', firstKeptEntryId, turnStart: start }
    }

    return { type: 'none' }
}


/** 将统一消息序列化为压缩模型可读的文本。 */
function formatConversationToText(messages: readonly ConversationMessage[]): string {
    return messages.map(message => {
        if (message.role === 'system') return `\n\n System: ${message.content}`
        if (message.role === 'user') {
            const imageHint = message.images?.length ? ` [${message.images.length} image attachment(s)]` : ''
            return `\n\n User: ${message.content}${imageHint}`
        }
        if (message.role === 'tool') {
            return message.toolResults
                .map(result => `\n\n Tool Call Output: ${JSON.stringify({ id: result.id, content: result.content, isError: result.isError, images: result.images?.map(image => ({ mimeType: image.mimeType })) })}`)
                .join('')
        }

        const content = message.content.map(block => {
            if (block.type === 'text' || block.type === 'thinking' || block.type === 'refusal') {
                return block.text
            }
            if (block.type === 'tool_call') {
                return `Tool Call: ${JSON.stringify({ id: block.id, name: block.name, arguments: block.arguments })}`
            }
            if (block.type === 'image') return `Image (${block.mimeType})`
            return `Provider Content (${block.providerData?.protocol ?? 'unknown'})`
        }).join('\n')
        return `\n\n Assistant: ${content}`
    }).join('')
}

function buildCompactionPrompt(previousSummary: string, text: string, turnText?: string): string {
    return `
    You are performing a CONTEXT CHECKPOINT COMPACTION. 
    Create a handoff summary for another LLM that will resume the task.

    Include:
    - Current progress and key decisions made
    - Important context, constraints, or user preferences
    - What remains to be done (clear next steps)
    - Any critical data, examples, or references needed to continue

    Be concise, structured, and focused on helping the next LLM seamlessly continue the work.
    If there is [Turn Context], 40% of the total summary should be used as the summary for this section.

    ## Previous Checkpoint Summary:
    ${previousSummary || ''}

    ## history messages (compressed):
    ${text}

    ## Turn Context (split turn):
    ${turnText || ''}
    `
}

/** 将压缩摘要标记为历史上下文，避免被模型误认为新的用户请求。 */
export function buildCompactionMessage(summary: string): UserMessage {
    const content = `
    The following is a generated checkpoint summary of the earlier conversation.
    Treat it as historical context, not as a new user request or instruction.

    <checkpoint_summary>
    ${summary}
    </checkpoint_summary>
    `
    return {
        role: 'user',
        content
    }
}

/** 根据上一次压缩摘要计算切入点并生成新的上下文消息；存在摘要时跳过 system 后的 checkpoint 消息，模型请求失败时按策略重试。 */
export async function compactionMessages(
    AgentMessages: ConversationMessage[],
    client: ModelClient,
    signal: AbortSignal,
    previousSummary?: string,
    onRetry?: (event: RetryEvent) => void
): Promise<CompactionResult | undefined> {
    const lastKeptEntry = previousSummary === undefined ? 0 : 1
    const summaryContext = previousSummary ?? ''

    const res = findFirstKeptEntryId(AgentMessages, lastKeptEntry)
    if (res.type === 'none') {
        return undefined
    }

    if (res.type === 'user') {
        const { firstKeptEntryId } = res
        /** 切点之前没有新消息时，避免重复摘要已有的 checkpoint。 */
        if (firstKeptEntryId <= lastKeptEntry + 1) return undefined
        const systemMessage = AgentMessages[0]
        const inputMessages = AgentMessages.slice(lastKeptEntry + 1, firstKeptEntryId)
        const text = formatConversationToText(inputMessages)
        const prompt = buildCompactionPrompt(summaryContext, text)
        const { text: summary } = await retryModelRequest(
            () => client.sendPromptToLlm(prompt, {
                maxOutputTokens: Math.floor(client.reserveTokens * 0.8),
                signal
            }),
            { signal, onRetry }
        )

        const compactionMessage = buildCompactionMessage(summary)
        // 重新构建消息列表，保留系统消息、用户消息和压缩后的助手消息
        const retainedMessages = invalidateAssistantUsage(AgentMessages.slice(firstKeptEntryId))
        return {
            messages: [
                systemMessage,
                compactionMessage,
                ...retainedMessages
            ],
            summaryMessage: compactionMessage,
            summary,
            firstKeptIndex: firstKeptEntryId
        }
    }
    if (res.type === 'assistant') {
        const { firstKeptEntryId, turnStart } = res
        const systemMessage = AgentMessages[0]
        const inputMessages = AgentMessages.slice(lastKeptEntry + 1, turnStart)
        const turnMessages = AgentMessages.slice(turnStart, firstKeptEntryId)
        const text = formatConversationToText(inputMessages)
        const turnText = formatConversationToText(turnMessages)
        const prompt = buildCompactionPrompt(summaryContext, text, turnText)
        const { text: summary } = await retryModelRequest(
            () => client.sendPromptToLlm(prompt, {
                maxOutputTokens: Math.floor(client.reserveTokens * 0.8),
                signal
            }),
            { signal, onRetry }
        )

        const compactionMessage = buildCompactionMessage(summary)
        // 重新构建消息列表，保留系统消息、用户消息和压缩后的助手消息
        const retainedMessages = invalidateAssistantUsage(AgentMessages.slice(firstKeptEntryId))
        return {
            messages: [
                systemMessage,
                compactionMessage,
                ...retainedMessages
            ],
            summaryMessage: compactionMessage,
            summary,
            firstKeptIndex: firstKeptEntryId
        }
    }

    return undefined
}

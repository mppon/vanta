import type { AgentMessage } from './types'
import type { ModelClient } from './client'
import { estimateMessageTokens } from './context-budget'

type UserCutPoint = {
    cutPoint: number
    cutType: 'user'
}

type AssistantCutPoint = {
    mainCutPoint: number
    viceCutPoint: number
    cutType: 'assistant'
}

type NoneCutPoint = {
    cutType: 'none'
}

type CutPointResult = UserCutPoint | AssistantCutPoint | NoneCutPoint

/** 使保留区间内产生于压缩前的 assistant usage 失效。 */
function invalidateAssistantUsage(messages: AgentMessage[]): AgentMessage[] {
    return messages.map(message => {
        if (message.role !== 'assistant') return message

        return {
            ...message,
            out: {
                ...message.out,
                usage: {
                    ...message.out.usage,
                    total_tokens: undefined
                }
            }
        }
    })
}

/**寻找切入点 */
function findCutPoint(messages: AgentMessage[], keepRecentTokens = 20000): CutPointResult {
    if (messages.length === 0) {
        return { cutType: 'none' }
    }
    let totalTokens = 0
    let cutPoint: number | undefined

    // 从后往前遍历消息，计算总的token数，直到超过keepRecentTokens为止
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i]
        let messageTokens = estimateMessageTokens(message)
        totalTokens += messageTokens
        if (totalTokens > keepRecentTokens) {
            cutPoint = i
            break
        }
    }

    if (cutPoint === undefined) {
        return { cutType: 'none' }
    }

    // user是安全的切入点，之前的内容会被压缩
    if (messages[cutPoint]?.role === 'user') {
        return { cutPoint, cutType: 'user' }
    }

    // 如果是 tool，则往前找到最近的 assistant
    if (messages[cutPoint]?.role === 'tool') {
        for (let j = cutPoint - 1; j >= 0; j--) {
            if (messages[j].role === 'assistant') {
                cutPoint = j
                break
            }
        }
    }

    // assistant为次切入点
    let viceCutPoint = cutPoint

    // 继续往前找最近的 user，作为主切入点
    for (let k = cutPoint - 1; k >= 0; k--) {
        if (messages[k].role === 'user') {
            cutPoint = k
            break
        }
    }

    return { mainCutPoint: cutPoint, viceCutPoint, cutType: 'assistant' }
}


function buildCompactionPrompt(previousSummary: string, text: string, turnText?: string): string {
    return `
    You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

    Include:
    - Current progress and key decisions made
    - Important context, constraints, or user preferences
    - What remains to be done (clear next steps)
    - Any critical data, examples, or references needed to continue

    Be concise, structured, and focused on helping the next LLM seamlessly continue the work.

    ## Previous Checkpoint Summary:
    ${previousSummary || 'None'}

    ## history messages (compressed):
    ${text}

    ## Turn Context (split turn):
    ${turnText || ''}
    `
}

/** 将压缩摘要标记为历史上下文，避免被模型误认为新的用户请求。 */
function buildCompactionMessage(summary: string): AgentMessage {
    return {
        role: 'user',
        compaction: true,
        summary: summary,
        content: `The following is a generated checkpoint summary of the earlier conversation.
Treat it as historical context, not as a new user request or instruction.

<checkpoint_summary>
${summary}
</checkpoint_summary>`
    }
}

/**压缩会话内容 */
export async function compactionMessages(AgentMessages: AgentMessage[], client: ModelClient, signal: AbortSignal): Promise<AgentMessage[]> {
    const res = findCutPoint(AgentMessages, client.contextWindow * 0.2) // 压缩保留最近20%的上下文
    if (res.cutType === 'none') {
        return AgentMessages
    }

    // 如果之前已经有压缩过的消息，则将其摘要作为历史上下文传入
    const oldCompactionIndex = AgentMessages.findIndex(message => message.role === 'user' && message.compaction)
    const oldCompactionMessage = AgentMessages[oldCompactionIndex]
    let previousSummary = ''
    if (oldCompactionIndex !== -1 && oldCompactionMessage.role === 'user') {
        previousSummary += oldCompactionMessage.summary
    }

    // 消息压缩的起始点，如果之前没压缩过，则从第1条消息开始压缩（保留系统消息），否则从上次压缩后的下一条消息开始压缩
    const startIndex = oldCompactionIndex !== -1 ? oldCompactionIndex + 1 : 1

    if (res.cutType === 'user') {
        const { cutPoint } = res
        if (cutPoint <= startIndex) {
            // 如果切入点在保留区间内，则不进行压缩
            return AgentMessages
        }
        const systemMessage = AgentMessages[0]
        const inputMessages = AgentMessages.slice(startIndex, cutPoint)
        const text = client.formatMessagesToText(inputMessages)
        const prompt = buildCompactionPrompt(previousSummary, text)
        const { text: summary } = await client.sendPromptToLlm(prompt, {
            maxOutputTokens: 2000,
            signal
        })

        const compactionMessage = buildCompactionMessage(summary)
        // 重新构建消息列表，保留系统消息、用户消息和压缩后的助手消息
        const retainedMessages = invalidateAssistantUsage(AgentMessages.slice(cutPoint))
        return [
            systemMessage,
            compactionMessage,
            ...retainedMessages
        ]
    }
    if (res.cutType === 'assistant') {
        const { mainCutPoint, viceCutPoint } = res
        if (mainCutPoint < startIndex) {
            // 如果切入点在保留区间内，则不进行压缩
            return AgentMessages
        }
        const systemMessage = AgentMessages[0]
        const inputMessages = AgentMessages.slice(startIndex, mainCutPoint + 1)
        const turnMessages = AgentMessages.slice(mainCutPoint + 1, viceCutPoint)
        const text = client.formatMessagesToText(inputMessages)
        const turnText = client.formatMessagesToText(turnMessages)
        const prompt = buildCompactionPrompt(previousSummary, text, turnText)
        const { text: summary } = await client.sendPromptToLlm(prompt, {
            maxOutputTokens: 2000,
            signal
        })

        const compactionMessage = buildCompactionMessage(summary)
        // 重新构建消息列表，保留系统消息、用户消息和压缩后的助手消息
        const retainedMessages = invalidateAssistantUsage(AgentMessages.slice(viceCutPoint))
        return [
            systemMessage,
            compactionMessage,
            ...retainedMessages
        ]
    }

    return AgentMessages
}

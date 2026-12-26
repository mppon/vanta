import { ToolManage } from '../tool'
import { type ToolDefinition } from '../tool/base'
import type { ModelClient, ReasoningEffort } from './client'
import { calculateMaxOutputTokens, estimateContextTokens } from './context-budget'
import {
  type ConversationMessage,
  type ImageContentBlock,
  type StopReason,
  type ToolCall,
  type UserMessage,
  ProtocolError
} from './protocol'
import { compactionMessages, type CompactionResult } from './compaction'
import { AgentState } from './state'
import type {
  SessionCompactionEntry,
  SessionMessageEntry
} from './session/types'

type VantAgentOptions = {
  client: ModelClient
  toolManage: ToolManage
  systemPrompt: string
  initialMessages?: ConversationMessage[]
  session?: AgentSessionPersistence
}

export interface AgentSessionPersistence {
  id: string
  /** 追加一条消息到当前 session 并返回 entry id。 */
  appendMessage(message: ConversationMessage): Promise<SessionMessageEntry>
  /** 追加压缩记录并保存第一条保留消息的 entry id。 */
  appendCompaction(message: ConversationMessage, firstKeptEntryId: string): Promise<SessionCompactionEntry>
}

type ToolStartEvent = {
  name: string
  displayName: string
}

/** 工具调用事件直接复用统一协议中的 ToolCall。 */
type ToolCallEvent = ToolCall

interface AgentListener {
  onStart: () => void
  onTexting: (content: string, blockId: string | number) => void
  onThinking: (content: string, blockId: string | number) => void
  onToolCall: (event: ToolCallEvent) => void
  onToolStart: (event: ToolStartEvent) => void
  onQueueChanged?: (queued: readonly UserMessage[]) => void
  onUserMessageDequeued?: (message: UserMessage) => void
}

class VantaAgent {
  private client: ModelClient
  private messages: ConversationMessage[]
  private toolManage: ToolManage
  private tools: ToolDefinition[]
  private listeners: AgentListener[]
  private contextSize: number
  private state: AgentState
  private controller?: AbortController
  private session?: AgentSessionPersistence
  /** 运行中排队的 follow-up 消息，只存在于内存中，被消费时才写入上下文和 session。 */
  private followUpQueue: UserMessage[] = []

  /** 初始化模型客户端、工具管理器、系统提示和可选会话持久化。 */
  constructor(options: VantAgentOptions) {
    this.client = options.client
    this.session = options.session
    this.messages = (options.initialMessages ?? [])
      .filter(message => message.role !== 'system')
      .map(message => ({ ...message }))
    this.toolManage = options.toolManage
    this.tools = this.toolManage.getAllToolsDefinition()
    this.listeners = []
    this.state = new AgentState()
    this.contextSize = this.client.contextWindow
    this.messages.unshift({
      role: 'system',
      content: options.systemPrompt
    })
  }

  /** 创建带有可选图片附件的统一用户消息。 */
  public createUserMessages(content: string, images: ImageContentBlock[] = []): UserMessage {
    return {
      role: 'user',
      content,
      ...(images.length > 0 ? { images } : {})
    }
  }

  public subscribe(listener: AgentListener) {
    this.listeners.push(listener)
    return () => {
      this.listeners = this.listeners.filter(ler => ler !== listener)
    }
  }

  public getContextUsage() {
    /** 缓存命中率与 token 占用取自同一条 usage，压缩后失效的 usage 会被同时跳过。 */
    const { tokens, cacheHitPercent } = estimateContextTokens(this.messages, this.tools)

    return {
      tokens,
      percent: Math.ceil((tokens / this.contextSize) * 100),
      cacheHitPercent
    }
  }

  public get isRunning() {
    return this.state.isRunning
  }

  /** 运行中把一条用户消息放入 follow-up 队列，等当前轮结束后再发送。 */
  public followUp(message: UserMessage): void {
    if (!this.state.isRunning) {
      throw new Error('Agent is not running.')
    }
    this.followUpQueue.push({ ...message })
    this.notifyQueueChanged()
  }

  /** 返回当前排队消息的只读快照，供界面展示。 */
  public getFollowUpQueue(): readonly UserMessage[] {
    return [...this.followUpQueue]
  }

  /** 清空 follow-up 队列并返回被移除的消息。 */
  public clearFollowUps(): UserMessage[] {
    const queued = this.followUpQueue
    this.followUpQueue = []
    if (queued.length > 0) this.notifyQueueChanged()
    return queued
  }

  /** 把当前队列快照通知给监听者。 */
  private notifyQueueChanged(): void {
    const queued = this.getFollowUpQueue()
    this.listeners.forEach(listener => listener.onQueueChanged?.(queued))
  }

  /** 取出队首消息并作为普通用户消息写入上下文和 session。 */
  private async dequeueFollowUp(): Promise<boolean> {
    const queued = this.followUpQueue.shift()
    if (!queued) return false
    const userMessage: UserMessage = { ...queued }
    this.messages.push(userMessage)
    const persisted = await this.persistMessage(userMessage)
    if (persisted) userMessage.entryId = persisted.id
    this.notifyQueueChanged()
    this.listeners.forEach(listener => listener.onUserMessageDequeued?.(userMessage))
    return true
  }

  public abort() {
    this.controller?.abort()
  }

  public getModelSettings() {
    return {
      id: this.client.id,
      model: this.client.model,
      reasoningEffort: this.client.reasoningEffort
    }
  }

  public setReasoningEffort(effort: ReasoningEffort) {
    this.client.setReasoningEffort(effort)
  }

  /** 每次请求模型前检查上下文，覆盖同一轮中的连续工具调用。 */
  private async compactContextIfNeeded(signal: AbortSignal) {
    const { tokens } = this.getContextUsage()
    if (tokens < this.client.contextWindow - this.client.reserveTokens) return

    this.listeners.forEach(listener => listener.onToolStart({
      name: 'context_compaction',
      displayName: 'Compacting'
    }))
    const compacted = await compactionMessages(this.messages, this.client, signal)
    if (!compacted) return
    await this.persistConversation(compacted)
  }

  /** 手动压缩已完成的会话，沿用自动压缩的近期上下文保留策略。 */
  public async compact(): Promise<boolean> {
    this.state.start()
    const controller = new AbortController()
    this.controller = controller
    try {
      const compacted = await compactionMessages(this.messages, this.client, controller.signal)
      if (controller.signal.aborted) return false
      if (!compacted) return false
      await this.persistConversation(compacted)
      return true
    } finally {
      this.controller = undefined
      this.state.finish()
    }
  }

  /** 仅允许在空闲时切换 client；历史消息由统一协议保留并交给新 Provider 转换。 */
  public switchClient(client: ModelClient) {
    if (this.state.isRunning) {
      throw new Error('Cannot switch client while the agent is running.')
    }

    this.client = client
    this.contextSize = client.contextWindow
  }

  /** 切换当前会话；只保留当前 system prompt，历史消息由调用方提供。 */
  public switchSession(session: AgentSessionPersistence, entries: ConversationMessage[] = []) {
    if (this.state.isRunning) {
      throw new Error('Cannot switch session while the agent is running.')
    }

    this.session = session
    this.messages = [
      { role: 'system', content: this.getSystemPrompt() },
      ...entries
        .filter(message => message.role !== 'system')
        .map(message => ({ ...message }))
    ]
  }

  /** 返回当前绑定的 session id。 */
  public getSessionId(): string | undefined {
    return this.session?.id
  }

  /** 执行一轮用户请求、连续工具调用和后续模型响应。 */
  public async run(message: ConversationMessage) {
    if (!this.client) return
    this.state.start()
    const controller = new AbortController()
    const signal = controller.signal
    this.controller = controller
    try {
      const userMessage: ConversationMessage = { ...message }
      this.messages.push(userMessage)
      const persistedUser = await this.persistMessage(userMessage)
      if (persistedUser) userMessage.entryId = persistedUser.id

      while (true) {
        await this.compactContextIfNeeded(signal)

        const toolCalls: ToolCall[] = []
        let stopReason: StopReason | undefined
        let receivedEnd = false
        const { tokens: usedTokens } = estimateContextTokens(this.messages, this.tools)
        const maxOutputTokens = calculateMaxOutputTokens(
          this.client.contextWindow,
          this.client.maxOutputTokens,
          usedTokens
        )
        for await (const event of this.client.sendMessages(this.messages, this.tools, {
          maxOutputTokens,
          signal
        })) {
          if (event.type === 'start') {
            this.listeners.forEach(listener => listener.onStart())
          }
          if (event.type === 'thinking_delta') {
            this.listeners.forEach(listener => listener.onThinking(event.partial, event.blockId))
          }
          if (event.type === 'text_delta') {
            this.listeners.forEach(listener => listener.onTexting(event.partial, event.blockId))
          }
          if (event.type === 'end') {
            receivedEnd = true
            stopReason = event.message.stopReason
            const assistantMessage: ConversationMessage = { ...event.message }
            this.messages.push(assistantMessage)
            const persistedAssistant = await this.persistMessage(assistantMessage)
            if (persistedAssistant) assistantMessage.entryId = persistedAssistant.id

            for (const toolCall of event.message.toolCalls) {
              toolCalls.push(toolCall)
              this.listeners.forEach(listener => listener.onToolCall(toolCall))
            }

            if (toolCalls.length > 0) {
              const results = event.message.canExecuteToolCalls && stopReason === 'tool_use'
                ? await this.toolManage.executeAll(toolCalls, { signal }, name => {
                  const toolEvent: ToolStartEvent = {
                    name,
                    displayName: this.toolManage.getToolDisplayName(name)
                  }
                  this.listeners.forEach(listener => listener.onToolStart(toolEvent))
                })
                : this.toolManage.rejectAll(toolCalls, stopReason)
              const content = results.map(result => ({
                id: result.tool_use_id,
                content: result.content,
                isError: result.is_error,
                ...(result.images
                  ? { images: result.images.map(image => ({ ...image, type: 'image' as const })) }
                  : {})
              }))
              const toolMessage: ConversationMessage = {
                role: 'tool',
                toolResults: content
              }
              this.messages.push(toolMessage)
              const persistedTool = await this.persistMessage(toolMessage)
              if (persistedTool) toolMessage.entryId = persistedTool.id
            }
          }
        }

        if (signal.aborted) break
        if (!receivedEnd) {
          throw new ProtocolError('Model stream ended without a terminal response.', {
            provider: this.client.protocol
          })
        }

        // 响应达到 token 上限时额外尝试一次压缩，为后续请求释放上下文。
        if (stopReason === 'max_tokens') {
          await this.compactContextIfNeeded(signal)
        }

        if (toolCalls.length === 0) {
          // 本轮没有工具调用时先尝试消费 follow-up 队列，有排队消息则继续下一轮。
          if (!await this.dequeueFollowUp()) break
          continue
        }
      }
    } finally {
      this.controller = undefined
      this.state.finish()
      // 任何结束路径都清空队列，避免未发送的消息带到下一次运行。
      this.clearFollowUps()
    }
  }

  /** 将一条新消息追加到当前 session transcript。 */
  private async persistMessage(message: ConversationMessage): Promise<SessionMessageEntry | undefined> {
    return await this.session?.appendMessage(message)
  }

  /** 保存压缩记录并把生成的 entry id 绑定到当前上下文。 */
  private async persistConversation(compacted: CompactionResult): Promise<void> {
    const firstKeptEntryId = this.messages[compacted.firstKeptIndex]?.entryId
    if (this.session && !firstKeptEntryId) {
      throw new Error('Cannot persist compaction without first kept entry id.')
    }
    const persisted = await this.session?.appendCompaction(
      compacted.summaryMessage,
      firstKeptEntryId!
    )
    this.messages = compacted.messages.map(message => (
      message === compacted.summaryMessage && persisted
        ? { ...message, entryId: persisted.id }
        : message
    ))
  }

  /** 从当前消息列表中读取系统提示。 */
  private getSystemPrompt(): string {
    const system = this.messages.find(message => message.role === 'system')
    return system?.role === 'system' ? system.content : ''
  }
}

export {
  VantaAgent,
  type ToolCallEvent,
  type ToolStartEvent
}

export {
  AgentError,
  CancellationError,
  ModelError,
  ProtocolError,
  normalizeModelError
} from './protocol'

export type {
  AssistantMessage,
  ClientProtocol,
  ContentBlock,
  ConversationMessage,
  ImageContentBlock,
  ModelEvent,
  ProviderContentBlock,
  ProviderMessageData,
  StopReason,
  SystemMessage,
  ThinkingContentBlock,
  TextContentBlock,
  ToolCall,
  ToolCallContentBlock,
  ToolMessage,
  ToolResult,
  Usage,
  UserMessage
} from './protocol'

export {
  SessionCatalog,
  SessionController,
  SessionManager,
  SessionStore,
  getDefaultSessionDirectory
} from './session'

export type {
  ForkSessionOptions,
  NewSessionOptions,
  Session,
  SessionManagerOptions,
  SessionStatus,
  SessionSummary
} from './session'

import { ToolManage, type ToolCallResult } from '../tool'
import { type ToolDefinition } from '../tool/base'
import type { ModelClient, ReasoningEffort } from './client'
import { calculateMaxOutputTokens, estimateContextTokens } from './context-budget'
import {
  type ConversationMessage,
  type ImageContentBlock,
  type StopReason,
  type ToolCall,
  type UserMessage,
  getToolCalls,
  ModelError
} from './protocol'
import { compactionMessages, type CompactionResult } from './compaction'
import { generateSessionTitle } from './title'
import { streamWithRetry, type RetryEvent } from './retry'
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
  /** 当前 session 已保存的标题，存在时不再自动生成。 */
  title?: string
  /** 追加一条消息到当前 session 并返回 entry id。 */
  appendMessage(message: ConversationMessage): Promise<SessionMessageEntry>
  /** 追加压缩记录并保存摘要和第一条保留消息的 entry id。 */
  appendCompaction(summary: string, firstKeptEntryId: string): Promise<SessionCompactionEntry>
  /** 写入自动生成的 session 标题。 */
  setTitle?(title: string): Promise<void>
}

type ToolStartEvent = {
  name: string
  displayName: string
}

/** 工具终态事件只说明成功或失败，不携带结果正文。 */
type ToolResultEvent = {
  id: string
  isError: boolean
}

/** 工具调用事件直接复用统一协议中的 ToolCall。 */
type ToolCallEvent = ToolCall

/** 当前运行中队列的快照，steering 与 follow-up 分开返回。 */
interface QueuedMessages {
  steering: readonly UserMessage[]
  followUp: readonly UserMessage[]
}

interface AgentListener {
  onStart: () => void
  onTexting: (content: string, blockId: string | number) => void
  onThinking: (content: string, blockId: string | number) => void
  onToolCall: (event: ToolCallEvent) => void
  onToolStart: (event: ToolStartEvent) => void
  onToolResult?: (event: ToolResultEvent) => void
  onRetry?: (event: RetryEvent) => void
  onQueueChanged?: (queued: QueuedMessages) => void
  onUserMessageDequeued?: (message: UserMessage) => void
  onCompacted?: (summary: string) => void
  onTitleChanged?: (title: string) => void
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
  /** 当前上下文使用的压缩摘要，存在时消息下标 1 为 checkpoint 消息。 */
  private compactionSummary?: string
  /** 运行中排队的 steering 消息，在下一个模型请求前注入，只存在于内存中。 */
  private steeringQueue: UserMessage[] = []
  /** 运行中排队的 follow-up 消息，在当前轮结束后发送，只存在于内存中。 */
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

  /** 运行中排队一条 steering 消息，在下一个模型请求前注入。 */
  public steer(message: UserMessage): void {
    this.enqueue(this.steeringQueue, message)
  }

  /** 运行中排队一条 follow-up 消息，等当前轮结束后再发送。 */
  public followUp(message: UserMessage): void {
    this.enqueue(this.followUpQueue, message)
  }

  /** 校验运行状态后把消息复制进指定队列，并通知界面刷新。 */
  private enqueue(queue: UserMessage[], message: UserMessage): void {
    if (!this.state.isRunning) {
      throw new Error('Agent is not running.')
    }
    queue.push({ ...message })
    this.notifyQueueChanged()
  }

  /** 返回当前两条队列的只读快照，供界面分组展示。 */
  public getQueuedMessages(): QueuedMessages {
    return {
      steering: this.steeringQueue.map(message => ({ ...message })),
      followUp: this.followUpQueue.map(message => ({ ...message }))
    }
  }

  /** 清空两条队列并返回被移除的消息，steering 在前、follow-up 在后。 */
  public clearQueuedMessages(): UserMessage[] {
    const snapshot = this.getQueuedMessages()
    const queued = [...snapshot.steering, ...snapshot.followUp]
    this.steeringQueue = []
    this.followUpQueue = []
    if (queued.length > 0) this.notifyQueueChanged()
    return queued
  }

  /** 把两条队列的快照通知给监听者。 */
  private notifyQueueChanged(): void {
    const queued = this.getQueuedMessages()
    this.listeners.forEach(listener => listener.onQueueChanged?.(queued))
  }

  /** 把模型请求重试事件通知给所有监听者。 */
  private notifyRetry(event: RetryEvent): void {
    this.listeners.forEach(listener => listener.onRetry?.(event))
  }

  /** 取走并清空 steering 队列，返回按入队顺序排列的消息。 */
  private takeSteeringQueue(): UserMessage[] {
    const queued = this.steeringQueue
    this.steeringQueue = []
    if (queued.length > 0) this.notifyQueueChanged()
    return queued
  }

  /** 取出全部 steering 消息，作为普通用户消息写入上下文和 session。 */
  private async drainSteering(): Promise<boolean> {
    const steering = this.takeSteeringQueue()
    if (steering.length === 0) return false
    for (const message of steering) {
      await this.deliverQueuedMessage(message)
    }
    return true
  }

  /** 取出队首 follow-up 消息并作为普通用户消息写入上下文和 session。 */
  private async dequeueFollowUp(): Promise<boolean> {
    const message = this.followUpQueue.shift()
    if (!message) return false
    this.notifyQueueChanged()
    await this.deliverQueuedMessage(message)
    return true
  }

  /** 把一条已出队消息写入上下文与 session 并通知界面。 */
  private async deliverQueuedMessage(message: UserMessage): Promise<void> {
    const userMessage: UserMessage = { ...message }
    this.messages.push(userMessage)
    const persisted = await this.persistMessage(userMessage)
    if (persisted) userMessage.entryId = persisted.id
    this.listeners.forEach(listener => listener.onUserMessageDequeued?.(userMessage))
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
    const compacted = await compactionMessages(
      this.messages,
      this.client,
      signal,
      this.compactionSummary,
      event => this.notifyRetry(event)
    )
    if (!compacted) return
    await this.persistConversation(compacted)
  }

  /** 手动压缩已完成的会话，沿用自动压缩的近期上下文保留策略。 */
  public async compact(): Promise<boolean> {
    this.state.start()
    const controller = new AbortController()
    this.controller = controller
    try {
      const compacted = await compactionMessages(
        this.messages,
        this.client,
        controller.signal,
        this.compactionSummary,
        event => this.notifyRetry(event)
      )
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

  /** 切换当前会话；只保留当前 system prompt，历史消息和压缩摘要由调用方提供。 */
  public switchSession(
    session: AgentSessionPersistence,
    entries: ConversationMessage[] = [],
    compactionSummary?: string
  ) {
    if (this.state.isRunning) {
      throw new Error('Cannot switch session while the agent is running.')
    }

    this.session = session
    this.compactionSummary = compactionSummary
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
        // 每次请求模型前先注入全部 steering 消息，让纠偏参与本轮压缩与请求。
        await this.drainSteering()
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
        for await (const event of streamWithRetry(
          requestOptions => this.client.sendMessages(this.messages, this.tools, requestOptions),
          { maxOutputTokens, signal },
          { onRetry: event => this.notifyRetry(event) }
        )) {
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

            for (const toolCall of getToolCalls(event.message)) {
              toolCalls.push(toolCall)
              this.listeners.forEach(listener => listener.onToolCall(toolCall))
            }

            if (toolCalls.length > 0) {
              const results = stopReason === 'tool_use'
                ? await this.toolManage.executeAll(toolCalls, { signal }, name => {
                  const toolEvent: ToolStartEvent = {
                    name,
                    displayName: this.toolManage.getToolDisplayName(name)
                  }
                  this.listeners.forEach(listener => listener.onToolStart(toolEvent))
                }, result => this.emitToolResult(result))
                : this.toolManage.rejectAll(toolCalls, stopReason)
              // 未执行的调用不经过 executeAll 回调，这里补发终态让界面同样标出失败。
              if (stopReason !== 'tool_use') {
                results.forEach(result => this.emitToolResult(result))
              }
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
          throw new ModelError('Model stream ended without a terminal response.', {
            code: 'stream',
            retryable: true,
            provider: this.client.protocol
          })
        }

        // 响应达到 token 上限时额外尝试一次压缩，为后续请求释放上下文。
        if (stopReason === 'max_tokens') {
          await this.compactContextIfNeeded(signal)
        }

        if (toolCalls.length === 0) {
          // 轮末优先处理 steering，其次才取 follow-up，都没有才结束。
          if (this.steeringQueue.length > 0) continue
          if (!await this.dequeueFollowUp()) {
            void this.requestSessionTitle(signal)
            break
          }
          continue
        }
      }
    } finally {
      this.controller = undefined
      this.state.finish()
      // 任何结束路径都清空队列，避免未发送的消息带到下一次运行。
      this.clearQueuedMessages()
    }
  }

  /** 首轮对话结束后异步生成会话标题，失败时保持会话预览。 */
  private async requestSessionTitle(signal: AbortSignal): Promise<void> {
    const session = this.session
    if (!session?.setTitle || session.title) return
    if (this.messages.filter(message => message.role === 'user').length !== 1) return
    const messages = [...this.messages]
    const client = this.client
    try {
      const title = await generateSessionTitle(messages, client, signal)
      if (!title) return
      await session.setTitle(title)
      session.title = title
      this.listeners.forEach(listener => listener.onTitleChanged?.(title))
    } catch {
      // 标题生成失败不影响会话本身，列表继续显示预览文本。
    }
  }

  /** 把工具结果的成败状态广播给监听者。 */
  private emitToolResult(result: ToolCallResult): void {
    const event: ToolResultEvent = {
      id: result.tool_use_id,
      isError: result.is_error
    }
    this.listeners.forEach(listener => listener.onToolResult?.(event))
  }

  /** 将一条新消息追加到当前 session transcript。 */
  private async persistMessage(message: ConversationMessage): Promise<SessionMessageEntry | undefined> {
    return await this.session?.appendMessage(message)
  }

  /** 保存压缩记录并把生成的 entry id 和摘要绑定到当前上下文。 */
  private async persistConversation(compacted: CompactionResult): Promise<void> {
    const firstKeptEntryId = this.messages[compacted.firstKeptIndex]?.entryId
    if (this.session && !firstKeptEntryId) {
      throw new Error('Cannot persist compaction without first kept entry id.')
    }
    const persisted = await this.session?.appendCompaction(
      compacted.summary,
      firstKeptEntryId!
    )
    this.messages = compacted.messages.map(message => (
      message === compacted.summaryMessage && persisted
        ? { ...message, entryId: persisted.id }
        : message
    ))
    this.compactionSummary = compacted.summary
    this.listeners.forEach(listener => listener.onCompacted?.(compacted.summary))
  }

  /** 从当前消息列表中读取系统提示。 */
  private getSystemPrompt(): string {
    const system = this.messages.find(message => message.role === 'system')
    return system?.role === 'system' ? system.content : ''
  }
}

export {
  VantaAgent,
  type QueuedMessages,
  type RetryEvent,
  type ToolCallEvent,
  type ToolResultEvent,
  type ToolStartEvent
}

export {
  AgentError,
  CancellationError,
  ModelError,
  ProtocolError,
  getToolCalls,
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
  SessionSummary
} from './session'

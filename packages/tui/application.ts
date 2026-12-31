import type {
  ClientProtocol,
  ConversationMessage,
  ImageContentBlock,
  QueuedMessages,
  RetryEvent,
  ToolCallEvent,
  ToolStartEvent,
  UserMessage
} from '../agent'
import type { ReasoningEffort } from '../agent/client'
import type { Session, SessionHistoryEntry, SessionSummary } from '../agent/session'
import type { McpServerStatus } from '../mcp'
import type { SkillInfo } from '../skill'

export { REASONING_EFFORTS } from '../agent/client'
export { formatSkillInvocation } from '../skill/invocation'

export type {
  ClientProtocol,
  ConversationMessage,
  ImageContentBlock,
  McpServerStatus,
  QueuedMessages,
  ReasoningEffort,
  RetryEvent,
  Session,
  SessionHistoryEntry,
  SessionSummary,
  SkillInfo,
  ToolCallEvent,
  ToolStartEvent,
  UserMessage
}

export interface TuiModelInfo {
  id: string
  model: string
  protocol: ClientProtocol
}

export interface TuiModelSettings {
  id: string
  model: string
  reasoningEffort: ReasoningEffort
}

export interface TuiContextUsage {
  tokens: number
  percent: number
  cacheHitPercent: number
}

export interface TuiApplicationListener {
  /** 一轮模型响应开始。 */
  onStart: () => void
  /** 文本块内容更新。 */
  onTexting: (content: string, blockId: string | number) => void
  /** 思考块内容更新。 */
  onThinking: (content: string, blockId: string | number) => void
  /** 发现新的工具调用。 */
  onToolCall: (event: ToolCallEvent) => void
  /** 工具开始执行。 */
  onToolStart: (event: ToolStartEvent) => void
  /** 模型请求重试进度。 */
  onRetry?: (event: RetryEvent) => void
  /** 运行中的排队消息发生变化。 */
  onQueueChanged?: (queued: QueuedMessages) => void
  /** 排队的用户消息实际发送。 */
  onUserMessageDequeued?: (message: UserMessage) => void
  /** 当前会话完成压缩。 */
  onCompacted?: (summary: string) => void
}

/** 面向 TUI 的应用能力接口，隔离界面与 Agent、会话和外部服务实现。 */
export interface TuiApplication {
  readonly isRunning: boolean
  /** 创建带有可选图片附件的用户消息。 */
  createUserMessage(content: string, images?: ImageContentBlock[]): UserMessage
  /** 执行一轮用户请求。 */
  run(message: ConversationMessage): Promise<void>
  /** 把消息加入当前运行中的 steering 队列。 */
  steer(message: UserMessage): void
  /** 把消息加入当前运行中的 follow-up 队列。 */
  followUp(message: UserMessage): void
  /** 清空运行中队列并返回被移除的消息。 */
  clearQueuedMessages(): UserMessage[]
  /** 取消当前正在执行的请求或压缩。 */
  abort(): void
  /** 手动压缩当前会话。 */
  compact(): Promise<boolean>
  /** 订阅应用运行事件并返回取消订阅函数。 */
  subscribe(listener: TuiApplicationListener): () => void
  /** 返回当前模型的标识、名称和推理强度。 */
  getModelSettings(): TuiModelSettings
  /** 返回当前上下文占用和缓存命中率。 */
  getContextUsage(): TuiContextUsage
  /** 返回可选择的模型列表。 */
  listModels(): readonly TuiModelInfo[]
  /** 切换当前模型并保存选择。 */
  selectModel(id: string): void
  /** 设置当前模型的推理强度。 */
  setReasoningEffort(effort: ReasoningEffort): void
  /** 返回已发现的 Skill 元数据。 */
  listSkills(): readonly SkillInfo[]
  /** 展开指定 Skill 和任务文本。 */
  expandSkill(name: string, task: string, signal?: AbortSignal): Promise<string>
  /** 返回 MCP Server 状态快照。 */
  getMcpStatuses(): readonly McpServerStatus[]
  /** 返回当前 session id。 */
  currentSessionId(): string | undefined
  /** 确保当前已有激活的 session。 */
  ensureSession(): Promise<Session>
  /** 列出当前项目的 session。 */
  listSessions(): Promise<SessionSummary[]>
  /** 创建并激活新的 session。 */
  createSession(): Promise<Session>
  /** 恢复并激活指定 session。 */
  resumeSession(id: string): Promise<Session>
  /** Fork 指定或当前 session。 */
  forkSession(id?: string): Promise<Session>
  /** 删除指定 session，必要时返回新的当前 session。 */
  deleteSession(id: string): Promise<Session | undefined>
  /** 关闭应用运行资源。 */
  shutdown(): void | Promise<void>
}

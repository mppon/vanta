import type {
  ClientProtocol,
  ContentBlock,
  ConversationMessage,
  ImageContentBlock,
  QueuedMessages,
  RetryEvent,
  ToolCallEvent,
  ToolResultEvent,
  ToolStartEvent,
  UserMessage,
  VantaAgent
} from '../agent'
import {
  createModelClient,
  type ClientProfile,
  type ReasoningEffort
} from '../agent/client'
import type {
  Session,
  SessionController,
  SessionHistoryEntry,
  SessionSummary
} from '../agent/session'
import type { McpManager, McpServerStatus } from '../mcp'
import type {
  PermissionApprovalHandler,
  PermissionController,
  PermissionMode
} from '../permission'
import type { SkillInfo, SkillRegistry } from '../skill'
import { expandSkillInvocation } from '../skill/invocation'

export { REASONING_EFFORTS } from '../agent/client'
export { formatSkillInvocation } from '../skill/invocation'

export type {
  ClientProtocol,
  ContentBlock,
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
  ToolResultEvent,
  ToolStartEvent,
  UserMessage,
  PermissionMode
}

export interface ModelInfo {
  id: string
  model: string
  protocol: ClientProtocol
}

export interface ModelSettings {
  id: string
  model: string
  reasoningEffort: ReasoningEffort
}

export interface ContextUsage {
  tokens: number
  percent: number
  cacheHitPercent: number
}

export type ApplicationQueueTarget = 'steer' | 'followUp'

export type ApplicationInput =
  | { type: 'message'; text: string }
  | { type: 'skill'; name: string; task: string }

export interface ApplicationListener {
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
  /** 工具执行结束，只携带成败状态。 */
  onToolResult?: (event: ToolResultEvent) => void
  /** 模型请求重试进度。 */
  onRetry?: (event: RetryEvent) => void
  /** 运行中的排队消息发生变化。 */
  onQueueChanged?: (queued: QueuedMessages) => void
  /** 排队的用户消息实际发送。 */
  onUserMessageDequeued?: (message: UserMessage) => void
  /** 当前会话完成压缩。 */
  onCompacted?: (summary: string) => void
  /** 当前会话标题更新。 */
  onTitleChanged?: (title: string) => void
  /** 直接提交的用户消息即将运行。 */
  onUserMessageSubmitted?: (message: UserMessage) => void
  /** 空闲提交期间 Skill 正文加载状态变化。 */
  onSkillLoadingChanged?: (loading: boolean) => void
  /** 当前 Agent 回合执行结束。 */
  onRunFinished?: () => void
  /** 当前 session 切换完成。 */
  onSessionChanged?: (session: Session) => void
}

export interface VantaApplicationOptions {
  agent: VantaAgent
  models: readonly ClientProfile[]
  saveModelSelection: (id: string) => void
  skills: SkillRegistry
  mcp: McpManager
  sessions: SessionController
  permissions: PermissionController
  shutdown: () => void | Promise<void>
}

/** 持有运行依赖并承接 TUI 触发的会话、消息、模型和 Skill 用例编排。 */
export class VantaApplication {
  private readonly agent: VantaAgent
  private readonly models: readonly ClientProfile[]
  private readonly modelOptions: readonly ModelInfo[]
  private readonly saveModelSelection: (id: string) => void
  private readonly skills: SkillRegistry
  private readonly mcp: McpManager
  private readonly sessions: SessionController
  private readonly permissions: PermissionController
  private readonly shutdownRuntime: () => void | Promise<void>
  private readonly listeners = new Set<ApplicationListener>()
  private pendingSkillLoad?: AbortController
  private submitting = false

  /** 保存应用层依赖并预计算供前端选择的模型列表。 */
  constructor(options: VantaApplicationOptions) {
    this.agent = options.agent
    this.models = options.models
    this.saveModelSelection = options.saveModelSelection
    this.skills = options.skills
    this.mcp = options.mcp
    this.sessions = options.sessions
    this.permissions = options.permissions
    this.permissions.setSessionStateWriter(state => this.sessions.savePermissionState(state))
    this.shutdownRuntime = options.shutdown
    this.modelOptions = options.models.map(model => ({
      id: model.id,
      model: model.model,
      protocol: model.protocol
    }))
  }

  /** 返回当前 Agent 是否正在执行任务。 */
  public get isRunning(): boolean {
    return this.agent.isRunning
  }

  /** 订阅 Agent 和 application 自身产生的界面事件。 */
  public subscribe(listener: ApplicationListener): () => void {
    this.listeners.add(listener)
    const unsubscribeAgent = this.agent.subscribe(listener)
    return () => {
      unsubscribeAgent()
      this.listeners.delete(listener)
    }
  }

  /** 按当前运行状态提交消息或 Skill，负责运行、入队和 Skill 展开编排。 */
  public async submit(
    input: ApplicationInput,
    images: ImageContentBlock[] = [],
    target: ApplicationQueueTarget = 'steer'
  ): Promise<void> {
    if (input.type === 'message' && this.agent.isRunning) {
      this.enqueueUserMessage(input.text, images, target)
      return
    }
    if (input.type === 'skill' && this.agent.isRunning) {
      await this.queueSkillInvocation(input.name, input.task, images, target)
      return
    }
    await this.submitWhenIdle(input, images)
  }

  /** 空闲时承担并发保护、Skill 展开和正式运行。 */
  private async submitWhenIdle(input: ApplicationInput, images: ImageContentBlock[]): Promise<void> {
    if (this.submitting) throw new Error('Another request is already being submitted.')
    this.submitting = true
    try {
      let content: string
      if (input.type === 'skill') {
        this.notifySkillLoading(true)
        try {
          content = await this.loadSkillContent(input.name, input.task)
        } finally {
          this.notifySkillLoading(false)
        }
      } else {
        content = input.text
      }
      await this.runUserMessage(this.createUserMessage(content, images))
    } finally {
      this.submitting = false
    }
  }

  /** 展开运行中提交的 Skill，并在展开期间本轮结束时降级为普通提交。 */
  private async queueSkillInvocation(
    name: string,
    task: string,
    images: ImageContentBlock[],
    target: ApplicationQueueTarget
  ): Promise<void> {
    const content = await this.loadSkillContent(name, task)
    if (!this.agent.isRunning) {
      await this.runUserMessage(this.createUserMessage(content, images))
      return
    }
    this.enqueueUserMessage(content, images, target)
  }

  /** 展开 Skill 正文并登记可取消句柄，供当前对话中止时取消。 */
  private async loadSkillContent(name: string, task: string): Promise<string> {
    const controller = new AbortController()
    this.pendingSkillLoad = controller
    try {
      const content = await expandSkillInvocation(this.skills, name, task, controller.signal)
      if (controller.signal.aborted) throw new Error('Operation aborted')
      return content
    } finally {
      if (this.pendingSkillLoad === controller) this.pendingSkillLoad = undefined
    }
  }

  /** 确保 session 已创建并通过 Agent 执行一条用户消息。 */
  private async runUserMessage(userMessage: UserMessage): Promise<void> {
    await this.sessions.ensure()
    this.notifyUserMessageSubmitted(userMessage)
    try {
      await this.agent.run(userMessage)
    } finally {
      this.notifyRunFinished()
    }
  }

  /** 按统一消息结构创建用户消息。 */
  private createUserMessage(content: string, images: ImageContentBlock[]): UserMessage {
    return this.agent.createUserMessages(content, images)
  }

  /** 按目标队列把运行中的消息交给 Agent。 */
  private enqueueUserMessage(content: string, images: ImageContentBlock[], target: ApplicationQueueTarget): void {
    const userMessage = this.createUserMessage(content, images)
    if (target === 'steer') this.agent.steer(userMessage)
    else this.agent.followUp(userMessage)
  }

  /** 通知界面空闲提交进入 Skill 正文加载或加载结束。 */
  private notifySkillLoading(loading: boolean): void {
    this.listeners.forEach(listener => listener.onSkillLoadingChanged?.(loading))
  }

  /** 通知界面直接提交的用户消息已经完成 session 准备并即将运行。 */
  private notifyUserMessageSubmitted(message: UserMessage): void {
    this.listeners.forEach(listener => listener.onUserMessageSubmitted?.(message))
  }

  /** 通知界面当前 Agent 回合已经结束。 */
  private notifyRunFinished(): void {
    this.listeners.forEach(listener => listener.onRunFinished?.())
  }

  /** 通知界面 session 已切换并携带新的展示快照。 */
  private notifySessionChanged(session: Session): void {
    this.listeners.forEach(listener => listener.onSessionChanged?.(session))
  }

  /** 手动压缩当前会话并返回是否存在可压缩内容。 */
  public async compact(): Promise<boolean> {
    return await this.agent.compact()
  }

  /** 返回当前模型的标识、名称和推理强度。 */
  public getModelSettings(): ModelSettings {
    return this.agent.getModelSettings()
  }

  /** 返回当前上下文占用和缓存命中率。 */
  public getContextUsage(): ContextUsage {
    return this.agent.getContextUsage()
  }

  /** 返回可选择的模型列表。 */
  public listModels(): readonly ModelInfo[] {
    return this.modelOptions
  }

  /** 校验空闲状态后切换模型并保存用户选择。 */
  public selectModel(id: string): void {
    if (this.agent.isRunning) throw new Error('Cannot switch model while the agent is running.')
    const profile = this.models.find(model => model.id === id)
    if (!profile) throw new Error(`Model "${id}" no longer exists.`)
    this.agent.switchClient(createModelClient(profile))
    try {
      this.saveModelSelection(id)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`Model switched to ${id}, but failed to save selection: ${message}`)
    }
  }

  /** 更新当前模型的推理强度。 */
  public setReasoningEffort(effort: ReasoningEffort): void {
    this.agent.setReasoningEffort(effort)
  }

  /** 返回当前会话的权限模式。 */
  public getPermissionMode(): PermissionMode {
    return this.permissions.getMode()
  }

  /** 校验空闲状态后切换当前会话权限模式。 */
  public setPermissionMode(mode: PermissionMode): void {
    if (this.agent.isRunning) throw new Error('Cannot change permissions while the agent is running.')
    this.permissions.setMode(mode)
  }

  /** 注册或清除 TUI 提供的权限审批处理函数。 */
  public setApprovalHandler(handler?: PermissionApprovalHandler): void {
    this.permissions.setApprovalHandler(handler)
  }

  /** 返回已发现的 Skill 元数据。 */
  public listSkills(): readonly SkillInfo[] {
    return this.skills.list()
  }

  /** 返回 MCP Server 状态快照。 */
  public getMcpStatuses(): readonly McpServerStatus[] {
    return this.mcp.getStatus()
  }

  /** 返回当前 session id。 */
  public currentSessionId(): string | undefined {
    return this.sessions.currentId()
  }

  /** 确保当前已有激活的 session，首次发送消息时按需创建。 */
  public async ensureSession(): Promise<Session> {
    return await this.sessions.ensure()
  }

  /** 列出当前项目的 session。 */
  public async listSessions(): Promise<SessionSummary[]> {
    return await this.sessions.list()
  }

  /** 校验空闲状态后创建并激活新的 session。 */
  public async createSession(): Promise<Session> {
    this.assertSessionChangeAllowed()
    const session = await this.sessions.create()
    this.permissions.resetSession()
    this.notifySessionChanged(session)
    return session
  }

  /** 校验空闲状态后恢复并激活指定 session。 */
  public async resumeSession(id: string): Promise<Session> {
    this.assertSessionChangeAllowed()
    const session = await this.sessions.resume(id)
    this.permissions.resetSession()
    this.permissions.restoreSessionState(session.permissionState)
    this.notifySessionChanged(session)
    return session
  }

  /** 校验空闲状态后 Fork 指定或当前 session。 */
  public async forkSession(id?: string): Promise<Session> {
    this.assertSessionChangeAllowed()
    const session = await this.sessions.fork(id)
    this.permissions.resetSession()
    this.notifySessionChanged(session)
    return session
  }

  /** 删除指定 session，只有删除当前 session 时才要求空闲并切换新会话。 */
  public async deleteSession(id: string): Promise<Session | undefined> {
    if (id === this.sessions.currentId()) this.assertSessionChangeAllowed()
    const replacement = await this.sessions.remove(id)
    if (replacement) {
      this.permissions.resetSession()
      this.notifySessionChanged(replacement)
    }
    return replacement
  }

  /** 运行中禁止切换当前 session。 */
  private assertSessionChangeAllowed(): void {
    if (this.agent.isRunning) throw new Error('Cannot switch session while the agent is running.')
  }

  /** 取出并清空运行中的排队消息，供界面回填编辑器。 */
  public clearQueuedMessages(): UserMessage[] {
    return this.agent.clearQueuedMessages()
  }

  /** 取消待加载 Skill 和当前 Agent 请求。 */
  public abort(): void {
    this.pendingSkillLoad?.abort()
    this.agent.abort()
  }

  /** 中止运行资源并关闭应用服务。 */
  public async shutdown(): Promise<void> {
    this.abort()
    await this.shutdownRuntime()
  }
}

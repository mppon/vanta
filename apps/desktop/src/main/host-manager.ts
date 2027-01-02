import { statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import {
  createVantaHost,
  type ContentBlock,
  NoModelConfiguredError,
  type ApplicationListener,
  type ConversationMessage,
  type PermissionApprovalChoice,
  type PermissionApprovalRequest,
  type Session,
  type VantaApplication,
  type VantaHost
} from 'vanta'
import { forgetWorkspace, rememberWorkspace } from './workspace-store'
import type {
  AppState,
  ApprovalAction,
  ApprovalRequestPayload,
  HostError,
  HostEvent,
  SessionSnapshot,
  SubmitPayload,
  WorkspaceInfo,
  WorkspaceOpenResult
} from '../shared/ipc'

/** 把工具参数整理成可跨 IPC 传输的普通数据。 */
function sanitizeArguments(args: unknown): unknown {
  if (args === undefined || args === null) return null
  if (typeof args === 'string' || typeof args === 'number' || typeof args === 'boolean') return args
  try {
    return JSON.parse(JSON.stringify(args)) as unknown
  } catch {
    return String(args)
  }
}

/** 去掉 Provider 私有数据，保留用户图片供界面展示历史消息。 */
function sanitizeMessage(message: ConversationMessage): ConversationMessage {
  if (message.role === 'assistant') {
    const content: ContentBlock[] = []
    for (const block of message.content) {
      if (block.type === 'provider' || block.type === 'image') continue
      if (block.type === 'thinking') {
        const { providerData: _providerData, ...rest } = block
        content.push(rest)
        continue
      }
      content.push(block)
    }
    const { providerData: _providerData, ...rest } = message
    return { ...rest, content }
  }
  return message
}

/** 生成送往前端的 session 快照。 */
function toSessionSnapshot(session: Session): SessionSnapshot {
  return {
    metadata: { ...session.metadata },
    history: session.history.map(entry => {
      if (entry.type === 'compaction') return { ...entry }
      return { ...entry, message: sanitizeMessage(entry.message) }
    })
  }
}

/** 单个已打开工作区的运行实例，各自持有 host、订阅和审批状态。 */
interface WorkspaceInstance {
  path: string
  info: WorkspaceInfo
  host: VantaHost
  application: VantaApplication
  unsubscribe: () => void
  streamCache: Map<string, string>
  pendingApprovals: Map<string, (choice: PermissionApprovalChoice) => void>
  acceptedWaiters: Set<() => void>
}

/** 工作区未打开时返回的空状态。 */
const EMPTY_STATE: AppState = {
  workspace: null,
  models: [],
  modelSettings: null,
  contextUsage: null,
  permissionMode: null,
  currentSessionId: null
}

/** 在主进程持有多个工作区的 VantaApplication，桥接 IPC 调用和事件流。 */
class HostManager {
  private readonly instances = new Map<string, WorkspaceInstance>()
  private activePath: string | null = null
  private readonly emit: (workspace: string, event: HostEvent) => void

  /** 保存事件发送函数，主进程通过它把事件送到渲染窗口。 */
  constructor(emit: (workspace: string, event: HostEvent) => void) {
    this.emit = emit
  }

  /** 打开指定目录作为工作区，已打开时直接复用并设为当前工作区。 */
  public async openWorkspace(inputPath: string): Promise<WorkspaceOpenResult> {
    const cwd = resolve(inputPath)
    try {
      if (!statSync(cwd).isDirectory()) {
        return { ok: false, error: { code: 'unknown', message: `Not a directory: ${cwd}` } }
      }
    } catch {
      return { ok: false, error: { code: 'unknown', message: `Workspace does not exist: ${cwd}` } }
    }

    const existing = this.instances.get(cwd)
    if (existing) {
      this.activePath = cwd
      await rememberWorkspace(cwd)
      this.emitState(existing)
      return { ok: true, state: this.getState(cwd) }
    }

    try {
      const host = await createVantaHost({
        cwd,
        warn: message => this.emit(cwd, { type: 'notice', kind: 'notice', content: message })
      })
      this.attach(host)
      this.activePath = cwd
      await rememberWorkspace(cwd)
      return { ok: true, state: this.getState(cwd) }
    } catch (error) {
      const failure: HostError = error instanceof NoModelConfiguredError
        ? { code: 'no_model', message: error.message, configPath: error.configPath }
        : { code: 'unknown', message: error instanceof Error ? error.message : String(error) }
      return { ok: false, error: failure }
    }
  }

  /** 创建实例记录、订阅应用事件并注册审批处理器。 */
  private attach(host: VantaHost): WorkspaceInstance {
    const path = resolve(host.cwd)
    const instance: WorkspaceInstance = {
      path,
      info: { path, name: basename(path) || path },
      host,
      application: host.application,
      unsubscribe: () => undefined,
      streamCache: new Map(),
      pendingApprovals: new Map(),
      acceptedWaiters: new Set()
    }
    host.application.setApprovalHandler(request => this.requestApproval(instance, request))
    instance.unsubscribe = host.application.subscribe(this.createListener(instance))
    this.instances.set(path, instance)
    this.emitState(instance)
    return instance
  }

  /** 把应用层回调翻译为统一事件，并对流式文本做增量裁剪。 */
  private createListener(instance: WorkspaceInstance): ApplicationListener {
    const emit = (event: HostEvent): void => this.emit(instance.path, event)
    return {
      onStart: () => {
        instance.streamCache.clear()
        emit({ type: 'run_started' })
      },
      onTexting: (content, blockId) => this.forwardStream(instance, 'text', content, blockId),
      onThinking: (content, blockId) => this.forwardStream(instance, 'thinking', content, blockId),
      onToolCall: (event) => {
        emit({
          type: 'tool_call',
          id: event.id,
          name: event.name,
          arguments: sanitizeArguments(event.arguments)
        })
      },
      onToolStart: (event) => emit({ type: 'tool_start', displayName: event.displayName }),
      onToolResult: (event) => emit({ type: 'tool_result', id: event.id, isError: event.isError }),
      onRetry: (event) => emit({
        type: 'retry',
        attempt: event.attempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
        code: event.code,
        message: event.message
      }),
      onQueueChanged: (queued) => emit({
        type: 'queue_changed',
        queued: {
          steering: queued.steering.map(message => message.content),
          followUp: queued.followUp.map(message => message.content)
        }
      }),
      onUserMessageDequeued: (message) => {
        emit({ type: 'user_dequeued', content: message.content, images: message.images })
        this.emitState(instance)
      },
      onCompacted: () => emit({ type: 'compacted' }),
      onTitleChanged: () => emit({ type: 'sessions_changed' }),
      onUserMessageSubmitted: (message) => {
        emit({ type: 'user_submitted', content: message.content, images: message.images })
        this.emitState(instance)
        this.resolveAcceptedWaiters(instance)
      },
      onRunFinished: () => {
        this.clearPendingApprovals(instance)
        emit({ type: 'run_finished' })
        this.emitState(instance)
      },
      onSessionChanged: (session) => {
        emit({ type: 'session_changed', session: toSessionSnapshot(session) })
        this.emitState(instance)
      }
    }
  }

  /** 把累计文本换算成增量后发送，累计前缀被替换时标记 reset。 */
  private forwardStream(
    instance: WorkspaceInstance,
    kind: 'text' | 'thinking',
    content: string,
    blockId: string | number
  ): void {
    const key = `${kind}:${String(blockId)}`
    const previous = instance.streamCache.get(key) ?? ''
    if (previous === content) return
    const reset = !content.startsWith(previous)
    instance.streamCache.set(key, content)
    this.emit(instance.path, {
      type: kind,
      blockId,
      delta: reset ? content : content.slice(previous.length),
      reset
    })
  }

  /** 把权限审批请求转发给渲染进程，等待用户选择或取消。 */
  private requestApproval(
    instance: WorkspaceInstance,
    request: PermissionApprovalRequest
  ): Promise<PermissionApprovalChoice> {
    return new Promise((resolveChoice) => {
      if (request.signal?.aborted) {
        resolveChoice('deny')
        return
      }
      const payload: ApprovalRequestPayload = {
        id: request.id,
        toolName: request.toolName,
        displayName: request.displayName,
        mode: request.mode,
        action: request.action as ApprovalAction,
        paths: [...request.paths],
        reason: request.reason
      }
      let settled = false
      const finish = (choice: PermissionApprovalChoice): void => {
        if (settled) return
        settled = true
        instance.pendingApprovals.delete(request.id)
        request.signal?.removeEventListener('abort', onAbort)
        resolveChoice(choice)
      }
      const onAbort = (): void => {
        finish('deny')
        this.emit(instance.path, { type: 'approval_cancel', id: request.id })
      }
      request.signal?.addEventListener('abort', onAbort, { once: true })
      instance.pendingApprovals.set(request.id, finish)
      this.emit(instance.path, { type: 'approval_request', request: payload })
    })
  }

  /** 结算指定审批请求，按 id 在所有工作区里查找。 */
  public respondApproval(requestId: string, choice: PermissionApprovalChoice): void {
    for (const instance of this.instances.values()) {
      const finish = instance.pendingApprovals.get(requestId)
      if (finish) {
        finish(choice)
        return
      }
    }
  }

  /** 拒绝指定工作区所有未结算的审批，用于回合结束或关闭工作区。 */
  private clearPendingApprovals(instance: WorkspaceInstance): void {
    const ids = [...instance.pendingApprovals.keys()]
    for (const id of ids) {
      const finish = instance.pendingApprovals.get(id)
      this.emit(instance.path, { type: 'approval_cancel', id })
      finish?.('deny')
    }
  }

  /** 按路径查找工作区实例，未指定路径时回退到当前工作区。 */
  private findInstance(path?: string): WorkspaceInstance | undefined {
    const key = path ? resolve(path) : this.activePath
    return key ? this.instances.get(key) : undefined
  }

  /** 按路径查找工作区实例，找不到时抛出可读错误。 */
  private requireInstance(path?: string): WorkspaceInstance {
    const instance = this.findInstance(path)
    if (!instance) {
      throw new Error(path ? `Workspace is not open: ${path}` : 'No workspace is open.')
    }
    return instance
  }

  /** 返回渲染进程所需的应用状态快照。 */
  public getState(path?: string): AppState {
    const instance = this.findInstance(path)
    if (!instance) return { ...EMPTY_STATE }
    return {
      workspace: { ...instance.info },
      models: [...instance.application.listModels()],
      modelSettings: instance.application.getModelSettings(),
      contextUsage: instance.application.getContextUsage(),
      permissionMode: instance.application.getPermissionMode(),
      currentSessionId: instance.application.currentSessionId() ?? null
    }
  }

  /** 把指定工作区的最新状态推送给渲染进程。 */
  private emitState(instance: WorkspaceInstance): void {
    this.emit(instance.path, { type: 'state', state: this.getState(instance.path) })
  }

  /** 列出指定工作区的 session。 */
  public async listSessions(path?: string) {
    return await this.requireInstance(path).application.listSessions()
  }

  /** 创建并激活新 session。 */
  public async createSession(path?: string): Promise<SessionSnapshot> {
    const session = await this.requireInstance(path).application.createSession()
    return toSessionSnapshot(session)
  }

  /** 恢复指定 session。 */
  public async resumeSession(id: string, path?: string): Promise<SessionSnapshot> {
    const session = await this.requireInstance(path).application.resumeSession(id)
    return toSessionSnapshot(session)
  }

  /** Fork 指定或当前 session。 */
  public async forkSession(id?: string, path?: string): Promise<SessionSnapshot> {
    const session = await this.requireInstance(path).application.forkSession(id)
    return toSessionSnapshot(session)
  }

  /** 删除指定 session，必要时返回替换后的当前 session。 */
  public async deleteSession(id: string, path?: string): Promise<SessionSnapshot | null> {
    const replacement = await this.requireInstance(path).application.deleteSession(id)
    return replacement ? toSessionSnapshot(replacement) : null
  }

  /** 唤醒等待中的提交调用，表示消息已经被应用层接受。 */
  private resolveAcceptedWaiters(instance: WorkspaceInstance): void {
    const waiters = [...instance.acceptedWaiters]
    instance.acceptedWaiters.clear()
    waiters.forEach(resolve => resolve())
  }

  /** 提交用户消息到指定工作区的应用层，只等待消息被接受而不等待整轮运行结束。 */
  public async submit(payload: SubmitPayload, path?: string): Promise<void> {
    const instance = this.requireInstance(path)
    const input = payload.kind === 'skill'
      ? { type: 'skill' as const, name: payload.skillName ?? '', task: payload.text }
      : { type: 'message' as const, text: payload.text }

    let accepted = false
    let waiter: (() => void) | undefined
    const acceptedPromise = new Promise<void>((resolve) => {
      waiter = () => {
        accepted = true
        resolve()
      }
      instance.acceptedWaiters.add(waiter)
    })

    // 整轮运行的耗时不影响本次 IPC，接受之后的失败改用 notice 事件回报。
    const settled = instance.application.submit(input, payload.images, payload.target)
    const outcomePromise = settled.then(
      () => undefined,
      (error: unknown) => {
        if (accepted) {
          this.emit(instance.path, {
            type: 'notice',
            kind: 'error',
            content: error instanceof Error ? error.message : String(error)
          })
          return
        }
        throw error
      }
    )
    // 防止整轮运行失败时产生未处理的 rejection。
    void outcomePromise.catch(() => undefined)

    try {
      await Promise.race([acceptedPromise, outcomePromise])
    } finally {
      if (waiter) instance.acceptedWaiters.delete(waiter)
    }
  }

  /** 返回指定工作区的 Skill 元数据列表。 */
  public listSkills(path?: string) {
    return this.requireInstance(path).application.listSkills().map(skill => ({
      name: skill.name,
      description: skill.description
    }))
  }

  /** 返回指定工作区 MCP 服务当前状态快照。 */
  public getMcpStatuses(path?: string) {
    return this.requireInstance(path).application.getMcpStatuses().map(status => ({
      name: status.name,
      state: status.state,
      tools: [...status.tools],
      ...status.error ? { error: status.error } : {}
    }))
  }

  /** 取消指定工作区的当前运行。 */
  public abort(path?: string): void {
    this.requireInstance(path).application.abort()
  }

  /** 取出并清空指定工作区的排队消息。 */
  public clearQueue(path?: string) {
    return this.requireInstance(path).application.clearQueuedMessages().map((message) => {
      const { images, ...rest } = message
      return images && images.length > 0 ? { ...rest, images: [...images] } : rest
    })
  }

  /** 手动压缩指定工作区的当前会话。 */
  public async compact(path?: string): Promise<boolean> {
    return await this.requireInstance(path).application.compact()
  }

  /** 切换模型并推送新状态。 */
  public selectModel(id: string, path?: string): void {
    const instance = this.requireInstance(path)
    instance.application.selectModel(id)
    this.emitState(instance)
  }

  /** 设置思考强度并推送新状态。 */
  public setEffort(
    effort: Parameters<VantaApplication['setReasoningEffort']>[0],
    path?: string
  ): void {
    const instance = this.requireInstance(path)
    instance.application.setReasoningEffort(effort)
    this.emitState(instance)
  }

  /** 设置权限模式并推送新状态。 */
  public setPermissionMode(
    mode: Parameters<VantaApplication['setPermissionMode']>[0],
    path?: string
  ): void {
    const instance = this.requireInstance(path)
    instance.application.setPermissionMode(mode)
    this.emitState(instance)
  }

  /** 关闭工作区并把它从工作区列表移除，不删除该工作区的 session。 */
  public async removeWorkspace(path: string): Promise<void> {
    const cwd = resolve(path)
    const instance = this.instances.get(cwd)
    if (instance?.application.isRunning) {
      throw new Error('Cannot close a workspace while the agent is running.')
    }
    await forgetWorkspace(cwd)
    await this.closeWorkspace(cwd)
  }

  /** 关闭指定或当前工作区并释放 Agent 与 MCP 资源。 */
  public async closeWorkspace(path?: string): Promise<void> {
    const instance = this.findInstance(path)
    if (!instance) return
    this.clearPendingApprovals(instance)
    this.instances.delete(instance.path)
    instance.unsubscribe()
    instance.streamCache.clear()
    if (this.activePath === instance.path) {
      this.activePath = this.instances.keys().next().value ?? null
    }
    await instance.application.shutdown()
  }

  /** 关闭全部工作区，用于窗口关闭和应用退出。 */
  public async closeAll(): Promise<void> {
    const paths = [...this.instances.keys()]
    for (const path of paths) {
      await this.closeWorkspace(path)
    }
  }
}

export { HostManager }

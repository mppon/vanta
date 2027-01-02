import type {
  ContextUsage,
  ImageContentBlock,
  ModelInfo,
  ModelSettings,
  PermissionApprovalChoice,
  PermissionMode,
  ReasoningEffort,
  SessionHistoryEntry,
  SessionSummary,
  UserMessage
} from 'vanta'

/** 思考强度等级，取值与核心 REASONING_EFFORTS 保持一致。 */
export const EFFORT_OPTIONS: readonly ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']

/** 权限动作的展示枚举，对应核心 PermissionAction。 */
export type ApprovalAction = 'read' | 'write' | 'execute' | 'unknown'

/** 当前打开的工作区信息。 */
export interface WorkspaceInfo {
  path: string
  name: string
}

/** 工作区打开失败时返回给界面的错误。 */
export interface HostError {
  code: 'no_model' | 'unknown'
  message: string
  configPath?: string
}

/** 工作区打开结果。 */
export type WorkspaceOpenResult =
  | { ok: true; state: AppState }
  | { ok: false; canceled: true }
  | { ok: false; canceled?: false; error: HostError }

/** 送到渲染进程的会话快照，已剥离 Provider 私有数据。 */
export interface SessionSnapshot {
  metadata: SessionSummary
  history: SessionHistoryEntry[]
}

/** 应用层状态快照，供顶栏和侧栏展示。 */
export interface AppState {
  workspace: WorkspaceInfo | null
  models: ModelInfo[]
  modelSettings: ModelSettings | null
  contextUsage: ContextUsage | null
  permissionMode: PermissionMode | null
  currentSessionId: string | null
}

/** 需要渲染进程弹窗确认的权限审批请求。 */
export interface ApprovalRequestPayload {
  id: string
  toolName: string
  displayName: string
  mode: PermissionMode
  action: ApprovalAction
  paths: string[]
  reason: string
}

/** 渲染进程提交消息时的参数。 */
export interface SubmitPayload {
  kind: 'message' | 'skill'
  text: string
  skillName?: string
  images: ImageContentBlock[]
  target: 'steer' | 'followUp'
}

/** Skill 元数据快照，用于补全提示。 */
export interface SkillSnapshot {
  name: string
  description: string
}

/** MCP 服务状态快照，供只读状态面板展示。 */
export interface McpServerSnapshot {
  name: string
  state: string
  tools: string[]
  error?: string
}

/** 排队消息的展示快照。 */
export interface QueuedSnapshot {
  steering: string[]
  followUp: string[]
}

/** 主进程推送给渲染进程的全部事件。 */
export type HostEvent =
  | { type: 'run_started' }
  | { type: 'text'; blockId: string | number; delta: string; reset: boolean }
  | { type: 'thinking'; blockId: string | number; delta: string; reset: boolean }
  | { type: 'tool_call'; id: string; name: string; arguments: unknown }
  | { type: 'tool_start'; displayName: string }
  | { type: 'tool_result'; id: string; isError: boolean }
  | { type: 'retry'; attempt: number; maxAttempts: number; delayMs: number; code: string; message: string }
  | { type: 'queue_changed'; queued: QueuedSnapshot }
  | { type: 'user_submitted'; content: string; images?: ImageContentBlock[] }
  | { type: 'user_dequeued'; content: string; images?: ImageContentBlock[] }
  | { type: 'compacted' }
  | { type: 'sessions_changed' }
  | { type: 'run_finished' }
  | { type: 'session_changed'; session: SessionSnapshot }
  | { type: 'state'; state: AppState }
  | { type: 'notice'; kind: 'notice' | 'error'; content: string }
  | { type: 'approval_request'; request: ApprovalRequestPayload }
  | { type: 'approval_cancel'; id: string }

/** 主进程推送给渲染进程的事件，附带所属工作区路径。 */
export interface WorkspaceEvent {
  workspace: string
  event: HostEvent
}

/** preload 暴露给渲染进程的桥接接口。 */
export interface VantaBridge {
  /** 打开系统文件夹选择器并启动选中的工作区。 */
  openWorkspaceFolder(): Promise<WorkspaceOpenResult>
  /** 直接按路径打开一个工作区，已打开时复用它。 */
  openWorkspace(path: string): Promise<WorkspaceOpenResult>
  /** 读取指定或当前应用状态快照。 */
  getState(path?: string): Promise<AppState>
  /** 列出指定工作区的 session。 */
  listSessions(path?: string): Promise<SessionSummary[]>
  /** 创建并激活新的 session。 */
  createSession(path?: string): Promise<SessionSnapshot>
  /** 恢复并激活指定 session。 */
  resumeSession(id: string, path?: string): Promise<SessionSnapshot>
  /** Fork 指定或当前 session。 */
  forkSession(id?: string, path?: string): Promise<SessionSnapshot>
  /** 删除指定 session，必要时返回替换后的当前 session。 */
  deleteSession(id: string, path?: string): Promise<SessionSnapshot | null>
  /** 提交消息，空闲时立即运行，运行中进入队列。 */
  submit(payload: SubmitPayload, path?: string): Promise<void>
  /** 取消指定工作区运行中的请求。 */
  abort(path?: string): Promise<void>
  /** 取出并清空运行中的排队消息。 */
  clearQueue(path?: string): Promise<UserMessage[]>
  /** 手动压缩当前会话。 */
  compact(path?: string): Promise<boolean>
  /** 切换模型。 */
  selectModel(id: string, path?: string): Promise<void>
  /** 设置思考强度。 */
  setEffort(effort: ReasoningEffort, path?: string): Promise<void>
  /** 设置当前会话权限模式。 */
  setPermissionMode(mode: PermissionMode, path?: string): Promise<void>
  /** 返回权限审批选择。 */
  respondApproval(requestId: string, choice: PermissionApprovalChoice): Promise<void>
  /** 返回 MCP 服务当前状态。 */
  getMcpStatuses(path?: string): Promise<McpServerSnapshot[]>
  /** 返回指定工作区已发现的 Skill 元数据。 */
  listSkills(path?: string): Promise<SkillSnapshot[]>
  /** 读取系统剪贴板中的图片。 */
  readClipboardImage(): Promise<{ data: string; mimeType: string } | null>
  /** 用系统默认方式打开外部链接。 */
  openExternal(url: string): Promise<void>
  /** 返回已保存的工作区路径列表。 */
  listWorkspaces(): Promise<string[]>
  /** 关闭工作区并把它从列表移除，保留已有 session。 */
  removeWorkspace(path: string): Promise<void>
  /** 订阅主进程事件，返回取消订阅函数。 */
  onEvent(listener: (event: WorkspaceEvent) => void): () => void
}

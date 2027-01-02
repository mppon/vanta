/** 绑定当前 session 与 Agent，负责新建、恢复和 fork 后的会话切换。 */
import type { ConversationMessage } from '../protocol'
import { SessionManager } from './manager'
import type {
  ForkSessionOptions,
  NewSessionOptions,
  Session,
  SessionCompactionEntry,
  SessionMessageEntry,
  SessionPermissionState,
  SessionSummary
} from './types'

interface SessionAgent {
  getModelSettings(): { id: string }
  switchSession(
    session: SessionAgentPersistence,
    messages?: ConversationMessage[],
    compactionSummary?: string
  ): void
}

interface SessionAgentPersistence {
  id: string
  title?: string
  appendMessage(message: ConversationMessage): Promise<SessionMessageEntry>
  appendCompaction(summary: string, firstKeptEntryId: string): Promise<SessionCompactionEntry>
  setTitle(title: string): Promise<void>
}

/** 协调 SessionManager 与 Agent，负责当前 session 的切换和分支操作。 */
export class SessionController {
  private currentSession?: Session

  /** 初始化会话控制器并绑定 session 存储和 Agent。 */
  constructor(
    private readonly manager: SessionManager,
    private readonly agent: SessionAgent
  ) {}

  /** 返回当前 session id。 */
  public currentId(): string | undefined {
    return this.currentSession?.metadata.id
  }

  /** 返回当前 session 快照。 */
  public current(): Session | undefined {
    return this.currentSession
  }

  /** 列出当前项目可恢复的 session。 */
  public async list(): Promise<SessionSummary[]> {
    return await this.manager.list()
  }

  /** 将当前 session 的权限状态写入持久化存储。 */
  public async savePermissionState(state: SessionPermissionState): Promise<void> {
    const id = this.currentId()
    if (!id) throw new Error('No active session to persist permissions for.')
    await this.manager.savePermissions(id, state)
  }

  /** 确保当前有已激活 session；首次发送消息前按需创建。 */
  public async ensure(): Promise<Session> {
    if (this.currentSession) return this.currentSession
    return await this.create()
  }

  /** 创建并激活一个全新的 session。 */
  public async create(options: NewSessionOptions = {}): Promise<Session> {
    const session = await this.manager.create({
      modelId: this.agent.getModelSettings().id,
      ...options
    })
    this.activate(session)
    return session
  }

  /** 恢复指定 session 并激活其历史消息。 */
  public async resume(id: string): Promise<Session> {
    const session = await this.manager.resume(id)
    this.activate(session)
    return session
  }

  /** Fork 指定或当前 session，并激活新的分支。 */
  public async fork(id?: string, options: ForkSessionOptions = {}): Promise<Session> {
    const sourceId = id ?? this.currentId()
    if (!sourceId) throw new Error('No current session to fork.')
    const session = await this.manager.fork(sourceId, options)
    this.activate(session)
    return session
  }

  /** 删除指定 session，并在删除当前 session 时创建新的空 session。 */
  public async remove(id: string): Promise<Session | undefined> {
    const removingCurrent = id === this.currentId()
    await this.manager.remove(id)
    if (!removingCurrent) return undefined
    return await this.create()
  }

  /** 将 session 绑定到 Agent，并切换消息、entry id 和最近压缩摘要。 */
  private activate(session: Session): void {
    this.currentSession = session
    this.agent.switchSession({
      id: session.metadata.id,
      title: session.metadata.title,
      appendMessage: message => this.manager.appendMessage(session.metadata.id, message),
      setTitle: title => this.manager.setTitle(session.metadata.id, title),
      appendCompaction: (summary, firstKeptEntryId) => this.manager.appendCompaction(
        session.metadata.id,
        summary,
        firstKeptEntryId
      )
    }, session.contextMessages, session.compactionSummary)
  }
}


/** 协调 session 元数据与 transcript，提供会话生命周期操作。 */
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { ConversationMessage } from '../protocol'
import { SessionCatalog } from './catalog'
import { getDefaultSessionDirectory } from './paths'
import { SessionStore } from './store'
import type {
  ForkSessionOptions,
  NewSessionOptions,
  Session,
  SessionCompactionEntry,
  SessionMessageEntry,
  SessionPermissionState,
  SessionStatus,
  SessionSummary
} from './types'
import { messagePreview } from './paths'

export interface SessionManagerOptions {
  cwd?: string
  agentDirectory?: string
  rootDirectory?: string
  catalog?: SessionCatalog
  store?: SessionStore
}

/** 协调 Catalog 和 Store，提供 session 的创建、恢复、追加和分支操作。 */
export class SessionManager {
  readonly catalog: SessionCatalog
  readonly store: SessionStore
  private readonly cwd: string

  /** 初始化 session 元数据目录和 transcript 存储。 */
  constructor(options: SessionManagerOptions = {}) {
    this.cwd = resolve(options.cwd ?? process.cwd())
    const rootDirectory = options.rootDirectory ?? getDefaultSessionDirectory(this.cwd, options.agentDirectory)
    this.catalog = options.catalog ?? new SessionCatalog(rootDirectory)
    this.store = options.store ?? new SessionStore(rootDirectory)
  }

  /** 创建一个全新的空 session。 */
  public async create(options: NewSessionOptions = {}): Promise<Session> {
    const now = Date.now()
    const metadata: SessionSummary = {
      id: randomUUID(),
      cwd: this.cwd,
      createdAt: now,
      updatedAt: now,
      status: 'active',
      preview: '',
      ...options
    }
    await this.catalog.create(metadata)
    try {
      await this.store.create(metadata.id)
    } catch (error) {
      await this.catalog.remove(metadata.id).catch(() => {})
      throw error
    }
    return {
      metadata,
      messages: [],
      history: [],
      contextMessages: [],
      permissionState: { grants: [], unknownTools: [] }
    }
  }

  /** 列出当前项目可恢复的 session。 */
  public async list(): Promise<SessionSummary[]> {
    return await this.catalog.list()
  }

  /** 显式恢复指定 session，不会自动选择最近会话。 */
  public async resume(id: string): Promise<Session> {
    const metadata = await this.catalog.get(id)
    if (!metadata) throw new Error(`Session not found: ${id}`)
    const snapshot = await this.store.readSnapshot(id)
    const permissionState = await this.store.readPermissions(id)
    return { metadata, ...snapshot, permissionState }
  }

  /** 保存指定 session 的会话授权状态。 */
  public async savePermissions(id: string, state: SessionPermissionState): Promise<void> {
    await this.resumeMetadata(id)
    await this.store.writePermissions(id, state)
  }

  /** 追加消息并更新 session 预览和活跃状态。 */
  public async appendMessage(id: string, message: ConversationMessage): Promise<SessionMessageEntry> {
    await this.resumeMetadata(id)
    const entry = await this.store.appendMessage(id, message)
    const preview = messagePreview(message)
    await this.catalog.update(id, {
      ...(preview ? { preview } : {}),
      status: 'active'
    })
    return entry
  }

  /** 追加压缩记录并更新 session 摘要预览。 */
  public async appendCompaction(
    id: string,
    summary: string,
    firstKeptEntryId: string
  ): Promise<SessionCompactionEntry> {
    await this.resumeMetadata(id)
    const entry = await this.store.appendCompaction(id, summary, firstKeptEntryId)
    const preview = messagePreview({ role: 'user', content: summary })
    await this.catalog.update(id, {
      ...(preview ? { preview } : {}),
      status: 'active'
    })
    return entry
  }

  /** 追加状态记录并更新 session 元数据状态。 */
  public async setStatus(id: string, status: SessionStatus): Promise<void> {
    await this.resumeMetadata(id)
    await this.store.appendStatus(id, status)
    await this.catalog.update(id, { status })
  }

  /** 复制指定 session 的消息历史并创建新的分支 session。 */
  public async fork(id: string, options: ForkSessionOptions = {}): Promise<Session> {
    const source = await this.resume(id)
    const fork = await this.create({
      title: options.title ?? (source.metadata.title
        ? `${source.metadata.title} (fork)`
        : source.metadata.preview ? `${source.metadata.preview} (fork)` : 'Fork'),
      modelId: source.metadata.modelId,
      branch: source.metadata.branch
    })

    try {
      await this.store.copy(id, fork.metadata.id)
      const preview = source.messages.map(messagePreview).findLast(Boolean) ?? fork.metadata.preview
      const metadata = await this.catalog.update(fork.metadata.id, {
        ...(preview ? { preview } : {}),
        status: 'active'
      })
      return {
        metadata,
        messages: [...source.messages],
        history: source.history.map(entry => ({ ...entry })),
        contextMessages: source.contextMessages.map(message => ({ ...message })),
        permissionState: { grants: [], unknownTools: [] },
        ...(source.compactionSummary !== undefined
          ? { compactionSummary: source.compactionSummary }
          : {})
      }
    } catch (error) {
      await this.remove(fork.metadata.id).catch(() => {})
      throw error
    }
  }

  /** 删除 session 的 transcript 和元数据。 */
  public async remove(id: string): Promise<void> {
    await this.resumeMetadata(id)
    await this.store.remove(id)
    await this.catalog.remove(id)
  }

  /** 读取 session 元数据并在缺失时抛出错误。 */
  private async resumeMetadata(id: string): Promise<SessionSummary> {
    const metadata = await this.catalog.get(id)
    if (!metadata) throw new Error(`Session not found: ${id}`)
    return metadata
  }
}


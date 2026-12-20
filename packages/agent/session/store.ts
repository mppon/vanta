/** 管理单个 session 的 JSONL transcript、压缩记录和串行化文件写入。 */
import { appendFile, mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { ConversationMessage } from '../protocol'
import {
  assertSessionId,
  getDefaultSessionDirectory,
  isConversationMessage,
  isSessionStatus,
  SESSION_FORMAT_VERSION,
  transcriptPath
} from './paths'
import type {
  SessionCompactionEntry,
  SessionMessageEntry,
  SessionStatus
} from './types'

interface MessageRecord {
  version: number
  type: 'message'
  id: string
  timestamp: number
  message: ConversationMessage
}

interface StatusRecord {
  version: number
  type: 'status'
  timestamp: number
  status: SessionStatus
}

interface CompactionRecord {
  version: number
  type: 'compaction'
  id: string
  timestamp: number
  summary: string
  firstKeptEntryId: string
  message: ConversationMessage
}

type SessionRecord = MessageRecord | StatusRecord | CompactionRecord

/** 负责读写单个 session 的 JSONL transcript。 */
export class SessionStore {
  private readonly rootDirectory: string
  private readonly queues = new Map<string, Promise<void>>()

  /** 初始化 session transcript 目录。 */
  constructor(rootDirectory = getDefaultSessionDirectory()) {
    this.rootDirectory = rootDirectory
  }

  /** 创建一个空的 session transcript。 */
  public async create(id: string): Promise<void> {
    assertSessionId(id)
    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 })
    await writeFile(transcriptPath(this.rootDirectory, id), '', {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx'
    }).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    })
  }

  /** 追加一条统一消息记录并返回它的稳定 entry id。 */
  public async appendMessage(id: string, message: ConversationMessage): Promise<SessionMessageEntry> {
    return await this.enqueue(id, async () => {
      const record: MessageRecord = {
        version: SESSION_FORMAT_VERSION,
        type: 'message',
        id: randomUUID(),
        timestamp: Date.now(),
        message
      }
      await this.appendRecord(id, record)
      return this.toMessageEntry(record)
    })
  }

  /** 追加一条 session 状态记录。 */
  public async appendStatus(id: string, status: SessionStatus): Promise<void> {
    await this.enqueue(id, async () => {
      const record: StatusRecord = {
        version: SESSION_FORMAT_VERSION,
        type: 'status',
        timestamp: Date.now(),
        status
      }
      await this.appendRecord(id, record)
    })
  }

  /** 追加压缩记录并保存摘要的第一条保留消息 id。 */
  public async appendCompaction(
    id: string,
    message: ConversationMessage,
    firstKeptEntryId?: string
  ): Promise<SessionCompactionEntry> {
    return await this.enqueue(id, async () => {
      const entryId = randomUUID()
      const summary = message.role === 'user' ? message.summary ?? message.content : ''
      const record: CompactionRecord = {
        version: SESSION_FORMAT_VERSION,
        type: 'compaction',
        id: entryId,
        timestamp: Date.now(),
        summary,
        firstKeptEntryId: firstKeptEntryId ?? entryId,
        message
      }
      await this.appendRecord(id, record)
      return this.toCompactionEntry(record)
    })
  }

  /** 复制完整 transcript，供 fork 保留 entry id 和压缩边界。 */
  public async copy(sourceId: string, targetId: string): Promise<void> {
    assertSessionId(sourceId)
    assertSessionId(targetId)
    if (sourceId === targetId) throw new Error('Cannot copy a session onto itself.')
    await this.enqueue(sourceId, async () => {
      const source = await readFile(transcriptPath(this.rootDirectory, sourceId), 'utf8')
      await this.enqueue(targetId, async () => {
        await this.writeTextAtomically(transcriptPath(this.rootDirectory, targetId), source)
      })
    })
  }

  /** 读取完整 transcript 消息和当前模型上下文。 */
  public async readSnapshot(id: string): Promise<{
    messages: ConversationMessage[]
    contextMessages: ConversationMessage[]
  }> {
    return await this.enqueue(id, async () => {
      const records = await this.readRecords(id)
      const messages = records
        .filter((record): record is MessageRecord => record.type === 'message')
        .map(record => record.message)
      return {
        messages,
        ...this.buildContextEntries(records)
      }
    })
  }

  /** 读取 transcript 中的完整消息历史。 */
  public async readMessages(id: string): Promise<ConversationMessage[]> {
    return (await this.readSnapshot(id)).messages
  }

  /** 删除指定 session 的 transcript 文件。 */
  public async remove(id: string): Promise<void> {
    assertSessionId(id)
    await unlink(transcriptPath(this.rootDirectory, id)).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    })
  }

  /** 向 transcript 追加一条带版本号的记录。 */
  private async appendRecord(id: string, record: SessionRecord): Promise<void> {
    assertSessionId(id)
    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 })
    await appendFile(transcriptPath(this.rootDirectory, id), `${JSON.stringify(record)}\n`, {
      encoding: 'utf8',
      mode: 0o600
    })
  }

  /** 读取并校验 session transcript 中的全部记录。 */
  private async readRecords(id: string): Promise<SessionRecord[]> {
    assertSessionId(id)
    let source: string
    try {
      source = await readFile(transcriptPath(this.rootDirectory, id), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`Session transcript not found: ${id}`)
      }
      throw error
    }

    const records: SessionRecord[] = []
    for (const [index, line] of source.split(/\r?\n/).entries()) {
      if (!line.trim()) continue
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        throw new Error(`Invalid session record at ${id}:${index + 1}.`)
      }
      if (!value || typeof value !== 'object' || (value as { version?: unknown }).version !== SESSION_FORMAT_VERSION) {
        throw new Error(`Unsupported session record at ${id}:${index + 1}.`)
      }
      const record = value as Partial<SessionRecord>
      if (
        record.type === 'message'
        && typeof (record as Partial<MessageRecord>).id === 'string'
        && isConversationMessage(record.message)
      ) {
        records.push(record as MessageRecord)
      } else if (record.type === 'status' && isSessionStatus(record.status)) {
        records.push(record as StatusRecord)
      } else if (
        record.type === 'compaction'
        && typeof (record as Partial<CompactionRecord>).id === 'string'
        && typeof (record as Partial<CompactionRecord>).summary === 'string'
        && typeof (record as Partial<CompactionRecord>).firstKeptEntryId === 'string'
        && isConversationMessage((record as Partial<CompactionRecord>).message)
      ) {
        records.push(record as CompactionRecord)
      } else {
        throw new Error(`Invalid session record at ${id}:${index + 1}.`)
      }
    }
    return records
  }

  /** 从最新 compaction entry 和保留边界重建模型上下文。 */
  private buildContextEntries(records: SessionRecord[]): {
    contextMessages: ConversationMessage[]
  } {
    const entries = records.filter(
      (record): record is MessageRecord | CompactionRecord => record.type === 'message' || record.type === 'compaction'
    )
    const compactionIndex = entries.findLastIndex(entry => entry.type === 'compaction')
    if (compactionIndex < 0) {
      const messageEntries = entries
        .filter((entry): entry is MessageRecord => entry.type === 'message')
      return {
        contextMessages: messageEntries.map(entry => this.toContextMessage(entry))
      }
    }

    const compaction = entries[compactionIndex] as CompactionRecord
    const firstKeptIndex = compaction.firstKeptEntryId === compaction.id
      ? compactionIndex
      : entries.findIndex(entry => entry.id === compaction.firstKeptEntryId)
    if (firstKeptIndex < 0 || firstKeptIndex > compactionIndex) {
      throw new Error(`Compaction boundary not found: ${compaction.firstKeptEntryId}`)
    }

    const contextMessages: ConversationMessage[] = [this.toContextMessage(compaction)]
    for (const entry of entries.slice(firstKeptIndex, compactionIndex)) {
      if (entry.type === 'message') contextMessages.push(this.toContextMessage(entry))
    }
    for (const entry of entries.slice(compactionIndex + 1)) {
      if (entry.type === 'message') contextMessages.push(this.toContextMessage(entry))
    }
    return { contextMessages }
  }

  /** 将消息记录转换成上下文 entry。 */
  private toMessageEntry(record: MessageRecord): SessionMessageEntry {
    return {
      type: 'message',
      id: record.id,
      message: record.message
    }
  }

  /** 将 transcript 记录转换成带 entry id 的内部上下文消息。 */
  private toContextMessage(record: MessageRecord | CompactionRecord): ConversationMessage {
    return {
      ...record.message,
      entryId: record.id
    }
  }

  /** 将压缩记录转换成上下文 entry。 */
  private toCompactionEntry(record: CompactionRecord): SessionCompactionEntry {
    return {
      type: 'compaction',
      id: record.id,
      summary: record.summary,
      firstKeptEntryId: record.firstKeptEntryId,
      message: record.message
    }
  }

  /** 原子复制文本文件，避免 fork 过程中留下不完整文件。 */
  private async writeTextAtomically(path: string, content: string): Promise<void> {
    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 })
    const temporaryPath = `${path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporaryPath, content, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx'
      })
      await rename(temporaryPath, path)
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => {})
    }
  }

  /** 串行化同一 session 的读写操作，避免记录交错。 */
  private async enqueue<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve()
    const current = previous.then(operation)
    const queued = current.then(() => undefined, () => undefined)
    this.queues.set(id, queued)
    try {
      return await current
    } finally {
      if (this.queues.get(id) === queued) this.queues.delete(id)
    }
  }
}

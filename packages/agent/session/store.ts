/** 管理单个 session 的 JSONL transcript 和串行化文件写入。 */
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
import type { SessionStatus } from './types'

interface MessageRecord {
  version: number
  type: 'message'
  timestamp: number
  message: ConversationMessage
}

interface StatusRecord {
  version: number
  type: 'status'
  timestamp: number
  status: SessionStatus
}

type SessionRecord = MessageRecord | StatusRecord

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

  /** 追加一条统一消息记录。 */
  public async appendMessage(id: string, message: ConversationMessage): Promise<void> {
    await this.enqueue(id, async () => {
      const record: MessageRecord = {
        version: SESSION_FORMAT_VERSION,
        type: 'message',
        timestamp: Date.now(),
        message
      }
      await this.appendRecord(id, record)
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

  /** 原子替换 session 的完整消息 transcript。 */
  public async replaceMessages(id: string, messages: ConversationMessage[]): Promise<void> {
    await this.enqueue(id, async () => {
      assertSessionId(id)
      await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 })
      const temporaryPath = `${transcriptPath(this.rootDirectory, id)}.${randomUUID()}.tmp`
      const records = messages.map<MessageRecord>(message => ({
        version: SESSION_FORMAT_VERSION,
        type: 'message',
        timestamp: Date.now(),
        message
      }))
      try {
        await writeFile(
          temporaryPath,
          records.length > 0 ? `${records.map(record => JSON.stringify(record)).join('\n')}\n` : '',
          { encoding: 'utf8', mode: 0o600, flag: 'wx' }
        )
        await rename(temporaryPath, transcriptPath(this.rootDirectory, id))
      } finally {
        await rm(temporaryPath, { force: true }).catch(() => {})
      }
    })
  }

  /** 读取并校验 JSONL transcript 中的统一消息。 */
  public async readMessages(id: string): Promise<ConversationMessage[]> {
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

    const messages: ConversationMessage[] = []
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
      if (record.type === 'message' && isConversationMessage(record.message)) {
        messages.push(record.message)
      } else if (record.type === 'status' && isSessionStatus(record.status)) {
        continue
      } else {
        throw new Error(`Invalid session record at ${id}:${index + 1}.`)
      }
    }
    return messages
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

  /** 串行化同一 session 的写操作，避免记录交错。 */
  private async enqueue(id: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(id) ?? Promise.resolve()
    const current = previous.then(operation)
    const queued = current.catch(() => {})
    this.queues.set(id, queued)
    try {
      await current
    } finally {
      if (this.queues.get(id) === queued) this.queues.delete(id)
    }
  }
}


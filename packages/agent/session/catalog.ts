/** 管理 session 元数据文件，支持创建、读取、列出、更新和删除。 */
import { mkdir, readFile, readdir, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  assertSessionId,
  getDefaultSessionDirectory,
  metadataPath,
  SESSION_FORMAT_VERSION,
  writeJsonAtomically
} from './paths'
import type { SessionSummary } from './types'

interface StoredMetadata extends SessionSummary {
  version: number
}

/** 管理 session 列表使用的轻量元数据，不读取完整 transcript。 */
export class SessionCatalog {
  private readonly rootDirectory: string

  /** 初始化 session 元数据目录。 */
  constructor(rootDirectory = getDefaultSessionDirectory()) {
    this.rootDirectory = resolve(rootDirectory)
  }

  /** 创建一条 session 元数据记录。 */
  public async create(metadata: SessionSummary): Promise<SessionSummary> {
    assertSessionId(metadata.id)
    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 })
    const path = metadataPath(this.rootDirectory, metadata.id)
    const stored: StoredMetadata = { version: SESSION_FORMAT_VERSION, ...metadata }
    await writeJsonAtomically(path, stored)
    return { ...metadata }
  }

  /** 根据 id 读取 session 元数据，不存在时返回 undefined。 */
  public async get(id: string): Promise<SessionSummary | undefined> {
    assertSessionId(id)
    try {
      const value = JSON.parse(await readFile(metadataPath(this.rootDirectory, id), 'utf8')) as StoredMetadata
      if (value.version !== SESSION_FORMAT_VERSION || value.id !== id) {
        throw new Error(`Invalid session metadata in ${metadataPath(this.rootDirectory, id)}.`)
      }
      return this.toSummary(value)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  /** 列出当前项目的所有 session，并按更新时间倒序排列。 */
  public async list(): Promise<SessionSummary[]> {
    let entries: string[]
    try {
      entries = await readdir(this.rootDirectory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }

    const sessions: SessionSummary[] = []
    for (const entry of entries.filter(name => name.endsWith('.meta.json'))) {
      try {
        const id = entry.slice(0, -'.meta.json'.length)
        const session = await this.get(id)
        if (session) sessions.push(session)
      } catch {
        // 损坏的单个会话不阻止其他会话出现在列表中。
      }
    }
    return sessions.sort((left, right) => right.updatedAt - left.updatedAt)
  }

  /** 更新 session 元数据并刷新更新时间。 */
  public async update(id: string, patch: Partial<Omit<SessionSummary, 'id' | 'createdAt'>>): Promise<SessionSummary> {
    const current = await this.get(id)
    if (!current) throw new Error(`Session not found: ${id}`)
    const updated: SessionSummary = {
      ...current,
      ...patch,
      updatedAt: patch.updatedAt ?? Date.now()
    }
    await writeJsonAtomically(metadataPath(this.rootDirectory, id), {
      version: SESSION_FORMAT_VERSION,
      ...updated
    } satisfies StoredMetadata)
    return updated
  }

  /** 删除指定 session 的元数据文件。 */
  public async remove(id: string): Promise<void> {
    assertSessionId(id)
    await unlink(metadataPath(this.rootDirectory, id)).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    })
  }

  /** 移除内部版本字段和历史遗留字段，返回公开元数据。 */
  private toSummary(value: StoredMetadata): SessionSummary {
    const { version: _version, ...rest } = value
    const { status: _status, ...summary } = rest as SessionSummary & { status?: unknown }
    return summary
  }
}


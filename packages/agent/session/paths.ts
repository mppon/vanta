/** 提供 session 目录、文件路径、数据校验和原子 JSON 写入辅助函数。 */
import { createHash, randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ConversationMessage, ContentBlock } from '../protocol'
import type { SessionStatus } from './types'

export const SESSION_FORMAT_VERSION = 1
const SESSION_ID_PATTERN = /^[0-9a-f-]{36}$/i
const PREVIEW_MAX_LENGTH = 120

/** 根据工作目录生成可读且稳定的 session 项目目录名。 */
function projectDirectoryName(cwd: string): string {
  const normalized = resolve(cwd)
  const readable = normalized
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || 'project'
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 12)
  return `${readable}-${hash}`
}

/** 返回位于 ~/.vanta/agent 下且按工作目录隔离的默认会话目录。 */
export function getDefaultSessionDirectory(
  cwd = process.cwd(),
  agentDirectory = join(homedir(), '.vanta', 'agent')
): string {
  return join(agentDirectory, 'sessions', projectDirectoryName(cwd))
}

/** 生成 session 元数据文件路径。 */
export function metadataPath(rootDirectory: string, id: string): string {
  return join(rootDirectory, `${id}.meta.json`)
}

/** 生成 session JSONL transcript 文件路径。 */
export function transcriptPath(rootDirectory: string, id: string): string {
  return join(rootDirectory, `${id}.jsonl`)
}

/** 生成 session 权限状态文件路径。 */
export function permissionsPath(rootDirectory: string, id: string): string {
  return join(rootDirectory, `${id}.permissions.json`)
}

/** 校验 session id，阻止路径穿越和无效文件名。 */
export function assertSessionId(id: string): void {
  if (!SESSION_ID_PATTERN.test(id)) throw new Error(`Invalid session id: ${id}`)
}

/** 将消息压缩成适合 session 列表展示的预览文本。 */
function trimPreview(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length > PREVIEW_MAX_LENGTH
    ? `${normalized.slice(0, PREVIEW_MAX_LENGTH - 1)}…`
    : normalized
}

/** 从统一消息中提取 session 列表预览。 */
export function messagePreview(message: ConversationMessage): string | undefined {
  if (message.role === 'user') return trimPreview(message.content)
  if (message.role !== 'assistant') return undefined

  const text = message.content
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map(block => block.text)
    .join(' ')
  return text ? trimPreview(text) : undefined
}

/** 检查未知值是否至少具备统一消息的合法 role。 */
export function isConversationMessage(value: unknown): value is ConversationMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const role = (value as { role?: unknown }).role
  return role === 'system' || role === 'user' || role === 'assistant' || role === 'tool'
}

/** 检查未知值是否是合法的 session 状态。 */
export function isSessionStatus(value: unknown): value is SessionStatus {
  return value === 'active'
    || value === 'completed'
    || value === 'interrupted'
    || value === 'failed'
}

/** 通过临时文件和原子替换写入 JSON 元数据。 */
export async function writeJsonAtomically(path: string, value: unknown): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx'
    })
    await rename(temporaryPath, path)
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => {})
  }
}


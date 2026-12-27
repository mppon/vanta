import { createHash } from 'node:crypto'

const MAX_TOOL_NAME_LENGTH = 64

/** 将工具名片段限制为模型和传输层可接受的字符集。 */
export function sanitizeToolNamePart(value: string): string {
  const sanitized = value.replace(/[^a-zA-Z0-9_-]/g, '_')
  return sanitized || 'unnamed'
}

/** 为 MCP 工具生成稳定且唯一的名称；超长或冲突时追加来源哈希。 */
export function allocateMcpToolName(
  serverName: string,
  remoteName: string,
  usedNames: ReadonlySet<string>
): string {
  const serverPart = sanitizeToolNamePart(serverName)
  const toolPart = sanitizeToolNamePart(remoteName)
  const base = `mcp__${serverPart}__${toolPart}`
  const ambiguousBoundary = serverPart.includes('__') || toolPart.includes('__')
  if (!ambiguousBoundary && base.length <= MAX_TOOL_NAME_LENGTH && !usedNames.has(base)) return base

  const digest = createHash('sha256').update(`${serverName}\0${remoteName}`).digest('hex').slice(0, 8)
  const prefixLength = MAX_TOOL_NAME_LENGTH - digest.length - 1
  const truncated = base.slice(0, prefixLength)
  let candidate = `${truncated}_${digest}`
  let counter = 1
  while (usedNames.has(candidate)) {
    const suffix = `_${digest}_${counter}`
    candidate = `${base.slice(0, MAX_TOOL_NAME_LENGTH - suffix.length)}${suffix}`
    counter += 1
  }
  return candidate
}

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'

export type McpServerConfig =
  | { type: 'stdio', command: string, args?: string[], env?: Record<string, string> }
  | { type: 'http', url: string, headers?: Record<string, string> }

export type McpConfigEntry =
  | { name: string, config: McpServerConfig, error?: undefined }
  | { name: string, config?: undefined, error: string }

export interface McpConfigLoadResult {
  servers: McpConfigEntry[]
  errors: string[]
}

/** 校验配置值是否为字符串键值对。 */
function isStringMap(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every(entry => typeof entry === 'string')
}

/** 校验 MCP Server 名称，避免工具名和日志中的歧义。 */
function isValidServerName(name: string): boolean {
  return /^[a-zA-Z0-9_-]+$/.test(name)
}

/** 校验并解析单个 Server 配置，失败时返回不含凭据的错误消息。 */
function parseServerConfig(name: string, entry: unknown): McpServerConfig {
  const label = `MCP server "${name}"`
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`Invalid ${label}: expected an object`)
  }
  const record = entry as Record<string, unknown>
  if (record.type === 'http') {
    if (typeof record.url !== 'string' || !/^https?:\/\//.test(record.url) || !URL.canParse(record.url)) {
      throw new Error(`Invalid ${label}: HTTP server requires a valid http(s) url`)
    }
    if (record.headers !== undefined && !isStringMap(record.headers)) {
      throw new Error(`Invalid ${label}: HTTP headers must be a string map`)
    }
    return {
      type: 'http',
      url: record.url,
      ...(record.headers !== undefined ? { headers: record.headers } : {})
    }
  }
  if (record.type === undefined || record.type === 'stdio') {
    if (typeof record.command !== 'string' || !record.command.trim()) {
      throw new Error(`Invalid ${label}: stdio server requires a command`)
    }
    if (record.args !== undefined
      && (!Array.isArray(record.args) || !record.args.every((arg: unknown) => typeof arg === 'string'))) {
      throw new Error(`Invalid ${label}: stdio args must be a string array`)
    }
    if (record.env !== undefined && !isStringMap(record.env)) {
      throw new Error(`Invalid ${label}: stdio env must be a string map`)
    }
    return {
      type: 'stdio',
      command: record.command,
      ...(record.args !== undefined ? { args: record.args } : {}),
      ...(record.env !== undefined ? { env: record.env } : {})
    }
  }
  throw new Error(`Invalid ${label}: unsupported type "${String(record.type)}"`)
}

/** 读取 MCP 配置并隔离单个 Server 的错误；缺少配置文件时不启用 MCP。 */
export async function loadMcpConfig(
  path = join(homedir(), '.vanta', 'agent', 'mcp.json')
): Promise<McpConfigLoadResult> {
  let content: string
  try {
    content = await readFile(path, 'utf8')
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? (error as { code?: unknown }).code : undefined
    if (code === 'ENOENT') return { servers: [], errors: [] }
    return { servers: [], errors: [`Unable to read MCP config ${path}: ${errorMessage(error)}`] }
  }

  let value: unknown
  try {
    value = JSON.parse(content)
  } catch (error) {
    return { servers: [], errors: [`Invalid JSON in MCP config ${path}: ${errorMessage(error)}`] }
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { servers: [], errors: [`Invalid MCP configuration in ${path}: expected an object`] }
  }
  const record = value as Record<string, unknown>
  const hasServers = 'servers' in record
  const hasMcpServers = 'mcpServers' in record
  if (hasServers === hasMcpServers) {
    return { servers: [], errors: [`Invalid MCP configuration in ${path}: expected exactly one of "servers" or "mcpServers"`] }
  }
  const servers = hasServers ? record.servers : record.mcpServers
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    return { servers: [], errors: [`Invalid MCP servers in ${path}: expected an object`] }
  }

  const entries: McpConfigEntry[] = []
  for (const [name, entry] of Object.entries(servers)) {
    if (!isValidServerName(name)) {
      entries.push({ name, error: `Invalid ${path}: server name may only contain letters, digits, "_" and "-"` })
      continue
    }
    try {
      entries.push({ name, config: parseServerConfig(name, entry) })
    } catch (error) {
      entries.push({ name, error: errorMessage(error) })
    }
  }
  return { servers: entries, errors: [] }
}

/** 显式环境变量引用必须存在；不将凭据写入错误消息。 */
export function resolveEnvironmentReferences(value: string): string {
  return value.replace(/\$\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (_, name: string) => {
    const actual = process.env[name]
    if (actual === undefined) throw new Error(`Missing environment variable ${name} for MCP server`)
    return actual
  })
}

/** 合并 SDK 默认环境和显式配置，并解析环境变量引用。 */
export function resolveMcpEnvironment(env: Record<string, string> = {}): Record<string, string> {
  const resolved = getDefaultEnvironment()
  for (const [key, value] of Object.entries(env)) resolved[key] = resolveEnvironmentReferences(value)
  return resolved
}

/** 提取可读错误文本，避免调用方重复判断错误类型。 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

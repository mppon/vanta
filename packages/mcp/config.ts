import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'

export type McpServerConfig =
  | { type: 'stdio', command: string, args?: string[], env?: Record<string, string> }
  | { type: 'http', url: string, headers?: Record<string, string> }

function isStringMap(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every(entry => typeof entry === 'string')
}

/** 兼容 servers 和 mcpServers；缺少配置文件时不启用 MCP。 */
export function loadMcpConfig(path = join(homedir(), '.vanta', 'agent', 'mcp.json')): Record<string, McpServerConfig> {
  if (!existsSync(path)) return {}
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (('servers' in value) === ('mcpServers' in value))) {
    throw new Error(`Invalid MCP configuration in ${path}`)
  }
  const servers = 'servers' in value ? value.servers : 'mcpServers' in value ? value.mcpServers : undefined
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    throw new Error(`Invalid MCP servers in ${path}`)
  }
  const result: Record<string, McpServerConfig> = {}
  for (const [name, entry] of Object.entries(servers)) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name) || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid MCP server "${name}" in ${path}`)
    }
    if ('type' in entry && entry.type === 'http') {
      if (!('url' in entry) || typeof entry.url !== 'string'
        || !/^https?:\/\//.test(entry.url) || !URL.canParse(entry.url)
        || ('headers' in entry && !isStringMap(entry.headers))) {
        throw new Error(`Invalid HTTP MCP server "${name}" in ${path}`)
      }
      result[name] = { type: 'http', url: entry.url, ...('headers' in entry ? { headers: entry.headers as Record<string, string> } : {}) }
    } else if ((!('type' in entry) || entry.type === 'stdio')
      && 'command' in entry && typeof entry.command === 'string' && entry.command.trim()
      && (!('args' in entry) || (Array.isArray(entry.args) && entry.args.every((arg: unknown) => typeof arg === 'string')))
      && (!('env' in entry) || isStringMap(entry.env))) {
      result[name] = {
        type: 'stdio', command: entry.command,
        ...('args' in entry ? { args: entry.args as string[] } : {}),
        ...('env' in entry ? { env: entry.env as Record<string, string> } : {})
      }
    } else {
      throw new Error(`Invalid MCP server "${name}" in ${path}`)
    }
  }
  return result
}

/** 显式环境变量引用必须存在；不将凭据写入错误消息。 */
export function resolveEnvironmentReferences(value: string): string {
  return value.replace(/\$\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (_, name: string) => {
    const actual = process.env[name]
    if (actual === undefined) throw new Error(`Missing environment variable ${name} for MCP server`)
    return actual
  })
}

export function resolveMcpEnvironment(env: Record<string, string> = {}): Record<string, string> {
  const resolved = getDefaultEnvironment()
  for (const [key, value] of Object.entries(env)) resolved[key] = resolveEnvironmentReferences(value)
  return resolved
}

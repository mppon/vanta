import { McpTool } from '../tool/mcp'
import { errorMessage, loadMcpConfig } from './config'
import { McpServerConnection } from './connection'
import { allocateMcpToolName } from './naming'
import type { McpServerStatus } from './types'

export type { McpServerStatus, McpServerState } from './types'

const DEFAULT_STARTUP_TIMEOUT = 10_000
const DEFAULT_REQUEST_TIMEOUT = 60_000

export interface McpManagerOptions {
  configPath?: string
  startupTimeoutMs?: number
  requestTimeoutMs?: number
}

/** 管理 MCP 配置、并行连接、状态快照、工具命名和关闭流程。 */
export class McpManager {
  private readonly configPath?: string
  private readonly startupTimeoutMs: number
  private readonly requestTimeoutMs: number
  private readonly connections = new Map<string, McpServerConnection>()
  private readonly statuses = new Map<string, McpServerStatus>()
  private readonly toolNames = new Map<string, string>()
  private order: string[] = []
  private startPromise?: Promise<McpTool[]>

  constructor(options: string | McpManagerOptions = {}) {
    const normalized = typeof options === 'string' ? { configPath: options } : options
    this.configPath = normalized.configPath
    this.startupTimeoutMs = normalized.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT
    this.requestTimeoutMs = normalized.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT
  }

  /** 为远程工具分配稳定的唯一名称，并在重连时复用。 */
  private resolveToolName(serverName: string, remoteName: string): string {
    const key = `${serverName}\0${remoteName}`
    const existing = this.toolNames.get(key)
    if (existing) return existing
    const name = allocateMcpToolName(serverName, remoteName, new Set(this.toolNames.values()))
    this.toolNames.set(key, name)
    return name
  }

  /** 更新单个 Server 的状态快照。 */
  private updateStatus(name: string, update: Omit<McpServerStatus, 'name'>): void {
    const status = this.statuses.get(name)
    if (!status) return
    status.state = update.state
    status.tools = [...update.tools]
    if (update.error !== undefined) status.error = update.error
    else delete status.error
  }

  /** 读取配置并并行连接所有有效的 MCP Server；单个失败不影响其他 Server。 */
  start(warn: (message: string) => void = console.warn): Promise<McpTool[]> {
    if (this.startPromise) return this.startPromise
    const promise = this.doStart(warn).finally(() => {
      if (this.startPromise === promise) this.startPromise = undefined
    })
    this.startPromise = promise
    return promise
  }

  /** 执行实际的配置加载和并行连接流程。 */
  private async doStart(warn: (message: string) => void): Promise<McpTool[]> {
    await this.close()
    this.connections.clear()
    this.statuses.clear()
    this.toolNames.clear()
    this.order = []

    const loaded = await loadMcpConfig(this.configPath)
    for (const error of loaded.errors) warn(`MCP config: ${error}`)

    for (const entry of loaded.servers) {
      this.order.push(entry.name)
      if (entry.error) {
        this.statuses.set(entry.name, { name: entry.name, state: 'failed', tools: [], error: entry.error })
        warn(`MCP server ${entry.name} unavailable: ${entry.error}`)
        continue
      }
      this.statuses.set(entry.name, { name: entry.name, state: 'starting', tools: [] })
    }

    const pending: Array<Promise<McpTool[]>> = []
    for (const entry of loaded.servers) {
      if (!entry.config) continue
      const serverName = entry.name
      const connection = new McpServerConnection({
        name: serverName,
        config: entry.config,
        startupTimeoutMs: this.startupTimeoutMs,
        requestTimeoutMs: this.requestTimeoutMs,
        resolveToolName: remoteName => this.resolveToolName(serverName, remoteName),
        onStatus: status => this.updateStatus(serverName, status),
        warn: message => warn(`MCP server ${serverName}: ${message}`)
      })
      this.connections.set(serverName, connection)
      pending.push(connection.connect().catch((error: unknown) => {
        warn(`MCP server ${serverName} unavailable: ${errorMessage(error)}`)
        return []
      }))
    }

    const results = await Promise.all(pending)
    return results.flat()
  }

  /** 返回启动和后续连接状态快照，顺序与配置一致。 */
  getStatus(): McpServerStatus[] {
    return this.order.map(name => {
      const status = this.statuses.get(name)
      if (!status) return { name, state: 'failed', tools: [], error: 'MCP server status unavailable.' }
      return { ...status, tools: [...status.tools] }
    })
  }

  /** 关闭全部连接并阻止后续重连；重复调用保持幂等。 */
  async close(): Promise<void> {
    const connections = [...this.connections.values()]
    this.connections.clear()
    await Promise.allSettled(connections.map(connection => connection.close()))
    for (const status of this.statuses.values()) status.state = 'closed'
  }
}

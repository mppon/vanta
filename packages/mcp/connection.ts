import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CompatibilityCallToolResult } from '@modelcontextprotocol/sdk/types.js'
import Schema from 'typebox/schema'
import { McpTool } from '../tool/mcp'
import type { ToolExecutionContext } from '../tool/base'
import {
  errorMessage,
  resolveEnvironmentReferences,
  resolveMcpEnvironment,
  type McpServerConfig
} from './config'
import type { McpServerStatus } from './types'

export interface McpServerConnectionOptions {
  name: string
  config: McpServerConfig
  startupTimeoutMs: number
  requestTimeoutMs: number
  resolveToolName: (remoteName: string) => string
  onStatus: (status: Omit<McpServerStatus, 'name'>) => void
  warn: (message: string) => void
}

/** 判断错误是否意味着底层连接已断开，而不是普通协议或工具错误。 */
function isConnectionError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error
    ? (error as { code?: unknown }).code
    : undefined
  if (code === -32000) return true
  return /connection closed|not connected|transport closed|ECONNREFUSED|ECONNRESET|EPIPE|fetch failed|socket hang up|terminated/i
    .test(errorMessage(error))
}

/** 管理单个 MCP Server 的连接、工具发现、断线重连和关闭。 */
export class McpServerConnection {
  private client?: Client
  private pendingClient?: Client
  private connected = false
  private closed = false
  private connectPromise?: Promise<McpTool[]>
  private tools: McpTool[] = []
  private toolNames: string[] = []
  private lastError?: string

  constructor(private readonly options: McpServerConnectionOptions) {}

  /** 创建并初始化传输层，失败时清理已创建的客户端。 */
  private createTransport() {
    const { config } = this.options
    if (config.type === 'http') {
      const headers = Object.fromEntries(
        Object.entries(config.headers ?? {})
          .map(([key, value]) => [key, resolveEnvironmentReferences(value)])
      )
      return new StreamableHTTPClientTransport(new URL(config.url), {
        requestInit: { headers }
      })
    }
    return new StdioClientTransport({
      command: config.command,
      args: config.args,
      env: resolveMcpEnvironment(config.env),
      stderr: 'ignore'
    })
  }

  /** 向 Manager 报告当前连接状态和已知工具名。 */
  private emitStatus(state: McpServerStatus['state'], error?: string): void {
    this.options.onStatus({
      state,
      tools: [...this.toolNames],
      ...(error ? { error } : {})
    })
  }

  /** 分页发现工具并校验 Schema，跳过无法注册的工具。 */
  private async discoverTools(client: Client): Promise<McpTool[]> {
    const discovered: McpTool[] = []
    const discoveredNames = new Set<string>()
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, {
        timeout: this.options.startupTimeoutMs
      })
      for (const tool of page.tools) {
        if (discoveredNames.has(tool.name)) {
          this.options.warn(`skipping tool ${tool.name}: duplicate remote tool name`)
          continue
        }
        discoveredNames.add(tool.name)
        try {
          Schema.Compile(tool.inputSchema)
        } catch {
          this.options.warn(`skipping tool ${tool.name}: unsupported input schema`)
          continue
        }
        const name = this.options.resolveToolName(tool.name)
        discovered.push(new McpTool({
          name,
          displayName: `MCP ${this.options.name}: ${tool.name}`,
          description: tool.description ?? `MCP tool ${tool.name} from ${this.options.name}`,
          inputSchema: tool.inputSchema,
          remoteName: tool.name,
          call: (input, context) => this.callTool(tool.name, input, context)
        }))
      }
      if (page.nextCursor && cursors.has(page.nextCursor)) {
        throw new Error('MCP server returned a repeated tools/list cursor')
      }
      if (page.nextCursor) cursors.add(page.nextCursor)
      cursor = page.nextCursor
    } while (cursor)
    return discovered
  }

  /** 关闭已有客户端，准备重新建立连接。 */
  private async disposeClients(): Promise<void> {
    const clients = [this.client, this.pendingClient].filter((client): client is Client => client !== undefined)
    this.client = undefined
    this.pendingClient = undefined
    this.connected = false
    await Promise.allSettled(clients.map(client => client.close()))
  }

  /** 建立连接并发现工具，同一时间的并发连接请求共享同一结果。 */
  private async connectInternal(state: 'starting' | 'reconnecting'): Promise<McpTool[]> {
    if (this.closed) throw new Error(`MCP server ${this.options.name} is closed.`)
    if (this.client && this.connected) return this.tools
    if (this.connectPromise) return await this.connectPromise

    const promise = this.doConnect(state).finally(() => {
      if (this.connectPromise === promise) this.connectPromise = undefined
    })
    this.connectPromise = promise
    return await promise
  }

  /** 执行单次连接流程，并负责失败清理和状态上报。 */
  private async doConnect(state: 'starting' | 'reconnecting'): Promise<McpTool[]> {
    await this.disposeClients()
    if (this.closed) throw new Error(`MCP server ${this.options.name} is closed.`)
    this.emitStatus(state)

    let client: Client | undefined
    try {
      const transport = this.createTransport()
      client = new Client({ name: 'vanta', version: '0.0.1' })
      this.pendingClient = client
      client.onclose = () => {
        if (this.closed || this.client !== client) return
        this.client = undefined
        this.connected = false
        this.lastError = 'Connection closed.'
        this.emitStatus('failed', this.lastError)
      }
      client.onerror = (error) => {
        if (this.client !== client) return
        this.lastError = errorMessage(error)
      }

      await client.connect(transport, { timeout: this.options.startupTimeoutMs })
      if (this.closed) throw new Error(`MCP server ${this.options.name} was closed during startup.`)
      if (this.pendingClient === client) this.pendingClient = undefined
      this.client = client

      const tools = await this.discoverTools(client)
      if (this.closed || this.client !== client) {
        throw new Error(this.lastError ?? `MCP server ${this.options.name} disconnected during startup.`)
      }
      this.tools = tools
      this.toolNames = tools.map(tool => tool.definition.name)
      this.connected = true
      this.lastError = undefined
      this.emitStatus('connected')
      return tools
    } catch (error) {
      if (client) {
        if (this.pendingClient === client) this.pendingClient = undefined
        if (this.client === client) this.client = undefined
        await client.close().catch(() => {})
      }
      this.connected = false
      const message = errorMessage(error)
      this.lastError = message
      if (!this.closed) this.emitStatus('failed', message)
      throw error
    }
  }

  /** 启动阶段建立连接并返回发现的 Vanta 工具。 */
  async connect(): Promise<McpTool[]> {
    return await this.connectInternal('starting')
  }

  /** 在未连接时重建连接，供后续工具调用恢复使用。 */
  private async reconnect(): Promise<void> {
    if (this.closed) throw new Error(`MCP server ${this.options.name} is closed.`)
    await this.connectInternal('reconnecting')
  }

  /** 调用远程工具；连接断开时先重连一次，断线后的失败不自动重试。 */
  async callTool(
    remoteName: string,
    input: Record<string, unknown>,
    context: ToolExecutionContext
  ): Promise<CompatibilityCallToolResult> {
    if (this.closed) throw new Error(`MCP server ${this.options.name} is closed.`)
    if (context.signal?.aborted) throw new Error('Tool execution was cancelled.')
    if (!this.client || !this.connected) await this.reconnect()

    const client = this.client
    if (!client || !this.connected) throw new Error(`MCP server ${this.options.name} is not connected.`)
    try {
      return await client.callTool(
        { name: remoteName, arguments: input },
        undefined,
        { signal: context.signal, timeout: this.options.requestTimeoutMs }
      )
    } catch (error) {
      if (!context.signal?.aborted && isConnectionError(error)) {
        await this.disposeClients()
        this.lastError = errorMessage(error)
        if (!this.closed) this.emitStatus('failed', `Connection lost: ${this.lastError}`)
      }
      throw error
    }
  }

  /** 关闭当前连接并阻止后续重连，保留已发现的工具名用于状态展示。 */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.disposeClients()
    this.emitStatus('closed')
  }
}

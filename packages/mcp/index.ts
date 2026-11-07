import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import Schema from 'typebox/schema'
import { McpTool } from '../tool/mcp'
import { loadMcpConfig, resolveEnvironmentReferences, resolveMcpEnvironment } from './config'

const STARTUP_TIMEOUT = 10_000

/** 启动时的服务发现快照；不包含 URL、请求头或凭据。 */
export interface McpServerStatus {
  name: string
  state: 'connected' | 'failed'
  tools: string[]
}

/** 启动时发现 MCP 工具；断开失败的服务不影响其他服务。 */
export class McpManager {
  private readonly clients: Client[] = []
  private readonly statuses: McpServerStatus[] = []

  constructor(private readonly configPath?: string) {}

  async start(warn: (message: string) => void = console.warn): Promise<McpTool[]> {
    this.statuses.length = 0
    const tools: McpTool[] = []
    const names = new Set<string>()
    for (const [serverName, config] of Object.entries(loadMcpConfig(this.configPath))) {
      let client: Client | undefined
      try {
        const transport = config.type === 'http'
          ? new StreamableHTTPClientTransport(new URL(config.url), {
              requestInit: {
                headers: Object.fromEntries(Object.entries(config.headers ?? {})
                  .map(([key, value]) => [key, resolveEnvironmentReferences(value)]))
              }
            })
          : new StdioClientTransport({
              command: config.command,
              args: config.args,
              env: resolveMcpEnvironment(config.env),
              stderr: 'ignore'
            })
        client = new Client({ name: 'vanta', version: '0.0.1' })
        await client.connect(transport, { timeout: STARTUP_TIMEOUT })
        const serverTools: McpTool[] = []
        const serverNames = new Set<string>()
        const cursors = new Set<string>()
        let cursor: string | undefined
        do {
          const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: STARTUP_TIMEOUT })
          for (const tool of page.tools) {
            const name = `mcp__${serverName}__${tool.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`
            if (name.length > 64 || names.has(name) || serverNames.has(name)) {
              warn(`Skipping MCP tool ${serverName}/${tool.name}: duplicate or invalid tool name.`)
              continue
            }
            try {
              Schema.Compile(tool.inputSchema)
              serverTools.push(new McpTool(client, tool.name, serverName, tool, name))
              serverNames.add(name)
            } catch {
              warn(`Skipping MCP tool ${serverName}/${tool.name}: unsupported input schema.`)
            }
          }
          cursor = page.nextCursor
          if (cursor && cursors.has(cursor)) throw new Error('Repeated tools/list cursor')
          if (cursor) cursors.add(cursor)
        } while (cursor)
        this.clients.push(client)
        tools.push(...serverTools)
        this.statuses.push({ name: serverName, state: 'connected', tools: serverTools.map(tool => tool.definition.name) })
        for (const tool of serverTools) names.add(tool.definition.name)
      } catch (error) {
        this.statuses.push({ name: serverName, state: 'failed', tools: [] })
        warn(`MCP server ${serverName} unavailable: ${error instanceof Error ? error.message : String(error)}`)
        if (client) await client.close().catch(() => {})
      }
    }
    return tools
  }

  getStatus(): McpServerStatus[] {
    return this.statuses.map(status => ({ ...status, tools: [...status.tools] }))
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.clients.splice(0).map(client => client.close()))
  }
}

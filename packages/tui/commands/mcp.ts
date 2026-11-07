import type { McpManager, McpServerStatus } from '../../mcp'
import type { TuiCommand } from './types'

interface McpCommandActions {
  manager: Pick<McpManager, 'getStatus'>
  showStatus(message: string): void
}

function formatServer(status: McpServerStatus): string {
  return status.state === 'failed'
    ? `MCP server ${status.name} failed to connect at startup.`
    : `${status.name} (${status.tools.length} tools):${status.tools.length
      ? `\n${status.tools.map(tool => `- ${tool}`).join('\n')}`
      : ' no tools discovered.'}`
}

/** 与 Skill 一样为各 MCP Server 注册独立命令，不需要输入服务名参数。 */
export function createMcpCommands(actions: McpCommandActions): TuiCommand[] {
  const statuses = actions.manager.getStatus()
  return [
    {
      name: 'mcp',
      description: 'Show MCP server status',
      execute(argumentText) {
        if (argumentText.trim()) {
          actions.showStatus('Choose a server from the /mcp:<server> commands in the slash command list.')
          return
        }
        actions.showStatus(statuses.length === 0
          ? 'No MCP servers configured.'
          : `MCP servers (startup snapshot):\n${statuses.map(status =>
              `- ${status.name}: ${status.state === 'connected'
                ? `connected (${status.tools.length} tools)`
                : 'failed'}`
            ).join('\n')}\nSelect /mcp:<server> from the slash command list to view its tools.`)
      }
    },
    ...statuses.map(status => ({
      name: `mcp:${status.name}`,
      description: status.state === 'connected'
        ? `Show ${status.name} tools (${status.tools.length})`
        : `Show ${status.name} connection status (failed)`,
      execute(argumentText: string) {
        if (argumentText.trim()) {
          actions.showStatus(`/mcp:${status.name} does not accept arguments.`)
          return
        }
        actions.showStatus(formatServer(status))
      }
    }))
  ]
}

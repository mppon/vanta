export type McpServerState = 'starting' | 'connected' | 'reconnecting' | 'failed' | 'closed'

/** MCP Server 的诊断状态；不包含 URL、请求头或凭据。 */
export interface McpServerStatus {
  name: string
  state: McpServerState
  tools: string[]
  error?: string
}

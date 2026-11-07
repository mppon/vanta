import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'
import { DEFAULT_MAX_BYTES, truncateHead } from '../utils/truncate'

/** 将 MCP 工具转成 Vanta 工具，非文本结果显式报错以避免静默丢失。 */
export class McpTool extends BaseTool<Record<string, unknown>> {
  readonly displayName: string
  readonly definition: { name: string, description: string, input_schema: Tool['inputSchema'] }

  constructor(private readonly client: Client, private readonly remoteName: string, serverName: string, tool: Tool, name: string) {
    super()
    this.displayName = `MCP ${serverName}: ${remoteName}`
    this.definition = {
      name,
      description: tool.description ?? `MCP tool ${remoteName} from ${serverName}`,
      input_schema: tool.inputSchema
    }
  }

  async execute(input: Record<string, unknown>, context: ToolExecutionContext = {}): Promise<ToolResult> {
    const result = await this.client.callTool(
      { name: this.remoteName, arguments: input },
      undefined,
      { signal: context.signal, timeout: 60_000 }
    )
    if (!('content' in result) || !Array.isArray(result.content)) {
      return { success: false, content: `MCP tool ${this.remoteName} returned an unsupported task result.` }
    }
    const blocks = result.content as CallToolResult['content']
    if (blocks.some(block => block.type !== 'text')) {
      return { success: false, content: `MCP tool ${this.remoteName} returned non-text content, which is not supported.` }
    }
    const content = blocks.map(block => block.type === 'text' ? block.text : '').join('\n')
      || ('structuredContent' in result && result.structuredContent ? JSON.stringify(result.structuredContent) : '')
    const truncated = truncateHead(content)
    const output = truncated.truncated
      ? `${truncated.firstLineExceedsLimit
        ? Buffer.from(content).subarray(0, DEFAULT_MAX_BYTES).toString('utf8')
        : truncated.content}\n[Truncated MCP result to ${DEFAULT_MAX_BYTES / 1024}KB.]`
      : content
    return { success: !('isError' in result && result.isError === true), content: output }
  }
}

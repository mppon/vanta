import type { CompatibilityCallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { BaseTool, type ToolExecutionContext, type ToolImage, type ToolResult } from '../base'
import type { ToolPermissionRequest } from '../../permission'
import { assertImageSize } from '../../utils/image'
import { DEFAULT_MAX_BYTES, truncateHead } from '../utils/truncate'

export interface McpToolOptions {
  name: string
  displayName: string
  description: string
  inputSchema: Tool['inputSchema']
  remoteName: string
  call: (input: Record<string, unknown>, context: ToolExecutionContext) => Promise<CompatibilityCallToolResult>
}

/** 按 UTF-8 字节上限截断文本，并避免切断多字节字符。 */
function truncateUtf8(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, 'utf8')
  if (buffer.length <= maxBytes) return text
  let end = maxBytes
  while (end > 0 && (buffer[end] & 0xC0) === 0x80) end -= 1
  return buffer.subarray(0, end).toString('utf8')
}

/** 将 MCP 调用结果转换为 Vanta 工具结果，支持文本、图片和结构化内容。 */
function formatCallResult(remoteName: string, result: CompatibilityCallToolResult): ToolResult {
  if (!('content' in result) || !Array.isArray(result.content)) {
    return { success: false, content: `MCP tool ${remoteName} returned an unsupported task result.` }
  }

  const texts: string[] = []
  const images: ToolImage[] = []
  const unsupported: string[] = []
  const supportedImageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
  for (const block of result.content) {
    if (block.type === 'text') {
      texts.push(block.text)
      continue
    }
    if (block.type === 'image') {
      if (!block.data || !supportedImageTypes.has(block.mimeType)) {
        unsupported.push(`image (${block.mimeType || 'unknown'})`)
        continue
      }
      try {
        assertImageSize(Buffer.from(block.data, 'base64'))
      } catch (error) {
        return { success: false, content: error instanceof Error ? error.message : String(error) }
      }
      images.push({ data: block.data, mimeType: block.mimeType })
      continue
    }
    if (block.type === 'resource_link') {
      texts.push(`Resource link: ${block.uri}${block.description ? ` (${block.description})` : ''}`)
      continue
    }
    if (block.type === 'resource') {
      if ('text' in block.resource && typeof block.resource.text === 'string') {
        texts.push(`Resource ${block.resource.uri}:\n${block.resource.text}`)
      } else {
        unsupported.push(`binary resource (${block.resource.uri})`)
      }
      continue
    }
    unsupported.push(block.type)
  }

  if (unsupported.length > 0) {
    return {
      success: false,
      content: `MCP tool ${remoteName} returned unsupported content: ${unsupported.join(', ')}.`
    }
  }

  const structured = 'structuredContent' in result && result.structuredContent
    ? JSON.stringify(result.structuredContent)
    : ''
  const content = texts.join('\n') || structured
  const truncated = truncateHead(content)
  const output = truncated.truncated
    ? `${truncated.firstLineExceedsLimit
      ? truncateUtf8(content, DEFAULT_MAX_BYTES)
      : truncated.content}\n[Truncated MCP result to ${DEFAULT_MAX_BYTES / 1024}KB.]`
    : content
  return {
    success: !('isError' in result && result.isError === true),
    content: output,
    ...(images.length > 0 ? { images } : {})
  }
}

/** 将 MCP 工具转成 Vanta 工具，并格式化文本、图片和结构化结果。 */
export class McpTool extends BaseTool<Record<string, unknown>> {
  readonly displayName: string
  readonly definition: { name: string, description: string, input_schema: Tool['inputSchema'] }

  constructor(private readonly options: McpToolOptions) {
    super()
    this.displayName = options.displayName
    this.definition = {
      name: options.name,
      description: options.description,
      input_schema: options.inputSchema
    }
  }

  /** MCP 工具在两种权限模式下都直接允许。 */
  getPermissionRequest(_input: Record<string, unknown>): ToolPermissionRequest {
    return { kind: 'allow' }
  }

  /** 通过所属连接调用远程工具并转换结果。 */
  async execute(input: Record<string, unknown>, context: ToolExecutionContext = {}): Promise<ToolResult> {
    const result = await this.options.call(input, context)
    return formatCallResult(this.options.remoteName, result)
  }
}

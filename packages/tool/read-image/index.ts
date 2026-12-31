import { constants } from 'node:fs'
import { access as fsAccess, readFile as fsReadFile } from 'node:fs/promises'
import { resolveReadPathAsync } from '../utils/path-utils'
import type { ToolPermissionRequest } from '../../permission'
import { assertImageSize } from '../../utils/image'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'

export interface ReadImageInput {
  path: string
}

export interface ReadImageOperations {
  readFile: (absolutePath: string) => Promise<Buffer>
  access: (absolutePath: string) => Promise<void>
}

export interface ReadImageToolOptions {
  cwd?: string
  operations?: ReadImageOperations
}

const defaultReadImageOperations: ReadImageOperations = {
  readFile: filePath => fsReadFile(filePath),
  access: filePath => fsAccess(filePath, constants.R_OK)
}

/** 读取图片文件并将其作为 base64 图片内容块返回给模型。 */
export class ReadImageTool extends BaseTool<ReadImageInput> {
  readonly displayName = 'Read image'
  readonly canRunInParallel = true
  private readonly cwd: string
  private readonly operations: ReadImageOperations

  readonly definition = {
    name: 'read_image',
    description: 'Read an image file and provide it to the model for visual analysis. Supported formats are PNG, JPEG, GIF, and WebP.',
    input_schema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to the image file to read (relative or absolute)'
        }
      },
      required: ['path']
    }
  }

  /** 初始化图片读取工具及其工作目录。 */
  constructor(options: ReadImageToolOptions = {}) {
    super()
    this.cwd = options.cwd ?? process.cwd()
    this.operations = options.operations ?? defaultReadImageOperations
  }

  /** 将图片读取路径转换为权限检查资源。 */
  async getPermissionRequest(input: ReadImageInput): Promise<ToolPermissionRequest> {
    return {
      kind: 'resources',
      action: 'read',
      resources: [{
        path: await resolveReadPathAsync(input.path, this.cwd),
        action: 'read',
        scope: 'exact'
      }]
    }
  }

  /** 检查取消状态、读取图片并构造统一工具结果。 */
  async execute(input: ReadImageInput, context: ToolExecutionContext = {}): Promise<ToolResult> {
    if (context.signal?.aborted) throw new Error('Operation aborted')

    const mimeType = this.getMimeType(input.path)
    const absolutePath = await resolveReadPathAsync(input.path, this.cwd)
    await this.operations.access(absolutePath)
    if (context.signal?.aborted) throw new Error('Operation aborted')

    const buffer = await this.operations.readFile(absolutePath)
    assertImageSize(buffer)
    if (context.signal?.aborted) throw new Error('Operation aborted')

    return {
      success: true,
      content: `Loaded image ${input.path} (${mimeType}).`,
      images: [{
        data: buffer.toString('base64'),
        mimeType
      }]
    }
  }

  /** 根据扩展名选择 Provider 可识别的图片 MIME 类型。 */
  private getMimeType(filePath: string): string {
    const extension = filePath.toLowerCase().split('.').pop()
    const mimeTypes: Record<string, string> = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp'
    }
    const mimeType = extension ? mimeTypes[extension] : undefined
    if (!mimeType) throw new Error('Unsupported image format. Use PNG, JPEG, GIF, or WebP.')
    return mimeType
  }
}

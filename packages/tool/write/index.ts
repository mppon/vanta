import { mkdir as fsMkdir, writeFile as fsWriteFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'
import type { ToolPermissionRequest } from '../../permission'
import { withFileMutationQueue } from '../utils/file-mutation-queue'
import { resolveToCwd } from '../utils/path-utils'

export interface WriteFileInput {
  path: string
  content: string
}

export interface WriteOperations {
  writeFile: (absolutePath: string, content: string) => Promise<void>
  mkdir: (directory: string) => Promise<void>
}

export interface WriteFileToolOptions {
  cwd?: string
  operations?: WriteOperations
}

const defaultWriteOperations: WriteOperations = {
  writeFile: (filePath, content) => fsWriteFile(filePath, content, 'utf-8'),
  mkdir: directory => fsMkdir(directory, { recursive: true }).then(() => {})
}

/** 创建或完整覆盖文本文件，并自动创建父目录。 */
export class WriteFileTool extends BaseTool<WriteFileInput> {
  readonly displayName = 'Write file'
  private readonly cwd: string
  private readonly operations: WriteOperations

  readonly definition = {
    name: 'write',
    // 将内容写入文件。文件不存在时创建，存在时覆盖，并自动创建父目录。
    description: 'Write content to a file, creating it if needed or overwriting it if it exists; parent directories are created automatically.',
    input_schema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          // 要写入的文件路径（相对路径或绝对路径）
          description: 'Path to the file to write (relative or absolute)'
        },
        content: {
          type: 'string',
          // 要写入文件的内容
          description: 'Content to write to the file'
        }
      },
      required: ['path', 'content']
    }
  }

  constructor(options: WriteFileToolOptions = {}) {
    super()
    this.cwd = options.cwd ?? process.cwd()
    this.operations = options.operations ?? defaultWriteOperations
  }

  /** 将写入目标路径转换为权限检查资源。 */
  getPermissionRequest(input: WriteFileInput): ToolPermissionRequest {
    return {
      kind: 'resources',
      action: 'write',
      resources: [{
        path: resolveToCwd(input.path, this.cwd),
        action: 'write',
        scope: 'exact'
      }]
    }
  }

  async execute(
    input: WriteFileInput,
    context: ToolExecutionContext = {}
  ): Promise<ToolResult> {
    // 将相对路径解析到 cwd；绝对路径保持为绝对路径。
    const absolutePath = resolveToCwd(input.path, this.cwd)
    const directory = dirname(absolutePath)

    // 同一路径的修改按顺序执行，不同路径仍可并行写入。
    return await withFileMutationQueue(absolutePath, async () => {
      // 不在取消监听器中直接 reject，避免文件操作尚未结束时提前释放写入队列。
      const throwIfAborted = (): void => {
        if (context.signal?.aborted) throw new Error('Operation aborted')
      }

      // 开始文件系统操作前先确认任务仍然有效。
      throwIfAborted()

      // 自动创建目标文件所需的全部父目录。
      await this.operations.mkdir(directory)
      throwIfAborted()

      // 创建新文件或完整覆盖已有文件。
      await this.operations.writeFile(absolutePath, input.content)
      throwIfAborted()

      return {
        success: true,
        content: `Successfully wrote ${input.content.length} bytes to ${input.path}`
      }
    })
  }
}

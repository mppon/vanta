import { constants } from 'node:fs'
import { access as fsAccess, readFile as fsReadFile } from 'node:fs/promises'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'
import type { ToolPermissionRequest } from '../../permission'
import { assertIntegerAtLeast } from '../utils/number-validation'
import { resolveReadPathAsync } from '../utils/path-utils'
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateHead,
  type TruncationResult
} from '../utils/truncate'

export interface ReadFileInput {
  path: string
  offset?: number
  limit?: number
}

export interface ReadOperations {
  readFile: (absolutePath: string) => Promise<Buffer>
  access: (absolutePath: string) => Promise<void>
}

export interface ReadFileToolOptions {
  cwd?: string
  operations?: ReadOperations
}

const defaultReadOperations: ReadOperations = {
  readFile: filePath => fsReadFile(filePath),
  access: filePath => fsAccess(filePath, constants.R_OK)
}

/** 读取文本文件，并按照 Pi 的 offset/limit 与截断语义返回内容。 */
export class ReadFileTool extends BaseTool<ReadFileInput> {
  readonly displayName = 'Read file'
  readonly canRunInParallel = true
  private readonly cwd: string
  private readonly operations: ReadOperations

  readonly definition = {
    name: 'read',
    // 读取文本文件内容。输出最多 ${DEFAULT_MAX_LINES} 行或 ${DEFAULT_MAX_BYTES / 1024}KB，以先达到的限制为准；大文件使用 offset/limit 继续读取。需要完整文件时，请持续增加 offset，直到读取完成。
    description:
      `Read a text file. Output is limited to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB, whichever comes first; use offset/limit to continue reading large files. To read the entire file, keep increasing offset until complete.`,
    input_schema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          // 要读取的文件路径（相对路径或绝对路径）
          description: 'Path to the file to read (relative or absolute)'
        },
        offset: {
          type: 'integer',
          minimum: 1,
          maximum: Number.MAX_SAFE_INTEGER,
          // 开始读取的行号，从 1 开始（正整数）
          description: 'Starting line number, beginning at 1 (positive integer)'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: Number.MAX_SAFE_INTEGER,
          // 最多读取的行数（正整数）
          description: 'Maximum number of lines to read (positive integer)'
        }
      },
      required: ['path']
    }
  }

  constructor(options: ReadFileToolOptions = {}) {
    super()
    this.cwd = options.cwd ?? process.cwd()
    this.operations = options.operations ?? defaultReadOperations
  }

  /** 将文件读取路径转换为权限检查资源。 */
  async getPermissionRequest(input: ReadFileInput): Promise<ToolPermissionRequest> {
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

  execute(input: ReadFileInput, context: ToolExecutionContext = {}): Promise<ToolResult> {
    const signal = context.signal

    return new Promise<ToolResult>((resolve, reject) => {
      // 调用开始前先处理已经取消的请求，避免继续访问文件系统。
      if (signal?.aborted) {
        reject(new Error('Operation aborted'))
        return
      }

      // 监听执行期间的取消事件，并保持与 Pi 一致的异常行为。
      let aborted = false
      const onAbort = () => {
        aborted = true
        reject(new Error('Operation aborted'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      void (async () => {
        try {
          assertIntegerAtLeast(input.offset, 'offset', 1)
          assertIntegerAtLeast(input.limit, 'limit', 1)

          // 将相对路径解析到 cwd，同时兼容 Pi 支持的特殊路径写法和文件名变体。
          const absolutePath = await resolveReadPathAsync(input.path, this.cwd)
          if (aborted) return

          // 在读取前确认目标可读；失败时直接向上抛出底层异常。
          await this.operations.access(absolutePath)
          if (aborted) return

          // 一次性读取文件，并按 UTF-8 文本解码；图片和二进制文件不做额外处理。
          const buffer = await this.operations.readFile(absolutePath)
          if (aborted) return

          // 应用 offset、limit 以及行数/字节数截断规则，组装项目所需的 ToolResult。
          const result = this.readText(input, buffer.toString('utf-8'))

          // 执行成功后移除取消监听，返回最终读取结果。
          signal?.removeEventListener('abort', onAbort)
          resolve(result)
        } catch (error) {
          // 执行失败时清理监听；若不是取消导致，则将原始异常继续抛给调用方。
          signal?.removeEventListener('abort', onAbort)
          if (!aborted) reject(error)
        }
      })()
    })
  }

  private readText(input: ReadFileInput, textContent: string): ToolResult {
    const allLines = textContent.split('\n')
    const totalFileLines = allLines.length
    const startLine = input.offset ? Math.max(0, input.offset - 1) : 0
    const startLineDisplay = startLine + 1

    if (startLine >= allLines.length) {
      throw new Error(
        `Offset ${input.offset} is beyond end of file (${allLines.length} lines total)`
      )
    }

    let selectedContent: string
    let userLimitedLines: number | undefined
    if (input.limit !== undefined) {
      const endLine = Math.min(startLine + input.limit, allLines.length)
      selectedContent = allLines.slice(startLine, endLine).join('\n')
      userLimitedLines = endLine - startLine
    } else {
      selectedContent = allLines.slice(startLine).join('\n')
    }

    const truncation = truncateHead(selectedContent)
    const formatted = this.formatOutput({
      path: input.path,
      truncation,
      allLines,
      totalFileLines,
      startLine,
      startLineDisplay,
      userLimitedLines
    })

    return {
      success: true,
      content: formatted.content,
      ...(formatted.includeTruncation
        ? { metadata: { truncation } }
        : {})
    }
  }

  private formatOutput(options: {
    path: string
    truncation: TruncationResult
    allLines: string[]
    totalFileLines: number
    startLine: number
    startLineDisplay: number
    userLimitedLines?: number
  }): { content: string, includeTruncation: boolean } {
    const {
      path,
      truncation,
      allLines,
      totalFileLines,
      startLine,
      startLineDisplay,
      userLimitedLines
    } = options

    if (truncation.firstLineExceedsLimit) {
      const firstLineSize = formatSize(Buffer.byteLength(allLines[startLine] ?? '', 'utf-8'))
      return {
        content:
          `[Line ${startLineDisplay} is ${firstLineSize}, exceeds ${formatSize(DEFAULT_MAX_BYTES)} limit. Use bash: sed -n '${startLineDisplay}p' ${path} | head -c ${DEFAULT_MAX_BYTES}]`,
        includeTruncation: true
      }
    }

    if (truncation.truncated) {
      const endLineDisplay = startLineDisplay + truncation.outputLines - 1
      const nextOffset = endLineDisplay + 1
      const byteLimit = truncation.truncatedBy === 'bytes'
        ? ` (${formatSize(DEFAULT_MAX_BYTES)} limit)`
        : ''
      return {
        content:
          `${truncation.content}\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}${byteLimit}. Use offset=${nextOffset} to continue.]`,
        includeTruncation: true
      }
    }

    if (userLimitedLines !== undefined && startLine + userLimitedLines < allLines.length) {
      const remaining = allLines.length - (startLine + userLimitedLines)
      const nextOffset = startLine + userLimitedLines + 1
      return {
        content:
          `${truncation.content}\n\n[${remaining} more lines in file. Use offset=${nextOffset} to continue.]`,
        includeTruncation: false
      }
    }

    return { content: truncation.content, includeTruncation: false }
  }
}

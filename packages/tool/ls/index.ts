import { readdir as fsReaddir, stat as fsStat } from 'node:fs/promises'
import path from 'node:path'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'
import type { ToolPermissionRequest } from '../../permission'
import { assertIntegerAtLeast } from '../utils/number-validation'
import { pathExists, resolveToCwd } from '../utils/path-utils'
import {
  DEFAULT_MAX_BYTES,
  formatSize,
  truncateHead,
  type TruncationResult
} from '../utils/truncate'

export interface LsInput {
  path?: string
  limit?: number
}

export interface LsOperations {
  exists: (absolutePath: string) => Promise<boolean> | boolean
  stat: (absolutePath: string) => Promise<{ isDirectory: () => boolean }>
    | { isDirectory: () => boolean }
  readdir: (absolutePath: string) => Promise<string[]> | string[]
}

export interface LsToolOptions {
  cwd?: string
  operations?: LsOperations
}

const DEFAULT_LIMIT = 500

const defaultLsOperations: LsOperations = {
  exists: pathExists,
  stat: fsStat,
  readdir: fsReaddir
}

/** 列出目录内容，目录名称以 `/` 结尾。 */
export class LsTool extends BaseTool<LsInput> {
  readonly displayName = 'List directory'
  readonly canRunInParallel = true
  private readonly cwd: string
  private readonly operations: LsOperations

  readonly definition = {
    name: 'ls',
    // 列出目录内容。结果按字母排序，目录以 / 结尾，并包含隐藏文件。输出最多 ${DEFAULT_LIMIT} 项或 ${DEFAULT_MAX_BYTES / 1024}KB，以先达到的限制为准。
    description:
      `List directory contents in alphabetical order, including hidden files; directories end with /. Output is limited to ${DEFAULT_LIMIT} entries or ${DEFAULT_MAX_BYTES / 1024}KB, whichever comes first.`,
    input_schema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          // 要列出的目录，默认为当前目录
          description: 'Directory to list; defaults to the current directory'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: Number.MAX_SAFE_INTEGER,
          // 最多返回的条目数（正整数），默认 ${DEFAULT_LIMIT}
          description: `Maximum number of entries (positive integer); defaults to ${DEFAULT_LIMIT}`
        }
      }
    }
  }

  constructor(options: LsToolOptions = {}) {
    super()
    this.cwd = options.cwd ?? process.cwd()
    this.operations = options.operations ?? defaultLsOperations
  }

  /** 将目录列出路径转换为权限检查资源。 */
  getPermissionRequest(input: LsInput): ToolPermissionRequest {
    return {
      kind: 'resources',
      action: 'read',
      resources: [{
        path: resolveToCwd(input.path || '.', this.cwd),
        action: 'read',
        scope: 'subtree'
      }]
    }
  }

  execute(input: LsInput, context: ToolExecutionContext = {}): Promise<ToolResult> {
    const signal = context.signal

    return new Promise<ToolResult>((resolve, reject) => {
      // 调用开始前先处理已经取消的请求。
      if (signal?.aborted) {
        reject(new Error('Operation aborted'))
        return
      }

      // 执行期间收到取消信号时，按照 Pi 的行为直接拒绝当前调用。
      const onAbort = () => reject(new Error('Operation aborted'))
      signal?.addEventListener('abort', onAbort, { once: true })

      void (async () => {
        try {
          assertIntegerAtLeast(input.limit, 'limit', 1)

          // 将默认路径 `.` 或调用方路径解析到 cwd。
          const directoryPath = resolveToCwd(input.path || '.', this.cwd)
          const effectiveLimit = input.limit ?? DEFAULT_LIMIT

          // 先确认路径存在。
          if (!(await this.operations.exists(directoryPath))) {
            reject(new Error(`Path not found: ${directoryPath}`))
            return
          }

          // 再确认目标是目录。
          const directoryStat = await this.operations.stat(directoryPath)
          if (!directoryStat.isDirectory()) {
            reject(new Error(`Not a directory: ${directoryPath}`))
            return
          }

          // 读取直接子项，并将读取失败转换为 Pi 的错误提示。
          let entries: string[]
          try {
            entries = await this.operations.readdir(directoryPath)
          } catch (error: any) {
            reject(new Error(`Cannot read directory: ${error.message}`))
            return
          }

          // 按不区分大小写的字母顺序排序，隐藏文件也保留在结果中。
          entries.sort((left, right) =>
            left.toLowerCase().localeCompare(right.toLowerCase()))

          // 逐项检查类型；目录追加 `/`，无法 stat 的条目直接跳过。
          const results: string[] = []
          let entryLimitReached = false
          for (const entry of entries) {
            if (results.length >= effectiveLimit) {
              entryLimitReached = true
              break
            }

            const fullPath = path.join(directoryPath, entry)
            let suffix = ''
            try {
              const entryStat = await this.operations.stat(fullPath)
              if (entryStat.isDirectory()) suffix = '/'
            } catch {
              continue
            }
            results.push(entry + suffix)
          }

          signal?.removeEventListener('abort', onAbort)

          if (results.length === 0) {
            resolve({ success: true, content: '(empty directory)' })
            return
          }

          // 条目数已经单独限制，因此这里只应用 Pi 的 50KB 字节截断。
          const truncation = truncateHead(results.join('\n'), {
            maxLines: Number.MAX_SAFE_INTEGER
          })
          let output = truncation.content
          const metadata: {
            entryLimitReached?: number
            truncation?: TruncationResult
          } = {}
          const notices: string[] = []

          if (entryLimitReached) {
            notices.push(
              `${effectiveLimit} entries limit reached. Use limit=${effectiveLimit * 2} for more`
            )
            metadata.entryLimitReached = effectiveLimit
          }
          if (truncation.truncated) {
            notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`)
            metadata.truncation = truncation
          }
          if (notices.length > 0) {
            output += `\n\n[${notices.join('. ')}]`
          }

          resolve({
            success: true,
            content: output,
            ...(Object.keys(metadata).length > 0 ? { metadata } : {})
          })
        } catch (error) {
          signal?.removeEventListener('abort', onAbort)
          reject(error)
        }
      })()
    })
  }
}

import { spawn } from 'node:child_process'
import { readFile as fsReadFile, stat as fsStat } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'
import type { ToolPermissionRequest } from '../../permission'
import { resolveToCwd } from '../utils/path-utils'
import { ensureRipgrep } from '../utils/managed-tool-manager'
import { assertIntegerAtLeast } from '../utils/number-validation'
import {
  DEFAULT_MAX_BYTES,
  formatSize,
  GREP_MAX_LINE_LENGTH,
  truncateHead,
  truncateLine,
  type TruncationResult
} from '../utils/truncate'

export interface GrepInput {
  pattern: string
  path?: string
  glob?: string
  ignoreCase?: boolean
  literal?: boolean
  context?: number
  limit?: number
}

export interface GrepOperations {
  isDirectory: (absolutePath: string) => Promise<boolean> | boolean
  readFile: (absolutePath: string) => Promise<string> | string
}

export interface GrepToolOptions {
  cwd?: string
  operations?: GrepOperations
}

interface GrepMatch {
  filePath: string
  lineNumber: number
  lineText?: string
}

const DEFAULT_LIMIT = 100

const defaultGrepOperations: GrepOperations = {
  isDirectory: async filePath => (await fsStat(filePath)).isDirectory(),
  readFile: filePath => fsReadFile(filePath, 'utf-8')
}

/** 使用 ripgrep 搜索文件内容，并返回路径、行号和匹配行。 */
export class GrepTool extends BaseTool<GrepInput> {
  readonly displayName = 'Search content'
  readonly canRunInParallel = true
  private readonly cwd: string
  private readonly customOperations?: GrepOperations

  readonly definition = {
    name: 'grep',
    // 搜索文件内容并返回匹配路径和行号，遵循 .gitignore。输出最多 ${DEFAULT_LIMIT} 个匹配或 ${DEFAULT_MAX_BYTES / 1024}KB；超过 ${GREP_MAX_LINE_LENGTH} 字符的单行会被截断。
    description:
      `Search file contents and return matching paths and line numbers, respecting .gitignore. Output is limited to ${DEFAULT_LIMIT} matches or ${DEFAULT_MAX_BYTES / 1024}KB; lines longer than ${GREP_MAX_LINE_LENGTH} characters are truncated.`,
    input_schema: {
      type: 'object',
      properties: {
        pattern: {
          type: 'string',
          // 搜索表达式，可以是正则表达式或普通文本
          description: 'Search pattern, either a regular expression or plain text'
        },
        path: {
          type: 'string',
          // 搜索目录或文件，默认为当前目录
          description: 'File or directory to search; defaults to the current directory'
        },
        glob: {
          type: 'string',
          // 文件 glob 过滤条件，例如 '*.ts' 或 '**/*.spec.ts'
          description: "File glob filter, e.g. '*.ts' or '**/*.spec.ts'"
        },
        ignoreCase: {
          type: 'boolean',
          // 是否忽略大小写，默认 false
          description: 'Whether to ignore case; defaults to false'
        },
        literal: {
          type: 'boolean',
          // 是否将 pattern 作为普通字符串而不是正则表达式，默认 false
          description: 'Treat pattern as a literal string instead of a regular expression; defaults to false'
        },
        context: {
          type: 'integer',
          minimum: 0,
          maximum: Number.MAX_SAFE_INTEGER,
          // 每个匹配前后展示的上下文行数（非负整数），默认 0
          description: 'Number of context lines before and after each match (non-negative integer); defaults to 0'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: Number.MAX_SAFE_INTEGER,
          // 最多返回的匹配数（正整数），默认 ${DEFAULT_LIMIT}
          description: `Maximum number of matches (positive integer); defaults to ${DEFAULT_LIMIT}`
        }
      },
      required: ['pattern']
    }
  }

  constructor(options: GrepToolOptions = {}) {
    super()
    this.cwd = options.cwd ?? process.cwd()
    this.customOperations = options.operations
  }

  /** 将搜索路径转换为权限检查资源。 */
  getPermissionRequest(input: GrepInput): ToolPermissionRequest {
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

  execute(input: GrepInput, context: ToolExecutionContext = {}): Promise<ToolResult> {
    const signal = context.signal

    return new Promise<ToolResult>((resolve, reject) => {
      // 调用开始前先处理已经取消的请求。
      if (signal?.aborted) {
        reject(new Error('Operation aborted'))
        return
      }

      let settled = false
      let stopChildProcess: (() => void) | undefined
      let closeLineReader: (() => void) | undefined
      /** 确保子进程的 error、close 和外层异常只结算一次 Promise。 */
      const settle = (operation: () => void): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        closeLineReader?.()
        operation()
      }
      /** 从准备阶段起响应取消，避免异步检查结束后继续启动搜索。 */
      const onAbort = (): void => {
        stopChildProcess?.()
        settle(() => reject(new Error('Operation aborted')))
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      void (async () => {
        try {
          assertIntegerAtLeast(input.context, 'context', 0)
          assertIntegerAtLeast(input.limit, 'limit', 1)

          // 优先使用已有 ripgrep，缺失时尝试下载 Pi 同样使用的工具。
          const ripgrepPath = await ensureRipgrep()
          if (settled) return
          if (!ripgrepPath) {
            settle(() => reject(
              new Error('ripgrep (rg) is not available and could not be downloaded')
            ))
            return
          }

          const searchPath = resolveToCwd(input.path || '.', this.cwd)
          const operations = this.customOperations ?? defaultGrepOperations
          let isDirectory: boolean
          try {
            isDirectory = await operations.isDirectory(searchPath)
          } catch {
            settle(() => reject(new Error(`Path not found: ${searchPath}`)))
            return
          }
          if (settled) return

          const contextValue = input.context ?? 0
          const effectiveLimit = input.limit ?? DEFAULT_LIMIT

          /** 将 ripgrep 路径格式化为相对搜索目录的 POSIX 路径或文件名。 */
          const formatPath = (filePath: string): string => {
            if (isDirectory) {
              const relativePath = path.relative(searchPath, filePath)
              if (relativePath && !relativePath.startsWith('..')) {
                return relativePath.replace(/\\/g, '/')
              }
            }
            return path.basename(filePath)
          }

          const fileCache = new Map<string, string[]>()
          /** 读取并缓存上下文行；读取失败时返回空数组。 */
          const getFileLines = async (filePath: string): Promise<string[]> => {
            let lines = fileCache.get(filePath)
            if (!lines) {
              try {
                const content = await operations.readFile(filePath)
                lines = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
              } catch {
                lines = []
              }
              fileCache.set(filePath, lines)
            }
            return lines
          }

          const args = ['--json', '--line-number', '--color=never', '--hidden']
          if (input.ignoreCase) args.push('--ignore-case')
          if (input.literal) args.push('--fixed-strings')
          if (input.glob) args.push('--glob', input.glob)
          args.push('--', input.pattern, searchPath)

          // 启动 ripgrep 并逐行解析 JSON 事件，达到匹配上限时提前终止。
          const child = spawn(ripgrepPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
          const lineReader = createInterface({ input: child.stdout })
          let stderr = ''
          let matchCount = 0
          let matchLimitReached = false
          let linesTruncated = false
          let killedDueToLimit = false
          const outputLines: string[] = []
          const matches: GrepMatch[] = []

          closeLineReader = () => lineReader.close()

          /** 停止 ripgrep，并记录是否因为达到匹配上限。 */
          const stopChild = (dueToLimit = false): void => {
            if (!child.killed) {
              killedDueToLimit = dueToLimit
              child.kill()
            }
          }
          stopChildProcess = () => stopChild()
          child.stderr.on('data', chunk => {
            stderr += chunk.toString()
          })

          /** 读取匹配行的上下文，并按 grep 输出格式生成一个结果块。 */
          const formatBlock = async (
            filePath: string,
            lineNumber: number
          ): Promise<string[]> => {
            const relativePath = formatPath(filePath)
            const lines = await getFileLines(filePath)
            if (!lines.length) {
              return [`${relativePath}:${lineNumber}: (unable to read file)`]
            }

            const block: string[] = []
            const start = contextValue > 0
              ? Math.max(1, lineNumber - contextValue)
              : lineNumber
            const end = contextValue > 0
              ? Math.min(lines.length, lineNumber + contextValue)
              : lineNumber
            for (let current = start; current <= end; current += 1) {
              const lineText = lines[current - 1] ?? ''
              const sanitized = lineText.replace(/\r/g, '')
              const { text, wasTruncated } = truncateLine(sanitized)
              if (wasTruncated) linesTruncated = true
              if (current === lineNumber) {
                block.push(`${relativePath}:${current}: ${text}`)
              } else {
                block.push(`${relativePath}-${current}- ${text}`)
              }
            }
            return block
          }

          // 先流式收集匹配，等 ripgrep 退出后再异步读取上下文。
          lineReader.on('line', line => {
            if (!line.trim() || matchCount >= effectiveLimit) return
            let event: any
            try {
              event = JSON.parse(line)
            } catch {
              return
            }
            if (event.type !== 'match') return

            matchCount += 1
            const filePath = event.data?.path?.text
            const lineNumber = event.data?.line_number
            const lineText = event.data?.lines?.text
            if (filePath && typeof lineNumber === 'number') {
              matches.push({ filePath, lineNumber, lineText })
            }
            if (matchCount >= effectiveLimit) {
              matchLimitReached = true
              stopChild(true)
            }
          })

          child.on('error', error => {
            settle(() => reject(new Error(`Failed to run ripgrep: ${error.message}`)))
          })

          child.on('close', async code => {
            stopChildProcess = undefined
            closeLineReader?.()
            closeLineReader = undefined
            if (settled) return
            if (!killedDueToLimit && code !== 0 && code !== 1) {
              const errorMessage = stderr.trim() || `ripgrep exited with code ${code}`
              settle(() => reject(new Error(errorMessage)))
              return
            }
            if (matchCount === 0) {
              settle(() => resolve({ success: true, content: 'No matches found' }))
              return
            }

            // 没有上下文时直接使用 rg 返回的行；需要上下文时读取原文件。
            for (const match of matches) {
              if (settled) return
              if (contextValue === 0 && match.lineText !== undefined) {
                const relativePath = formatPath(match.filePath)
                const sanitized = match.lineText
                  .replace(/\r\n/g, '\n')
                  .replace(/\r/g, '')
                  .replace(/\n$/, '')
                const { text, wasTruncated } = truncateLine(sanitized)
                if (wasTruncated) linesTruncated = true
                outputLines.push(`${relativePath}:${match.lineNumber}: ${text}`)
              } else {
                outputLines.push(...await formatBlock(match.filePath, match.lineNumber))
              }
            }
            if (settled) return

            // 匹配数已经单独限制，因此这里只应用 50KB 字节截断。
            const truncation = truncateHead(outputLines.join('\n'), {
              maxLines: Number.MAX_SAFE_INTEGER
            })
            let output = truncation.content
            const metadata: {
              matchLimitReached?: number
              truncation?: TruncationResult
              linesTruncated?: boolean
            } = {}
            const notices: string[] = []

            if (matchLimitReached) {
              notices.push(
                `${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`
              )
              metadata.matchLimitReached = effectiveLimit
            }
            if (truncation.truncated) {
              notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`)
              metadata.truncation = truncation
            }
            if (linesTruncated) {
              notices.push(
                `Some lines truncated to ${GREP_MAX_LINE_LENGTH} chars. Use read tool to see full lines`
              )
              metadata.linesTruncated = true
            }
            if (notices.length > 0) output += `\n\n[${notices.join('. ')}]`

            settle(() => resolve({
              success: true,
              content: output,
              ...(Object.keys(metadata).length > 0 ? { metadata } : {})
            }))
          })
        } catch (error) {
          settle(() => reject(error))
        }
      })()
    })
  }
}

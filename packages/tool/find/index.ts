import { spawn } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'
import type { ToolPermissionRequest } from '../../permission'
import { ensureFd } from '../utils/managed-tool-manager'
import { assertIntegerAtLeast } from '../utils/number-validation'
import { pathExists, resolveToCwd } from '../utils/path-utils'
import {
  DEFAULT_MAX_BYTES,
  formatSize,
  truncateHead,
  type TruncationResult
} from '../utils/truncate'

type FindPathModule = Pick<typeof path, 'sep' | 'isAbsolute' | 'relative'>

/** 将 find 结果转换为相对搜索根目录的 POSIX 路径，并保留目录结尾的 `/`。 */
export function relativizeFindResultPath(
  resultPath: string,
  searchPath: string,
  pathModule: FindPathModule = path
): string {
  const hadTrailingSeparator = resultPath.endsWith(pathModule.sep)
    || (pathModule.sep === '\\' && resultPath.endsWith('/'))
  const relativePath = pathModule.isAbsolute(resultPath)
    ? pathModule.relative(searchPath, resultPath)
    : resultPath
  const posixPath = relativePath.split(pathModule.sep).join('/')
  return hadTrailingSeparator && !posixPath.endsWith('/')
    ? `${posixPath}/`
    : posixPath
}

export interface FindInput {
  pattern: string
  path?: string
  limit?: number
}

export interface FindOperations {
  exists: (absolutePath: string) => Promise<boolean> | boolean
  glob: (
    pattern: string,
    cwd: string,
    options: { ignore: string[], limit: number }
  ) => Promise<string[]> | string[]
}

export interface FindToolOptions {
  cwd?: string
  operations?: FindOperations
}

const DEFAULT_LIMIT = 1_000

/** 使用 glob 模式查找文件，并返回相对搜索目录的路径。 */
export class FindTool extends BaseTool<FindInput> {
  readonly displayName = 'Find files'
  readonly canRunInParallel = true
  private readonly cwd: string
  private readonly customOperations?: FindOperations

  readonly definition = {
    name: 'find',
    // 通过 glob 模式查找文件，返回相对搜索目录的匹配路径并遵循 .gitignore。输出最多 ${DEFAULT_LIMIT} 项或 ${DEFAULT_MAX_BYTES / 1024}KB，以先达到的限制为准。
    description:
      `Find files by glob pattern, returning paths relative to the search directory while respecting .gitignore. Output is limited to ${DEFAULT_LIMIT} entries or ${DEFAULT_MAX_BYTES / 1024}KB, whichever comes first.`,
    input_schema: {
      type: 'object',
      properties: {
        pattern: {
          type: 'string',
          // 文件 glob 模式，例如 '*.ts'、'**/*.json' 或 'src/**/*.spec.ts'
          description: "File glob pattern, e.g. '*.ts', '**/*.json', or 'src/**/*.spec.ts'"
        },
        path: {
          type: 'string',
          // 搜索目录，默认为当前目录
          description: 'Directory to search; defaults to the current directory'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: Number.MAX_SAFE_INTEGER,
          // 最多返回的结果数（正整数），默认 ${DEFAULT_LIMIT}
          description: `Maximum number of results (positive integer); defaults to ${DEFAULT_LIMIT}`
        }
      },
      required: ['pattern']
    }
  }

  constructor(options: FindToolOptions = {}) {
    super()
    this.cwd = options.cwd ?? process.cwd()
    this.customOperations = options.operations
  }

  /** 将搜索目录转换为权限检查资源。 */
  getPermissionRequest(input: FindInput): ToolPermissionRequest {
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

  execute(input: FindInput, context: ToolExecutionContext = {}): Promise<ToolResult> {
    const signal = context.signal

    return new Promise<ToolResult>((resolve, reject) => {
      // 调用开始前先处理已经取消的请求。
      if (signal?.aborted) {
        reject(new Error('Operation aborted'))
        return
      }

      let settled = false
      let stopChild: (() => void) | undefined

      /** 确保取消、子进程事件和外层异常只结算一次 Promise。 */
      const settle = (operation: () => void): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        stopChild = undefined
        operation()
      }

      /** 收到取消信号时停止 fd，并拒绝当前调用。 */
      const onAbort = (): void => {
        stopChild?.()
        settle(() => reject(new Error('Operation aborted')))
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      void (async () => {
        try {
          assertIntegerAtLeast(input.limit, 'limit', 1)

          const searchPath = resolveToCwd(input.path || '.', this.cwd)
          const effectiveLimit = input.limit ?? DEFAULT_LIMIT

          // 提供自定义 glob 操作时不启动 fd，直接使用调用方的搜索后端。
          if (this.customOperations) {
            if (!(await this.customOperations.exists(searchPath))) {
              settle(() => reject(new Error(`Path not found: ${searchPath}`)))
              return
            }
            if (signal?.aborted) {
              settle(() => reject(new Error('Operation aborted')))
              return
            }

            const results = await this.customOperations.glob(input.pattern, searchPath, {
              ignore: ['**/node_modules/**', '**/.git/**'],
              limit: effectiveLimit
            })
            if (signal?.aborted) {
              settle(() => reject(new Error('Operation aborted')))
              return
            }
            if (results.length === 0) {
              settle(() => resolve({
                success: true,
                content: 'No files found matching pattern'
              }))
              return
            }

            const relativized = results.map(result =>
              relativizeFindResultPath(result, searchPath))
            settle(() => resolve(this.formatResults(
              relativized,
              effectiveLimit,
              false
            )))
            return
          }

          // 默认使用 fd；缺失时按照 Pi 的方式尝试下载安装。
          const fdPath = await ensureFd()
          if (signal?.aborted) {
            settle(() => reject(new Error('Operation aborted')))
            return
          }
          if (!fdPath) {
            settle(() => reject(new Error('fd is not available and could not be downloaded')))
            return
          }

          const args = ['--glob', '--color=never', '--hidden']

          // 非 Git 仓库中启用 --no-require-git，仍然读取当前目录的 ignore 规则。
          let insideGitRepository = false
          for (let current = searchPath; ; ) {
            if (await pathExists(path.join(current, '.git'))) {
              insideGitRepository = true
              break
            }
            const parent = path.dirname(current)
            if (parent === current) break
            current = parent
          }
          if (!insideGitRepository) args.push('--no-require-git')
          args.push('--max-results', String(effectiveLimit))

          // 包含路径分隔符的 glob 使用 full-path，并补齐 fd 对绝对候选路径的前缀。
          let effectivePattern = input.pattern
          if (input.pattern.includes('/')) {
            args.push('--full-path')
            if (
              !input.pattern.startsWith('/')
              && !input.pattern.startsWith('**/')
              && input.pattern !== '**'
            ) {
              effectivePattern = `**/${input.pattern}`
            }
            if (process.platform === 'win32') {
              effectivePattern = effectivePattern.replaceAll('/', String.raw`[/\\]`)
            }
          }
          args.push('--', effectivePattern, searchPath)

          // 启动 fd 并逐行收集路径结果。
          const child = spawn(fdPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
          const lineReader = createInterface({ input: child.stdout })
          let stderr = ''
          const lines: string[] = []

          stopChild = () => {
            if (!child.killed) child.kill()
          }

          /** 关闭 fd 标准输出的行读取器。 */
          const cleanup = (): void => {
            lineReader.close()
          }

          child.stderr.on('data', chunk => {
            stderr += chunk.toString()
          })
          lineReader.on('line', line => {
            lines.push(line)
          })

          child.on('error', error => {
            cleanup()
            settle(() => reject(new Error(`Failed to run fd: ${error.message}`)))
          })

          child.on('close', code => {
            cleanup()
            if (signal?.aborted) {
              settle(() => reject(new Error('Operation aborted')))
              return
            }

            const output = lines.join('\n')
            if (code !== 0) {
              const errorMessage = stderr.trim() || `fd exited with code ${code}`
              if (!output) {
                settle(() => reject(new Error(errorMessage)))
                return
              }
            }
            if (!output) {
              settle(() => resolve({
                success: true,
                content: 'No files found matching pattern'
              }))
              return
            }

            const relativized: string[] = []
            for (const rawLine of lines) {
              const line = rawLine.replace(/\r$/, '').trim()
              if (!line) continue
              relativized.push(relativizeFindResultPath(line, searchPath))
            }
            settle(() => resolve(this.formatResults(
              relativized,
              effectiveLimit,
              true
            )))
          })
        } catch (error) {
          if (signal?.aborted) {
            settle(() => reject(new Error('Operation aborted')))
            return
          }
          const normalizedError = error instanceof Error ? error : new Error(String(error))
          settle(() => reject(normalizedError))
        }
      })()
    })
  }

  /** 应用结果数量和 50KB 限制，并生成对应提示及 metadata。 */
  private formatResults(
    paths: string[],
    effectiveLimit: number,
    includeContinuation: boolean
  ): ToolResult {
    const resultLimitReached = paths.length >= effectiveLimit
    const truncation = truncateHead(paths.join('\n'), {
      maxLines: Number.MAX_SAFE_INTEGER
    })
    let output = truncation.content
    const metadata: {
      resultLimitReached?: number
      truncation?: TruncationResult
    } = {}
    const notices: string[] = []

    if (resultLimitReached) {
      notices.push(includeContinuation
        ? `${effectiveLimit} results limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`
        : `${effectiveLimit} results limit reached`)
      metadata.resultLimitReached = effectiveLimit
    }
    if (truncation.truncated) {
      notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`)
      metadata.truncation = truncation
    }
    if (notices.length > 0) output += `\n\n[${notices.join('. ')}]`

    return {
      success: true,
      content: output,
      ...(Object.keys(metadata).length > 0 ? { metadata } : {})
    }
  }
}

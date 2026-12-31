import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access as fsAccess } from 'node:fs/promises'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'
import type { ToolPermissionRequest } from '../../permission'
import { waitForChildProcess } from '../utils/child-process'
import { OutputAccumulator, type OutputSnapshot } from '../utils/output-accumulator'
import {
  getShellConfig,
  getShellEnv,
  killProcessTree
} from '../utils/shell'
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  type TruncationResult
} from '../utils/truncate'

const MAX_TIMEOUT_MS = 2_147_483_647
const MAX_TIMEOUT_SECONDS = MAX_TIMEOUT_MS / 1_000

/** 校验秒级超时参数，并转换为 Node.js 计时器使用的毫秒数。 */
function resolveTimeoutMs(timeout: number | undefined): number | undefined {
  if (timeout === undefined) return undefined
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error('Invalid timeout: must be a finite number of seconds')
  }
  const timeoutMs = timeout * 1_000
  if (timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`Invalid timeout: maximum is ${MAX_TIMEOUT_SECONDS} seconds`)
  }
  return timeoutMs
}

export interface BashInput {
  command: string
  timeout?: number
}

export interface BashOperations {
  exec: (
    command: string,
    cwd: string,
    options: {
      onData: (data: Buffer) => void
      signal?: AbortSignal
      timeout?: number
      env?: NodeJS.ProcessEnv
    }
  ) => Promise<{ exitCode: number | null, signal?: NodeJS.Signals | null }>
}

export interface BashSpawnContext {
  command: string
  cwd: string
  env: NodeJS.ProcessEnv
}

export type BashSpawnHook = (context: BashSpawnContext) => BashSpawnContext

export interface BashToolOptions {
  cwd?: string
  operations?: BashOperations
  commandPrefix?: string
  shellPath?: string
  spawnHook?: BashSpawnHook
}

interface BashToolMetadata extends Record<string, unknown> {
  truncation?: TruncationResult
  fullOutputPath?: string
}

/**
 * 创建 Pi 同款的本地 shell 执行后端，支持跨平台 bash、超时和整棵进程树终止。
 */
export function createLocalBashOperations(options: { shellPath?: string } = {}): BashOperations {
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      const timeoutMs = resolveTimeoutMs(timeout)
      if (signal?.aborted) throw new Error('aborted')

      const shellConfig = getShellConfig(options.shellPath)
      try {
        await fsAccess(cwd, constants.F_OK)
      } catch {
        throw new Error(
          `Working directory does not exist: ${cwd}\nCannot execute bash commands.`
        )
      }

      const commandFromStdin = shellConfig.commandTransport === 'stdin'
      const child = spawn(
        shellConfig.shell,
        commandFromStdin ? shellConfig.args : [...shellConfig.args, command],
        {
          cwd,
          detached: process.platform !== 'win32',
          env: env ?? getShellEnv(),
          stdio: [commandFromStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
          windowsHide: true
        }
      )
      if (commandFromStdin) {
        child.stdin?.on('error', () => {})
        child.stdin?.end(command)
      }
      let timedOut = false
      let timeoutHandle: NodeJS.Timeout | undefined
      /** 收到取消信号时终止 shell 及其全部后代进程。 */
      const onAbort = (): void => {
        if (child.pid) killProcessTree(child.pid)
      }

      try {
        // 仅在调用方传入 timeout 时设置计时器，默认不限制执行时间。
        if (timeoutMs !== undefined) {
          timeoutHandle = setTimeout(() => {
            timedOut = true
            if (child.pid) killProcessTree(child.pid)
          }, timeoutMs)
        }

        // stdout 与 stderr 按到达顺序汇入同一个输出累积器。
        child.stdout?.on('data', onData)
        child.stderr?.on('data', onData)
        if (signal) {
          if (signal.aborted) onAbort()
          else signal.addEventListener('abort', onAbort, { once: true })
        }

        // 等待 shell 退出；分离后代持有输出句柄时采用短暂空闲窗口收尾。
        const exit = await waitForChildProcess(child)
        if (signal?.aborted) throw new Error('aborted')
        if (timedOut) throw new Error(`timeout:${timeout}`)
        return exit
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle)
        signal?.removeEventListener('abort', onAbort)
      }
    }
  }
}

/** 合并命令前缀、工作目录和环境变量，并允许调用方最终调整启动上下文。 */
function resolveSpawnContext(
  command: string,
  cwd: string,
  spawnHook: BashSpawnHook | undefined
): BashSpawnContext {
  const context = { command, cwd, env: getShellEnv() }
  return spawnHook ? spawnHook(context) : context
}

/** 将尾部输出快照转换为工具文本和截断 metadata。 */
function formatOutput(
  snapshot: OutputSnapshot,
  lastLineBytes: number,
  emptyText = '(no output)'
): { text: string, metadata?: BashToolMetadata } {
  const truncation = snapshot.truncation
  let text = snapshot.content || emptyText
  if (!truncation.truncated) return { text }

  const metadata: BashToolMetadata = {
    truncation,
    fullOutputPath: snapshot.fullOutputPath
  }
  const startLine = truncation.totalLines - truncation.outputLines + 1
  const endLine = truncation.totalLines
  if (truncation.lastLinePartial) {
    text += `\n\n[Showing last ${formatSize(truncation.outputBytes)} of line ${endLine} (line is ${formatSize(lastLineBytes)}). Full output: ${snapshot.fullOutputPath}]`
  } else if (truncation.truncatedBy === 'lines') {
    text += `\n\n[Showing lines ${startLine}-${endLine} of ${truncation.totalLines}. Full output: ${snapshot.fullOutputPath}]`
  } else {
    text += `\n\n[Showing lines ${startLine}-${endLine} of ${truncation.totalLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). Full output: ${snapshot.fullOutputPath}]`
  }
  return { text, metadata }
}

/** 在已有输出后追加命令状态；没有输出时只返回状态文本。 */
function appendStatus(text: string, status: string): string {
  return `${text ? `${text}\n\n` : ''}${status}`
}

/** 执行 bash 命令，并返回 stdout 与 stderr 的尾部输出。 */
export class BashTool extends BaseTool<BashInput> {
  readonly displayName = 'Run command'
  private readonly cwd: string
  private readonly operations: BashOperations
  private readonly commandPrefix?: string
  private readonly spawnHook?: BashSpawnHook

  readonly definition = {
    name: 'bash',
    // 在当前工作目录执行 bash 命令并返回 stdout 和 stderr。输出保留最后 ${DEFAULT_MAX_LINES} 行或 ${DEFAULT_MAX_BYTES / 1_024}KB；截断时完整输出保存到临时文件。可选 timeout 使用秒为单位，默认不超时。
    description:
      `Run a Bash command in the current working directory and return stdout and stderr. Each call already starts in the working directory; do not prepend cd to it unless changing directories. Output retains the last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1_024}KB; the full output is saved to a temporary file if truncated. Optional timeout is in seconds; no timeout by default.`,
    input_schema: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          // 要执行的 Bash 命令
          description: 'The Bash command to execute'
        },
        timeout: {
          type: 'number',
          // 可选超时时间，单位为秒；默认不超时
          description: 'Optional timeout in seconds; no timeout by default'
        }
      },
      required: ['command']
    }
  }

  constructor(options: BashToolOptions = {}) {
    super()
    this.cwd = options.cwd ?? process.cwd()
    this.operations = options.operations
      ?? createLocalBashOperations({ shellPath: options.shellPath })
    this.commandPrefix = options.commandPrefix
    this.spawnHook = options.spawnHook
  }

  /** 当前版本按用户要求默认允许 Bash 命令，不触发审批。 */
  getPermissionRequest(_input: BashInput): ToolPermissionRequest {
    return { kind: 'allow' }
  }

  async execute(
    input: BashInput,
    context: ToolExecutionContext = {}
  ): Promise<ToolResult> {
    // commandPrefix 与实际命令共享同一个 shell，因此可以设置后续命令使用的环境。
    const resolvedCommand = this.commandPrefix
      ? `${this.commandPrefix}\n${input.command}`
      : input.command
    const spawnContext = resolveSpawnContext(resolvedCommand, this.cwd, this.spawnHook)
    const output = new OutputAccumulator({ tempFilePrefix: 'vanta-bash' })
    let acceptingOutput = true

    /** 只在命令执行期间接收输出，忽略 operations 结束后的迟到回调。 */
    const handleData = (data: Buffer): void => {
      if (acceptingOutput) output.append(data)
    }

    /** 停止接收输出，完成解码并等待完整日志文件落盘。 */
    const finishOutput = async (): Promise<OutputSnapshot> => {
      acceptingOutput = false
      output.finish()
      const snapshot = output.snapshot({ persistIfTruncated: true })
      await output.closeTempFile()
      return snapshot
    }

    let exitCode: number | null
    let exitSignal: NodeJS.Signals | null | undefined
    try {
      // operations 可以替换为 SSH 等远程后端，但必须通过 onData 流式返回输出。
      const result = await this.operations.exec(spawnContext.command, spawnContext.cwd, {
        onData: handleData,
        signal: context.signal,
        timeout: input.timeout,
        env: spawnContext.env
      })
      exitCode = result.exitCode
      exitSignal = result.signal
    } catch (error) {
      const snapshot = await finishOutput()
      const formatted = formatOutput(snapshot, output.getLastLineBytes(), '')
      if (error instanceof Error && error.message === 'aborted') {
        throw new Error(appendStatus(formatted.text, 'Command aborted'))
      }
      if (error instanceof Error && error.message.startsWith('timeout:')) {
        const timeoutSeconds = error.message.split(':')[1]
        throw new Error(appendStatus(
          formatted.text,
          `Command timed out after ${timeoutSeconds} seconds`
        ))
      }
      throw error
    }

    const snapshot = await finishOutput()
    const formatted = formatOutput(snapshot, output.getLastLineBytes())
    if (exitCode === null) {
      throw new Error(appendStatus(
        formatted.text,
        exitSignal
          ? `Command terminated by ${exitSignal}`
          : 'Command terminated without an exit code'
      ))
    }
    if (exitCode !== 0) {
      throw new Error(appendStatus(
        formatted.text,
        `Command exited with code ${exitCode}`
      ))
    }
    return {
      success: true,
      content: formatted.text,
      ...(formatted.metadata ? { metadata: formatted.metadata } : {})
    }
  }
}

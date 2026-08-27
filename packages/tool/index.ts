import { BaseTool, type ToolExecutionContext, type ToolResult } from "./base"
import { EditFileTool } from './edit'
import { FindTool } from './find'
import { GrepTool } from './grep'
import { LsTool } from './ls'
import { ReadFileTool } from './read'
import { WriteFileTool } from './write'
class ToolManage {
  private tools: Array<BaseTool>
  private activeExecutions = 0
  private readonly waiters: Array<() => void> = []
  private readonly maxConcurrency: number

  constructor(tools: Array<BaseTool>, maxConcurrency = 4) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
      throw new Error('maxConcurrency must be a positive integer.')
    }
    this.tools = tools
    this.maxConcurrency = maxConcurrency
  }

  public async execute(
    name: string,
    args: unknown,
    context: ToolExecutionContext = {}
  ): Promise<ToolResult> {
    const tool = this.tools.find((item) => item.definition.name === name)
    if (!tool) throw new Error(`${name} not found.`)

    const release = await this.acquire(context.signal)
    const startedAt = performance.now()
    try {
      const result = await tool.execute(args, context)
      this.notify(context, {
        toolName: name,
        durationMs: performance.now() - startedAt,
        success: result.success,
        errorCode: result.error?.code
      })
      return result
    } catch (error) {
      this.notify(context, {
        toolName: name,
        durationMs: performance.now() - startedAt,
        success: false
      })
      return {
        success: false,
        content: error instanceof Error ? error.message : String(error),
      }
    } finally {
      release()
    }
  }

  public getAllToolsDefinition() {
    return this.tools.map((tool) => tool.definition)
  }

  private async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw this.cancelledError()

    if (this.activeExecutions < this.maxConcurrency) {
      this.activeExecutions += 1
      return this.createRelease()
    }

    await new Promise<void>((resolve, reject) => {
      const resume = () => {
        signal?.removeEventListener('abort', cancel)
        resolve()
      }
      const cancel = () => {
        const index = this.waiters.indexOf(resume)
        if (index >= 0) this.waiters.splice(index, 1)
        reject(this.cancelledError())
      }
      this.waiters.push(resume)
      signal?.addEventListener('abort', cancel, { once: true })
    })
    return this.createRelease()
  }

  private createRelease(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.waiters.shift()
      if (next) next()
      else this.activeExecutions -= 1
    }
  }

  private cancelledError(): Error {
    const error = new Error('Tool execution was cancelled.')
    error.name = 'AbortError'
    return error
  }

  private notify(
    context: ToolExecutionContext,
    event: Parameters<NonNullable<ToolExecutionContext['onResult']>>[0]
  ): void {
    try {
      context.onResult?.(event)
    } catch {
      // Observability hooks must never change tool execution semantics.
    }
  }
}

export {
  EditFileTool,
  FindTool,
  GrepTool,
  LsTool,
  ToolManage,
  ReadFileTool,
  WriteFileTool
}

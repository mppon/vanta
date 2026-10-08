import { BaseTool, type ToolExecutionContext, type ToolResult } from "./base"
import { BashTool } from './bash'
import { EditFileTool } from './edit'
import { FindTool } from './find'
import { GrepTool } from './grep'
import { LsTool } from './ls'
import { ReadFileTool } from './read'
import { WriteFileTool } from './write'

export interface ToolCall {
  id: string
  name: string
  arguments: unknown
}

export interface ToolCallResult {
  tool_use_id: string
  content: string
  is_error: boolean
}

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
    try {
      return await tool.execute(args, context)
    } catch (error) {
      return {
        success: false,
        content: error instanceof Error ? error.message : String(error),
      }
    } finally {
      release()
    }
  }

  /** 按调用顺序执行工具；取消后为当前及剩余调用补齐错误结果。 */
  public async executeAll(
    calls: ToolCall[],
    context: ToolExecutionContext = {},
    onToolStart?: (name: string) => void
  ): Promise<ToolCallResult[]> {
    const results: ToolCallResult[] = []

    for (const call of calls) {
      if (context.signal?.aborted) {
        results.push(this.abortedResult(call.id))
        continue
      }

      try {
        onToolStart?.(call.name)
        const result = await this.execute(call.name, call.arguments, context)
        results.push(context.signal?.aborted
          ? this.abortedResult(call.id)
          : {
              tool_use_id: call.id,
              content: result.content,
              is_error: !result.success
            })
      } catch (error) {
        results.push(context.signal?.aborted
          ? this.abortedResult(call.id)
          : {
              tool_use_id: call.id,
              content: error instanceof Error ? error.message : String(error),
              is_error: true
            })
      }
    }

    return results
  }

  public getAllToolsDefinition() {
    return this.tools.map((tool) => tool.definition)
  }

  public getToolDisplayName(name: string) {
    return this.tools.find(tool => tool.definition.name === name)?.displayName ?? name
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

  private abortedResult(toolUseId: string): ToolCallResult {
    return {
      tool_use_id: toolUseId,
      content: 'Operation aborted.',
      is_error: true
    }
  }
}

export {
  BashTool,
  EditFileTool,
  FindTool,
  GrepTool,
  LsTool,
  ToolManage,
  ReadFileTool,
  WriteFileTool
}

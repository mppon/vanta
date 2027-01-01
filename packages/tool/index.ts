import { BaseTool, type ToolExecutionContext, type ToolImage, type ToolResult } from "./base"
import type { PermissionProvider, PermissionAuthorizationResult, ToolPermissionRequest } from '../permission'
import { ApplyPatchTool } from './apply-patch'
import { BashTool } from './bash'
import { EditFileTool } from './edit'
import { FindTool } from './find'
import { GrepTool } from './grep'
import { LsTool } from './ls'
import { LoadSkillTool } from './skill'
import { McpTool } from './mcp'
import { ReadFileTool } from './read'
import { ReadImageTool } from './read-image'
import { createWebTools, WebFetchTool } from './web'
import { WriteFileTool } from './write'
import Schema, { type Validator } from 'typebox/schema'
import { parseStreamingJson } from './utils/json-parse'

export interface ToolCall {
  id: string
  name: string
  arguments: unknown
}

export interface ToolCallResult {
  tool_use_id: string
  content: string
  is_error: boolean
  images?: ToolImage[]
}

class ToolManage {
  private tools: Array<BaseTool>
  private readonly validators: Map<string, Validator>
  private activeExecutions = 0
  private readonly waiters: Array<() => void> = []
  private readonly maxConcurrency: number
  private readonly permissions?: PermissionProvider

  /** 保存工具列表、并发上限和可选的权限检查器。 */
  constructor(tools: Array<BaseTool>, maxConcurrency = 4, permissions?: PermissionProvider) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
      throw new Error('maxConcurrency must be a positive integer.')
    }
    this.tools = tools
    this.validators = new Map(tools.map(tool => [
      tool.definition.name,
      Schema.Compile(tool.definition.input_schema)
    ]))
    this.maxConcurrency = maxConcurrency
    this.permissions = permissions
  }

  public async execute(
    name: string,
    args: unknown,
    context: ToolExecutionContext = {}
  ): Promise<ToolResult> {
    const prepared = this.prepareCall(name, args)
    if (!prepared.success) return { success: false, content: prepared.error }
    return await this.executePrepared(prepared.tool, prepared.arguments, context)
  }

  /** 对已解析并校验的参数执行工具。 */
  private async executePrepared(
    tool: BaseTool,
    args: unknown,
    context: ToolExecutionContext
  ): Promise<ToolResult> {
    const release = await this.acquire(context.signal)
    try {
      const permission = await this.authorizeTool(tool, args, context)
      if (!permission.allowed) {
        return {
          success: false,
          content: permission.message ?? 'Permission denied.'
        }
      }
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

  /** 在执行工具前读取权限需求，并交给权限控制器决定是否放行。 */
  private async authorizeTool(
    tool: BaseTool,
    args: unknown,
    context: ToolExecutionContext
  ): Promise<PermissionAuthorizationResult> {
    if (!this.permissions) {
      return {
        allowed: false,
        message: 'Permission denied: no permission provider is available.'
      }
    }

    let request: ToolPermissionRequest
    try {
      request = await tool.getPermissionRequest(args)
    } catch (error) {
      return {
        allowed: false,
        message: error instanceof Error ? error.message : String(error)
      }
    }
    return await this.permissions.authorize({
      toolName: tool.definition.name,
      displayName: tool.displayName,
      request,
      ...context.signal ? { signal: context.signal } : {}
    })
  }

  /** 解析模型参数并按工具定义中的 JSON Schema 校验。 */
  private prepareCall(name: string, args: unknown):
    | { success: true, tool: BaseTool, arguments: unknown }
    | { success: false, error: string } {
    const tool = this.tools.find(item => item.definition.name === name)
    if (!tool) return { success: false, error: `${name} not found.` }

    let parsedArguments = args
    if (typeof args === 'string') {
      const parsed = parseStreamingJson(args, { withStatus: true })
      if (!parsed.success) {
        return { success: false, error: `Invalid arguments for ${name}: could not parse JSON.` }
      }
      parsedArguments = parsed.value
    }

    const validator = this.validators.get(name)
    if (!validator) return { success: false, error: `Schema for ${name} not found.` }
    const [valid, errors] = validator.Errors(parsedArguments)
    if (!valid) {
      const details = errors.slice(0, 3)
        .map(error => `${error.instancePath || '/'} ${error.message}`)
        .join('; ')
      return { success: false, error: `Invalid arguments for ${name}: ${details}` }
    }
    return { success: true, tool, arguments: parsedArguments }
  }

  /** 全部为只读工具时并行执行，任一调用包含写操作时按顺序串行执行，结果顺序与调用顺序一致。 */
  public async executeAll(
    calls: ToolCall[],
    context: ToolExecutionContext = {},
    onToolStart?: (name: string) => void,
    onToolResult?: (result: ToolCallResult) => void
  ): Promise<ToolCallResult[]> {
    if (this.canRunInParallel(calls)) {
      return await Promise.all(calls.map(call => this.executeCall(call, context, onToolStart, onToolResult)))
    }

    const results: ToolCallResult[] = []
    for (const call of calls) {
      results.push(await this.executeCall(call, context, onToolStart, onToolResult))
    }
    return results
  }

  /** 判断一批调用能否并行执行；存在未知或不可并行的工具时返回 false。 */
  private canRunInParallel(calls: ToolCall[]): boolean {
    return calls.length > 1 && calls.every(call =>
      this.tools.find(tool => tool.definition.name === call.name)?.canRunInParallel === true
    )
  }

  /** 执行单个工具调用并把终态结果回调给调用方，回调对每条调用恰好触发一次。 */
  private async executeCall(
    call: ToolCall,
    context: ToolExecutionContext,
    onToolStart?: (name: string) => void,
    onToolResult?: (result: ToolCallResult) => void
  ): Promise<ToolCallResult> {
    const result = await this.runCall(call, context, onToolStart)
    onToolResult?.(result)
    return result
  }

  /** 按校验、执行和取消语义产出单个调用的结果；取消后为当前调用补齐错误结果。 */
  private async runCall(
    call: ToolCall,
    context: ToolExecutionContext,
    onToolStart?: (name: string) => void
  ): Promise<ToolCallResult> {
    if (context.signal?.aborted) return this.abortedResult(call.id)

    try {
      const prepared = this.prepareCall(call.name, call.arguments)
      if (!prepared.success) {
        return {
          tool_use_id: call.id,
          content: prepared.error,
          is_error: true
        }
      }
      onToolStart?.(call.name)
      const result = await this.executePrepared(prepared.tool, prepared.arguments, context)
      return context.signal?.aborted
        ? this.abortedResult(call.id)
        : {
            tool_use_id: call.id,
            content: result.content,
            is_error: !result.success,
            ...(result.images ? { images: result.images } : {})
          }
    } catch (error) {
      return context.signal?.aborted
        ? this.abortedResult(call.id)
        : {
            tool_use_id: call.id,
            content: error instanceof Error ? error.message : String(error),
            is_error: true
          }
    }
  }

  /** 不可执行响应中的调用只返回错误结果，不解析参数也不启动工具。 */
  public rejectAll(calls: ToolCall[], stopReason: string | undefined): ToolCallResult[] {
    const reason = stopReason ?? 'unknown'
    return calls.map(call => ({
      tool_use_id: call.id,
      content: `Tool call was not executed because the model response stopped with ${reason}.`,
      is_error: true
    }))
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
  ApplyPatchTool,
  BashTool,
  EditFileTool,
  FindTool,
  GrepTool,
  LsTool,
  LoadSkillTool,
  McpTool,
  ToolManage,
  ReadFileTool,
  ReadImageTool,
  createWebTools,
  WebFetchTool,
  WriteFileTool
}

export type { ToolImage, ToolResult }

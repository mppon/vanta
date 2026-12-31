import { constants } from 'node:fs'
import { access as fsAccess, readFile as fsReadFile, writeFile as fsWriteFile } from 'node:fs/promises'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'
import type { ToolPermissionRequest } from '../../permission'
import {
  applyEditsToNormalizedContent,
  detectLineEnding,
  generateDiffString,
  generateUnifiedPatch,
  normalizeToLF,
  restoreLineEndings,
  type Edit
} from '../utils/edit-diff'
import { withFileMutationQueue } from '../utils/file-mutation-queue'
import { resolveToCwd } from '../utils/path-utils'
import { splitBom } from '../utils/text-utils'

export interface EditFileInput {
  path: string
  edits: Edit[]
}

interface LegacyEditFileInput extends EditFileInput {
  oldText?: unknown
  newText?: unknown
}

interface SingleEditInput {
  oldText: string
  newText: string
}

export interface EditOperations {
  readFile: (absolutePath: string) => Promise<Buffer>
  writeFile: (absolutePath: string, content: string) => Promise<void>
  access: (absolutePath: string) => Promise<void>
}

export interface EditFileToolOptions {
  cwd?: string
  operations?: EditOperations
}

const defaultEditOperations: EditOperations = {
  readFile: filePath => fsReadFile(filePath),
  writeFile: (filePath, content) => fsWriteFile(filePath, content, 'utf-8'),
  access: filePath => fsAccess(filePath, constants.R_OK | constants.W_OK)
}

function isSingleEditInput(value: unknown): value is SingleEditInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const edit = value as Record<string, unknown>
  return typeof edit.oldText === 'string' && typeof edit.newText === 'string'
}

function prepareEditArguments(input: unknown): EditFileInput {
  if (!input || typeof input !== 'object') return input as EditFileInput

  const args = input as Record<string, unknown>

  // 兼容模型将 edits 作为 JSON 字符串或单个 edit 对象传入的情况。
  if (typeof args.edits === 'string') {
    try {
      const parsed = JSON.parse(args.edits)
      if (Array.isArray(parsed)) args.edits = parsed
      else if (isSingleEditInput(parsed)) args.edits = [parsed]
    } catch {}
  } else if (isSingleEditInput(args.edits)) {
    args.edits = [args.edits]
  }

  // 兼容 Pi 保留的旧版 oldText/newText 顶层参数。
  const legacy = args as unknown as LegacyEditFileInput
  if (typeof legacy.oldText !== 'string' || typeof legacy.newText !== 'string') {
    return args as unknown as EditFileInput
  }

  const edits = Array.isArray(legacy.edits) ? [...legacy.edits] : []
  edits.push({ oldText: legacy.oldText, newText: legacy.newText })
  const { oldText: _oldText, newText: _newText, ...rest } = legacy
  return { ...rest, edits }
}

function validateEditInput(input: EditFileInput): { path: string, edits: Edit[] } {
  if (!Array.isArray(input.edits) || input.edits.length === 0) {
    throw new Error('Edit tool input is invalid. edits must contain at least one replacement.')
  }
  return { path: input.path, edits: input.edits }
}

/** 对单个文件执行一个或多个精确文本替换。 */
export class EditFileTool extends BaseTool<EditFileInput> {
  readonly displayName = 'Edit file'
  private readonly cwd: string
  private readonly operations: EditOperations

  readonly definition = {
    name: 'edit',
    // 通过精确文本替换编辑单个文件。每个 edits[].oldText 必须在原文件中唯一且彼此不重叠；影响相同代码块或相邻行的修改应合并为一个 edit。
    description:
      'Edit a single file using exact text replacements. Each edits[].oldText must be unique in the original file, and edits must not overlap; combine changes to the same code block or adjacent lines into one edit.',
    input_schema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          // 要编辑的文件路径（相对路径或绝对路径）
          description: 'Path to the file to edit (relative or absolute)'
        },
        edits: {
          type: 'array',
          // 一个或多个针对原文件匹配的替换项；不要包含重叠或嵌套的 oldText
          description:
            'One or more replacements matching the original file; do not use overlapping or nested oldText values',
          items: {
            type: 'object',
            properties: {
              oldText: {
                type: 'string',
                // 需要唯一匹配的原文本
                description: 'Original text that must match uniquely'
              },
              newText: {
                type: 'string',
                // 替换后的文本
                description: 'Replacement text'
              }
            },
            required: ['oldText', 'newText']
          }
        }
      },
      required: ['path', 'edits']
    }
  }

  constructor(options: EditFileToolOptions = {}) {
    super()
    this.cwd = options.cwd ?? process.cwd()
    this.operations = options.operations ?? defaultEditOperations
  }

  /** 将编辑目标路径转换为权限检查资源。 */
  getPermissionRequest(input: EditFileInput): ToolPermissionRequest {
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
    rawInput: EditFileInput,
    context: ToolExecutionContext = {}
  ): Promise<ToolResult> {
    // 先整理模型可能使用的兼容参数格式，再校验 edits 非空。
    const input = prepareEditArguments(rawInput)
    const { path, edits } = validateEditInput(input)
    const absolutePath = resolveToCwd(path, this.cwd)

    // 从读取、匹配到写回都持有同一路径的修改队列，避免并发编辑相互覆盖。
    return await withFileMutationQueue(absolutePath, async () => {
      // 在每个异步文件操作结束后检查取消，确保操作落定前不会提前释放队列。
      const throwIfAborted = (): void => {
        if (context.signal?.aborted) throw new Error('Operation aborted')
      }

      throwIfAborted()

      // 确认文件同时可读、可写，并将底层错误转换为 Pi 的提示格式。
      try {
        await this.operations.access(absolutePath)
      } catch (error: unknown) {
        throwIfAborted()
        const errorMessage = error instanceof Error && 'code' in error
          ? `Error code: ${error.code}`
          : String(error)
        throw new Error(`Could not edit file: ${path}. ${errorMessage}.`)
      }
      throwIfAborted()

      // 读取 UTF-8 文本，并在匹配前移除模型不可见的 BOM。
      const buffer = await this.operations.readFile(absolutePath)
      const rawContent = buffer.toString('utf-8')
      throwIfAborted()

      // 统一到 LF 空间匹配全部 edits，同时保留原文件的 BOM 和换行符风格。
      const { bom, text: content } = splitBom(rawContent)
      const originalEnding = detectLineEnding(content)
      const normalizedContent = normalizeToLF(content)
      const { baseContent, newContent } = applyEditsToNormalizedContent(
        normalizedContent,
        edits,
        path
      )
      throwIfAborted()

      // 恢复原换行符和 BOM 后完整写回文件。
      const finalContent = bom + restoreLineEndings(newContent, originalEnding)
      await this.operations.writeFile(absolutePath, finalContent)
      throwIfAborted()

      // 生成用于展示的行号 diff 和标准 unified patch，并适配到 ToolResult.metadata。
      const diffResult = generateDiffString(baseContent, newContent)
      const patch = generateUnifiedPatch(path, baseContent, newContent)
      return {
        success: true,
        content: `Successfully replaced ${edits.length} block(s) in ${path}.`,
        metadata: {
          diff: diffResult.diff,
          patch,
          firstChangedLine: diffResult.firstChangedLine
        }
      }
    })
  }
}

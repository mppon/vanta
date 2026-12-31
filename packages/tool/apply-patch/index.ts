import {
  mkdir as fsMkdir,
  readFile as fsReadFile,
  unlink as fsUnlink,
  writeFile as fsWriteFile
} from 'node:fs/promises'
import { dirname } from 'node:path'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'
import type { ToolPermissionRequest } from '../../permission'
import {
  generateDiffString,
  generateUnifiedPatch,
  normalizeToLF
} from '../utils/edit-diff'
import { getMutationQueueKey, withFileMutationQueue } from '../utils/file-mutation-queue'
import { resolveToCwd } from '../utils/path-utils'
import { splitBom } from '../utils/text-utils'
import {
  applyUpdateHunks,
  buildAddedFileContent,
  parsePatch,
  type PatchHunk
} from './patch'

export interface ApplyPatchInput {
  patch: string
}

export interface ApplyPatchOperations {
  readFile: (absolutePath: string) => Promise<Buffer>
  writeFile: (absolutePath: string, content: string | Buffer) => Promise<void>
  mkdir: (absolutePath: string) => Promise<void>
  remove: (absolutePath: string) => Promise<void>
}

export interface ApplyPatchToolOptions {
  cwd?: string
  operations?: ApplyPatchOperations
}

type ResolvedPatchOperation =
  | {
      type: 'add'
      path: string
      displayPath: string
      lines: string[]
      noTrailingNewline?: boolean
    }
  | { type: 'delete'; path: string; displayPath: string }
  | {
      type: 'update'
      path: string
      displayPath: string
      moveTo?: string
      moveDisplayPath?: string
      hunks: PatchHunk[]
    }

interface PlannedWrite {
  path: string
  content: string
}

interface DisplayChange {
  action: 'A' | 'M' | 'D' | 'R'
  label: string
  diffPath: string
  before: string
  after: string
}

const defaultApplyPatchOperations: ApplyPatchOperations = {
  readFile: filePath => fsReadFile(filePath),
  writeFile: (filePath, content) => typeof content === 'string'
    ? fsWriteFile(filePath, content, 'utf-8')
    : fsWriteFile(filePath, content),
  mkdir: async filePath => {
    await fsMkdir(filePath, { recursive: true })
  },
  remove: filePath => fsUnlink(filePath)
}

/** 判断文件系统异常是否表示目标路径或其中间目录不存在。 */
function isMissingPathError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

/** 读取文件并返回原始字节；路径不存在时返回 undefined。 */
async function readOptionalFile(
  operations: ApplyPatchOperations,
  absolutePath: string
): Promise<Buffer | undefined> {
  try {
    return await operations.readFile(absolutePath)
  } catch (error) {
    if (isMissingPathError(error)) return undefined
    throw error
  }
}

/** 将原始文件文本转换为用于 diff 展示的 LF 文本。 */
function toDiffText(buffer: Buffer): string {
  const { text } = splitBom(buffer.toString('utf-8'))
  return normalizeToLF(text)
}

/** 对给定路径列表按稳定顺序逐个加锁并执行操作。 */
async function withMutationQueues<T>(
  paths: string[],
  operation: () => Promise<T>
): Promise<T> {
  const sortedPaths = [...new Set(paths)].sort()
  const run = async (index: number): Promise<T> => {
    if (index >= sortedPaths.length) return await operation()
    return await withFileMutationQueue(
      sortedPaths[index],
      () => run(index + 1)
    )
  }
  return await run(0)
}

/** 通过多文件补丁新增、更新、移动或删除文件。 */
export class ApplyPatchTool extends BaseTool<ApplyPatchInput> {
  readonly displayName = 'Apply patch'
  private readonly cwd: string
  private readonly operations: ApplyPatchOperations

  readonly definition = {
    name: 'apply_patch',
    description:
      'Apply a patch to one or more files. Use this format:\n'
      + '*** Begin Patch\n'
      + '*** Add File: path\n'
      + '+new line\n'
      + '*** Update File: path\n'
      + '*** Move to: new path\n'
      + '@@ optional context\n'
      + ' unchanged context\n'
      + '-old line\n'
      + '+new line\n'
      + '*** Delete File: path\n'
      + '*** End Patch\n'
      + 'Add File lines must start with "+". Update File hunks must include context or "-" lines to locate changes, and hunks should be in file order. Use "*** Move to:" right after an Update File header to rename that file.',
    input_schema: {
      type: 'object',
      properties: {
        patch: {
          type: 'string',
          description: 'Patch text wrapped in *** Begin Patch and *** End Patch.'
        }
      },
      required: ['patch']
    }
  }

  /** 初始化工作目录和文件操作实现。 */
  constructor(options: ApplyPatchToolOptions = {}) {
    super()
    this.cwd = options.cwd ?? process.cwd()
    this.operations = options.operations ?? defaultApplyPatchOperations
  }

  /** 解析补丁涉及的全部文件并转换为写入权限资源。 */
  getPermissionRequest(input: ApplyPatchInput): ToolPermissionRequest {
    try {
      const resources = []
      for (const operation of parsePatch(input.patch)) {
        resources.push({
          path: resolveToCwd(operation.path, this.cwd),
          action: 'write' as const,
          scope: 'exact' as const
        })
        if (operation.type === 'update' && operation.moveTo) {
          resources.push({
            path: resolveToCwd(operation.moveTo, this.cwd),
            action: 'write' as const,
            scope: 'exact' as const
          })
        }
      }
      return { kind: 'resources', action: 'write', resources }
    } catch {
      return { kind: 'resources', action: 'write', resources: [] }
    }
  }

  /** 解析并校验补丁，按文件加锁后原子化地应用全部变更。 */
  async execute(
    input: ApplyPatchInput,
    context: ToolExecutionContext = {}
  ): Promise<ToolResult> {
    if (typeof input.patch !== 'string' || input.patch.trim() === '') {
      throw new Error('Patch input is required.')
    }

    const parsedOperations = parsePatch(input.patch)
    const { operations, affectedPaths, lockKeys } = await this.resolveOperations(parsedOperations)

    return await withMutationQueues(lockKeys, async () => {
      // 在每个异步步骤后检查取消，失败时由外层 catch 回滚已写入的文件。
      const throwIfAborted = (): void => {
        if (context.signal?.aborted) throw new Error('Operation aborted')
      }

      throwIfAborted()

      const originals = new Map<string, Buffer | undefined>()
      for (const absolutePath of affectedPaths) {
        originals.set(
          absolutePath,
          await readOptionalFile(this.operations, absolutePath)
        )
        throwIfAborted()
      }

      const plannedWrites: PlannedWrite[] = []
      const plannedDeletes: string[] = []
      const changes: DisplayChange[] = []

      for (const operation of operations) {
        const original = originals.get(operation.path)

        if (operation.type === 'add') {
          if (original !== undefined) {
            throw new Error(`Cannot add ${operation.displayPath}: file already exists.`)
          }
          const content = buildAddedFileContent(
            operation.lines,
            operation.noTrailingNewline
          )
          plannedWrites.push({ path: operation.path, content })
          changes.push({
            action: 'A',
            label: operation.displayPath,
            diffPath: operation.displayPath,
            before: '',
            after: content
          })
          continue
        }

        if (operation.type === 'delete') {
          if (original === undefined) {
            throw new Error(`Cannot delete ${operation.displayPath}: file does not exist.`)
          }
          plannedDeletes.push(operation.path)
          changes.push({
            action: 'D',
            label: operation.displayPath,
            diffPath: operation.displayPath,
            before: toDiffText(original),
            after: ''
          })
          continue
        }

        if (original === undefined) {
          throw new Error(`Cannot update ${operation.displayPath}: file does not exist.`)
        }

        const rawContent = original.toString('utf-8')
        const updated = applyUpdateHunks(
          rawContent,
          operation.hunks,
          operation.displayPath
        )

        if (!operation.moveTo && updated.baseContent === updated.newContent) {
          throw new Error(`Update File ${operation.displayPath}: no changes were made.`)
        }

        const targetDisplayPath = operation.moveTo
          ? operation.moveDisplayPath!
          : operation.displayPath

        if (operation.moveTo) {
          const destination = originals.get(operation.moveTo)
          if (destination !== undefined) {
            throw new Error(
              `Cannot move ${operation.displayPath} to ${operation.moveDisplayPath}: destination already exists.`
            )
          }
          plannedWrites.push({
            path: operation.moveTo,
            content: updated.finalContent
          })
          plannedDeletes.push(operation.path)
          changes.push({
            action: 'R',
            label: `${operation.displayPath} -> ${operation.moveDisplayPath}`,
            diffPath: targetDisplayPath,
            before: updated.baseContent,
            after: updated.newContent
          })
        } else {
          plannedWrites.push({
            path: operation.path,
            content: updated.finalContent
          })
          changes.push({
            action: 'M',
            label: operation.displayPath,
            diffPath: operation.displayPath,
            before: updated.baseContent,
            after: updated.newContent
          })
        }
      }

      try {
        for (const write of plannedWrites) {
          throwIfAborted()
          await this.operations.mkdir(dirname(write.path))
          await this.operations.writeFile(write.path, write.content)
          throwIfAborted()
        }
        for (const deletePath of plannedDeletes) {
          throwIfAborted()
          await this.operations.remove(deletePath)
          throwIfAborted()
        }
      } catch (error) {
        await this.rollback(originals)
        throw error
      }

      const diffParts: string[] = []
      const patchParts: string[] = []
      let firstChangedLine: number | undefined

      for (const change of changes) {
        const diffResult = generateDiffString(change.before, change.after)
        if (diffResult.firstChangedLine !== undefined && firstChangedLine === undefined) {
          firstChangedLine = diffResult.firstChangedLine
        }
        const header = changes.length > 1 ? `${change.action} ${change.diffPath}\n` : ''
        diffParts.push(`${header}${diffResult.diff}`)
        patchParts.push(generateUnifiedPatch(
          change.diffPath,
          change.before,
          change.after
        ))
      }

      const summary = changes
        .map(change => `${change.action} ${change.label}`)
        .join('\n')

      return {
        success: true,
        content: `Successfully applied patch to ${changes.length} file(s):\n${summary}`,
        metadata: {
          diff: diffParts.join('\n'),
          patch: patchParts.join('\n'),
          firstChangedLine
        }
      }
    })
  }

  /** 解析路径、按队列键去重并检查重复的文件操作。 */
  private async resolveOperations(
    parsedOperations: ReturnType<typeof parsePatch>
  ): Promise<{
    operations: ResolvedPatchOperation[]
    affectedPaths: string[]
    lockKeys: string[]
  }> {
    const operations: ResolvedPatchOperation[] = []
    const affectedPaths: string[] = []
    const lockKeys: string[] = []
    const seen = new Map<string, string>()

    // 使用文件队列的真实路径键登记，避免符号链接别名触发重复加锁或冲突操作。
    const registerPath = async (
      absolutePath: string,
      displayPath: string
    ): Promise<void> => {
      const lockKey = await getMutationQueueKey(absolutePath)
      const existing = seen.get(lockKey)
      if (existing !== undefined) {
        throw new Error(
          `Patch contains multiple operations affecting "${displayPath}" (already used by "${existing}").`
        )
      }
      seen.set(lockKey, displayPath)
      affectedPaths.push(absolutePath)
      lockKeys.push(lockKey)
    }

    for (const operation of parsedOperations) {
      const absolutePath = resolveToCwd(operation.path, this.cwd)

      if (operation.type === 'add') {
        await registerPath(absolutePath, operation.path)
        operations.push({
          type: 'add',
          path: absolutePath,
          displayPath: operation.path,
          lines: operation.lines,
          noTrailingNewline: operation.noTrailingNewline
        })
        continue
      }

      if (operation.type === 'delete') {
        await registerPath(absolutePath, operation.path)
        operations.push({
          type: 'delete',
          path: absolutePath,
          displayPath: operation.path
        })
        continue
      }

      await registerPath(absolutePath, operation.path)
      let moveTo: string | undefined
      let moveDisplayPath: string | undefined

      if (operation.moveTo) {
        const destination = resolveToCwd(operation.moveTo, this.cwd)
        if (destination !== absolutePath) {
          await registerPath(destination, operation.moveTo)
          moveTo = destination
          moveDisplayPath = operation.moveTo
        }
      }

      operations.push({
        type: 'update',
        path: absolutePath,
        displayPath: operation.path,
        moveTo,
        moveDisplayPath,
        hunks: operation.hunks
      })
    }

    return { operations, affectedPaths, lockKeys }
  }

  /** 写入失败时尽力恢复所有涉及路径的原始内容。 */
  private async rollback(
    originals: Map<string, Buffer | undefined>
  ): Promise<void> {
    const entries = [...originals.entries()].reverse()
    for (const [absolutePath, original] of entries) {
      try {
        if (original === undefined) {
          await this.operations.remove(absolutePath)
        } else {
          await this.operations.mkdir(dirname(absolutePath))
          await this.operations.writeFile(absolutePath, original)
        }
      } catch {
        // 回滚阶段忽略单个路径错误，优先保留并抛出原始失败原因。
      }
    }
  }
}

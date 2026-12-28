import {
  detectLineEnding,
  normalizeForFuzzyMatch,
  normalizeToLF,
  restoreLineEndings
} from '../utils/edit-diff'
import { splitBom } from '../utils/text-utils'

export type PatchHunkLineType = 'context' | 'remove' | 'add'

export interface PatchHunkLine {
  type: PatchHunkLineType
  text: string
  noNewline?: boolean
}

export interface PatchHunk {
  anchor?: string
  endOfFile?: boolean
  lines: PatchHunkLine[]
}

export type ApplyPatchOperation =
  | { type: 'add'; path: string; lines: string[]; noTrailingNewline?: boolean }
  | { type: 'delete'; path: string }
  | { type: 'update'; path: string; moveTo?: string; hunks: PatchHunk[] }

export interface UpdatedFileContent {
  baseContent: string
  newContent: string
  finalContent: string
}

const BEGIN_PATCH = '*** Begin Patch'
const END_PATCH = '*** End Patch'
const END_OF_FILE = '*** End of File'
const ADD_FILE_PREFIX = '*** Add File:'
const UPDATE_FILE_PREFIX = '*** Update File:'
const DELETE_FILE_PREFIX = '*** Delete File:'
const MOVE_TO_PREFIX = '*** Move to:'
const NO_NEWLINE_MARKER = '\\ No newline at end of file'

/** 判断一行是否为列首的文件操作头或补丁结束标记。 */
function isFileBoundary(line: string): boolean {
  const trimmedEnd = line.trimEnd()
  return trimmedEnd === END_PATCH
    || trimmedEnd.startsWith(ADD_FILE_PREFIX)
    || trimmedEnd.startsWith(UPDATE_FILE_PREFIX)
    || trimmedEnd.startsWith(DELETE_FILE_PREFIX)
}

/** 判断一行是否以指定的文件操作前缀开头。 */
function hasHeaderPrefix(line: string, prefix: string): boolean {
  return line.trimStart().startsWith(prefix)
}

/** 从文件操作头中提取并校验路径。 */
function parseHeaderPath(line: string, prefix: string, lineNumber: number): string {
  const rawPath = line.trimStart().slice(prefix.length).trim()
  if (!rawPath) {
    throw new Error(`Patch line ${lineNumber}: file path is required after ${prefix}`)
  }
  return rawPath
}

/** 从指定位置向后查找第一条非空行。 */
function nextNonBlankLine(lines: string[], startIndex: number): string | undefined {
  for (let index = startIndex; index < lines.length; index += 1) {
    if (lines[index].trim() !== '') return lines[index]
  }
  return undefined
}

/** 去掉补丁外围空白和可选的 Markdown 代码围栏，并按行拆分。 */
function preparePatchLines(patch: string): string[] {
  const normalized = normalizeToLF(patch)
  const lines = normalized.split('\n')

  let start = 0
  let end = lines.length
  while (start < end && lines[start].trim() === '') start += 1
  while (end > start && lines[end - 1].trim() === '') end -= 1

  let content = lines.slice(start, end)
  if (
    content.length >= 2
    && content[0].trim().startsWith('```')
    && content[content.length - 1].trim() === '```'
  ) {
    content = content.slice(1, -1)
  }

  return content
}

/** 解析补丁文本为文件级操作列表。 */
export function parsePatch(patch: string): ApplyPatchOperation[] {
  const lines = preparePatchLines(patch)
  if (lines.length === 0 || lines[0].trim() !== BEGIN_PATCH) {
    throw new Error(`Patch must start with "${BEGIN_PATCH}".`)
  }

  const operations: ApplyPatchOperation[] = []
  let index = 1
  let ended = false

  while (index < lines.length) {
    const line = lines[index]
    const lineNumber = index + 1
    const trimmed = line.trim()

    if (trimmed === END_PATCH) {
      ended = true
      index += 1
      break
    }

    if (trimmed === '') {
      index += 1
      continue
    }

    if (hasHeaderPrefix(line, ADD_FILE_PREFIX)) {
      const filePath = parseHeaderPath(line, ADD_FILE_PREFIX, lineNumber)
      index += 1
      const addedLines: string[] = []
      let noTrailingNewline = false

      while (index < lines.length && !isFileBoundary(lines[index])) {
        const contentLine = lines[index]
        if (contentLine.startsWith('+')) {
          addedLines.push(contentLine.slice(1))
        } else if (contentLine === '') {
          // 仅保留新增内容中间的裸空行，忽略文件段之间的空行分隔。
          const nextLine = nextNonBlankLine(lines, index + 1)
          if (nextLine?.startsWith('+')) addedLines.push('')
        } else if (contentLine.trimEnd() === NO_NEWLINE_MARKER) {
          noTrailingNewline = true
        } else {
          throw new Error(
            `Patch line ${index + 1}: Add File lines must start with "+".`
          )
        }
        index += 1
      }

      operations.push({
        type: 'add',
        path: filePath,
        lines: addedLines,
        noTrailingNewline
      })
      continue
    }

    if (hasHeaderPrefix(line, DELETE_FILE_PREFIX)) {
      const filePath = parseHeaderPath(line, DELETE_FILE_PREFIX, lineNumber)
      operations.push({ type: 'delete', path: filePath })
      index += 1
      continue
    }

    if (hasHeaderPrefix(line, UPDATE_FILE_PREFIX)) {
      const filePath = parseHeaderPath(line, UPDATE_FILE_PREFIX, lineNumber)
      index += 1
      let moveTo: string | undefined

      if (index < lines.length && hasHeaderPrefix(lines[index], MOVE_TO_PREFIX)) {
        moveTo = parseHeaderPath(lines[index], MOVE_TO_PREFIX, index + 1)
        index += 1
      }

      const hunks: PatchHunk[] = []
      let currentHunk: PatchHunk | undefined

      // 结束当前 hunk，并在写入结果前确认它确实包含增删行。
      const finishHunk = (): void => {
        if (!currentHunk) return
        const hasChange = currentHunk.lines.some(item => item.type !== 'context')
        if (!hasChange) {
          throw new Error(
            `Update File ${filePath}: each hunk must contain at least one "-" or "+" line.`
          )
        }
        hunks.push(currentHunk)
        currentHunk = undefined
      }

      while (index < lines.length && !isFileBoundary(lines[index])) {
        const hunkLine = lines[index]

        if (hunkLine.startsWith('@@')) {
          finishHunk()
          const anchor = hunkLine.slice(2).trim()
          currentHunk = { lines: [] }
          if (anchor) currentHunk.anchor = anchor
          index += 1
          continue
        }

        if (hunkLine.trimEnd() === END_OF_FILE) {
          if (!currentHunk) currentHunk = { lines: [] }
          currentHunk.endOfFile = true
          index += 1
          continue
        }

        if (hunkLine === '') {
          // 文件段、@@ 分节前的裸空行视为格式分隔，其余裸空行按空上下文处理。
          const nextLine = nextNonBlankLine(lines, index + 1)
          if (
            nextLine === undefined
            || isFileBoundary(nextLine)
            || nextLine.startsWith('@@')
          ) {
            index += 1
            continue
          }
        }

        if (hunkLine.trimEnd() === NO_NEWLINE_MARKER) {
          const lastLine = currentHunk?.lines[currentHunk.lines.length - 1]
          if (!lastLine) {
            throw new Error(
              `Patch line ${index + 1}: "${NO_NEWLINE_MARKER}" must follow a patch line.`
            )
          }
          lastLine.noNewline = true
          index += 1
          continue
        }

        if (!currentHunk) currentHunk = { lines: [] }

        if (hunkLine.startsWith(' ')) {
          currentHunk.lines.push({ type: 'context', text: hunkLine.slice(1) })
        } else if (hunkLine.startsWith('-')) {
          currentHunk.lines.push({ type: 'remove', text: hunkLine.slice(1) })
        } else if (hunkLine.startsWith('+')) {
          currentHunk.lines.push({ type: 'add', text: hunkLine.slice(1) })
        } else if (hunkLine === '') {
          currentHunk.lines.push({ type: 'context', text: '' })
        } else {
          throw new Error(
            `Patch line ${index + 1}: Update File lines must start with " ", "-", or "+".`
          )
        }
        index += 1
      }

      finishHunk()
      if (hunks.length === 0 && !moveTo) {
        throw new Error(
          `Update File ${filePath}: expected at least one hunk or a "*** Move to:" line.`
        )
      }

      operations.push({ type: 'update', path: filePath, moveTo, hunks })
      continue
    }

    throw new Error(
      `Patch line ${lineNumber}: expected a file header (Add, Update, or Delete File).`
    )
  }

  if (!ended) {
    throw new Error(`Patch is missing "${END_PATCH}".`)
  }
  if (lines.slice(index).some(line => line.trim() !== '')) {
    throw new Error(`Unexpected content after "${END_PATCH}".`)
  }
  if (operations.length === 0) {
    throw new Error('Patch does not contain any file operations.')
  }

  return operations
}

/** 将补丁中的多行文本构造为新增文件内容。 */
export function buildAddedFileContent(
  lines: string[],
  noTrailingNewline = false
): string {
  if (lines.length === 0) return ''
  return `${lines.join('\n')}${noTrailingNewline ? '' : '\n'}`
}

/** 判断两行文本是否精确相等。 */
function linesEqual(actual: string, expected: string): boolean {
  return actual === expected
}

/** 比较两行文本是否可在模糊匹配空间相等。 */
function linesMatchFuzzy(actual: string, expected: string): boolean {
  return actual === expected
    || normalizeForFuzzyMatch(actual) === normalizeForFuzzyMatch(expected)
}

/** 在剩余行中查找 hunk 的全部匹配位置，先精确匹配，再回退到模糊匹配。 */
function findHunkMatches(
  lines: string[],
  beforeLines: string[],
  searchStart: number,
  endOfFile: boolean
): number[] {
  // 按指定匹配模式收集所有候选位置，供唯一性检查和 EOF 约束使用。
  const collectMatches = (exactOnly: boolean): number[] => {
    const matches: number[] = []
    for (let start = searchStart; start + beforeLines.length <= lines.length; start += 1) {
      if (endOfFile && start + beforeLines.length !== lines.length) continue
      let matched = true
      for (let offset = 0; offset < beforeLines.length; offset += 1) {
        const actual = lines[start + offset]
        const expected = beforeLines[offset]
        const isMatch = exactOnly
          ? linesEqual(actual, expected)
          : linesMatchFuzzy(actual, expected)
        if (!isMatch) {
          matched = false
          break
        }
      }
      if (matched) matches.push(start)
    }
    return matches
  }

  const exactMatches = collectMatches(true)
  return exactMatches.length > 0 ? exactMatches : collectMatches(false)
}

/** 将规范化文本拆分为行数组并记录是否有尾随换行。 */
function splitContentLines(content: string): { lines: string[], trailingNewline: boolean } {
  if (content === '') return { lines: [], trailingNewline: false }
  const trailingNewline = content.endsWith('\n')
  const lines = content.split('\n')
  if (trailingNewline) lines.pop()
  return { lines, trailingNewline }
}

/** 将行数组按指定尾随换行设置合并为文本。 */
function joinContentLines(lines: string[], trailingNewline: boolean): string {
  if (lines.length === 0) return ''
  return lines.join('\n') + (trailingNewline ? '\n' : '')
}

/** 在行数组中查找 hunk 的唯一匹配位置。 */
function findHunkStart(
  lines: string[],
  hunk: PatchHunk,
  cursor: number,
  filePath: string
): number {
  const beforeLines = hunk.lines
    .filter(item => item.type !== 'add')
    .map(item => item.text)

  if (beforeLines.length === 0) {
    if (lines.length === 0 && cursor === 0) return 0
    throw new Error(
      `Update File ${filePath}: hunk has additions but no context or removed lines to locate the insertion point.`
    )
  }

  let searchStart = cursor
  if (hunk.anchor) {
    const exactAnchorIndex = lines.findIndex(
      (line, lineIndex) => lineIndex >= cursor && linesEqual(line, hunk.anchor!)
    )
    const anchorIndex = exactAnchorIndex >= 0
      ? exactAnchorIndex
      : lines.findIndex(
          (line, lineIndex) => lineIndex >= cursor && linesMatchFuzzy(line, hunk.anchor!)
        )
    if (anchorIndex >= 0) searchStart = anchorIndex
  }

  const matches = findHunkMatches(
    lines,
    beforeLines,
    searchStart,
    hunk.endOfFile === true
  )

  if (matches.length === 0) {
    throw new Error(
      `Update File ${filePath}: hunk context was not found. Include more context or check the file content.`
    )
  }
  if (matches.length > 1) {
    throw new Error(
      `Update File ${filePath}: hunk is ambiguous. Include more context lines to identify a unique location.`
    )
  }

  return matches[0]
}

/** 在保留原换行符和 BOM 的前提下应用全部更新 hunk。 */
export function applyUpdateHunks(
  rawContent: string,
  hunks: PatchHunk[],
  filePath: string
): UpdatedFileContent {
  const { bom, text } = splitBom(rawContent)
  const originalEnding = detectLineEnding(text)
  const baseContent = normalizeToLF(text)
  const split = splitContentLines(baseContent)
  const lines = split.lines
  let trailingNewline = split.trailingNewline
  let cursor = 0

  for (const hunk of hunks) {
    const start = findHunkStart(lines, hunk, cursor, filePath)
    const oldLineCount = lines.length
    const previousTrailingNewline = trailingNewline
    const beforeLineCount = hunk.lines.filter(item => item.type !== 'add').length
    const touchesEnd = start + beforeLineCount === oldLineCount
    const replacement: string[] = []
    let sourceIndex = start
    let lastProduced: {
      kind: 'context' | 'add'
      originalIndex?: number
      noNewline: boolean
    } | undefined

    for (const item of hunk.lines) {
      if (item.type === 'context') {
        replacement.push(lines[sourceIndex])
        lastProduced = {
          kind: 'context',
          originalIndex: sourceIndex,
          noNewline: item.noNewline === true
        }
        sourceIndex += 1
      } else if (item.type === 'remove') {
        sourceIndex += 1
      } else {
        replacement.push(item.text)
        lastProduced = {
          kind: 'add',
          noNewline: item.noNewline === true
        }
      }
    }

    lines.splice(start, sourceIndex - start, ...replacement)
    cursor = start + replacement.length

    // 只有触及文件末尾的 hunk 才可能改变整个文件的尾随换行状态。
    if (touchesEnd) {
      if (!lastProduced) {
        trailingNewline = lines.length > 0
      } else if (lastProduced.kind === 'add') {
        trailingNewline = !lastProduced.noNewline
      } else if (lastProduced.noNewline) {
        trailingNewline = false
      } else {
        const wasOriginalLast = lastProduced.originalIndex === oldLineCount - 1
        trailingNewline = wasOriginalLast ? previousTrailingNewline : true
      }
    }
  }

  const newContent = joinContentLines(lines, trailingNewline)
  const finalContent = bom + restoreLineEndings(newContent, originalEnding)
  return { baseContent, newContent, finalContent }
}

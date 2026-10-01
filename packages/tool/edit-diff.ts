import * as Diff from 'diff'

export interface Edit {
  oldText: string
  newText: string
}

export interface AppliedEditsResult {
  baseContent: string
  newContent: string
}

interface LineSpan {
  start: number
  end: number
}

interface MatchedEdit {
  editIndex: number
  matchIndex: number
  matchLength: number
  newText: string
}

type TextReplacement = Pick<MatchedEdit, 'matchIndex' | 'matchLength' | 'newText'>

export interface FuzzyMatchResult {
  found: boolean
  index: number
  matchLength: number
  usedFuzzyMatch: boolean
  contentForReplacement: string
}

/** 检测文本优先使用的换行符风格；无法判断时返回 LF。 */
export function detectLineEnding(content: string): '\r\n' | '\n' {
  const crlfIndex = content.indexOf('\r\n')
  const lfIndex = content.indexOf('\n')
  if (lfIndex === -1 || crlfIndex === -1) return '\n'
  return crlfIndex < lfIndex ? '\r\n' : '\n'
}

/** 将 CRLF 和单独的 CR 换行统一转换为 LF。 */
export function normalizeToLF(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/** 将 LF 文本恢复为指定的换行符风格。 */
export function restoreLineEndings(text: string, ending: '\r\n' | '\n'): string {
  return ending === '\r\n' ? text.replace(/\n/g, '\r\n') : text
}

/** 规范化尾随空白、智能引号、Unicode 连字符和特殊空格，用于模糊匹配。 */
export function normalizeForFuzzyMatch(text: string): string {
  return text
    .normalize('NFKC')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' ')
}

/** 拆分文本并保留每一行原有的换行符。 */
function splitLinesWithEndings(content: string): string[] {
  return content.match(/[^\n]*\n|[^\n]+/g) ?? []
}

/** 计算每一行在完整文本中的起止字符偏移。 */
function getLineSpans(content: string): LineSpan[] {
  let offset = 0
  return splitLinesWithEndings(content).map(line => {
    const span = { start: offset, end: offset + line.length }
    offset = span.end
    return span
  })
}

/** 将替换字符范围换算为其覆盖的行范围。 */
function getReplacementLineRange(
  lines: LineSpan[],
  replacement: TextReplacement
): { startLine: number, endLine: number } {
  const replacementStart = replacement.matchIndex
  const replacementEnd = replacement.matchIndex + replacement.matchLength

  let startLine = -1
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (replacementStart >= line.start && replacementStart < line.end) {
      startLine = index
      break
    }
  }
  if (startLine === -1) {
    throw new Error('Replacement range is outside the base content.')
  }

  let endLine = startLine
  while (endLine < lines.length && lines[endLine].end < replacementEnd) {
    endLine += 1
  }
  if (endLine >= lines.length) {
    throw new Error('Replacement range is outside the base content.')
  }

  return { startLine, endLine: endLine + 1 }
}

/** 从后向前应用替换，避免前面的修改影响后续字符偏移。 */
function applyReplacements(
  content: string,
  replacements: TextReplacement[],
  offset = 0
): string {
  let result = content
  for (let index = replacements.length - 1; index >= 0; index -= 1) {
    const replacement = replacements[index]
    const matchIndex = replacement.matchIndex - offset
    result = result.substring(0, matchIndex)
      + replacement.newText
      + result.substring(matchIndex + replacement.matchLength)
  }
  return result
}

/** 在模糊匹配空间应用替换，同时保留未触及行的原始字节。 */
export function applyReplacementsPreservingUnchangedLines(
  originalContent: string,
  baseContent: string,
  replacements: TextReplacement[]
): string {
  const originalLines = splitLinesWithEndings(originalContent)
  const baseLines = getLineSpans(baseContent)
  if (originalLines.length !== baseLines.length) {
    throw new Error('Cannot preserve unchanged lines because the base content has a different line count.')
  }

  const groups: Array<{
    startLine: number
    endLine: number
    replacements: TextReplacement[]
  }> = []
  const sortedReplacements = [...replacements].sort((a, b) => a.matchIndex - b.matchIndex)
  for (const replacement of sortedReplacements) {
    const range = getReplacementLineRange(baseLines, replacement)
    const current = groups[groups.length - 1]
    if (current && range.startLine < current.endLine) {
      current.endLine = Math.max(current.endLine, range.endLine)
      current.replacements.push(replacement)
      continue
    }
    groups.push({ ...range, replacements: [replacement] })
  }

  let originalLineIndex = 0
  let result = ''
  for (const group of groups) {
    result += originalLines.slice(originalLineIndex, group.startLine).join('')

    const groupStartOffset = baseLines[group.startLine].start
    const groupEndOffset = baseLines[group.endLine - 1].end
    result += applyReplacements(
      baseContent.slice(groupStartOffset, groupEndOffset),
      group.replacements,
      groupStartOffset
    )
    originalLineIndex = group.endLine
  }
  result += originalLines.slice(originalLineIndex).join('')

  return result
}

/** 先尝试精确匹配，再在规范化文本空间中尝试模糊匹配。 */
export function fuzzyFindText(content: string, oldText: string): FuzzyMatchResult {
  const exactIndex = content.indexOf(oldText)
  if (exactIndex !== -1) {
    return {
      found: true,
      index: exactIndex,
      matchLength: oldText.length,
      usedFuzzyMatch: false,
      contentForReplacement: content
    }
  }

  const fuzzyContent = normalizeForFuzzyMatch(content)
  const fuzzyOldText = normalizeForFuzzyMatch(oldText)
  const fuzzyIndex = fuzzyContent.indexOf(fuzzyOldText)
  if (fuzzyIndex === -1) {
    return {
      found: false,
      index: -1,
      matchLength: 0,
      usedFuzzyMatch: false,
      contentForReplacement: content
    }
  }

  return {
    found: true,
    index: fuzzyIndex,
    matchLength: fuzzyOldText.length,
    usedFuzzyMatch: true,
    contentForReplacement: fuzzyContent
  }
}

/** 按模糊匹配的规范化规则统计目标文本出现次数。 */
function countOccurrences(content: string, oldText: string): number {
  const fuzzyContent = normalizeForFuzzyMatch(content)
  const fuzzyOldText = normalizeForFuzzyMatch(oldText)
  return fuzzyContent.split(fuzzyOldText).length - 1
}

/** 构造 oldText 未找到时的单项或多项编辑错误。 */
function getNotFoundError(path: string, editIndex: number, totalEdits: number): Error {
  if (totalEdits === 1) {
    return new Error(
      `Could not find the exact text in ${path}. The old text must match exactly including all whitespace and newlines.`
    )
  }
  return new Error(
    `Could not find edits[${editIndex}] in ${path}. The oldText must match exactly including all whitespace and newlines.`
  )
}

/** 构造 oldText 出现多次、无法唯一定位时的错误。 */
function getDuplicateError(
  path: string,
  editIndex: number,
  totalEdits: number,
  occurrences: number
): Error {
  if (totalEdits === 1) {
    return new Error(
      `Found ${occurrences} occurrences of the text in ${path}. The text must be unique. Please provide more context to make it unique.`
    )
  }
  return new Error(
    `Found ${occurrences} occurrences of edits[${editIndex}] in ${path}. Each oldText must be unique. Please provide more context to make it unique.`
  )
}

/** 构造 oldText 为空时的单项或多项编辑错误。 */
function getEmptyOldTextError(path: string, editIndex: number, totalEdits: number): Error {
  if (totalEdits === 1) return new Error(`oldText must not be empty in ${path}.`)
  return new Error(`edits[${editIndex}].oldText must not be empty in ${path}.`)
}

/** 构造替换前后内容完全一致时的错误。 */
function getNoChangeError(path: string, totalEdits: number): Error {
  if (totalEdits === 1) {
    return new Error(
      `No changes made to ${path}. The replacement produced identical content. This might indicate an issue with special characters or the text not existing as expected.`
    )
  }
  return new Error(`No changes made to ${path}. The replacements produced identical content.`)
}

/** 将所有 edit 匹配到同一份原始内容，再从后向前应用非重叠替换。 */
export function applyEditsToNormalizedContent(
  normalizedContent: string,
  edits: Edit[],
  path: string
): AppliedEditsResult {
  const normalizedEdits = edits.map(edit => ({
    oldText: normalizeToLF(edit.oldText),
    newText: normalizeToLF(edit.newText)
  }))

  for (let index = 0; index < normalizedEdits.length; index += 1) {
    if (normalizedEdits[index].oldText.length === 0) {
      throw getEmptyOldTextError(path, index, normalizedEdits.length)
    }
  }

  const initialMatches = normalizedEdits.map(edit =>
    fuzzyFindText(normalizedContent, edit.oldText))
  const usedFuzzyMatch = initialMatches.some(match => match.usedFuzzyMatch)
  const replacementBaseContent = usedFuzzyMatch
    ? normalizeForFuzzyMatch(normalizedContent)
    : normalizedContent

  const matchedEdits: MatchedEdit[] = []
  for (let index = 0; index < normalizedEdits.length; index += 1) {
    const edit = normalizedEdits[index]
    const matchResult = fuzzyFindText(replacementBaseContent, edit.oldText)
    if (!matchResult.found) {
      throw getNotFoundError(path, index, normalizedEdits.length)
    }

    const occurrences = countOccurrences(replacementBaseContent, edit.oldText)
    if (occurrences > 1) {
      throw getDuplicateError(path, index, normalizedEdits.length, occurrences)
    }

    matchedEdits.push({
      editIndex: index,
      matchIndex: matchResult.index,
      matchLength: matchResult.matchLength,
      newText: edit.newText
    })
  }

  matchedEdits.sort((a, b) => a.matchIndex - b.matchIndex)
  for (let index = 1; index < matchedEdits.length; index += 1) {
    const previous = matchedEdits[index - 1]
    const current = matchedEdits[index]
    if (previous.matchIndex + previous.matchLength > current.matchIndex) {
      throw new Error(
        `edits[${previous.editIndex}] and edits[${current.editIndex}] overlap in ${path}. Merge them into one edit or target disjoint regions.`
      )
    }
  }

  const baseContent = normalizedContent
  const newContent = usedFuzzyMatch
    ? applyReplacementsPreservingUnchangedLines(
        normalizedContent,
        replacementBaseContent,
        matchedEdits
      )
    : applyReplacements(replacementBaseContent, matchedEdits)

  if (baseContent === newContent) {
    throw getNoChangeError(path, normalizedEdits.length)
  }

  return { baseContent, newContent }
}

/** 生成标准 unified patch。 */
export function generateUnifiedPatch(
  path: string,
  oldContent: string,
  newContent: string,
  contextLines = 4
): string {
  return Diff.createTwoFilesPatch(
    path,
    path,
    oldContent,
    newContent,
    undefined,
    undefined,
    {
      context: contextLines,
      headerOptions: Diff.FILE_HEADERS_ONLY
    }
  )
}

/** 生成包含行号和上下文的展示 diff，并返回新文件中的首个变更行。 */
export function generateDiffString(
  oldContent: string,
  newContent: string,
  contextLines = 4
): { diff: string, firstChangedLine: number | undefined } {
  const parts = Diff.diffLines(oldContent, newContent)
  const output: string[] = []
  const oldLines = oldContent.split('\n')
  const newLines = newContent.split('\n')
  const maxLineNumber = Math.max(oldLines.length, newLines.length)
  const lineNumberWidth = String(maxLineNumber).length

  let oldLineNumber = 1
  let newLineNumber = 1
  let lastWasChange = false
  let firstChangedLine: number | undefined

  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    const raw = part.value.split('\n')
    if (raw[raw.length - 1] === '') raw.pop()

    if (part.added || part.removed) {
      if (firstChangedLine === undefined) firstChangedLine = newLineNumber

      for (const line of raw) {
        if (part.added) {
          const lineNumber = String(newLineNumber).padStart(lineNumberWidth, ' ')
          output.push(`+${lineNumber} ${line}`)
          newLineNumber += 1
        } else {
          const lineNumber = String(oldLineNumber).padStart(lineNumberWidth, ' ')
          output.push(`-${lineNumber} ${line}`)
          oldLineNumber += 1
        }
      }
      lastWasChange = true
      continue
    }

    const nextPartIsChange = index < parts.length - 1
      && (parts[index + 1].added || parts[index + 1].removed)
    const hasLeadingChange = lastWasChange
    const hasTrailingChange = nextPartIsChange

    if (hasLeadingChange && hasTrailingChange) {
      if (raw.length <= contextLines * 2) {
        for (const line of raw) {
          const lineNumber = String(oldLineNumber).padStart(lineNumberWidth, ' ')
          output.push(` ${lineNumber} ${line}`)
          oldLineNumber += 1
          newLineNumber += 1
        }
      } else {
        const leadingLines = raw.slice(0, contextLines)
        const trailingLines = raw.slice(raw.length - contextLines)
        const skippedLines = raw.length - leadingLines.length - trailingLines.length

        for (const line of leadingLines) {
          const lineNumber = String(oldLineNumber).padStart(lineNumberWidth, ' ')
          output.push(` ${lineNumber} ${line}`)
          oldLineNumber += 1
          newLineNumber += 1
        }

        output.push(` ${''.padStart(lineNumberWidth, ' ')} ...`)
        oldLineNumber += skippedLines
        newLineNumber += skippedLines

        for (const line of trailingLines) {
          const lineNumber = String(oldLineNumber).padStart(lineNumberWidth, ' ')
          output.push(` ${lineNumber} ${line}`)
          oldLineNumber += 1
          newLineNumber += 1
        }
      }
    } else if (hasLeadingChange) {
      const shownLines = raw.slice(0, contextLines)
      const skippedLines = raw.length - shownLines.length

      for (const line of shownLines) {
        const lineNumber = String(oldLineNumber).padStart(lineNumberWidth, ' ')
        output.push(` ${lineNumber} ${line}`)
        oldLineNumber += 1
        newLineNumber += 1
      }

      if (skippedLines > 0) {
        output.push(` ${''.padStart(lineNumberWidth, ' ')} ...`)
        oldLineNumber += skippedLines
        newLineNumber += skippedLines
      }
    } else if (hasTrailingChange) {
      const skippedLines = Math.max(0, raw.length - contextLines)
      if (skippedLines > 0) {
        output.push(` ${''.padStart(lineNumberWidth, ' ')} ...`)
        oldLineNumber += skippedLines
        newLineNumber += skippedLines
      }

      for (const line of raw.slice(skippedLines)) {
        const lineNumber = String(oldLineNumber).padStart(lineNumberWidth, ' ')
        output.push(` ${lineNumber} ${line}`)
        oldLineNumber += 1
        newLineNumber += 1
      }
    } else {
      oldLineNumber += raw.length
      newLineNumber += raw.length
    }

    lastWasChange = false
  }

  return { diff: output.join('\n'), firstChangedLine }
}

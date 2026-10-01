export const DEFAULT_MAX_LINES = 2_000
export const DEFAULT_MAX_BYTES = 50 * 1024
export const GREP_MAX_LINE_LENGTH = 500

export interface TruncationResult {
  content: string
  truncated: boolean
  truncatedBy: 'lines' | 'bytes' | null
  totalLines: number
  totalBytes: number
  outputLines: number
  outputBytes: number
  lastLinePartial: boolean
  firstLineExceedsLimit: boolean
  maxLines: number
  maxBytes: number
}

export interface TruncationOptions {
  maxLines?: number
  maxBytes?: number
}

/** 按截断统计口径拆分行，不把末尾换行额外计算为空行。 */
function splitLinesForCounting(content: string): string[] {
  if (content.length === 0) return []
  const lines = content.split('\n')
  if (content.endsWith('\n')) lines.pop()
  return lines
}

/** 将字节数格式化为紧凑、易读的 B、KB 或 MB 文本。 */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

/**
 * 从内容头部保留同时满足行数和 UTF-8 字节数限制的完整行。
 * 首行本身超过字节限制时返回空内容，并通过结果字段标记该情况。
 */
export function truncateHead(
  content: string,
  options: TruncationOptions = {}
): TruncationResult {
  const maxLines = options.maxLines ?? DEFAULT_MAX_LINES
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const totalBytes = Buffer.byteLength(content, 'utf-8')
  const lines = splitLinesForCounting(content)
  const totalLines = lines.length

  if (totalLines <= maxLines && totalBytes <= maxBytes) {
    return {
      content,
      truncated: false,
      truncatedBy: null,
      totalLines,
      totalBytes,
      outputLines: totalLines,
      outputBytes: totalBytes,
      lastLinePartial: false,
      firstLineExceedsLimit: false,
      maxLines,
      maxBytes
    }
  }

  const firstLineBytes = Buffer.byteLength(lines[0] ?? '', 'utf-8')
  if (firstLineBytes > maxBytes) {
    return {
      content: '',
      truncated: true,
      truncatedBy: 'bytes',
      totalLines,
      totalBytes,
      outputLines: 0,
      outputBytes: 0,
      lastLinePartial: false,
      firstLineExceedsLimit: true,
      maxLines,
      maxBytes
    }
  }

  const outputLines: string[] = []
  let outputBytes = 0
  let truncatedBy: 'lines' | 'bytes' = 'lines'

  for (let index = 0; index < lines.length && index < maxLines; index += 1) {
    const line = lines[index] ?? ''
    const lineBytes = Buffer.byteLength(line, 'utf-8') + (index > 0 ? 1 : 0)
    if (outputBytes + lineBytes > maxBytes) {
      truncatedBy = 'bytes'
      break
    }
    outputLines.push(line)
    outputBytes += lineBytes
  }

  if (outputLines.length >= maxLines && outputBytes <= maxBytes) {
    truncatedBy = 'lines'
  }

  const outputContent = outputLines.join('\n')
  return {
    content: outputContent,
    truncated: true,
    truncatedBy,
    totalLines,
    totalBytes,
    outputLines: outputLines.length,
    outputBytes: Buffer.byteLength(outputContent, 'utf-8'),
    lastLinePartial: false,
    firstLineExceedsLimit: false,
    maxLines,
    maxBytes
  }
}

/**
 * 从内容尾部保留同时满足行数和 UTF-8 字节数限制的内容。
 * 当最后一行本身超过字节限制时，会保留该行末尾能够容纳的部分。
 */
export function truncateTail(
  content: string,
  options: TruncationOptions = {}
): TruncationResult {
  const maxLines = options.maxLines ?? DEFAULT_MAX_LINES
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const totalBytes = Buffer.byteLength(content, 'utf-8')
  const lines = splitLinesForCounting(content)
  const totalLines = lines.length

  if (totalLines <= maxLines && totalBytes <= maxBytes) {
    return {
      content,
      truncated: false,
      truncatedBy: null,
      totalLines,
      totalBytes,
      outputLines: totalLines,
      outputBytes: totalBytes,
      lastLinePartial: false,
      firstLineExceedsLimit: false,
      maxLines,
      maxBytes
    }
  }

  const outputLines: string[] = []
  let outputBytes = 0
  let truncatedBy: 'lines' | 'bytes' = 'lines'
  let lastLinePartial = false

  for (
    let index = lines.length - 1;
    index >= 0 && outputLines.length < maxLines;
    index -= 1
  ) {
    const line = lines[index] ?? ''
    const lineBytes = Buffer.byteLength(line, 'utf-8')
      + (outputLines.length > 0 ? 1 : 0)
    if (outputBytes + lineBytes > maxBytes) {
      truncatedBy = 'bytes'
      if (outputLines.length === 0) {
        const truncatedLine = truncateStringToBytesFromEnd(line, maxBytes)
        outputLines.unshift(truncatedLine)
        outputBytes = Buffer.byteLength(truncatedLine, 'utf-8')
        lastLinePartial = true
      }
      break
    }
    outputLines.unshift(line)
    outputBytes += lineBytes
  }

  if (outputLines.length >= maxLines && outputBytes <= maxBytes) {
    truncatedBy = 'lines'
  }

  const outputContent = outputLines.join('\n')
  return {
    content: outputContent,
    truncated: true,
    truncatedBy,
    totalLines,
    totalBytes,
    outputLines: outputLines.length,
    outputBytes: Buffer.byteLength(outputContent, 'utf-8'),
    lastLinePartial,
    firstLineExceedsLimit: false,
    maxLines,
    maxBytes
  }
}

/** 从字符串末尾按 UTF-8 字节限制截取，并确保起点位于字符边界。 */
function truncateStringToBytesFromEnd(value: string, maxBytes: number): string {
  const buffer = Buffer.from(value, 'utf-8')
  if (buffer.length <= maxBytes) return value

  let start = buffer.length - maxBytes
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) {
    start += 1
  }
  return buffer.subarray(start).toString('utf-8')
}

/** 将单行截断到指定字符数，并追加明确的截断标记。 */
export function truncateLine(
  line: string,
  maxChars: number = GREP_MAX_LINE_LENGTH
): { text: string, wasTruncated: boolean } {
  if (line.length <= maxChars) {
    return { text: line, wasTruncated: false }
  }
  return {
    text: `${line.slice(0, maxChars)}... [truncated]`,
    wasTruncated: true
  }
}

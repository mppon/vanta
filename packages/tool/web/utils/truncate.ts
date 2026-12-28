export interface CharTruncationResult {
  content: string
  truncated: boolean
  totalChars: number
  returnedChars: number
}

/** 按字符数截断文本，并避免切分 UTF-16 代理对。 */
export function truncateChars(content: string, maxChars: number): CharTruncationResult {
  if (content.length <= maxChars) {
    return {
      content,
      truncated: false,
      totalChars: content.length,
      returnedChars: content.length
    }
  }

  let end = maxChars
  if (end > 0 && end < content.length) {
    const code = content.charCodeAt(end)
    if (code >= 0xDC00 && code <= 0xDFFF) end -= 1
  }
  const sliced = content.slice(0, end)
  return {
    content: sliced,
    truncated: true,
    totalChars: content.length,
    returnedChars: sliced.length
  }
}

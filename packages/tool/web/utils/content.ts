export type WebContentKind = 'html' | 'text'

export interface ParsedContentType {
  mimeType: string
  charset?: string
  kind: WebContentKind
  missing: boolean
}

/** 解析 Content-Type，并限制为可读的 HTML 或文本资源。 */
export function parseContentType(header: string | null): ParsedContentType {
  const raw = header?.trim() ?? ''
  const [mimePart = '', ...parameters] = raw.split(';')
  const mimeType = mimePart.trim().toLowerCase()
  let charset: string | undefined

  for (const parameter of parameters) {
    const separatorIndex = parameter.indexOf('=')
    if (separatorIndex === -1) continue
    const key = parameter.slice(0, separatorIndex).trim().toLowerCase()
    if (key !== 'charset') continue
    const value = parameter.slice(separatorIndex + 1).trim().replace(/^"|"$/g, '')
    if (value) charset = value
  }

  if (mimeType === 'text/html' || mimeType === 'application/xhtml+xml') {
    return { mimeType, charset, kind: 'html', missing: false }
  }

  const isText = mimeType === ''
    || mimeType.startsWith('text/')
    || mimeType === 'application/json'
    || mimeType.endsWith('+json')
    || mimeType === 'application/xml'
    || mimeType.endsWith('+xml')

  if (isText) {
    return { mimeType: mimeType || 'text/plain', charset, kind: 'text', missing: mimeType === '' }
  }

  throw new Error(
    `Unsupported Content-Type "${mimeType}". Only HTML and text resources are supported.`
  )
}

/** 从 HTML 头部字节中探测 meta charset 声明。 */
function detectMetaCharset(buffer: Buffer): string | undefined {
  const head = buffer.subarray(0, 4096).toString('latin1')
  const match = /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9._-]+)/i.exec(head)
  return match?.[1]
}

/** 根据 BOM 判断文本使用的 UTF-16 字节序。 */
function detectBomCharset(buffer: Buffer): string | undefined {
  if (buffer.length >= 2) {
    if (buffer[0] === 0xFF && buffer[1] === 0xFE) return 'utf-16le'
    if (buffer[0] === 0xFE && buffer[1] === 0xFF) return 'utf-16be'
  }
  if (buffer.length >= 3 && buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF) {
    return 'utf-8'
  }
  return undefined
}

/** 按响应字符集解码字节内容，HTML 缺少 charset 时尝试读取 meta 声明。 */
export function decodeResponseText(
  buffer: Buffer,
  charset?: string,
  html = false
): string {
  const label = charset?.trim()
    || detectBomCharset(buffer)
    || (html ? detectMetaCharset(buffer) : undefined)
    || 'utf-8'
  let text: string
  try {
    text = new TextDecoder(label, { fatal: false }).decode(buffer)
  } catch {
    text = new TextDecoder('utf-8', { fatal: false }).decode(buffer)
  }
  return text.startsWith('\uFEFF') ? text.slice(1) : text
}

/** 判断缺失 Content-Type 的响应体是否像二进制数据。 */
function isLikelyBinary(buffer: Buffer): boolean {
  if (buffer.length === 0) return false
  const sampleLength = Math.min(buffer.length, 4096)
  let suspicious = 0
  for (let index = 0; index < sampleLength; index += 1) {
    const byte = buffer[index] as number
    if (byte === 0) return true
    const isAllowedWhitespace = byte === 0x09 || byte === 0x0A || byte === 0x0C || byte === 0x0D
    if (!isAllowedWhitespace && (byte < 0x20 || byte === 0x7F)) {
      suspicious += 1
    }
  }
  return suspicious > Math.max(8, sampleLength * 0.05)
}

/** 在 Content-Type 缺失时拒绝疑似二进制响应，避免输出乱码。 */
export function assertDecodableBody(buffer: Buffer, contentType: ParsedContentType): void {
  if (contentType.missing && isLikelyBinary(buffer)) {
    throw new Error(
      'Unsupported Content-Type: response has no Content-Type header and appears to be binary.'
    )
  }
}

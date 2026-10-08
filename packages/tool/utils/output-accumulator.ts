import { randomBytes } from 'node:crypto'
import { createWriteStream, type WriteStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  truncateTail,
  type TruncationResult
} from './truncate'

export interface OutputAccumulatorOptions {
  maxLines?: number
  maxBytes?: number
  tempFilePrefix?: string
}

export interface OutputSnapshot {
  content: string
  truncation: TruncationResult
  fullOutputPath?: string
}

/** 为完整输出生成不可预测的临时日志文件路径。 */
function defaultTempFilePath(prefix: string): string {
  return join(tmpdir(), `${prefix}-${randomBytes(8).toString('hex')}.log`)
}

/** 计算文本的 UTF-8 字节数。 */
function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf-8')
}

/**
 * 以有限内存累积流式输出，并保留用于展示的尾部内容。
 * 输出超过限制时，自动将完整原始字节流写入临时文件。
 */
export class OutputAccumulator {
  private readonly maxLines: number
  private readonly maxBytes: number
  private readonly maxRollingBytes: number
  private readonly tempFilePrefix: string
  private readonly decoder = new TextDecoder()

  private rawChunks: Buffer[] = []
  private tailText = ''
  private tailBytes = 0
  private tailStartsAtLineBoundary = true
  private totalRawBytes = 0
  private totalDecodedBytes = 0
  private completedLines = 0
  private totalLines = 0
  private currentLineBytes = 0
  private hasOpenLine = false
  private finished = false
  private tempFilePath: string | undefined
  private tempFileStream: WriteStream | undefined

  constructor(options: OutputAccumulatorOptions = {}) {
    this.maxLines = options.maxLines ?? DEFAULT_MAX_LINES
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.maxRollingBytes = Math.max(this.maxBytes * 2, 1)
    this.tempFilePrefix = options.tempFilePrefix ?? 'vanta-output'
  }

  /** 追加一段原始输出，并通过流式解码器维护 UTF-8 字符边界。 */
  append(data: Buffer): void {
    if (this.finished) {
      throw new Error('Cannot append to a finished output accumulator')
    }

    this.totalRawBytes += data.length
    this.appendDecodedText(this.decoder.decode(data, { stream: true }))
    if (this.tempFileStream || this.shouldUseTempFile()) {
      this.ensureTempFile()
      this.tempFileStream?.write(data)
    } else if (data.length > 0) {
      this.rawChunks.push(data)
    }
  }

  /** 完成流式解码，并在已经超限时确保完整输出被持久化。 */
  finish(): void {
    if (this.finished) return
    this.finished = true
    this.appendDecodedText(this.decoder.decode())
    if (this.shouldUseTempFile()) this.ensureTempFile()
  }

  /** 获取当前尾部快照及完整的截断统计。 */
  snapshot(options: { persistIfTruncated?: boolean } = {}): OutputSnapshot {
    const tailTruncation = truncateTail(this.getSnapshotText(), {
      maxLines: this.maxLines,
      maxBytes: this.maxBytes
    })
    const truncated = this.totalLines > this.maxLines
      || this.totalDecodedBytes > this.maxBytes
    const truncatedBy = truncated
      ? tailTruncation.truncatedBy
        ?? (this.totalDecodedBytes > this.maxBytes ? 'bytes' : 'lines')
      : null
    const truncation: TruncationResult = {
      ...tailTruncation,
      truncated,
      truncatedBy,
      totalLines: this.totalLines,
      totalBytes: this.totalDecodedBytes,
      maxLines: this.maxLines,
      maxBytes: this.maxBytes
    }

    if (options.persistIfTruncated && truncation.truncated) {
      this.ensureTempFile()
    }
    return {
      content: truncation.content,
      truncation,
      fullOutputPath: this.tempFilePath
    }
  }

  /** 关闭完整输出文件，并等待缓冲区内容全部写入磁盘。 */
  async closeTempFile(): Promise<void> {
    if (!this.tempFileStream) return
    const stream = this.tempFileStream
    this.tempFileStream = undefined

    await new Promise<void>((resolve, reject) => {
      /** 处理文件流写入失败。 */
      const onError = (error: Error): void => {
        stream.off('finish', onFinish)
        reject(error)
      }
      /** 处理文件流写入完成。 */
      const onFinish = (): void => {
        stream.off('error', onError)
        resolve()
      }
      stream.once('error', onError)
      stream.once('finish', onFinish)
      stream.end()
    })
  }

  /** 返回当前最后一行已经解码的 UTF-8 字节数。 */
  getLastLineBytes(): number {
    return this.currentLineBytes
  }

  /** 更新解码文本、字节数和行数统计。 */
  private appendDecodedText(text: string): void {
    if (!text) return
    const bytes = byteLength(text)
    this.totalDecodedBytes += bytes
    this.tailText += text
    this.tailBytes += bytes
    if (this.tailBytes > this.maxRollingBytes * 2) this.trimTail()

    let newlines = 0
    let lastNewline = -1
    for (
      let index = text.indexOf('\n');
      index !== -1;
      index = text.indexOf('\n', index + 1)
    ) {
      newlines += 1
      lastNewline = index
    }
    if (newlines === 0) {
      this.currentLineBytes += bytes
      this.hasOpenLine = true
    } else {
      this.completedLines += newlines
      const tail = text.slice(lastNewline + 1)
      this.currentLineBytes = byteLength(tail)
      this.hasOpenLine = tail.length > 0
    }
    this.totalLines = this.completedLines + (this.hasOpenLine ? 1 : 0)
  }

  /** 将滚动文本缓冲区收缩到有限字节数，并维护行边界标记。 */
  private trimTail(): void {
    const buffer = Buffer.from(this.tailText, 'utf-8')
    if (buffer.length <= this.maxRollingBytes) {
      this.tailBytes = buffer.length
      return
    }

    let start = buffer.length - this.maxRollingBytes
    while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) {
      start += 1
    }
    this.tailStartsAtLineBoundary = start === 0
      ? this.tailStartsAtLineBoundary
      : buffer[start - 1] === 0x0a
    this.tailText = buffer.subarray(start).toString('utf-8')
    this.tailBytes = byteLength(this.tailText)
  }

  /** 丢弃滚动缓冲区开头不完整的行，返回可安全截断的文本。 */
  private getSnapshotText(): string {
    if (this.tailStartsAtLineBoundary) return this.tailText
    const firstNewline = this.tailText.indexOf('\n')
    return firstNewline === -1 ? this.tailText : this.tailText.slice(firstNewline + 1)
  }

  /** 判断完整输出是否已经超过行数或字节数限制。 */
  private shouldUseTempFile(): boolean {
    return this.totalRawBytes > this.maxBytes
      || this.totalDecodedBytes > this.maxBytes
      || this.totalLines > this.maxLines
  }

  /** 首次超限时创建临时文件，并补写此前保存在内存中的原始数据。 */
  private ensureTempFile(): void {
    if (this.tempFilePath) return
    this.tempFilePath = defaultTempFilePath(this.tempFilePrefix)
    this.tempFileStream = createWriteStream(this.tempFilePath)
    for (const chunk of this.rawChunks) this.tempFileStream.write(chunk)
    this.rawChunks = []
  }
}

import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  writeFile,
  type FileHandle
} from 'node:fs/promises'
import path from 'node:path'
import type {
  ExchangeMeta,
  ExchangeStartInput,
  ExchangeStatus
} from '../types'

const REDACTED_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'set-cookie',
  'x-api-key'
])

function headerValue(value: string | string[] | undefined): string | string[] | undefined {
  if (value === undefined) return undefined
  return Array.isArray(value) ? value : String(value)
}

export function redactHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {}

  for (const [name, rawValue] of Object.entries(headers)) {
    const value = headerValue(rawValue)
    if (value === undefined) continue
    result[name] = REDACTED_HEADERS.has(name.toLowerCase()) ? '[REDACTED]' : value
  }

  return result
}

function getHeader(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

function serializeError(error: unknown): { name: string, message: string } {
  if (error instanceof Error) {
    return { name: error.name, message: error.message }
  }
  return { name: 'Error', message: String(error) }
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  await rename(temporaryPath, filePath)
}

function elapsedMs(start: string, end: string): number {
  return Math.max(0, new Date(end).getTime() - new Date(start).getTime())
}

function requestSummary(buffer: Buffer | undefined): { model?: string, stream?: boolean } {
  if (!buffer) return {}
  try {
    const body = JSON.parse(buffer.toString('utf8')) as { model?: unknown, stream?: unknown }
    return {
      model: typeof body?.model === 'string' ? body.model : undefined,
      stream: typeof body?.stream === 'boolean' ? body.stream : undefined
    }
  } catch {
    return {}
  }
}

export class FileExchangeRecorder {
  private readonly metaPath: string
  private readonly requestHandle: FileHandle
  private readonly responseHandle: FileHandle
  private readonly requestHash = createHash('sha256')
  private readonly responseHash = createHash('sha256')
  private readonly summaryChunks: Buffer[] = []
  private readonly summaryLimitBytes = 2 * 1024 * 1024
  private summaryBytes = 0
  private summaryOverflow = false
  private closed = false
  private meta: ExchangeMeta

  private constructor(
    directory: string,
    requestHandle: FileHandle,
    responseHandle: FileHandle,
    meta: ExchangeMeta
  ) {
    this.metaPath = path.join(directory, 'meta.json')
    this.requestHandle = requestHandle
    this.responseHandle = responseHandle
    this.meta = meta
  }

  static async create(logDir: string, input: ExchangeStartInput): Promise<FileExchangeRecorder> {
    const id = randomUUID()
    const startedAt = new Date().toISOString()
    const day = startedAt.slice(0, 10)
    const directory = path.join(logDir, day, id)
    await mkdir(directory, { recursive: true, mode: 0o700 })

    const requestHandle = await open(path.join(directory, 'request.body'), 'wx', 0o600)
    let responseHandle: FileHandle
    try {
      responseHandle = await open(path.join(directory, 'response.body'), 'wx', 0o600)
    } catch (error) {
      await requestHandle.close()
      throw error
    }
    const headers = redactHeaders(input.headers)
    const meta: ExchangeMeta = {
      schemaVersion: 1,
      id,
      callId: getHeader(input.headers, 'x-vanta-call-id') ?? id,
      sessionId: getHeader(input.headers, 'x-vanta-session-id'),
      runId: getHeader(input.headers, 'x-vanta-run-id'),
      provider: input.provider,
      method: input.method,
      requestPath: input.requestPath,
      upstreamUrl: input.upstreamUrl,
      status: 'recording',
      startedAt,
      request: {
        file: 'request.body',
        bytes: 0,
        complete: false,
        headers
      },
      response: {
        file: 'response.body',
        bytes: 0,
        complete: false,
        headers: {}
      }
    }

    const recorder = new FileExchangeRecorder(directory, requestHandle, responseHandle, meta)
    await writeJsonAtomic(recorder.metaPath, meta)
    return recorder
  }

  private recordLoggingError(error: unknown): void {
    this.meta.loggingErrors ??= []
    this.meta.loggingErrors.push(serializeError(error).message)
  }

  async writeRequest(chunk: Buffer): Promise<void> {
    if (this.closed) return
    this.requestHash.update(chunk)
    this.meta.request.bytes += chunk.byteLength

    if (!this.summaryOverflow) {
      if (this.summaryBytes + chunk.byteLength <= this.summaryLimitBytes) {
        this.summaryChunks.push(Buffer.from(chunk))
        this.summaryBytes += chunk.byteLength
      } else {
        this.summaryChunks.length = 0
        this.summaryOverflow = true
      }
    }

    try {
      await this.requestHandle.write(chunk)
    } catch (error) {
      this.recordLoggingError(error)
    }
  }

  markRequestComplete(): void {
    this.meta.request.complete = this.meta.loggingErrors === undefined
  }

  setResponse(statusCode: number, headers: Record<string, string | string[] | undefined>): void {
    this.meta.upstreamStatus = statusCode
    this.meta.response.headers = redactHeaders(headers)
  }

  async writeResponse(chunk: Buffer): Promise<void> {
    if (this.closed) return
    if (!this.meta.firstByteAt) {
      this.meta.firstByteAt = new Date().toISOString()
      this.meta.ttftMs = elapsedMs(this.meta.startedAt, this.meta.firstByteAt)
    }
    this.responseHash.update(chunk)
    this.meta.response.bytes += chunk.byteLength

    try {
      await this.responseHandle.write(chunk)
    } catch (error) {
      this.recordLoggingError(error)
    }
  }

  async finish(status: ExchangeStatus, error?: unknown): Promise<void> {
    if (this.closed) return
    this.closed = true

    try {
      await Promise.all([this.requestHandle.close(), this.responseHandle.close()])
    } catch (closeError) {
      this.recordLoggingError(closeError)
    }

    const completedAt = new Date().toISOString()
    const summary = requestSummary(this.summaryOverflow ? undefined : Buffer.concat(this.summaryChunks))
    this.meta = {
      ...this.meta,
      ...summary,
      status,
      completedAt,
      durationMs: elapsedMs(this.meta.startedAt, completedAt),
      error: error === undefined ? undefined : serializeError(error),
      request: {
        ...this.meta.request,
        sha256: this.requestHash.digest('hex')
      },
      response: {
        ...this.meta.response,
        sha256: this.responseHash.digest('hex'),
        complete: status === 'completed' && this.meta.loggingErrors === undefined
      }
    }

    try {
      await writeJsonAtomic(this.metaPath, this.meta)
    } catch {
      // 日志写入失败不能改变代理请求的结果。
    }
  }
}

export class FileLogStore {
  constructor(private readonly logDir: string) {}

  createRecorder(input: ExchangeStartInput): Promise<FileExchangeRecorder> {
    return FileExchangeRecorder.create(this.logDir, input)
  }

  private async dayDirectories(): Promise<string[]> {
    try {
      const entries = await readdir(this.logDir, { withFileTypes: true })
      return entries
        .filter(entry => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
        .map(entry => path.join(this.logDir, entry.name))
    } catch {
      return []
    }
  }

  async list(limit = 100): Promise<ExchangeMeta[]> {
    const days = (await this.dayDirectories()).sort().reverse()
    const exchanges: ExchangeMeta[] = []

    for (const day of days) {
      let entries
      try {
        entries = await readdir(day, { withFileTypes: true })
      } catch {
        continue
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        try {
          const raw = await readFile(path.join(day, entry.name, 'meta.json'), 'utf8')
          exchanges.push(JSON.parse(raw) as ExchangeMeta)
        } catch {
          // 单条日志损坏时跳过，不影响其它记录。
        }
      }
    }

    return exchanges
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
      .slice(0, limit)
  }

  async findDirectory(id: string): Promise<string | undefined> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined
    const days = await this.dayDirectories()
    for (const day of days) {
      const directory = path.join(day, id)
      try {
        if ((await stat(directory)).isDirectory()) return directory
      } catch {
        // 继续检查其它日期目录。
      }
    }
    return undefined
  }

  async get(id: string): Promise<ExchangeMeta | undefined> {
    const directory = await this.findDirectory(id)
    if (!directory) return undefined
    try {
      return JSON.parse(await readFile(path.join(directory, 'meta.json'), 'utf8')) as ExchangeMeta
    } catch {
      return undefined
    }
  }

  async payload(id: string, kind: 'request' | 'response') {
    const directory = await this.findDirectory(id)
    if (!directory) return undefined
    const filePath = path.join(directory, `${kind}.body`)
    try {
      const fileStat = await stat(filePath)
      return {
        size: fileStat.size,
        stream: createReadStream(filePath)
      }
    } catch {
      return undefined
    }
  }

  async readPayload(id: string, kind: 'request' | 'response'): Promise<Buffer | undefined> {
    const directory = await this.findDirectory(id)
    if (!directory) return undefined
    try {
      return await readFile(path.join(directory, `${kind}.body`))
    } catch {
      return undefined
    }
  }
}

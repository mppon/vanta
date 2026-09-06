import { promisify } from 'node:util'
import {
  brotliDecompress,
  gunzip,
  inflate
} from 'node:zlib'
import { MessageStream } from '@anthropic-ai/sdk/lib/MessageStream'
import type { Message, MessageStreamEvent } from '@anthropic-ai/sdk/resources/messages'
import { Stream as AnthropicStream } from '@anthropic-ai/sdk/streaming'
import { ResponseStream } from 'openai/lib/responses/ResponseStream'
import type {
  Response as OpenAIResponse,
  ResponseStreamEvent
} from 'openai/resources/responses/responses'
import { Stream as OpenAIStream } from 'openai/streaming'
import type { ExchangeMeta, LlmProvider } from '../types'

const decompressGzip = promisify(gunzip)
const decompressDeflate = promisify(inflate)
const decompressBrotli = promisify(brotliDecompress)

type AggregatedResponse = Message | OpenAIResponse | Record<string, unknown> | unknown[]

function responseHeader(meta: ExchangeMeta, name: string): string | undefined {
  const entry = Object.entries(meta.response.headers)
    .find(([headerName]) => headerName.toLowerCase() === name.toLowerCase())
  const value = entry?.[1]
  return Array.isArray(value) ? value[0] : value
}

/** 按 HTTP Content-Encoding 的逆序解压响应，得到可供 SDK 回放的 UTF-8 内容。 */
async function decodeResponseBody(meta: ExchangeMeta, rawBody: Buffer): Promise<string> {
  const encodings = (responseHeader(meta, 'content-encoding') ?? '')
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean)
    .reverse()

  let body = rawBody
  for (const encoding of encodings) {
    if (encoding === 'identity') continue
    if (encoding === 'gzip' || encoding === 'x-gzip') {
      body = await decompressGzip(body)
    } else if (encoding === 'deflate') {
      body = await decompressDeflate(body)
    } else if (encoding === 'br') {
      body = await decompressBrotli(body)
    } else {
      throw new Error(`不支持的响应压缩格式：${encoding}`)
    }
  }
  return body.toString('utf8')
}

function createSseResponse(rawSse: string): globalThis.Response {
  return new Response(rawSse, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8' }
  })
}

/** 使用 Anthropic SDK 将已保存的 Messages SSE 重放为完整 Message。 */
async function aggregateAnthropic(rawSse: string): Promise<Message> {
  const controller = new AbortController()
  const events = AnthropicStream.fromSSEResponse<MessageStreamEvent>(
    createSseResponse(rawSse),
    controller
  )
  const stream = MessageStream.fromReadableStream(events.toReadableStream())
  return stream.finalMessage()
}

/** 使用 OpenAI SDK 将已保存的 Responses SSE 重放为完整 Response。 */
async function aggregateOpenAI(rawSse: string): Promise<OpenAIResponse> {
  const controller = new AbortController()
  const events = OpenAIStream.fromSSEResponse<ResponseStreamEvent>(
    createSseResponse(rawSse),
    controller
  )
  const stream = ResponseStream.fromReadableStream(events.toReadableStream())
  return stream.finalResponse()
}

function parseJsonResponse(rawBody: string): Record<string, unknown> | unknown[] {
  const parsed = JSON.parse(rawBody) as unknown
  if (Array.isArray(parsed)) return parsed
  if (typeof parsed === 'object' && parsed !== null) return parsed as Record<string, unknown>
  return { value: parsed }
}

function isSse(meta: ExchangeMeta, rawBody: string): boolean {
  const contentType = responseHeader(meta, 'content-type')?.toLowerCase() ?? ''
  return contentType.includes('text/event-stream') || /^\s*(?:event|data):/m.test(rawBody)
}

/** 根据日志中的 provider 选择官方 SDK，并将完整原始响应聚合为最终消息。 */
export async function aggregateLoggedResponse(meta: ExchangeMeta, rawBody: Buffer): Promise<AggregatedResponse> {
  if (!meta.response.complete) {
    throw new Error('原始响应尚未完整记录，无法进行 SDK 聚合')
  }

  const decodedBody = await decodeResponseBody(meta, rawBody)
  if (!isSse(meta, decodedBody)) return parseJsonResponse(decodedBody)

  const aggregators: Record<LlmProvider, (rawSse: string) => Promise<Message | OpenAIResponse>> = {
    anthropic: aggregateAnthropic,
    openai: aggregateOpenAI
  }
  return aggregators[meta.provider](decodedBody)
}

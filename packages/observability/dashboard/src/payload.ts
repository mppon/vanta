export interface JsonPayload {
  kind: 'json'
  data: object | unknown[]
  format: 'json' | 'sse'
  eventCount?: number
}

export interface TextPayload {
  kind: 'text'
  data: string
  format: 'text'
}

export type ParsedPayload = JsonPayload | TextPayload

function asJsonContainer(value: unknown): object | unknown[] {
  if (Array.isArray(value)) return value
  if (typeof value === 'object' && value !== null) return value as Record<string, unknown>
  return { value }
}

function parseJson(value: string): object | unknown[] | undefined {
  try {
    return asJsonContainer(JSON.parse(value) as unknown)
  } catch {
    return undefined
  }
}

/** 将完整 SSE 文本按空行切分，并把每个 data 字段继续解析为 JSON。 */
function parseSse(raw: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = []
  let eventName: string | undefined
  let eventId: string | undefined
  let dataLines: string[] = []

  const flush = () => {
    if (!eventName && !eventId && dataLines.length === 0) return
    const dataText = dataLines.join('\n')
    const parsedData = dataText === '[DONE]' ? '[DONE]' : (parseJson(dataText) ?? dataText)
    events.push({
      index: events.length,
      ...(eventName ? { event: eventName } : {}),
      ...(eventId ? { id: eventId } : {}),
      data: parsedData
    })
    eventName = undefined
    eventId = undefined
    dataLines = []
  }

  for (const line of raw.split(/\r?\n/)) {
    if (line === '') {
      flush()
    } else if (line.startsWith('event:')) {
      eventName = line.slice(6).trim()
    } else if (line.startsWith('id:')) {
      eventId = line.slice(3).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }
  flush()
  return events
}

/** 优先识别普通 JSON，其次识别 SSE；无法解析时返回原始文本。 */
export function parsePayload(raw: string): ParsedPayload {
  const json = parseJson(raw)
  if (json) return { kind: 'json', data: json, format: 'json' }

  if (raw.includes('data:')) {
    const events = parseSse(raw)
    if (events.length > 0) {
      return {
        kind: 'json',
        format: 'sse',
        eventCount: events.length,
        data: { format: 'sse', eventCount: events.length, events }
      }
    }
  }

  return { kind: 'text', data: raw || '(empty)', format: 'text' }
}

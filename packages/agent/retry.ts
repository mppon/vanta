import type { ModelRequestOptions } from './client'
import {
  AgentError,
  CancellationError,
  ModelError,
  type AgentErrorCode,
  type ModelEvent
} from './protocol'

/** 默认最多重试次数，加上首次请求共 maxRetries + 1 次尝试。 */
export const DEFAULT_MAX_MODEL_RETRIES = 4

/** 首次重试的基础延迟。 */
export const BASE_RETRY_DELAY_MS = 1_000

/** 单次本地退避延迟的上限，避免指数增长后等待过久。 */
export const MAX_RETRY_DELAY_MS = 30_000

const RETRY_JITTER_MIN = 0.9
const RETRY_JITTER_MAX = 1.1

/** 一次模型请求重试前发给界面的状态信息。 */
export interface RetryEvent {
  /** 即将进行的尝试序号，从 2 开始。 */
  attempt: number
  /** 包含首次请求在内的最大尝试次数。 */
  maxAttempts: number
  delayMs: number
  code: AgentErrorCode
  message: string
}

export interface RetryOptions {
  maxRetries?: number
  signal?: AbortSignal
  onRetry?: (event: RetryEvent) => void
}

/** 计算第 n 次重试的指数退避时间，上限封顶后带 0.9 到 1.1 的随机抖动。 */
export function calculateBackoffDelayMs(retryNumber: number): number {
  const exponent = Math.max(0, retryNumber - 1)
  const base = Math.min(BASE_RETRY_DELAY_MS * 2 ** exponent, MAX_RETRY_DELAY_MS)
  const jitter = RETRY_JITTER_MIN + Math.random() * (RETRY_JITTER_MAX - RETRY_JITTER_MIN)
  return Math.round(base * jitter)
}

/** 优先使用服务端 Retry-After 截止时间，否则使用本地指数退避。 */
export function resolveRetryDelayMs(error: AgentError, retryNumber: number): number {
  if (error.retryAfterAt !== undefined) {
    return Math.max(0, error.retryAfterAt - Date.now())
  }
  return calculateBackoffDelayMs(retryNumber)
}

/** 只重试明确标记为可重试的 Agent 错误，取消永远不重试。 */
export function isRetryableModelError(error: unknown): error is AgentError {
  return error instanceof AgentError && error.retryable && !(error instanceof CancellationError)
}

/** 等待指定毫秒，期间响应 AbortSignal 并清理定时器。 */
export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new CancellationError('Operation cancelled.'))
  }
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>
    const onAbort = () => {
      clearTimeout(timer)
      reject(new CancellationError('Operation cancelled.'))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 构造重试事件，统一 attempt 和 maxAttempts 的计数语义。 */
function createRetryEvent(error: AgentError, retryCount: number, maxRetries: number): RetryEvent {
  const retryNumber = retryCount + 1
  return {
    attempt: retryNumber + 1,
    maxAttempts: maxRetries + 1,
    delayMs: resolveRetryDelayMs(error, retryNumber),
    code: error.code,
    message: error.message
  }
}

/** 判断错误后是否可以继续重试，取消和耗尽预算时直接抛出原错误。 */
function canRetryError(error: unknown, signal: AbortSignal | undefined, retryCount: number, maxRetries: number): error is AgentError {
  if (error instanceof CancellationError) return false
  if (signal?.aborted) return false
  if (!isRetryableModelError(error)) return false
  return retryCount < maxRetries
}

/** 包装模型响应流，仅在尚未向界面输出内容时按策略重试。 */
export async function* streamWithRetry(
  request: (options: ModelRequestOptions) => AsyncGenerator<ModelEvent>,
  options: ModelRequestOptions,
  retryOptions: RetryOptions = {}
): AsyncGenerator<ModelEvent> {
  const maxRetries = retryOptions.maxRetries ?? DEFAULT_MAX_MODEL_RETRIES

  for (let retryCount = 0; ; retryCount += 1) {
    let emittedOutput = false
    let receivedEnd = false
    try {
      for await (const event of request(options)) {
        if (event.type === 'text_delta' || event.type === 'thinking_delta') {
          emittedOutput = true
        }
        if (event.type === 'end') receivedEnd = true
        yield event
      }
      if (!receivedEnd && !options.signal?.aborted) {
        throw new ModelError('Model stream ended without a terminal response.', {
          code: 'stream',
          retryable: true
        })
      }
      return
    } catch (error) {
      if (error instanceof CancellationError) throw error
      if (options.signal?.aborted) {
        throw new CancellationError('Operation cancelled.', { cause: error })
      }
      if (receivedEnd || emittedOutput || !canRetryError(error, options.signal, retryCount, maxRetries)) {
        throw error
      }
      const retryEvent = createRetryEvent(error, retryCount, maxRetries)
      retryOptions.onRetry?.(retryEvent)
      await sleepWithAbort(retryEvent.delayMs, options.signal)
    }
  }
}

/** 包装单次返回结果的模型调用，例如压缩摘要请求。 */
export async function retryModelRequest<T>(
  call: () => Promise<T>,
  retryOptions: RetryOptions = {}
): Promise<T> {
  const maxRetries = retryOptions.maxRetries ?? DEFAULT_MAX_MODEL_RETRIES

  for (let retryCount = 0; ; retryCount += 1) {
    try {
      return await call()
    } catch (error) {
      if (error instanceof CancellationError) throw error
      if (retryOptions.signal?.aborted) {
        throw new CancellationError('Operation cancelled.', { cause: error })
      }
      if (!canRetryError(error, retryOptions.signal, retryCount, maxRetries)) {
        throw error
      }
      const retryEvent = createRetryEvent(error, retryCount, maxRetries)
      retryOptions.onRetry?.(retryEvent)
      await sleepWithAbort(retryEvent.delayMs, retryOptions.signal)
    }
  }
}

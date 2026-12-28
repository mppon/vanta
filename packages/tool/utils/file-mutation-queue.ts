import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'

const fileMutationQueues = new Map<string, Promise<void>>()
let registrationQueue = Promise.resolve()

/** 判断文件系统异常是否表示目标路径或其中间目录不存在。 */
function isMissingPathError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

/** 获取文件修改队列使用的规范键；已有路径优先使用真实路径。 */
export async function getMutationQueueKey(filePath: string): Promise<string> {
  const resolvedPath = resolve(filePath)
  try {
    return await realpath(resolvedPath)
  } catch (error) {
    if (isMissingPathError(error)) return resolvedPath
    throw error
  }
}

/** 同一路径的文件修改串行执行，不同路径仍可并行执行。 */
export async function withFileMutationQueue<T>(
  filePath: string,
  operation: () => Promise<T>
): Promise<T> {
  const registration = registrationQueue.then(async () => {
    const key = await getMutationQueueKey(filePath)
    const currentQueue = fileMutationQueues.get(key) ?? Promise.resolve()

    let releaseNext!: () => void
    const nextQueue = new Promise<void>(resolveQueue => {
      releaseNext = resolveQueue
    })
    const chainedQueue = currentQueue.then(() => nextQueue)
    fileMutationQueues.set(key, chainedQueue)

    return { key, currentQueue, chainedQueue, releaseNext }
  })
  registrationQueue = registration.then(
    () => undefined,
    () => undefined
  )

  const { key, currentQueue, chainedQueue, releaseNext } = await registration
  await currentQueue
  try {
    return await operation()
  } finally {
    releaseNext()
    if (fileMutationQueues.get(key) === chainedQueue) {
      fileMutationQueues.delete(key)
    }
  }
}

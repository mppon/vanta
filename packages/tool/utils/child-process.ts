import type { ChildProcess } from 'node:child_process'

const EXIT_STDIO_GRACE_MS = 100

export interface ChildProcessExit {
  exitCode: number | null
  signal: NodeJS.Signals | null
}

/**
 * 等待子进程退出，同时避免被分离后代继承的标准输出句柄永久阻塞。
 * 子进程退出后只要仍有数据写入，就重新计算短暂的空闲等待时间。
 */
export function waitForChildProcess(child: ChildProcess): Promise<ChildProcessExit> {
  return new Promise((resolve, reject) => {
    let settled = false
    let exited = false
    let exitCode: number | null = null
    let exitSignal: NodeJS.Signals | null = null
    let postExitTimer: NodeJS.Timeout | undefined
    let stdoutEnded = child.stdout === null
    let stderrEnded = child.stderr === null

    /** 清理等待期间注册的计时器和事件监听器。 */
    const cleanup = (): void => {
      if (postExitTimer) {
        clearTimeout(postExitTimer)
        postExitTimer = undefined
      }
      child.removeListener('error', onError)
      child.removeListener('exit', onExit)
      child.removeListener('close', onClose)
      child.stdout?.removeListener('end', onStdoutEnd)
      child.stderr?.removeListener('end', onStderrEnd)
      child.stdout?.removeListener('data', onData)
      child.stderr?.removeListener('data', onData)
    }

    /** 只结算一次等待结果，并关闭仍然占用的输出流。 */
    const finalize = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return
      settled = true
      cleanup()
      child.stdout?.destroy()
      child.stderr?.destroy()
      resolve({ exitCode: code, signal })
    }

    /** 子进程退出且两个输出流均结束时立即完成等待。 */
    const maybeFinalizeAfterExit = (): void => {
      if (!exited || settled) return
      if (stdoutEnded && stderrEnded) finalize(exitCode, exitSignal)
    }

    /** 在退出后的输出流保持空闲一小段时间后结束等待。 */
    const armIdleTimer = (): void => {
      if (postExitTimer) clearTimeout(postExitTimer)
      postExitTimer = setTimeout(() => finalize(exitCode, exitSignal), EXIT_STDIO_GRACE_MS)
    }

    /** 后代仍在输出时延后销毁管道，避免丢失命令尾部内容。 */
    const onData = (): void => {
      if (exited && !settled) armIdleTimer()
    }

    /** 记录标准输出流已结束。 */
    const onStdoutEnd = (): void => {
      stdoutEnded = true
      maybeFinalizeAfterExit()
    }

    /** 记录标准错误流已结束。 */
    const onStderrEnd = (): void => {
      stderrEnded = true
      maybeFinalizeAfterExit()
    }

    /** 将子进程启动或运行错误传递给调用方。 */
    const onError = (error: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }

    /** 记录退出码，并等待输出管道结束或进入空闲状态。 */
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      exited = true
      exitCode = code
      exitSignal = signal
      maybeFinalizeAfterExit()
      if (!settled) armIdleTimer()
    }

    /** close 事件表示进程和标准输出句柄均已关闭。 */
    const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      finalize(code, signal ?? exitSignal)
    }

    child.stdout?.once('end', onStdoutEnd)
    child.stderr?.once('end', onStderrEnd)
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('error', onError)
    child.once('exit', onExit)
    child.once('close', onClose)
  })
}

import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter } from 'node:path'
import { getManagedToolBinDirectory } from './managed-tool-manager'
import { applyProxyEnvToProcessEnvironment, getAgentEnvFilePath } from './proxy-env'

export interface ShellConfig {
  shell: string
  args: string[]
  commandTransport?: 'argv' | 'stdin'
}

/** 判断路径是否指向 Windows 自带的旧版 WSL bash.exe。 */
function isLegacyWslBashPath(shellPath: string): boolean {
  const normalized = shellPath.replace(/\//g, '\\').toLowerCase()
  return /^[a-z]:\\windows\\(?:system32|sysnative)\\bash\.exe$/.test(normalized)
}

/** 生成 bash 的启动参数，旧版 WSL 通过标准输入接收命令。 */
function getBashShellConfig(shell: string): ShellConfig {
  return isLegacyWslBashPath(shell)
    ? { shell, args: ['-s'], commandTransport: 'stdin' }
    : { shell, args: ['-c'] }
}

/** 在 PATH 中查找可用的 bash，并过滤 Windows where 返回的失效路径。 */
function findBashOnPath(): string | undefined {
  if (process.platform === 'win32') {
    try {
      const result = spawnSync('where', ['bash.exe'], {
        encoding: 'utf-8',
        timeout: 5_000,
        windowsHide: true
      })
      const firstMatch = result.status === 0
        ? result.stdout?.trim().split(/\r?\n/)[0]
        : undefined
      return firstMatch && existsSync(firstMatch) ? firstMatch : undefined
    } catch {
      return undefined
    }
  }

  try {
    const result = spawnSync('which', ['bash'], {
      encoding: 'utf-8',
      timeout: 5_000
    })
    return result.status === 0
      ? result.stdout?.trim().split(/\r?\n/)[0] || undefined
      : undefined
  } catch {
    return undefined
  }
}

/**
 * 根据平台和可选配置解析命令 shell。
 * Windows 优先 Git Bash；Unix 优先 /bin/bash，最后回退到 sh。
 */
export function getShellConfig(customShellPath?: string): ShellConfig {
  if (customShellPath) {
    if (existsSync(customShellPath)) return getBashShellConfig(customShellPath)
    throw new Error(`Custom shell path not found: ${customShellPath}`)
  }

  if (process.platform === 'win32') {
    const candidates: string[] = []
    if (process.env.ProgramFiles) {
      candidates.push(`${process.env.ProgramFiles}\\Git\\bin\\bash.exe`)
    }
    if (process.env['ProgramFiles(x86)']) {
      candidates.push(`${process.env['ProgramFiles(x86)']}\\Git\\bin\\bash.exe`)
    }
    for (const candidate of candidates) {
      if (existsSync(candidate)) return getBashShellConfig(candidate)
    }

    const bashOnPath = findBashOnPath()
    if (bashOnPath) return getBashShellConfig(bashOnPath)
    throw new Error(
      'No bash shell found. Options:\n'
      + '  1. Install Git for Windows: https://git-scm.com/download/win\n'
      + '  2. Add your bash to PATH (Cygwin, MSYS2, etc.)\n'
      + '  3. Configure shellPath\n\n'
      + `Searched Git Bash in:\n${candidates.map(candidate => `  ${candidate}`).join('\n')}`
    )
  }

  if (existsSync('/bin/bash')) return getBashShellConfig('/bin/bash')
  const bashOnPath = findBashOnPath()
  return bashOnPath ? getBashShellConfig(bashOnPath) : { shell: 'sh', args: ['-c'] }
}

/** 复制当前进程环境，补充 .env 代理配置，并确保 Vanta 管理的工具目录位于 PATH 中。 */
export function getShellEnv(
  environment: NodeJS.ProcessEnv = process.env,
  envFilePath: string = getAgentEnvFilePath()
): NodeJS.ProcessEnv {
  const shellEnvironment = applyProxyEnvToProcessEnvironment(environment, envFilePath)
  const binDirectory = getManagedToolBinDirectory()
  const pathKey = Object.keys(shellEnvironment).find(key => key.toLowerCase() === 'path') ?? 'PATH'
  const currentPath = shellEnvironment[pathKey] ?? ''
  const pathEntries = currentPath.split(delimiter).filter(Boolean)
  const updatedPath = pathEntries.includes(binDirectory)
    ? currentPath
    : [binDirectory, currentPath].filter(Boolean).join(delimiter)
  return { ...shellEnvironment, [pathKey]: updatedPath }
}

/** 跨平台终止指定进程及其后代进程。 */
export function killProcessTree(pid: number): void {
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/F', '/T', '/PID', String(pid)], {
        stdio: 'ignore',
        detached: true,
        windowsHide: true
      })
    } catch {
      // taskkill 失败通常表示进程已经结束。
    }
    return
  }

  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // 进程已经结束时无需继续处理。
    }
  }
}

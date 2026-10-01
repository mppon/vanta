import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { arch, homedir, platform } from 'node:os'
import { join } from 'node:path'

type ManagedToolName = 'fd' | 'rg'

interface ManagedToolConfig {
  displayName: string
  repository: string
  binaryName: string
  systemBinaryNames: string[]
  tagPrefix: string
  getAssetName: (version: string, currentPlatform: string, architecture: string) => string | undefined
}

const NETWORK_TIMEOUT_MS = 10_000
const DOWNLOAD_TIMEOUT_MS = 120_000
const RETRYABLE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504])

const TOOL_CONFIGS: Record<ManagedToolName, ManagedToolConfig> = {
  fd: {
    displayName: 'fd',
    repository: 'sharkdp/fd',
    binaryName: 'fd',
    systemBinaryNames: ['fd', 'fdfind'],
    tagPrefix: 'v',
    getAssetName: (version, currentPlatform, architecture) => {
      const architectureName = architecture === 'arm64' ? 'aarch64' : 'x86_64'
      if (currentPlatform === 'darwin') {
        return `fd-v${version}-${architectureName}-apple-darwin.tar.gz`
      }
      if (currentPlatform === 'linux') {
        return `fd-v${version}-${architectureName}-unknown-linux-gnu.tar.gz`
      }
      if (currentPlatform === 'win32') {
        return `fd-v${version}-${architectureName}-pc-windows-msvc.zip`
      }
      return undefined
    }
  },
  rg: {
    displayName: 'ripgrep',
    repository: 'BurntSushi/ripgrep',
    binaryName: 'rg',
    systemBinaryNames: ['rg'],
    tagPrefix: '',
    getAssetName: (version, currentPlatform, architecture) => {
      const architectureName = architecture === 'arm64' ? 'aarch64' : 'x86_64'
      if (currentPlatform === 'darwin') {
        return `ripgrep-${version}-${architectureName}-apple-darwin.tar.gz`
      }
      if (currentPlatform === 'linux') {
        return architecture === 'arm64'
          ? `ripgrep-${version}-aarch64-unknown-linux-gnu.tar.gz`
          : `ripgrep-${version}-x86_64-unknown-linux-musl.tar.gz`
      }
      if (currentPlatform === 'win32') {
        return `ripgrep-${version}-${architectureName}-pc-windows-msvc.zip`
      }
      return undefined
    }
  }
}

/** 获取 Vanta 管理的二进制文件目录。 */
function getBinDirectory(): string {
  const agentDirectory = process.env.VANTA_CODING_AGENT_DIR
    ?? join(homedir(), '.vanta', 'agent')
  return join(agentDirectory, 'bin')
}

/** 判断离线模式是否已通过环境变量启用。 */
function isOfflineModeEnabled(): boolean {
  const value = process.env.VANTA_OFFLINE
  if (!value) return false
  return value === '1' || value.toLowerCase() === 'true' || value.toLowerCase() === 'yes'
}

/** 通过执行版本命令检查指定命令是否存在于 PATH。 */
function commandExists(command: string): boolean {
  try {
    const result = spawnSync(command, ['--version'], { stdio: 'pipe' })
    return result.error === undefined || result.error === null
  } catch {
    return false
  }
}

/** 优先返回 Vanta 管理的工具，其次返回 PATH 中的系统命令。 */
function getToolPath(tool: ManagedToolName): string | undefined {
  const config = TOOL_CONFIGS[tool]
  const binaryName = config.binaryName + (platform() === 'win32' ? '.exe' : '')
  const managedPath = join(getBinDirectory(), binaryName)
  if (existsSync(managedPath)) return managedPath
  return config.systemBinaryNames.find(commandExists)
}

/**
 * 在总超时范围内请求资源，并对传输失败和临时 HTTP 状态执行最多两次重试。
 */
async function fetchWithRetry(
  input: string,
  init: RequestInit | undefined,
  timeoutMs: number
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  for (let attempt = 0; ; attempt += 1) {
    timeoutSignal.throwIfAborted()
    try {
      const response = await fetch(input, { ...init, signal: timeoutSignal })
      if (!RETRYABLE_STATUS_CODES.has(response.status) || attempt >= 2) return response
      await response.body?.cancel().catch(() => undefined)
    } catch (error) {
      if (timeoutSignal.aborted || attempt >= 2) throw error
    }
  }
}

/** 从 GitHub 最新 release 接口获取指定工具的版本号。 */
async function getLatestVersion(config: ManagedToolConfig): Promise<string> {
  const response = await fetchWithRetry(
    `https://api.github.com/repos/${config.repository}/releases/latest`,
    { headers: { 'User-Agent': 'vanta-coding-agent' } },
    NETWORK_TIMEOUT_MS
  )
  if (!response.ok) throw new Error(`GitHub API error: ${response.status}`)
  const data = await response.json() as { tag_name: string }
  return data.tag_name.replace(/^v/, '')
}

/** 下载远程资源并保存到指定文件。 */
async function downloadFile(url: string, destination: string): Promise<void> {
  const response = await fetchWithRetry(url, undefined, DOWNLOAD_TIMEOUT_MS)
  if (!response.ok) throw new Error(`Failed to download: ${response.status}`)
  writeFileSync(destination, Buffer.from(await response.arrayBuffer()))
}

/** 在解压目录中递归查找目标二进制文件。 */
function findBinaryRecursively(rootDirectory: string, binaryName: string): string | undefined {
  const pending = [rootDirectory]
  while (pending.length > 0) {
    const currentDirectory = pending.pop()
    if (!currentDirectory) continue
    for (const entry of readdirSync(currentDirectory, { withFileTypes: true })) {
      const fullPath = join(currentDirectory, entry.name)
      if (entry.isFile() && entry.name === binaryName) return fullPath
      if (entry.isDirectory()) pending.push(fullPath)
    }
  }
  return undefined
}

/** 将同步子进程失败格式化为可读文本。 */
function formatSpawnFailure(result: SpawnSyncReturns<Buffer>): string {
  if (result.error?.message) return result.error.message
  const stderr = result.stderr?.toString().trim()
  if (stderr) return stderr
  const stdout = result.stdout?.toString().trim()
  if (stdout) return stdout
  return `exit status ${result.status ?? 'unknown'}`
}

/** 运行解压命令；成功返回 undefined，失败返回具体原因。 */
function runExtractionCommand(command: string, args: string[]): string | undefined {
  const result = spawnSync(command, args, { stdio: 'pipe' })
  if (!result.error && result.status === 0) return undefined
  return `${command}: ${formatSpawnFailure(result)}`
}

/** 获取 Windows 系统自带 tar.exe 的优先路径。 */
function getWindowsTarCommand(): string {
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR
  if (systemRoot) {
    const systemTar = join(systemRoot, 'System32', 'tar.exe')
    if (existsSync(systemTar)) return systemTar
  }
  return 'tar.exe'
}

/** 将下载的 tar.gz 或 zip 资源解压到指定目录。 */
function extractArchive(archivePath: string, extractDirectory: string): void {
  if (archivePath.endsWith('.tar.gz')) {
    const failure = runExtractionCommand('tar', ['xzf', archivePath, '-C', extractDirectory])
    if (failure) throw new Error(`Failed to extract ${archivePath}: ${failure}`)
    return
  }

  const failures: string[] = []
  if (platform() === 'win32') {
    const tarFailure = runExtractionCommand(
      getWindowsTarCommand(),
      ['xf', archivePath, '-C', extractDirectory]
    )
    if (!tarFailure) return
    failures.push(tarFailure)

    const script =
      "& { param($archive, $destination) $ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath $archive -DestinationPath $destination -Force }"
    const powershellFailure = runExtractionCommand('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      script,
      archivePath,
      extractDirectory
    ])
    if (!powershellFailure) return
    failures.push(powershellFailure)
  } else {
    const unzipFailure = runExtractionCommand('unzip', [
      '-q',
      archivePath,
      '-d',
      extractDirectory
    ])
    if (!unzipFailure) return
    failures.push(unzipFailure)

    const tarFailure = runExtractionCommand('tar', [
      'xf',
      archivePath,
      '-C',
      extractDirectory
    ])
    if (!tarFailure) return
    failures.push(tarFailure)
  }

  throw new Error(`Failed to extract ${archivePath}: ${failures.join('; ')}`)
}

/** 下载并安装适用于当前平台的指定托管工具。 */
async function downloadTool(tool: ManagedToolName): Promise<string> {
  const config = TOOL_CONFIGS[tool]
  let version = await getLatestVersion(config)
  if (tool === 'fd' && platform() === 'darwin' && arch() === 'x64') {
    version = '10.3.0'
  }

  const assetName = config.getAssetName(version, platform(), arch())
  if (!assetName) throw new Error(`Unsupported platform: ${platform()}/${arch()}`)

  const binaryDirectory = getBinDirectory()
  mkdirSync(binaryDirectory, { recursive: true })
  const archivePath = join(binaryDirectory, assetName)
  const binaryName = config.binaryName + (platform() === 'win32' ? '.exe' : '')
  const binaryPath = join(binaryDirectory, binaryName)
  const extractDirectory = join(
    binaryDirectory,
    `extract_tmp_${config.binaryName}_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
  )
  mkdirSync(extractDirectory, { recursive: true })

  try {
    const downloadUrl =
      `https://github.com/${config.repository}/releases/download/${config.tagPrefix}${version}/${assetName}`
    await downloadFile(downloadUrl, archivePath)
    extractArchive(archivePath, extractDirectory)

    const extractedBinary = findBinaryRecursively(extractDirectory, binaryName)
    if (!extractedBinary) throw new Error(`Binary not found in archive: ${binaryName}`)
    renameSync(extractedBinary, binaryPath)
    if (platform() !== 'win32') chmodSync(binaryPath, 0o755)
    return binaryPath
  } finally {
    rmSync(archivePath, { force: true })
    rmSync(extractDirectory, { recursive: true, force: true })
  }
}

/** 确保指定工具可用；缺失时尝试自动下载安装。 */
async function ensureManagedTool(tool: ManagedToolName): Promise<string | undefined> {
  const existingPath = getToolPath(tool)
  if (existingPath) return existingPath
  if (isOfflineModeEnabled() || platform() === 'android') return undefined

  try {
    return await downloadTool(tool)
  } catch {
    return undefined
  }
}

/** 确保 ripgrep 可用。 */
export async function ensureRipgrep(): Promise<string | undefined> {
  return await ensureManagedTool('rg')
}

/** 确保 fd 可用。 */
export async function ensureFd(): Promise<string | undefined> {
  return await ensureManagedTool('fd')
}

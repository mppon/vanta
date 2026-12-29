import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseDotenv } from 'dotenv'

export const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'] as const
export type ProxyEnvKey = typeof PROXY_ENV_KEYS[number]

export interface ProxyConfig {
  httpProxy?: string
  httpsProxy?: string
  allProxy?: string
  noProxy: string[]
}

/** 返回 ~/.vanta/.env 路径。 */
export function getAgentEnvFilePath(): string {
  return join(homedir(), '.vanta', '.env')
}

/** 读取 .env 文件中的代理相关变量，文件缺失或格式无效时静默忽略。 */
export function readProxyEnvFile(filePath: string = getAgentEnvFilePath()): Partial<Record<ProxyEnvKey, string>> {
  let content: string
  try {
    content = readFileSync(filePath, 'utf-8')
  } catch {
    return {}
  }

  let parsed: Record<string, string>
  try {
    parsed = parseDotenv(content)
  } catch {
    return {}
  }

  const result: Partial<Record<ProxyEnvKey, string>> = {}
  for (const key of PROXY_ENV_KEYS) {
    const lowerKey = key.toLowerCase()
    const value = (parsed[key]?.trim() || parsed[lowerKey]?.trim())
    if (value) result[key] = value
  }
  return result
}

/** 从环境变量或文件读取单个代理变量，进程环境优先于文件。 */
function readProxyValue(
  key: ProxyEnvKey,
  environment: NodeJS.ProcessEnv,
  fileValues: Partial<Record<ProxyEnvKey, string>>
): string | undefined {
  const lowerKey = key.toLowerCase()
  const processValue = environment[key]?.trim() || environment[lowerKey]?.trim()
  if (processValue) return processValue
  const fileValue = fileValues[key]?.trim()
  return fileValue || undefined
}

/** 解析当前生效的代理配置，供 web_fetch 和子进程共用。 */
export function loadProxyConfig(
  environment: NodeJS.ProcessEnv = process.env,
  filePath: string = getAgentEnvFilePath()
): ProxyConfig {
  const fileValues = readProxyEnvFile(filePath)
  const noProxyValue = readProxyValue('NO_PROXY', environment, fileValues)
  return {
    httpProxy: readProxyValue('HTTP_PROXY', environment, fileValues),
    httpsProxy: readProxyValue('HTTPS_PROXY', environment, fileValues),
    allProxy: readProxyValue('ALL_PROXY', environment, fileValues),
    noProxy: parseNoProxy(noProxyValue)
  }
}

/** 解析 NO_PROXY 列表，支持逗号或空白分隔。 */
export function parseNoProxy(value?: string): string[] {
  if (!value) return []
  return value.split(/[,\s]+/).map(item => item.trim()).filter(Boolean)
}

/** 解析单个 NO_PROXY 条目，拆分为主机模式和可选端口。 */
function parseNoProxyEntry(entry: string): { host: string; port?: string } | undefined {
  const value = entry.trim().toLowerCase()
  if (!value) return undefined
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    if (end === -1) return { host: normalizeHost(value) }
    const host = normalizeHost(value.slice(1, end))
    const suffix = value.slice(end + 1)
    return suffix.startsWith(':') ? { host, port: suffix.slice(1) } : { host }
  }
  const colonIndex = value.lastIndexOf(':')
  // 只有单个冒号且冒号后为端口号时才拆分，避免误拆 IPv6 地址。
  if (colonIndex > 0 && value.indexOf(':') === colonIndex && /^\d+$/.test(value.slice(colonIndex + 1))) {
    return { host: normalizeHost(value.slice(0, colonIndex)), port: value.slice(colonIndex + 1) }
  }
  return { host: normalizeHost(value) }
}

/** 返回 URL 的有效端口，未显式指定时按协议补全默认端口。 */
function getUrlPort(url: URL): string {
  if (url.port) return url.port
  return url.protocol === 'https:' ? '443' : '80'
}

/** 判断 URL 是否命中 NO_PROXY 规则。 */
export function shouldBypassProxy(url: URL, noProxy: string[]): boolean {
  const hostname = normalizeHost(url.hostname)
  const port = getUrlPort(url)
  for (const rawEntry of noProxy) {
    const entry = rawEntry.trim().toLowerCase()
    if (!entry) continue
    if (entry === '*') return true

    const parsed = parseNoProxyEntry(entry)
    if (!parsed?.host) continue
    if (parsed.port && parsed.port !== port) continue

    const domain = parsed.host.replace(/^\*\./, '').replace(/^\./, '').replace(/\.$/, '')
    if (!domain) continue
    if (hostname === domain || hostname.endsWith(`.${domain}`)) return true
  }
  return false
}

/** 规范化 URL 主机名，移除 IPv6 方括号和末尾点。 */
function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

/** 为指定 URL 选择代理地址，优先协议专属变量，再回退 ALL_PROXY。 */
export function resolveProxyForUrl(url: URL, config: ProxyConfig): string | undefined {
  if (shouldBypassProxy(url, config.noProxy)) return undefined
  if (url.protocol === 'https:') return config.httpsProxy ?? config.allProxy
  if (url.protocol === 'http:') return config.httpProxy ?? config.allProxy
  return undefined
}

/** 将代理变量补充到子进程环境，并同步大小写形式以兼容 curl 等工具。 */
export function applyProxyEnvToProcessEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  filePath: string = getAgentEnvFilePath()
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...environment }
  const fileValues = readProxyEnvFile(filePath)
  for (const key of PROXY_ENV_KEYS) {
    const lowerKey = key.toLowerCase()
    const upperValue = environment[key]?.trim()
    const lowerValue = environment[lowerKey]?.trim()
    const value = upperValue || lowerValue || fileValues[key]
    if (!value) continue
    // 只补全缺失的大小写键，进程环境已有值时不会被覆盖。
    if (!upperValue) merged[key] = value
    if (!lowerValue) merged[lowerKey] = value
  }
  return merged
}

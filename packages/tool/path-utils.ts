import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g
const NARROW_NO_BREAK_SPACE = '\u202F'

function normalizeWindowsShellPath(filePath: string): string {
  if (!filePath.startsWith('/') || filePath.startsWith('//') || filePath.includes('\\')) {
    return filePath
  }
  const match = filePath.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i)
  if (!match) return filePath
  const suffix = match[2]?.replaceAll('/', '\\')
  return `${match[1]?.toUpperCase()}:\\${suffix ?? ''}`
}

function normalizePath(input: string): string {
  let normalized = input.replace(UNICODE_SPACES, ' ')
  if (normalized.startsWith('@')) normalized = normalized.slice(1)
  if (process.platform === 'win32') normalized = normalizeWindowsShellPath(normalized)

  if (normalized === '~') return homedir()
  if (
    normalized.startsWith('~/')
    || (process.platform === 'win32' && normalized.startsWith('~\\'))
  ) {
    return join(homedir(), normalized.slice(2))
  }
  if (/^file:\/\//.test(normalized)) return fileURLToPath(normalized)
  return normalized
}

/** 将路径解析到指定 cwd，并兼容 Pi 支持的路径写法。 */
export function resolveToCwd(filePath: string, cwd: string): string {
  const normalized = normalizePath(filePath)
  const normalizedCwd = normalizePath(cwd)
  return isAbsolute(normalized)
    ? resolve(normalized)
    : resolve(normalizedCwd, normalized)
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK)
    return true
  } catch {
    return false
  }
}

function tryMacOSScreenshotPath(filePath: string): string {
  return filePath.replace(/ (AM|PM)\./gi, `${NARROW_NO_BREAK_SPACE}$1.`)
}

function tryCurlyQuoteVariant(filePath: string): string {
  return filePath.replace(/'/g, '\u2019')
}

export async function resolveReadPathAsync(filePath: string, cwd: string): Promise<string> {
  const resolved = resolveToCwd(filePath, cwd)
  if (await pathExists(resolved)) return resolved

  const amPmVariant = tryMacOSScreenshotPath(resolved)
  if (amPmVariant !== resolved && await pathExists(amPmVariant)) return amPmVariant

  const nfdVariant = resolved.normalize('NFD')
  if (nfdVariant !== resolved && await pathExists(nfdVariant)) return nfdVariant

  const curlyVariant = tryCurlyQuoteVariant(resolved)
  if (curlyVariant !== resolved && await pathExists(curlyVariant)) return curlyVariant

  const nfdCurlyVariant = tryCurlyQuoteVariant(nfdVariant)
  if (nfdCurlyVariant !== resolved && await pathExists(nfdCurlyVariant)) {
    return nfdCurlyVariant
  }

  return resolved
}

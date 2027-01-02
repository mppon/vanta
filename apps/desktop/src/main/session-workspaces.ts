import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const SESSIONS_DIRECTORY = join(homedir(), '.vanta', 'agent', 'sessions')

/** 从 session 元数据中反查出现过的工作区目录，按最近使用时间倒序返回。 */
export async function listSessionWorkspaces(): Promise<string[]> {
  let projects: string[]
  try {
    projects = await readdir(SESSIONS_DIRECTORY)
  } catch {
    return []
  }
  const latestByCwd = new Map<string, number>()
  for (const project of projects) {
    const directory = join(SESSIONS_DIRECTORY, project)
    let files: string[]
    try {
      files = await readdir(directory)
    } catch {
      continue
    }
    for (const file of files) {
      if (!file.endsWith('.meta.json')) continue
      try {
        const raw = JSON.parse(await readFile(join(directory, file), 'utf8')) as { cwd?: unknown; updatedAt?: unknown }
        if (typeof raw.cwd !== 'string' || !raw.cwd.trim()) continue
        const cwd = resolve(raw.cwd)
        const updatedAt = typeof raw.updatedAt === 'number' ? raw.updatedAt : 0
        latestByCwd.set(cwd, Math.max(latestByCwd.get(cwd) ?? 0, updatedAt))
      } catch {
        // 损坏的元数据不影响发现其他工作区。
      }
    }
  }
  return [...latestByCwd.entries()]
    .sort((left, right) => right[1] - left[1])
    .map(([cwd]) => cwd)
}

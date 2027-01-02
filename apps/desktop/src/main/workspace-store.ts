import { statSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const CONFIG_PATH = join(homedir(), '.vanta', 'agent', 'workspaces.json')

/** 写入队列：工作区列表的读改写串行执行，避免并发写入互相覆盖。 */
let queue: Promise<void> = Promise.resolve()

/** 从配置文件读取工作区路径列表，跳过无效和重复条目。 */
async function readPaths(): Promise<string[]> {
  let raw: string
  try {
    raw = await readFile(CONFIG_PATH, 'utf8')
  } catch {
    return []
  }
  try {
    const parsed = JSON.parse(raw) as { workspaces?: unknown }
    const list = Array.isArray(parsed.workspaces) ? parsed.workspaces : []
    const seen = new Set<string>()
    const paths: string[] = []
    for (const item of list) {
      if (typeof item !== 'string' || !item.trim()) continue
      const path = resolve(item)
      if (seen.has(path)) continue
      seen.add(path)
      paths.push(path)
    }
    return paths
  } catch {
    return []
  }
}

/** 用临时文件加改名的方式原子写入工作区路径列表。 */
async function writePaths(paths: string[]): Promise<void> {
  await mkdir(dirname(CONFIG_PATH), { recursive: true })
  const temporary = `${CONFIG_PATH}.tmp-${process.pid}`
  await writeFile(temporary, `${JSON.stringify({ workspaces: paths }, null, 2)}\n`, 'utf8')
  await rename(temporary, CONFIG_PATH)
}

/** 把一次写操作排进队列串行执行，失败不会阻塞后续写入。 */
function enqueue(operation: () => Promise<void>): Promise<void> {
  const next = queue.then(operation, operation)
  queue = next.then(() => undefined, () => undefined)
  return next
}

/** 判断路径当前是否是存在的目录。 */
function isExistingDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** 读取已保存的工作区路径并清理已不存在的目录，保持保存顺序。 */
export async function listWorkspacePaths(): Promise<string[]> {
  let result: string[] = []
  await enqueue(async () => {
    const paths = await readPaths()
    const alive = paths.filter(path => isExistingDirectory(path))
    result = alive
    if (alive.length !== paths.length) await writePaths(alive)
  })
  return result
}

/** 把工作区加入列表，已存在时保持原有顺序不变。 */
export async function rememberWorkspace(inputPath: string): Promise<void> {
  const path = resolve(inputPath)
  await enqueue(async () => {
    const paths = await readPaths()
    if (paths.includes(path)) return
    await writePaths([path, ...paths])
  })
}

/** 从列表中移除工作区，不触碰该工作区已有的 session 文件。 */
export async function forgetWorkspace(inputPath: string): Promise<void> {
  const path = resolve(inputPath)
  await enqueue(async () => {
    const paths = await readPaths()
    if (!paths.includes(path)) return
    await writePaths(paths.filter(item => item !== path))
  })
}

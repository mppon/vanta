import { readdirSync, readFileSync, realpathSync, statSync, type Dirent } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, sep } from 'node:path'

const MAX_SKILL_BYTES = 64 * 1024
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export interface SkillInfo {
  name: string
  description: string
  path: string
}

interface SkillEntry extends SkillInfo {
  file: string
  directory: string
}

function inside(path: string, root: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function parseMetadata(source: string): Pick<SkillInfo, 'name' | 'description'> | undefined {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) return undefined
  const fields = new Map<string, string>()
  for (const line of match[1].split(/\r?\n/)) {
    const field = line.match(/^(name|description):\s*(.*?)\s*$/)
    if (!field || fields.has(field[1])) continue
    let value = field[2]
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    fields.set(field[1], value)
  }
  const name = fields.get('name')
  const description = fields.get('description')
  if (!name || !SKILL_NAME.test(name) || !description || description.length > 500 || /[\r\n<>]/.test(description)) return undefined
  return { name, description }
}

/** 只收录固定目录下的 SKILL.md；项目级优先，同为用户级时 .vanta 优先。 */
export class SkillRegistry {
  private readonly entries = new Map<string, SkillEntry>()

  constructor(options: { cwd?: string, home?: string } = {}) {
    const cwd = options.cwd ?? process.cwd()
    const home = options.home ?? homedir()
    this.scan(join(home, '.agents', 'skills'))
    this.scan(join(home, '.vanta', 'skills'))
    this.scan(join(cwd, '.vanta', 'skills'))
  }

  private scan(root: string): void {
    let rootReal: string
    let items: Dirent[]
    try {
      rootReal = realpathSync(root)
      items = readdirSync(rootReal, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!item.isDirectory()) continue
      const directory = join(rootReal, item.name)
      const file = join(directory, 'SKILL.md')
      try {
        const directoryReal = realpathSync(directory)
        const fileReal = realpathSync(file)
        if (!inside(directoryReal, rootReal) || !inside(fileReal, directoryReal)) continue
        if (!statSync(fileReal).isFile() || statSync(fileReal).size > MAX_SKILL_BYTES) continue
        const metadata = parseMetadata(readFileSync(fileReal, 'utf8'))
        if (!metadata || metadata.name !== basename(directory)) continue
        this.entries.set(metadata.name, { ...metadata, path: fileReal, file, directory: directoryReal })
      } catch {
        // 单个 Skill 损坏时跳过，不影响其余 Skill。
      }
    }
  }

  list(): SkillInfo[] {
    return [...this.entries.values()]
      .map(({ name, description, path }) => ({ name, description, path }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  async load(name: string, signal?: AbortSignal): Promise<string> {
    return (await this.loadWithPath(name, signal)).content
  }

  /** 加载并返回实际读取文件的路径，避免符号链接变化后引用过期路径。 */
  async loadWithPath(name: string, signal?: AbortSignal): Promise<{ content: string, path: string }> {
    const entry = this.entries.get(name)
    if (!entry) throw new Error(`Skill not found: ${name}`)
    if (signal?.aborted) throw new Error('Operation aborted')
    const fileReal = await realpath(entry.file)
    if (!inside(fileReal, entry.directory)) throw new Error('Skill file is outside its directory')
    const info = await stat(fileReal)
    if (!info.isFile() || info.size > MAX_SKILL_BYTES) throw new Error('Skill file is invalid or too large')
    const content = await readFile(fileReal, { encoding: 'utf8', signal })
    if (Buffer.byteLength(content, 'utf8') > MAX_SKILL_BYTES || parseMetadata(content)?.name !== name) {
      throw new Error('Skill file changed or is invalid')
    }
    return { content, path: fileReal }
  }
}

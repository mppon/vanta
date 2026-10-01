import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const PROJECT_INSTRUCTION_FILES = [
  'AGENTS.md',
  'AGENTS.MD',
  'CLAUDE.md',
  'CLAUDE.MD'
] as const

const BASE_SYSTEM_PROMPT = `
# System prompt
You are an expert coding assistant operating inside vanta, a coding agent harness.
You help users by reading files, executing commands, editing code, and writing new files.

# User Message
- Do not use emojis in your reply.
`.trim()

export interface BuildSystemPromptOptions {
  /** 扫描项目指令文件的工作目录。 */
  cwd?: string
}

/**
 * 从工作目录读取支持的项目指令文件。
 *
 * 文件按照固定顺序返回，避免 system prompt 受操作系统目录遍历顺序影响。
 */
export function loadProjectInstructions(cwd = process.cwd()): string {
  const entries = new Map(
    readdirSync(cwd, { withFileTypes: true }).map(entry => [entry.name, entry])
  )

  const sections: string[] = []

  for (const fileName of PROJECT_INSTRUCTION_FILES) {
    const entry = entries.get(fileName)
    if (!entry || (!entry.isFile() && !entry.isSymbolicLink())) continue

    const content = readFileSync(resolve(cwd, fileName), 'utf8').trim()
    if (!content) continue

    sections.push(`## ${fileName}\n\n${content}`)
  }

  if (sections.length === 0) return ''

  return [
    '# Project Instructions',
    'Follow the project-specific instructions loaded from the working directory below.',
    ...sections
  ].join('\n\n')
}

export function buildSystemPrompt(options: BuildSystemPromptOptions = {}) {
  const projectInstructions = loadProjectInstructions(options.cwd)

  return `${BASE_SYSTEM_PROMPT}\n\n${projectInstructions}`
}

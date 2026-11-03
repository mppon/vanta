import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ToolDefinition } from '../../packages/tool/base'

/**
 * 从工作目录读取支持的项目指令文件。
 *
 * 文件按照固定顺序返回，避免 system prompt 受操作系统目录遍历顺序影响。
 */
function loadProjectInstructions(cwd = process.cwd()): string {
    const entries = new Map(
        readdirSync(cwd, { withFileTypes: true }).map(entry => [entry.name, entry])
    )

    const sections: string[] = []
    const PROJECT_INSTRUCTION_FILES = [
        'AGENTS.md',
        'AGENTS.MD',
    ]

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

/** 根据实际启用的工具生成紧凑的工具说明，具体参数约束仍由模型 API 的工具定义提供。 */
function buildToolInstructions(tools: readonly ToolDefinition[]): string {
    if (tools.length === 0) return ''

    const toolDescriptions = tools.map(tool => {
        const description = tool.description.trim().replace(/\s+/g, ' ')
        return `- \`${tool.name}\`: ${description}`
    })

    return [
        'The following tools are enabled for this session. Use their exact names and follow the input schemas supplied by the model API.',
        ...toolDescriptions
    ].join('\n')
}
export {
    buildToolInstructions,
    loadProjectInstructions
}
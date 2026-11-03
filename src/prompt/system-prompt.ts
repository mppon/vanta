import type { ToolDefinition } from '../../packages/tool/base'
import { BASE_SYSTEM_PROMPT } from './consts'
import { buildToolInstructions, loadProjectInstructions } from './utils'



export interface BuildSystemPromptOptions {
  /** 扫描项目指令文件的工作目录。 */
  cwd?: string
  /** 当前 Agent 实际启用的工具定义。 */
  tools: readonly ToolDefinition[]
}


export function buildSystemPrompt(options: BuildSystemPromptOptions) {
  const toolInstructions = buildToolInstructions(options.tools)
  const projectInstructions = loadProjectInstructions(options.cwd)

  const prompt = `
  ${BASE_SYSTEM_PROMPT}

  <available_tools>
  ${toolInstructions}
  </available_tools>

  <project_context>
  ${projectInstructions}
  </project_context>
  `

  return prompt
}

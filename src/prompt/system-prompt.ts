import type { ToolDefinition } from '../../packages/tool/base'
import type { SkillInfo } from '../../packages/skill'
import { BASE_SYSTEM_PROMPT } from './consts'
import { buildSkillInstructions, buildToolInstructions, loadProjectInstructions } from './utils'



export interface BuildSystemPromptOptions {
  /** 扫描项目指令文件的工作目录。 */
  cwd: string
  /** 当前 Agent 实际启用的工具定义。 */
  tools: readonly ToolDefinition[]
  /** 启动时发现的 Skill 元数据；正文按需加载。 */
  skills: readonly SkillInfo[]
}


export function buildSystemPrompt(options: BuildSystemPromptOptions) {
  const toolInstructions = buildToolInstructions(options.tools)
  const projectInstructions = loadProjectInstructions(options.cwd)
  const skillInstructions = buildSkillInstructions(options.skills)

  const prompt = `
  ${BASE_SYSTEM_PROMPT}

  <available_tools>
  ${toolInstructions}
  </available_tools>

  <available_skills>
  ${skillInstructions}
  </available_skills>

  <project_context>
  ${projectInstructions}
  </project_context>

  <cwd>
  ${options.cwd}
  </cwd>
  `

  return prompt
}

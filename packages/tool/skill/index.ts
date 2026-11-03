import type { SkillRegistry } from '../../skill'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'

export class LoadSkillTool extends BaseTool<{ name: string }> {
  readonly displayName = 'Load skill'
  readonly definition = {
    name: 'load_skill',
    description: '按名称加载已发现的 Skill 完整说明。仅在任务与 Skill 描述匹配时使用。',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Skill 名称（来自 available_skills）' }
      },
      required: ['name']
    }
  }

  constructor(private readonly registry: SkillRegistry) {
    super()
  }

  async execute(input: { name: string }, context: ToolExecutionContext = {}): Promise<ToolResult> {
    return { success: true, content: await this.registry.load(input.name, context.signal) }
  }
}

import type { SkillRegistry } from '../../skill'
import { BaseTool, type ToolExecutionContext, type ToolResult } from '../base'
import type { ToolPermissionRequest } from '../../permission'

export class LoadSkillTool extends BaseTool<{ name: string }> {
  readonly displayName = 'Load skill'
  readonly canRunInParallel = true
  readonly definition = {
    name: 'load_skill',
    // 按名称加载已发现的 Skill 完整说明。仅在任务与 Skill 描述匹配时使用。
    description: 'Load the full instructions for a discovered skill by name. Use only when the task matches the skill description.',
    input_schema: {
      type: 'object',
      properties: {
        // Skill 名称（来自 available_skills）
        name: { type: 'string', description: 'Skill name (from available_skills)' }
      },
      required: ['name']
    }
  }

  constructor(private readonly registry: SkillRegistry) {
    super()
  }

  /** 加载 Skill 说明在两种权限模式下都直接允许。 */
  getPermissionRequest(_input: { name: string }): ToolPermissionRequest {
    return { kind: 'allow' }
  }

  async execute(input: { name: string }, context: ToolExecutionContext = {}): Promise<ToolResult> {
    return { success: true, content: await this.registry.load(input.name, context.signal) }
  }
}

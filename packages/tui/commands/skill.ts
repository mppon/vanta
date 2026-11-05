import type { SkillInfo } from '../../skill'
import type { TuiCommand } from './types'

/** 将发现的 Skill 加入斜杠命令补全；手动输入与补全后提交走同一入口。 */
export function createSkillCommands(
  skills: readonly SkillInfo[],
  invoke: (name: string, task: string) => Promise<void>
): TuiCommand[] {
  return skills.map(skill => ({
    name: `skill:${skill.name}`,
    description: skill.description,
    execute: argumentText => invoke(skill.name, argumentText.trim())
  }))
}

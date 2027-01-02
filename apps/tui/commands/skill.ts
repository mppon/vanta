import type { SlashCommand } from '@earendil-works/pi-tui'
import type { SkillInfo } from '../../../packages/application'

/** 把已发现的 Skill 转成 /skill:<name> 补全项，执行交给统一提交入口解析。 */
export function createSkillCompletions(skills: readonly SkillInfo[]): SlashCommand[] {
  return skills.map(skill => ({
    name: `skill:${skill.name}`,
    description: skill.description
  }))
}

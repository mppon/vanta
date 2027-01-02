import type { SkillInfo } from '../../../packages/application'
import type { TuiCommand } from './types'

type InlineSubmission =
  | { type: 'skill'; name: string; task: string }
  | { type: 'message'; text: string }

type ParsedSubmission =
  | { type: 'command'; command: TuiCommand; argumentText: string }
  | InlineSubmission

/** 把一次提交解析为本地命令、skill 调用或普通消息，未知斜杠命令回退为普通消息。 */
function parseSubmission(
  text: string,
  commands: readonly TuiCommand[],
  skills: readonly SkillInfo[]
): ParsedSubmission {
  const normalizedText = text.trim()
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(normalizedText)
  if (match) {
    const commandName = match[1] ?? ''
    const argumentText = match[2] ?? ''
    const command = commands.find(item => item.name === commandName)
    if (command) return { type: 'command', command, argumentText }
    if (commandName.startsWith('skill:')) {
      const skillName = commandName.slice('skill:'.length)
      if (skills.some(skill => skill.name === skillName)) {
        return { type: 'skill', name: skillName, task: argumentText.trim() }
      }
    }
  }
  return { type: 'message', text: normalizedText }
}

export {
  parseSubmission,
  type InlineSubmission,
  type ParsedSubmission
}

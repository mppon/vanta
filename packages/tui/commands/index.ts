import type { SlashCommand } from '@earendil-works/pi-tui'
import type { TuiCommand } from './types'

class SlashCommandRegistry {
  private readonly commands: TuiCommand[]

  constructor(commands: TuiCommand[]) {
    this.commands = commands
  }

  public getAutocompleteCommands(): SlashCommand[] {
    return this.commands
  }

  /** 解析并分发 slash command；返回是否已消费当前输入。 */
  public async execute(input: string): Promise<boolean> {
    /** 统一去除首尾空白后再判断命令格式。 */
    const normalizedInput = input.trim()
    if (!normalizedInput.startsWith('/')) return false

    /** 第一段作为命令名，剩余文本原样交给对应命令校验。 */
    const commandMatch = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(normalizedInput)
    const commandName = commandMatch?.[1] ?? ''
    const argumentText = commandMatch?.[2] ?? ''
    const command = this.commands.find(item => item.name === commandName)
    if (!command) {
      // 未发现的 Skill 命令作为普通消息提交，不阻止后续输入处理。
      if (commandName.startsWith('skill:')) return false
      return true
    }

    await command.execute(argumentText)
    return true
  }
}

export {
  SlashCommandRegistry
}

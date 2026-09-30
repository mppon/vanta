import type { SlashCommand } from '@earendil-works/pi-tui'
import type { TuiCommand } from './types'

type UnknownCommandHandler = (commandName: string) => void

class SlashCommandRegistry {
  private readonly commands: TuiCommand[]
  private readonly onUnknownCommand: UnknownCommandHandler

  constructor(commands: TuiCommand[], onUnknownCommand: UnknownCommandHandler) {
    this.commands = commands
    this.onUnknownCommand = onUnknownCommand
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
      this.onUnknownCommand(commandName)
      return true
    }

    await command.execute(argumentText)
    return true
  }
}

export {
  SlashCommandRegistry
}

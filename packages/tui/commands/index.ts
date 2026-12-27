import type { TuiCommand } from './types'

class SlashCommandRegistry {
  private readonly commands: TuiCommand[]

  constructor(commands: TuiCommand[]) {
    this.commands = commands
  }

  /** 返回全部命令，供统一提交解析和编辑器补全共用。 */
  public list(): readonly TuiCommand[] {
    return this.commands
  }
}

export {
  SlashCommandRegistry
}

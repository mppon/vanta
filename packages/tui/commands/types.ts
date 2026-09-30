import type { SlashCommand } from '@earendil-works/pi-tui'

interface TuiCommand extends SlashCommand {
  execute(argumentText: string): void | Promise<void>
}

export type {
  TuiCommand
}

import type { VantaApplication } from '../../../packages/application'
import type { TuiCommand } from './types'

interface CompactCommandActions {
  application: Pick<VantaApplication, 'compact'>
  setBusy(busy: boolean): void
  showStatus(message: string): void
}

/** 手动将当前会话压缩为摘要，不接受额外参数。 */
function createCompactCommand(actions: CompactCommandActions): TuiCommand {
  return {
    name: 'compact',
    description: 'Summarize the conversation to free context',
    async execute(argumentText) {
      if (argumentText.trim()) return
      actions.setBusy(true)
      try {
        const compacted = await actions.application.compact()
        actions.showStatus(compacted ? 'Context compacted.' : 'Nothing to compact.')
      } finally {
        actions.setBusy(false)
      }
    }
  }
}

export {
  createCompactCommand
}

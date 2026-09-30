import { REASONING_EFFORTS } from '../../agent/client'
import type { VantaAgent } from '../../agent'
import { EffortSelectorComponent } from '../components/effortSelector'
import type { SelectorFactory } from '../components/selectorHost'
import type { TuiCommand } from './types'

interface EffortCommandActions {
  agent: Pick<VantaAgent, 'getModelSettings' | 'setReasoningEffort'>
  showSelector(create: SelectorFactory): void
  showMessage(message: string): void
}

/** 创建包含补全元数据、参数约束和执行入口的 effort slash command。 */
function createEffortCommand(actions: EffortCommandActions): TuiCommand {
  return {
    name: 'effort',
    description: 'Open the model reasoning effort selector',
    execute(argumentText) {
      if (argumentText.trim()) {
        actions.showMessage('Command /effort does not accept arguments.')
        return
      }
      actions.showSelector(done => {
        const selector = new EffortSelectorComponent(
          actions.agent.getModelSettings().reasoningEffort,
          REASONING_EFFORTS,
          effort => {
            actions.agent.setReasoningEffort(effort)
            actions.showMessage(`Reasoning effort set to ${effort}.`)
            done()
          },
          done
        )
        return {
          component: selector,
          focus: selector
        }
      })
    }
  }
}

export {
  createEffortCommand
}

import { REASONING_EFFORTS, type VantaApplication } from '../../../packages/application'
import { EffortSelectorComponent } from '../components/selectors/effortSelector'
import type { SelectorFactory } from '../components/selectors/selectorHost'
import type { TuiCommand } from './types'

interface EffortCommandActions {
  application: Pick<VantaApplication, 'getModelSettings' | 'setReasoningEffort'>
  showSelector(create: SelectorFactory): void
}

/** 创建包含补全元数据、参数约束和执行入口的 effort slash command。 */
function createEffortCommand(actions: EffortCommandActions): TuiCommand {
  return {
    name: 'effort',
    description: 'Open the model reasoning effort selector',
    execute(argumentText) {
      if (argumentText.trim()) {
        return
      }
      actions.showSelector(done => {
        const selector = new EffortSelectorComponent(
          actions.application.getModelSettings().reasoningEffort,
          REASONING_EFFORTS,
          effort => {
            actions.application.setReasoningEffort(effort)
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

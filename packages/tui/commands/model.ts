import type { ClientProfile } from '../../agent/client'
import { ModelSelectorComponent } from '../components/modelSelector'
import type { SelectorFactory } from '../components/selectorHost'
import type { TuiCommand } from './types'

interface ModelCommandActions {
  models: readonly ClientProfile[]
  currentId(): string
  select(id: string): void
  showSelector(create: SelectorFactory): void
  showStatus(message: string): void
}

/** 模型切换只在用户实际选择不同条目时触发。 */
function createModelCommand(actions: ModelCommandActions): TuiCommand {
  return {
    name: 'model',
    description: 'Select a model',
    execute(argumentText) {
      if (argumentText.trim()) return
      actions.showSelector(done => {
        const selector = new ModelSelectorComponent(
          actions.currentId(), actions.models,
          id => {
            try {
              if (id !== actions.currentId()) actions.select(id)
            } catch (error) {
              actions.showStatus(error instanceof Error ? error.message : String(error))
            } finally {
              done()
            }
          },
          done
        )
        return { component: selector, focus: selector }
      })
    }
  }
}

export { createModelCommand }

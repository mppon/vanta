import type { PermissionMode } from '../../../packages/permission'
import { PermissionModeSelectorComponent } from '../components/selectors/permissionModeSelector'
import type { SelectorFactory } from '../components/selectors/selectorHost'
import type { TuiCommand } from './types'

interface PermissionsCommandActions {
  currentMode(): PermissionMode
  setMode(mode: PermissionMode): void
  showSelector(create: SelectorFactory): void
  showStatus(message: string): void
  requestRender(): void
}

/** 将权限模式转换为提示文本中的名称。 */
function modeLabel(mode: PermissionMode): string {
  return mode === 'full' ? 'Full' : 'Workspace'
}

/** 创建权限模式选择命令，支持无参数打开选择器和直接传入模式名。 */
function createPermissionsCommand(actions: PermissionsCommandActions): TuiCommand {
  const applyMode = (mode: PermissionMode): void => {
    try {
      actions.setMode(mode)
      actions.showStatus(`Permissions set to ${modeLabel(mode)}.`)
      actions.requestRender()
    } catch (error) {
      actions.showStatus(error instanceof Error ? error.message : String(error))
    }
  }

  return {
    name: 'permissions',
    description: 'Select permission mode',
    execute(argumentText) {
      const argument = argumentText.trim().toLowerCase()
      if (argument) {
        if (argument !== 'workspace' && argument !== 'full') {
          actions.showStatus('Usage: /permissions [workspace|full]')
          return
        }
        applyMode(argument)
        return
      }

      actions.showSelector(done => {
        const selector = new PermissionModeSelectorComponent(
          actions.currentMode(),
          mode => {
            applyMode(mode)
            done()
          },
          done
        )
        return { component: selector, focus: selector }
      })
    }
  }
}

export { createPermissionsCommand }

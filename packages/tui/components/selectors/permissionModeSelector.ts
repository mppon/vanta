import {
  Container,
  type Focusable,
  type SelectItem,
  SelectList,
  Spacer,
  Text
} from '@earendil-works/pi-tui'
import chalk from 'chalk'
import type { PermissionMode } from '../../../permission'
import { DynamicBorder } from '../shared/dynamicBorder'

/** 展示权限模式选择器并返回选中的模式。 */
class PermissionModeSelectorComponent extends Container implements Focusable {
  private readonly selectList: SelectList
  private focusedState = false

  /** 返回权限模式选择器当前是否拥有输入焦点。 */
  get focused(): boolean {
    return this.focusedState
  }

  /** 设置权限模式选择器当前是否拥有输入焦点。 */
  set focused(value: boolean) {
    this.focusedState = value
  }

  /** 创建 Workspace 与 Full 两个权限模式选项。 */
  constructor(
    currentMode: PermissionMode,
    onSelect: (mode: PermissionMode) => void,
    onCancel: () => void
  ) {
    super()
    const items: SelectItem[] = [
      {
        value: 'workspace',
        label: 'Workspace',
        description: 'Ask before file tools access outside the workspace'
      },
      {
        value: 'full',
        label: 'Full',
        description: 'Allow all tools without approval'
      }
    ]

    this.addChild(new DynamicBorder())
    this.addChild(new Spacer(1))
    this.addChild(new Text('Permissions', 1, 0))
    this.addChild(new Spacer(1))
    this.selectList = new SelectList(items, items.length, {
      selectedPrefix: text => chalk.cyan(text),
      selectedText: text => chalk.cyan(text),
      description: text => chalk.gray(text),
      scrollInfo: text => chalk.gray(text),
      noMatch: text => chalk.gray(text)
    })
    const currentIndex = items.findIndex(item => item.value === currentMode)
    if (currentIndex >= 0) this.selectList.setSelectedIndex(currentIndex)
    this.selectList.onSelect = item => onSelect(item.value as PermissionMode)
    this.selectList.onCancel = onCancel
    this.addChild(this.selectList)
    this.addChild(new Spacer(1))
    this.addChild(new Text(chalk.gray('  Enter to select · Esc to cancel'), 0, 0))
    this.addChild(new DynamicBorder())
  }

  /** 将终端输入转发给权限模式选择列表。 */
  public handleInput(data: string): void {
    this.selectList.handleInput(data)
  }
}

export {
  PermissionModeSelectorComponent
}

import {
  Container,
  type Focusable,
  type SelectItem,
  SelectList,
  Spacer,
  Text
} from '@earendil-works/pi-tui'
import chalk from 'chalk'
import type {
  PermissionAction,
  PermissionApprovalChoice,
  PermissionApprovalRequest
} from '../../../permission'
import { DynamicBorder } from '../shared/dynamicBorder'

/** 将权限动作转换为界面展示的英文标签。 */
function actionLabel(action: PermissionAction): string {
  switch (action) {
    case 'read':
      return 'Read'
    case 'write':
      return 'Write'
    case 'execute':
      return 'Execute'
    default:
      return 'Tool access'
  }
}

/** 展示一次权限审批请求并提供三个英文选项。 */
class PermissionApprovalComponent extends Container implements Focusable {
  private readonly selectList: SelectList
  private focusedState = false

  /** 返回审批组件当前是否拥有输入焦点。 */
  get focused(): boolean {
    return this.focusedState
  }

  /** 设置审批组件当前是否拥有输入焦点。 */
  set focused(value: boolean) {
    this.focusedState = value
  }

  /** 创建审批内容、路径列表和允许一次、会话允许、拒绝三个选项。 */
  constructor(
    request: PermissionApprovalRequest,
    onSelect: (choice: PermissionApprovalChoice) => void,
    onCancel: () => void
  ) {
    super()
    const items: SelectItem[] = [
      {
        value: 'allow_once',
        label: 'Allow once',
        description: 'Allow this operation only'
      },
      {
        value: 'allow_session',
        label: 'Allow for this session',
        description: 'Allow matching access for this session'
      },
      {
        value: 'deny',
        label: 'Deny',
        description: 'Reject this operation'
      }
    ]

    this.addChild(new DynamicBorder())
    this.addChild(new Spacer(1))
    this.addChild(new Text(chalk.yellow('Permission required'), 1, 0))
    this.addChild(new Spacer(1))
    this.addChild(new Text(`Tool: ${request.displayName}`, 1, 0))
    this.addChild(new Text(`Mode: ${request.mode === 'full' ? 'Full' : 'Workspace'}`, 1, 0))
    this.addChild(new Text(`Action: ${actionLabel(request.action)}`, 1, 0))
    this.addChild(new Text(`Reason: ${request.reason}`, 1, 0))
    if (request.paths.length > 0) {
      this.addChild(new Spacer(1))
      this.addChild(new Text('Paths:', 1, 0))
      for (const path of request.paths) {
        this.addChild(new Text(chalk.gray(`  ${path}`), 1, 0))
      }
    }
    this.addChild(new Spacer(1))

    this.selectList = new SelectList(items, items.length, {
      selectedPrefix: text => chalk.cyan(text),
      selectedText: text => chalk.cyan(text),
      description: text => chalk.gray(text),
      scrollInfo: text => chalk.gray(text),
      noMatch: text => chalk.gray(text)
    })
    this.selectList.setSelectedIndex(items.length - 1)
    this.selectList.onSelect = item => onSelect(item.value as PermissionApprovalChoice)
    this.selectList.onCancel = onCancel
    this.addChild(this.selectList)
    this.addChild(new Spacer(1))
    this.addChild(new Text(chalk.gray('  Enter to select · Esc to deny'), 0, 0))
    this.addChild(new DynamicBorder())
  }

  /** 将终端输入转发给审批选项列表。 */
  public handleInput(data: string): void {
    this.selectList.handleInput(data)
  }
}

export {
  PermissionApprovalComponent
}

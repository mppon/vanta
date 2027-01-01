import {
  Container,
  type Focusable,
  type SelectItem,
  SelectList,
  Spacer,
  Text
} from '@earendil-works/pi-tui'
import chalk from 'chalk'
import type { SessionSummary } from '../../../application'
import { DynamicBorder } from '../shared/dynamicBorder'

/** 标记当前 session 的符号，避免占用过多列宽。 */
const CURRENT_SESSION_MARKER = '●'

/** 生成 session 选择器的主标题，当前 session 用符号和独立颜色区分。 */
function sessionLabel(session: SessionSummary, currentId?: string): string {
  const label = session.title || session.preview || session.id
  return session.id === currentId ? chalk.green(`${CURRENT_SESSION_MARKER} ${label}`) : label
}

/** 生成 session 选择器的更新时间描述，当前 session 与主标题同色。 */
function sessionDescription(session: SessionSummary, currentId?: string): string {
  const description = new Date(session.updatedAt).toLocaleString()
  return session.id === currentId ? chalk.green(description) : description
}

/** 选择要恢复的历史 session。 */
export class SessionSelectorComponent extends Container implements Focusable {
  private readonly selectList: SelectList
  private focusedState = false

  /** 返回选择器当前是否拥有输入焦点。 */
  get focused(): boolean { return this.focusedState }
  /** 设置选择器是否拥有输入焦点。 */
  set focused(value: boolean) { this.focusedState = value }

  /** 创建 session 选择列表并绑定选择和取消回调。 */
  constructor(
    currentId: string | undefined,
    sessions: readonly SessionSummary[],
    onSelect: (id: string) => void,
    onCancel: () => void
  ) {
    super()
    const items: SelectItem[] = sessions.map(session => ({
      value: session.id,
      label: sessionLabel(session, currentId),
      description: sessionDescription(session, currentId)
    }))
    this.addChild(new DynamicBorder())
    this.addChild(new Spacer(1))
    this.addChild(new Text('Sessions', 1, 0))
    this.addChild(new Spacer(1))
    this.selectList = new SelectList(items, items.length, {
      selectedPrefix: text => chalk.cyan(text),
      selectedText: text => chalk.cyan(text),
      description: text => chalk.gray(text),
      scrollInfo: text => chalk.gray(text),
      noMatch: text => chalk.gray(text)
    })
    const index = items.findIndex(item => item.value === currentId)
    if (index >= 0) this.selectList.setSelectedIndex(index)
    this.selectList.onSelect = item => onSelect(item.value)
    this.selectList.onCancel = onCancel
    this.addChild(this.selectList)
    this.addChild(new Spacer(1))
    this.addChild(new Text(chalk.gray('  Enter to select · Esc to cancel'), 0, 0))
    this.addChild(new DynamicBorder())
  }

  /** 将终端输入转发给 session 选择列表。 */
  public handleInput(data: string): void {
    this.selectList.handleInput(data)
  }
}


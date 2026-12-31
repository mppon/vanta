import {
  Container,
  type Focusable,
  type SelectItem,
  SelectList,
  Spacer,
  Text
} from '@earendil-works/pi-tui'
import chalk from 'chalk'
import type { ReasoningEffort } from '../../../application'
import { DynamicBorder } from '../shared/dynamicBorder'

const EFFORT_DESCRIPTIONS: Record<ReasoningEffort, string> = {
  low: 'Fast, lightweight reasoning',
  medium: 'Balanced speed and quality',
  high: 'Deeper reasoning for complex tasks',
  xhigh: 'Extra-high reasoning',
  max: 'Maximum available reasoning'
}

/** 展示思考级别并将键盘输入转发给原生选择列表。 */
class EffortSelectorComponent extends Container implements Focusable {
  private readonly selectList: SelectList
  private _focused = false

  get focused(): boolean {
    return this._focused
  }

  set focused(value: boolean) {
    this._focused = value
  }

  constructor(
    currentEffort: ReasoningEffort,
    availableEfforts: readonly ReasoningEffort[],
    onSelect: (effort: ReasoningEffort) => void,
    onCancel: () => void
  ) {
    super()
    const effortItems: SelectItem[] = availableEfforts.map(effort => ({
      value: effort,
      label: effort,
      description: EFFORT_DESCRIPTIONS[effort]
    }))

    this.addChild(new DynamicBorder())
    this.addChild(new Spacer(1))
    this.addChild(new Text('Reasoning Effort', 1, 0))
    this.addChild(new Spacer(1))

    this.selectList = new SelectList(
      effortItems,
      effortItems.length,
      {
        selectedPrefix: text => chalk.cyan(text),
        selectedText: text => chalk.cyan(text),
        description: text => chalk.gray(text),
        scrollInfo: text => chalk.gray(text),
        noMatch: text => chalk.gray(text)
      }
    )

    /** 当前 effort 存在于候选项时，将其作为初始选中项。 */
    const currentIndex = effortItems.findIndex(item => item.value === currentEffort)
    if (currentIndex >= 0) {
      this.selectList.setSelectedIndex(currentIndex)
    }

    this.selectList.onSelect = item => {
      onSelect(item.value as ReasoningEffort)
    }
    this.selectList.onCancel = onCancel

    this.addChild(this.selectList)
    this.addChild(new Spacer(1))
    this.addChild(new Text(chalk.gray('  Enter to select · Esc to cancel'), 0, 0))
    this.addChild(new DynamicBorder())
  }

  public handleInput(data: string): void {
    this.selectList.handleInput(data)
  }
}

export {
  EffortSelectorComponent
}

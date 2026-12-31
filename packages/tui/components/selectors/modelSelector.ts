import {
  Container,
  type Focusable,
  type SelectItem,
  SelectList,
  Spacer,
  Text
} from '@earendil-works/pi-tui'
import chalk from 'chalk'
import type { ModelInfo } from '../../../application'
import { DynamicBorder } from '../shared/dynamicBorder'

/** 在配置的模型列表中选择一个当前会话使用的模型。 */
class ModelSelectorComponent extends Container implements Focusable {
  private readonly selectList: SelectList
  private _focused = false

  get focused(): boolean { return this._focused }
  set focused(value: boolean) { this._focused = value }

  constructor(
    currentId: string,
    models: readonly ModelInfo[],
    onSelect: (id: string) => void,
    onCancel: () => void
  ) {
    super()
    const items: SelectItem[] = models.map(model => ({
      value: model.id,
      label: model.id,
      description: `${model.model} · ${model.protocol}`
    }))
    this.addChild(new DynamicBorder())
    this.addChild(new Spacer(1))
    this.addChild(new Text('Model', 1, 0))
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

  public handleInput(data: string): void {
    this.selectList.handleInput(data)
  }
}

export { ModelSelectorComponent }

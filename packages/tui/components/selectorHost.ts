import { Container, type Component, type TUI } from '@earendil-works/pi-tui'

interface SelectorView {
  component: Component
  focus: Component
}

type SelectorFactory = (done: () => void) => SelectorView

/** 管理编辑器与临时选择组件之间的切换和焦点恢复。 */
class SelectorHost extends Container {
  private readonly tui: TUI
  private readonly editor: Component
  private activeSelectorToken?: object

  constructor(tui: TUI, editor: Component) {
    super()
    this.tui = tui
    this.editor = editor
    this.addChild(editor)
  }

  /** 展示选择组件，并确保旧选择器的回调不会覆盖当前界面。 */
  public show(create: SelectorFactory): void {
    const token = {}
    this.activeSelectorToken = token
    const done = () => {
      if (this.activeSelectorToken !== token) return
      this.activeSelectorToken = undefined
      this.restoreEditor()
    }
    const selector = create(done)
    this.clear()
    this.addChild(selector.component)
    this.tui.setFocus(selector.focus)
    this.tui.requestRender()
  }

  /** 关闭当前选择器并恢复编辑器，用于审批被取消等外部关闭场景。 */
  public close(): void {
    if (!this.activeSelectorToken) return
    this.activeSelectorToken = undefined
    this.restoreEditor()
  }

  /** 恢复编辑器内容和输入焦点。 */
  private restoreEditor(): void {
    this.clear()
    this.addChild(this.editor)
    this.tui.setFocus(this.editor)
    this.tui.requestRender()
  }
}

export {
  SelectorHost,
  type SelectorFactory
}

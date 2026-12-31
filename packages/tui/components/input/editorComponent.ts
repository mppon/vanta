import {
  CombinedAutocompleteProvider,
  Container,
  Editor,
  matchesKey,
  type EditorTheme,
  type SlashCommand
} from "@earendil-works/pi-tui";
import { type TUI } from "@earendil-works/pi-tui";
import chalk from "chalk";
import { matchesBinding } from '../../keybindings'

class EditorComponent extends Container {
  private readonly tui: TUI
  private editor: Editor
  private readonly onSubmit: (text: string) => void
  private readonly onSubmitFollowUp: (text: string) => void
  private readonly onEscape: () => void
  private readonly onDequeue: () => void
  private readonly onToggleThinking: () => void
  private readonly onToggleTools: () => void
  private readonly onPasteClipboard?: () => Promise<string | undefined>
  get focused() {
    return this.editor.focused
  }
  set focused(value: boolean) {
    this.editor.focused = value
  }

  /** 初始化编辑器，并绑定可选的图片粘贴回调。 */
  constructor(
    tui: TUI,
    onSubmit: (text: string) => void,
    onSubmitFollowUp: (text: string) => void,
    onEscape: () => void,
    onDequeue: () => void,
    onToggleThinking: () => void,
    onToggleTools: () => void,
    commands: SlashCommand[] = [],
    onPasteClipboard?: () => Promise<string | undefined>
  ) {
    super()
    this.tui = tui
    this.onSubmit = onSubmit
    this.onSubmitFollowUp = onSubmitFollowUp
    this.onEscape = onEscape
    this.onDequeue = onDequeue
    this.onToggleThinking = onToggleThinking
    this.onToggleTools = onToggleTools
    this.onPasteClipboard = onPasteClipboard
    const editorTheme: EditorTheme = {
      borderColor: (text) => chalk.gray(text),
      selectList: {
        selectedPrefix: (text) => text,
        selectedText: (text) => text,
        description: (text) => text,
        scrollInfo: (text) => text,
        noMatch: (text) => text,
      },
    };
    this.editor = new Editor(tui, editorTheme);
    this.editor.setAutocompleteProvider(
      new CombinedAutocompleteProvider(commands, process.cwd())
    )
    this.editor.onSubmit = (text) => {
      this.onSubmit(text)
      this.editor.setText('')
    }
    this.addChild(this.editor)
  }

  /** 处理 Vanta 快捷键，未命中时交给 pi-tui 编辑器。 */
  public handleInput(data: string) {
    if (matchesBinding(data, 'vanta.thinking.toggle')) {
      this.onToggleThinking()
      return
    }
    if (matchesBinding(data, 'vanta.tools.toggle')) {
      this.onToggleTools()
      return
    }
    if (matchesBinding(data, 'vanta.image.paste') && this.onPasteClipboard) {
      void this.pasteClipboard()
      return
    }
    /** alt+enter 是 follow-up 提交，空闲时等同于 Enter，运行中进入 follow-up 队列。 */
    if (matchesBinding(data, 'vanta.message.followUp') && !this.editor.isShowingAutocomplete()) {
      this.submitEditorText(this.onSubmitFollowUp)
      return
    }
    if (matchesBinding(data, 'vanta.message.dequeue')) {
      this.onDequeue()
      return
    }
    /** 补全打开时由编辑器先处理 Esc，其余情况交给会话处理。 */
    if (matchesKey(data, 'escape') && !this.editor.isShowingAutocomplete()) {
      this.onEscape()
      return
    }
    this.editor.handleInput(data)
  }

  /** 读取剪贴板内容并把图片标记或普通文本插入当前编辑位置。 */
  private async pasteClipboard(): Promise<void> {
    try {
      const text = await this.onPasteClipboard?.()
      if (!text) return
      this.editor.insertTextAtCursor(text)
      this.tui.requestRender()
    } catch {
      // 剪贴板读取失败时保留编辑器状态，避免异步回调中断输入循环。
    }
  }

  public setText(text: string) {
    this.editor.setText(text)
  }

  /** 返回编辑器当前文本，供排队消息回填时与现有输入拼接。 */
  public getText() {
    return this.editor.getText()
  }

  public setDisabled(disabled: boolean) {
    this.editor.disableSubmit = disabled;
  }

  /** 取当前文本并按指定回调提交，供 alt+enter 与 Enter 区分提交目标。 */
  private submitEditorText(callback: (text: string) => void): void {
    /** 提交被禁用时保持编辑器内容，与 Enter 分支保持一致。 */
    if (this.editor.disableSubmit) return
    const text = (this.editor.getExpandedText() ?? this.editor.getText()).trim()
    if (!text) return
    this.editor.setText('')
    callback(text)
  }
}

export {
  EditorComponent
}

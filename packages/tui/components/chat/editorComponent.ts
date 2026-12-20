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
  private readonly onEscape: () => void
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
    onEscape: () => void,
    onToggleThinking: () => void,
    onToggleTools: () => void,
    commands: SlashCommand[] = [],
    onPasteClipboard?: () => Promise<string | undefined>
  ) {
    super()
    this.tui = tui
    this.onEscape = onEscape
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
      onSubmit(text)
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
  public setDisabled(disabled: boolean) {
    this.editor.disableSubmit = disabled;
  }
}

export {
  EditorComponent
}

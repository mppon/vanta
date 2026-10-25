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
  private editor: Editor
  private readonly onEscape: () => void
  private readonly onToggleThinking: () => void
  private readonly onToggleTools: () => void
  get focused() {
    return this.editor.focused
  }
  set focused(value: boolean) {
    this.editor.focused = value
  }

  constructor(
    tui: TUI,
    onSubmit: (text: string) => void,
    onEscape: () => void,
    onToggleThinking: () => void,
    onToggleTools: () => void,
    commands: SlashCommand[] = []
  ) {
    super()
    this.onEscape = onEscape
    this.onToggleThinking = onToggleThinking
    this.onToggleTools = onToggleTools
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

  public handleInput(data: string) {
    if (matchesBinding(data, 'vanta.thinking.toggle')) {
      this.onToggleThinking()
      return
    }
    if (matchesBinding(data, 'vanta.tools.toggle')) {
      this.onToggleTools()
      return
    }
    /** 补全打开时由编辑器先处理 Esc，其余情况交给会话处理。 */
    if (matchesKey(data, 'escape') && !this.editor.isShowingAutocomplete()) {
      this.onEscape()
      return
    }
    this.editor.handleInput(data)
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

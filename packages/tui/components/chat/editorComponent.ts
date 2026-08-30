import { Container, Editor, type EditorTheme } from "@earendil-works/pi-tui";
import { type TuiMainScreen } from "@earendil-works/pi-tui";
import chalk from "chalk";

class EditorComponent extends Container {
  private editor: Editor
  get focused() {
    return this.editor.focused
  }
  set focused(value: boolean) {
    this.editor.focused = value
  }

  constructor(tui: TuiMainScreen, onSubmit: (text: string) => void) {
    super()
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
    this.editor.onSubmit = (text) => {
      onSubmit(text)
      this.editor.setText('')
    }
    this.addChild(this.editor)
  }

  public handleInput(data: string) {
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
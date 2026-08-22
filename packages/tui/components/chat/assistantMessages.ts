import { Container, Markdown } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "../theme";
class AssistantMessages extends Container {
  private text: string
  constructor() {
    super()
    this.text = ''
  }

  public updateMessage(text: string) {
    this.text += text
    this.clear()
    const markdown = new Markdown(this.text, 0, 0, getMarkdownTheme())
    this.addChild(markdown)
  }
}

export {
  AssistantMessages
}
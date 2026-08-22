import { Container, Markdown } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "../theme";
class UserMessages extends Container {
  private text: string
  private markdown: Markdown
  constructor(text: string) {
    super()
    this.text = text
    this.markdown = new Markdown(
      this.text,
      0,
      0,
      getMarkdownTheme()
    )
    this.addChild(this.markdown)
  }

}

export {
  UserMessages
}
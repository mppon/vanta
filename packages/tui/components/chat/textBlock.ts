import { Box, Markdown } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "../theme";

class TextBlock extends Box {
  private markdown: Markdown

  constructor(content: string) {
    super(1, 1, text => text)
    this.markdown = new Markdown(content, 0, 0, getMarkdownTheme())
    this.addChild(this.markdown)
  }

  public setContent(content: string): void {
    this.markdown.setText(content)
  }
}

export {
  TextBlock
}

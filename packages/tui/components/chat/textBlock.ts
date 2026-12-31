import { Box, Markdown } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "../shared/theme";

class TextBlock extends Box {
  private markdown: Markdown

  /** 使用水平内边距渲染正文，垂直间距由外层容器统一控制。 */
  constructor(content: string) {
    super(1, 0, text => text)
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

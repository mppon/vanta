import {
  Markdown,
  truncateToWidth,
  visibleWidth,
  type Component
} from "@earendil-works/pi-tui";
import chalk from "chalk";
import { getMarkdownTheme } from "../theme";

const PADDING_X = 1
const PADDING_TOP = 1
const PADDING_BOTTOM = 1
const ERROR_LABEL = 'Error'

/** 错误内容始终展开显示，不参与工具块的展开状态切换。 */
class ErrorBlock implements Component {
  private readonly markdown: Markdown

  constructor(content: string) {
    this.markdown = new Markdown(content, 0, 0, getMarkdownTheme(), { color: chalk.red })
  }

  public invalidate(): void {
    this.markdown.invalidate()
  }

  public render(width: number): string[] {
    const contentWidth = Math.max(1, width - PADDING_X * 2)
    const title = truncateToWidth(chalk.redBright.bold(ERROR_LABEL), contentWidth)
    const body = [title, ...this.markdown.render(contentWidth)]
      .map(line => this.padLine(line, width))
    const blank = ' '.repeat(width)
    const topPadding = Array.from({ length: PADDING_TOP }, () => blank)
    const bottomPadding = Array.from({ length: PADDING_BOTTOM }, () => blank)
    return [...topPadding, ...body, ...bottomPadding]
  }

  /** 补齐到终端宽度，避免错误块影响上层的按行渲染。 */
  private padLine(line: string, width: number): string {
    const withMargin = ' '.repeat(PADDING_X) + line
    return withMargin + ' '.repeat(Math.max(0, width - visibleWidth(withMargin)))
  }
}

export {
  ErrorBlock
}

import {
  Markdown,
  truncateToWidth,
  visibleWidth,
  type Component
} from '@earendil-works/pi-tui'
import chalk from 'chalk'
import { getMarkdownTheme } from '../theme'

/** 系统提示使用独立的标签和侧边线，避免与模型回复混淆。 */
class NoticeBlock implements Component {
  private readonly markdown: Markdown

  constructor(content: string) {
    this.markdown = new Markdown(content, 0, 0, getMarkdownTheme(), { color: chalk.gray })
  }

  public invalidate(): void {
    this.markdown.invalidate()
  }

  public render(width: number): string[] {
    const contentWidth = Math.max(1, width - 4)
    const lines = [chalk.cyan.bold('Notice'), ...this.markdown.render(contentWidth)]
    const blank = ' '.repeat(Math.max(0, width))
    return [blank, ...lines.map(line => {
      const content = truncateToWidth(`${chalk.cyan('│')}  ${line}`, Math.max(0, width))
      return content + ' '.repeat(Math.max(0, width - visibleWidth(content)))
    }), blank]
  }
}

export {
  NoticeBlock
}

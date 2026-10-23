import {
  Box,
  Markdown,
  sliceByColumn,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type Component
} from "@earendil-works/pi-tui";
import chalk from "chalk";
import { getMarkdownTheme } from "../theme";

/** 折叠时只绘制两行预览，展开后才渲染完整的思考内容。 */
class ThinkingView implements Component {
  private content: string
  private expanded: boolean
  private markdown: Markdown

  constructor(content: string, expanded: boolean) {
    this.content = content
    this.expanded = expanded
    this.markdown = new Markdown(
      expanded ? content : '',
      0,
      0,
      getMarkdownTheme(),
      { color: chalk.gray, italic: true }
    )
  }

  public setContent(content: string): void {
    this.content = content
    if (this.expanded) {
      this.markdown.setText(content)
    }
  }

  public setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return
    this.expanded = expanded
    this.markdown.setText(expanded ? this.content : '')
  }

  public invalidate(): void {
    this.markdown.invalidate()
  }

  public render(width: number): string[] {
    const title = `${this.expanded ? '▾' : '▸'}`
    const lines = [truncateToWidth(chalk.gray(title), width)]
    if (this.expanded) {
      return [...lines, ...this.markdown.render(width)]
    }

    /** 只提取末尾文本生成预览，避免每次流式更新都解析完整 Markdown。 */
    const preview = stripTerminalSequences(this.content.slice(-240)).replace(/\s+/gu, ' ').trim()
    if (preview) {
      const prefix = '  …'
      /** 根据终端宽度保留预览末尾，确保显示最新的思考内容。 */
      const previewWidth = Math.max(0, width - visibleWidth(prefix))
      const previewStart = Math.max(0, visibleWidth(preview) - previewWidth)
      const tail = sliceByColumn(preview, previewStart, previewWidth)
      lines.push(truncateToWidth(chalk.gray(`${prefix}${tail}`), width))
    }
    return lines
  }
}

class ThinkingBlock extends Box {
  private view: ThinkingView

  constructor(content: string, expanded: boolean) {
    super(1, 1, text => text)
    this.view = new ThinkingView(content, expanded)
    this.addChild(this.view)
  }

  public setContent(content: string): void {
    this.view.setContent(content)
  }

  public setExpanded(expanded: boolean): void {
    this.view.setExpanded(expanded)
  }
}

export {
  ThinkingBlock
}

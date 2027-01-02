import {
  Markdown,
  sliceByColumn,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type Component
} from "@earendil-works/pi-tui";
import chalk from "chalk";
import { getMarkdownTheme } from "../shared/theme";

/** 折叠与展开共用的水平缩进，保证思考块与正文左对齐。 */
const PADDING_X = 1
/** 折叠预览只取末尾片段，避免每次流式更新都处理完整内容。 */
const PREVIEW_SOURCE_LIMIT = 240
const COLLAPSED_MARKER = '▸'
const EXPANDED_MARKER = '▾'
const THINKING_LABEL = 'Thinking'
/** 标题与预览之间的分隔符：省略号只在预览确实被截断时出现，两者可视宽度一致。 */
const TRUNCATED_SEPARATOR = ' … '
const COMPLETE_SEPARATOR = ' · '

/** 折叠时只绘制一行标题加末尾预览，展开后才渲染完整的思考内容。 */
class ThinkingView implements Component {
  private content: string
  private expanded: boolean
  private markdown: Markdown

  get isExpanded(): boolean {
    return this.expanded
  }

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
    const title = this.expanded
      ? `${EXPANDED_MARKER} ${THINKING_LABEL}`
      : `${COLLAPSED_MARKER} ${THINKING_LABEL}`
    if (this.expanded) {
      return [truncateToWidth(chalk.gray(title), width), ...this.markdown.render(width)]
    }

    /** 折叠态把标题与预览合并为一行，避免每个思考块占用多行屏幕空间。 */
    const preview = this.buildPreview()
    const previewWidth = width - visibleWidth(title) - visibleWidth(TRUNCATED_SEPARATOR)
    if (!preview || previewWidth <= 0) {
      return [truncateToWidth(chalk.gray(title), width)]
    }

    /** 按终端宽度保留预览末尾，确保显示的是最新的思考内容。 */
    const previewStart = Math.max(0, visibleWidth(preview) - previewWidth)
    const tail = sliceByColumn(preview, previewStart, previewWidth)
    /** 源文本被长度截断或末尾被宽度裁切时，才用省略号提示。 */
    const truncated = previewStart > 0 || this.content.length > PREVIEW_SOURCE_LIMIT
    const separator = truncated ? TRUNCATED_SEPARATOR : COMPLETE_SEPARATOR
    return [truncateToWidth(chalk.gray(`${title}${separator}${tail}`), width)]
  }

  /** 提取末尾文本并压成单行，只用于折叠态预览。 */
  private buildPreview(): string {
    const source = stripTerminalSequences(this.content.slice(-PREVIEW_SOURCE_LIMIT))
    return source.replace(/\s+/gu, ' ').trim()
  }
}

class ThinkingBlock implements Component {
  private view: ThinkingView
  private cachedWidth?: number
  private cachedLines?: string[]

  constructor(content: string, expanded: boolean) {
    this.view = new ThinkingView(content, expanded)
  }

  /** 更新思考内容，并清空当前块按宽度缓存的渲染结果。 */
  public setContent(content: string): void {
    this.view.setContent(content)
    this.cachedWidth = undefined
    this.cachedLines = undefined
  }

  /** 同步展开状态，状态变化时清空当前块的渲染缓存。 */
  public setExpanded(expanded: boolean): void {
    if (this.view.isExpanded === expanded) return
    this.view.setExpanded(expanded)
    this.cachedWidth = undefined
    this.cachedLines = undefined
  }

  /** 清空子视图与当前块的渲染缓存。 */
  public invalidate(): void {
    this.view.invalidate()
    this.cachedWidth = undefined
    this.cachedLines = undefined
  }

  /** 渲染思考内容；同一宽度下复用上次结果，避免滚动时重复计算预览。 */
  public render(width: number): string[] {
    if (this.cachedLines && this.cachedWidth === width) return this.cachedLines
    const contentWidth = Math.max(1, width - PADDING_X * 2)
    const lines = this.view.render(contentWidth).map(line => this.padLine(line, width))
    this.cachedWidth = width
    this.cachedLines = lines
    return lines
  }

  /** 补齐到完整宽度，保持每行定长，便于上层按行做差异渲染。 */
  private padLine(line: string, width: number): string {
    const withMargin = ' '.repeat(PADDING_X) + line
    return withMargin + ' '.repeat(Math.max(0, width - visibleWidth(withMargin)))
  }
}

export {
  ThinkingBlock
}

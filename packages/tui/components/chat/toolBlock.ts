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
const COLLAPSED_MARKER = '▸'
const EXPANDED_MARKER = '▾'
const TOOL_LABEL = 'Tool'
const TOOL_SEPARATOR = ' · '

/**
 * 用围栏代码块包裹参数：围栏内部不参与 Markdown 行内语法解析，
 * 否则命令里的 `**`、`_`、`#` 等字符会被当成格式标记而被吃掉。
 * 内容自带围栏时改用更长的标记，避免提前闭合。
 */
function fence(body: string, lang = ''): string {
  const marker = body.includes('```') ? '~~~~' : '```'
  return `${marker}${lang}\n${body}\n${marker}`
}

/** 将工具参数稳定地格式化成适合终端展示的围栏代码块。 */
function formatArguments(args: unknown): string {
  if (args === undefined || args === null) return ''

  let value = args
  if (typeof args === 'string') {
    try {
      value = JSON.parse(args)
    } catch {
      return fence(args)
    }
  }

  try {
    return fence(JSON.stringify(value, null, 2) ?? String(value), 'json')
  } catch {
    return fence(String(value))
  }
}

/** 折叠时只显示工具名称，展开后在名称下方渲染完整参数。 */
class ToolView implements Component {
  private readonly name: string
  private readonly markdownContent: string
  private readonly markdown: Markdown
  private expanded: boolean

  get isExpanded(): boolean {
    return this.expanded
  }

  /** 无参数的工具展开后也没有内容，用于跳过多余的底部留白。 */
  get hasContent(): boolean {
    return this.markdownContent.length > 0
  }

  constructor(name: string, args: unknown, expanded: boolean) {
    this.name = name
    this.expanded = expanded
    this.markdownContent = formatArguments(args)
    this.markdown = new Markdown(
      expanded ? this.markdownContent : '',
      0,
      0,
      getMarkdownTheme(),
      { color: chalk.gray }
    )
  }

  public setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return
    this.expanded = expanded
    this.markdown.setText(expanded ? this.markdownContent : '')
  }

  public invalidate(): void {
    this.markdown.invalidate()
  }

  public render(width: number): string[] {
    const marker = this.expanded ? EXPANDED_MARKER : COLLAPSED_MARKER
    const title = `${marker} ${TOOL_LABEL}${TOOL_SEPARATOR}${this.name}`
    const styledTitle = chalk.magentaBright.bold(title)
    if (!this.expanded) {
      return [truncateToWidth(styledTitle, width)]
    }
    return [truncateToWidth(styledTitle, width), ...this.markdown.render(width)]
  }
}

class ToolBlock implements Component {
  private readonly view: ToolView

  constructor(name: string, args: unknown, expanded: boolean) {
    this.view = new ToolView(name, args, expanded)
  }

  public setExpanded(expanded: boolean): void {
    this.view.setExpanded(expanded)
  }

  public invalidate(): void {
    this.view.invalidate()
  }

  public render(width: number): string[] {
    const contentWidth = Math.max(1, width - PADDING_X * 2)
    const body = this.view.render(contentWidth).map(line => this.padLine(line, width))
    const blank = ' '.repeat(width)
    const topPadding = Array.from({ length: PADDING_TOP }, () => blank)

    if (!this.view.isExpanded || !this.view.hasContent) {
      return [...topPadding, ...body]
    }

    const bottomPadding = Array.from({ length: PADDING_BOTTOM }, () => blank)
    return [...topPadding, ...body, ...bottomPadding]
  }

  private padLine(line: string, width: number): string {
    const withMargin = ' '.repeat(PADDING_X) + line
    return withMargin + ' '.repeat(Math.max(0, width - visibleWidth(withMargin)))
  }
}

export {
  ToolBlock
}

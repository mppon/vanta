import {
  Text,
  truncateToWidth,
  visibleWidth,
  type Component
} from "@earendil-works/pi-tui";
import chalk from "chalk";

const PADDING_X = 1
const COLLAPSED_MARKER = '▸'
const EXPANDED_MARKER = '▾'
const DONE_MARKER = '✓'
const FAILED_MARKER = '✗'
const TOOL_LABEL = 'Tool'
const TOOL_SEPARATOR = ' · '
const COLLAPSED_ARGS_CHARS = 100
const ARG_INDENT = '    '

/** 工具终态状态，只区分成功与失败，不携带结果正文。 */
type ToolStatus = {
  isError: boolean
}

/** 把参数对象拆成稳定的键值列表，字符串参数先尝试按 JSON 解析。 */
function toArgumentEntries(args: unknown): Array<[string, unknown]> {
  if (args === undefined || args === null) return []

  if (typeof args === 'string') {
    try {
      const parsed = JSON.parse(args)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return Object.entries(parsed)
      }
      return [['args', parsed]]
    } catch {
      return [['args', args]]
    }
  }

  if (typeof args === 'object' && !Array.isArray(args)) {
    return Object.entries(args as Record<string, unknown>)
  }
  return [['args', args]]
}

/** 展开态字符串保留原始换行，其他类型使用缩进 JSON 展示。 */
function formatExpandedValue(value: unknown): string {
  if (typeof value === 'string') {
    return value.replace(/\t/g, '   ').replace(/\r/g, '')
  }
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

/** 生成展开态的参数文本，续行保持与 pi 一致的缩进结构。 */
function formatExpandedArguments(args: unknown): string {
  const entries = toArgumentEntries(args)
  if (entries.length === 0) return ''

  return entries.map(([key, value]) => {
    const text = formatExpandedValue(value)
    const indented = text.split('\n').join(`\n${ARG_INDENT}`)
    return `  ${key}: ${indented}`
  }).join('\n')
}

/** 生成折叠态单行参数摘要，长度超过阈值时截断并保留省略号。 */
function formatCollapsedPreview(args: unknown): string {
  const entries = toArgumentEntries(args)
  if (entries.length === 0) return ''

  const pairs = entries.map(([key, value]) => {
    let text: string
    try {
      text = JSON.stringify(value) ?? String(value)
    } catch {
      text = String(value)
    }
    return `${key}=${text}`
  }).join(' ')

  return pairs.length > COLLAPSED_ARGS_CHARS
    ? `${pairs.slice(0, COLLAPSED_ARGS_CHARS - 3)}...`
    : pairs
}

/** 折叠时显示工具名和参数摘要，展开时用轻量 Text 渲染完整参数，避免走 Markdown 解析。 */
class ToolView implements Component {
  private readonly name: string
  private readonly args: unknown
  private readonly collapsedPreview: string
  private expanded: boolean
  private expandedBody?: Text
  private status?: ToolStatus

  get isExpanded(): boolean {
    return this.expanded
  }

  /** 保存工具名、原始参数和初始展开状态，折叠摘要立即生成，展开内容延迟到需要时再生成。 */
  constructor(name: string, args: unknown, expanded: boolean) {
    this.name = name
    this.args = args
    this.expanded = expanded
    this.collapsedPreview = formatCollapsedPreview(args)
    if (expanded) this.ensureExpandedBody()
  }

  /** 仅在首次展开时格式化完整参数，并创建带缓存的 Text 组件。 */
  private ensureExpandedBody(): void {
    if (this.expandedBody) return
    const content = formatExpandedArguments(this.args)
    this.expandedBody = new Text(content ? chalk.gray(content) : '', 0, 0)
  }

  /** 同步展开状态，展开时再按需生成完整参数文本。 */
  public setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return
    this.expanded = expanded
    if (expanded) this.ensureExpandedBody()
  }

  /** 记录工具终态，状态标记只影响标题行。 */
  public setStatus(status: ToolStatus): void {
    this.status = status
  }

  /** 生成标题行末尾的状态片段，分别返回无色文本和着色文本以便计算宽度。 */
  private formatStatus(): { plain: string, styled: string } | undefined {
    if (!this.status) return undefined
    if (this.status.isError) {
      return { plain: `${FAILED_MARKER} failed`, styled: chalk.redBright.bold(`${FAILED_MARKER} failed`) }
    }
    return { plain: `${DONE_MARKER} ok`, styled: chalk.green(`${DONE_MARKER} ok`) }
  }

  public invalidate(): void {
    this.expandedBody?.invalidate()
  }

  /** 渲染工具标题、终态状态和当前展开程度对应的参数内容。 */
  public render(width: number): string[] {
    const marker = this.expanded ? EXPANDED_MARKER : COLLAPSED_MARKER
    const title = `${marker} ${TOOL_LABEL}${TOOL_SEPARATOR}${this.name}`
    const styledTitle = chalk.magentaBright.bold(title)
    const status = this.formatStatus()
    const headWidth = visibleWidth(title) + (status ? visibleWidth(status.plain) + 1 : 0)
    const head = status ? `${styledTitle} ${status.styled}` : styledTitle

    if (!this.expanded) {
      if (!this.collapsedPreview) return [truncateToWidth(head, width)]
      const previewWidth = width - headWidth - 1
      if (previewWidth <= 0) return [truncateToWidth(head, width)]
      const preview = truncateToWidth(chalk.gray(this.collapsedPreview), previewWidth)
      return [truncateToWidth(`${head} ${preview}`, width)]
    }

    const bodyLines = this.expandedBody?.render(width) ?? []
    return [truncateToWidth(head, width), ...bodyLines]
  }
}

/** 工具块按宽度缓存整块输出，变更展开状态时只失效当前工具块。 */
class ToolBlock implements Component {
  private readonly view: ToolView
  private cachedWidth?: number
  private cachedLines?: string[]

  /** 创建工具视图并初始化当前宽度下的渲染缓存。 */
  constructor(name: string, args: unknown, expanded: boolean) {
    this.view = new ToolView(name, args, expanded)
  }

  /** 同步展开状态，并在状态实际变化时清空当前工具块的渲染缓存。 */
  public setExpanded(expanded: boolean): void {
    if (this.view.isExpanded === expanded) return
    this.view.setExpanded(expanded)
    this.cachedWidth = undefined
    this.cachedLines = undefined
  }

  /** 清空子视图和当前工具块的渲染缓存。 */
  public invalidate(): void {
    this.view.invalidate()
    this.cachedWidth = undefined
    this.cachedLines = undefined
  }

  /** 写入工具终态，并清空缓存让标题行重新渲染。 */
  public setStatus(status: ToolStatus): void {
    this.view.setStatus(status)
    this.cachedWidth = undefined
    this.cachedLines = undefined
  }

  /** 渲染工具标题和参数；同一宽度下复用上次输出，避免滚动时重复补齐行。 */
  public render(width: number): string[] {
    if (this.cachedLines && this.cachedWidth === width) return this.cachedLines
    const contentWidth = Math.max(1, width - PADDING_X * 2)
    const lines = this.view.render(contentWidth).map(line => this.padLine(line, width))
    this.cachedWidth = width
    this.cachedLines = lines
    return lines
  }

  /** 补齐到完整宽度，保持每行定长便于上层按行做差异渲染。 */
  private padLine(line: string, width: number): string {
    const withMargin = ' '.repeat(PADDING_X) + line
    return withMargin + ' '.repeat(Math.max(0, width - visibleWidth(withMargin)))
  }
}

export {
  ToolBlock,
  type ToolStatus
}

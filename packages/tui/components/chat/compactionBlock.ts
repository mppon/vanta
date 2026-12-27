import {
  truncateToWidth,
  visibleWidth,
  type Component
} from '@earendil-works/pi-tui'
import chalk from 'chalk'

/** 压缩记录只显示标题，避免把模型摘要正文混入对话历史。 */
class CompactionBlock implements Component {
  public invalidate(): void {}

  /** 渲染单行压缩分隔标记；块间距由外层容器统一控制。 */
  public render(width: number): string[] {
    const contentWidth = Math.max(1, width - 4)
    const title = truncateToWidth(chalk.yellow.bold('Context Compacted'), contentWidth)
    const line = truncateToWidth(`${chalk.yellow('│')}  ${title}`, Math.max(0, width))
    return [line + ' '.repeat(Math.max(0, width - visibleWidth(line)))]
  }
}

export {
  CompactionBlock
}

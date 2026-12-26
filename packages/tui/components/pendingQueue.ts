import { getKeybindings, truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui'
import chalk from 'chalk'

const INDENT = '  '

/** 展示运行中排队的 follow-up 消息预览，队列为空时不占布局。 */
class PendingQueue implements Component {
  private messages: string[] = []

  /** 更新排队消息预览文本，压缩空白后只保留单行内容。 */
  public setMessages(messages: readonly string[]): void {
    this.messages = messages.map(message => message.replace(/\s+/g, ' ').trim())
  }

  /** 渲染排队区，每条消息一行缩进预览，末尾附带数量与撤回提示。 */
  public render(width: number): string[] {
    if (this.messages.length === 0) return []
    const prefix = `${INDENT}↳ `
    const messageWidth = Math.max(1, width - visibleWidth(prefix))
    const lines = this.messages.map(message => (
      chalk.gray(prefix) + chalk.gray(truncateToWidth(message, messageWidth))
    ))
    lines.push(chalk.dim(truncateToWidth(`${INDENT}${this.buildSummary()}`, width)))
    return lines.map(line => line + ' '.repeat(Math.max(0, width - visibleWidth(line))))
  }

  /** 组装排队数量和撤回键提示，未绑定键位时只显示数量。 */
  private buildSummary(): string {
    const keys = getKeybindings().getKeys('vanta.message.dequeue')
    const hint = keys.length > 0 ? ` · ${keys.join('/')} to edit` : ''
    return `Queued ${this.messages.length}${hint}`
  }

  public invalidate(): void {
  }
}

export {
  PendingQueue
}

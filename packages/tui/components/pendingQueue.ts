import { truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui'
import chalk from 'chalk'

/** 展示运行中排队的 follow-up 消息预览，队列为空时不占布局。 */
class PendingQueue implements Component {
  private messages: string[] = []

  /** 更新排队消息预览文本，压缩空白后只保留单行内容。 */
  public setMessages(messages: readonly string[]): void {
    this.messages = messages.map(message => message.replace(/\s+/g, ' ').trim())
  }

  /** 渲染排队区，每条消息一行截断预览。 */
  public render(width: number): string[] {
    if (this.messages.length === 0) return []
    return this.messages.map(message => {
      const text = chalk.gray(truncateToWidth(`Follow-up: ${message}`, width))
      return text + ' '.repeat(Math.max(0, width - visibleWidth(text)))
    })
  }

  public invalidate(): void {
  }
}

export {
  PendingQueue
}

import { getKeybindings, truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui'
import chalk from 'chalk'

const INDENT = '  '

/** 压缩空白后只保留单行预览文本。 */
const normalizePreview = (text: string) => text.replace(/\s+/g, ' ').trim()

/** 展示运行中排队的 steering 与 follow-up 消息预览，队列为空时不占布局。 */
class PendingQueue implements Component {
  private steering: string[] = []
  private followUp: string[] = []

  /** 分别更新 steering 与 follow-up 的预览文本，压缩空白后只保留单行内容。 */
  public setQueues(steering: readonly string[], followUp: readonly string[]): void {
    this.steering = steering.map(normalizePreview)
    this.followUp = followUp.map(normalizePreview)
  }

  /** 渲染排队区，先 steering 后 follow-up 分组展示，末尾附带撤回提示。 */
  public render(width: number): string[] {
    if (this.steering.length === 0 && this.followUp.length === 0) return []
    const lines = [
      ...this.renderGroup('Steering', this.steering, width),
      ...this.renderGroup('Follow-up', this.followUp, width)
    ]
    const hint = this.buildHint()
    if (hint) lines.push(chalk.dim(truncateToWidth(`${INDENT}${hint}`, width)))
    return lines.map(line => line + ' '.repeat(Math.max(0, width - visibleWidth(line))))
  }

  /** 渲染一组排队消息，标题包含数量，空组不渲染。 */
  private renderGroup(title: string, messages: readonly string[], width: number): string[] {
    if (messages.length === 0) return []
    const prefix = `${INDENT}↳ `
    const messageWidth = Math.max(1, width - visibleWidth(prefix))
    const header = chalk.dim(truncateToWidth(`${INDENT}${title} ${messages.length}`, width))
    const items = messages.map(text => (
      chalk.gray(prefix) + chalk.gray(truncateToWidth(text, messageWidth))
    ))
    return [header, ...items]
  }

  /** 组装撤回键提示，未绑定键位时返回空串。 */
  private buildHint(): string {
    const keys = getKeybindings().getKeys('vanta.message.dequeue')
    return keys.length > 0 ? `${keys.join('/')} to edit` : ''
  }

  public invalidate(): void {
  }
}

export {
  PendingQueue
}

import type { Component } from '@earendil-works/pi-tui'
import chalk from 'chalk'

/** 根据可用宽度绘制选择面板边框。 */
class DynamicBorder implements Component {
  invalidate(): void {
  }

  render(width: number): string[] {
    return [chalk.gray('─'.repeat(Math.max(1, width)))]
  }
}

export {
  DynamicBorder
}

import type { Component } from '@earendil-works/pi-tui'
import type { VantaAgent } from '../../../agent'
class Footer implements Component {
  private agent: VantaAgent

  constructor(agent: VantaAgent) {
    this.agent = agent
  }

  invalidate(): void {
  }

  render(width: number): string[] {
    const lines: string[] = []
    const contextUsage = this.agent.getContextUsage()
    lines.push(`Context Usage: ${contextUsage.tokens} tokens (${contextUsage.percent}%)`)
    return lines
  }
}

export { Footer }
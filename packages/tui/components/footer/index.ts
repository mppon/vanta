import { truncateToWidth, type Component } from '@earendil-works/pi-tui'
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
    const modelSettings = this.agent.getModelSettings()
    const status = `Model: ${modelSettings.model} | Effort: ${modelSettings.reasoningEffort} | Context Usage: ${contextUsage.tokens} tokens (${contextUsage.percent}%)`
    lines.push(truncateToWidth(status, width))
    return lines
  }
}

export { Footer }
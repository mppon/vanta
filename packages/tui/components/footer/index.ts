import { truncateToWidth, type Component } from '@earendil-works/pi-tui'
import type { VantaAgent } from '../../../agent'

const CONTEXT_PROGRESS_WIDTH = 10

/** 将上下文使用率格式化为固定宽度的短进度条和百分数。 */
function formatContextProgress(percent: number): string {
  /** 非法值回退为 0，超过 100% 时仅让进度条保持满格。 */
  const displayPercent = Number.isFinite(percent) ? Math.max(0, Math.round(percent)) : 0
  const progressPercent = Math.min(displayPercent, 100)
  const filledWidth = Math.round((progressPercent / 100) * CONTEXT_PROGRESS_WIDTH)
  const emptyWidth = CONTEXT_PROGRESS_WIDTH - filledWidth
  return `[${'█'.repeat(filledWidth)}${'░'.repeat(emptyWidth)}] ${displayPercent}%`
}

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
    /** 将上下文占用和最近一次缓存命中率组合为同一个状态栏模块。 */
    const contextProgress = formatContextProgress(contextUsage.percent)
    const status = `Model: ${modelSettings.model} | Effort: ${modelSettings.reasoningEffort} | ctx: ${contextProgress} (cache: ${contextUsage.cacheHitPercent}%)`
    lines.push(truncateToWidth(status, width))
    return lines
  }
}

export { Footer }

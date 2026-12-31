import { truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui'
import chalk from 'chalk'
import type { VantaApplication } from '../../../application'
import { GitBranchWatcher } from './utils'

class Footer implements Component {
  private branchWatcher: GitBranchWatcher

  /** 保存应用能力接口、工作目录和重绘回调。 */
  constructor(
    private application: Pick<VantaApplication, 'getModelSettings' | 'getContextUsage'>,
    private cwd = process.cwd(),
    requestRender: () => void = () => {}
  ) {
    this.branchWatcher = new GitBranchWatcher(cwd, requestRender)
  }

  invalidate(): void {
  }

  dispose(): void {
    this.branchWatcher.dispose()
  }

  render(width: number): string[] {
    const branch = this.branchWatcher.getBranch()
    const path = `${this.cwd}${branch ? `(${branch})` : ''}`
    const { model, reasoningEffort } = this.application.getModelSettings()
    /** 窄终端优先保留右侧模型及 effort，路径仅使用剩余空间。 */
    const modelText = truncateToWidth(`${model} (${reasoningEffort})`, width)
    const pathWidth = Math.max(0, width - visibleWidth(modelText) - 1)
    const pathText = truncateToWidth(path, pathWidth)
    const gap = Math.max(0, width - visibleWidth(pathText) - visibleWidth(modelText))
    const firstLine = chalk.gray(`${pathText}${' '.repeat(gap)}${modelText}`)
    const { percent, cacheHitPercent } = this.application.getContextUsage()
    const displayPercent = Number.isFinite(percent) ? Math.max(0, Math.round(percent)) : 0
    const displayCacheHit = Number.isFinite(cacheHitPercent) ? Math.max(0, Math.round(cacheHitPercent)) : 0
    /** 缓存百分比代表最近一次请求的命中率，而非缓存容量。 */
    const usage = `ctx: ${displayPercent}%  cache hit: ${displayCacheHit}%`
    return [firstLine, chalk.gray(truncateToWidth(usage, width))]
  }
}

export { Footer }

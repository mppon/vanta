import { truncateToWidth, visibleWidth, type Component } from '@earendil-works/pi-tui'
import chalk from 'chalk'
import type { VantaApplication } from '../../../../packages/application'
import type { PermissionMode } from '../../../../packages/permission'
import { GitBranchWatcher } from './utils'

class Footer implements Component {
  private branchWatcher: GitBranchWatcher

  /** 保存应用能力接口、工作目录和重绘回调。 */
  constructor(
    private application: Pick<VantaApplication, 'getModelSettings' | 'getContextUsage' | 'getPermissionMode'>,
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

  /** 渲染路径、模型、权限模式和上下文使用情况。 */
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
    const permissionMode = this.application.getPermissionMode()
    const modeText = `Permissions: ${permissionMode === 'full' ? 'Full' : 'Workspace'}`
    const compactUsage = `ctx ${displayPercent}%  cache ${displayCacheHit}%`
    return [firstLine, this.renderStatusLine(width, permissionMode, modeText, usage, compactUsage)]
  }

  /** 将上下文使用情况放在左侧、权限模式放在右侧，并在窄终端下逐级压缩。 */
  private renderStatusLine(
    width: number,
    mode: PermissionMode,
    modeText: string,
    usage: string,
    compactUsage: string
  ): string {
    const colorMode = (text: string): string => mode === 'full' ? chalk.yellow(text) : chalk.gray(text)
    const colorUsage = (text: string): string => chalk.gray(text)
    const fullGap = width - visibleWidth(usage) - visibleWidth(modeText)
    if (fullGap >= 2) {
      return `${colorUsage(usage)}${' '.repeat(fullGap)}${colorMode(modeText)}`
    }
    const compactGap = width - visibleWidth(compactUsage) - visibleWidth(modeText)
    if (compactGap >= 1) {
      return `${colorUsage(compactUsage)}${' '.repeat(compactGap)}${colorMode(modeText)}`
    }
    return colorMode(truncateToWidth(modeText, width))
  }
}

export { Footer }

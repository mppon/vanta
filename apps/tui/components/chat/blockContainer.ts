import { Container } from '@earendil-works/pi-tui'

/** 聊天块之间的统一垂直间距行数。 */
const BLOCK_GAP = 1

/** 按统一间距纵向拼接聊天子块，避免各块自行叠加上下 padding。 */
class BlockContainer extends Container {
  /** 渲染非空子块，并在相邻块之间插入固定行数的空行。 */
  public render(width: number): string[] {
    const lines: string[] = []
    const blank = ' '.repeat(Math.max(0, width))
    for (const child of this.children) {
      const childLines = child.render(width)
      if (childLines.length === 0) continue
      if (lines.length > 0) {
        for (let index = 0; index < BLOCK_GAP; index++) lines.push(blank)
      }
      lines.push(...childLines)
    }
    return lines
  }
}

export {
  BlockContainer
}

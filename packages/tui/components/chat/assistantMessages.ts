import { Container } from "@earendil-works/pi-tui";
import { TextBlock } from './textBlock'
import { ThinkingBlock } from './thinkingBlock'
import type { ThinkingVisibility } from './thinkingVisibility'

type AssistantContentType = 'text' | 'thinking'
type AssistantBlock = TextBlock | ThinkingBlock

class AssistantMessages extends Container {
  private blocks = new Map<string | number, AssistantBlock>()
  private readonly visibility: ThinkingVisibility

  constructor(visibility: ThinkingVisibility) {
    super()
    this.visibility = visibility
  }

  /** 把已显示的思考块对齐到共享的展开状态，新建块直接读取同一份状态。 */
  public syncThinkingVisibility(): void {
    for (const block of this.blocks.values()) {
      if (block instanceof ThinkingBlock) {
        block.setExpanded(this.visibility.expanded)
      }
    }
  }

  public updateMessage(text: string, type: AssistantContentType, blockId: string | number): void {
    if (!text) return

    const block = this.blocks.get(blockId)
    if (block) {
      block.setContent(text)
      return
    }

    const newBlock = type === 'thinking'
      ? new ThinkingBlock(text, this.visibility.expanded)
      : new TextBlock(text)
    this.blocks.set(blockId, newBlock)
    this.addChild(newBlock)
  }
}

export {
  AssistantMessages,
  type AssistantContentType
}

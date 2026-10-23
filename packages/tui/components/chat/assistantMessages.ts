import { Container } from "@earendil-works/pi-tui";
import { TextBlock } from './textBlock'
import { ThinkingBlock } from './thinkingBlock'

type AssistantContentType = 'text' | 'thinking'
type AssistantBlock = TextBlock | ThinkingBlock

class AssistantMessages extends Container {
  private blocks = new Map<string | number, AssistantBlock>()
  private thinkingExpanded: boolean

  constructor(thinkingExpanded = false) {
    super()
    this.thinkingExpanded = thinkingExpanded
  }

  public setThinkingExpanded(expanded: boolean): void {
    if (this.thinkingExpanded === expanded) return
    this.thinkingExpanded = expanded
    for (const block of this.blocks.values()) {
      if (block instanceof ThinkingBlock) {
        block.setExpanded(expanded)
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
      ? new ThinkingBlock(text, this.thinkingExpanded)
      : new TextBlock(text)
    this.blocks.set(blockId, newBlock)
    this.addChild(newBlock)
  }
}

export {
  AssistantMessages
}

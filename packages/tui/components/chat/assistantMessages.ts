import { BlockContainer } from './blockContainer'
import { TextBlock } from './textBlock'
import { ThinkingBlock } from './thinkingBlock'
import type { ThinkingVisibility } from './thinkingVisibility'
import { ToolBlock } from './toolBlock'
import type { ToolVisibility } from './toolVisibility'

type AssistantContentType = 'text' | 'thinking'
type AssistantBlock = TextBlock | ThinkingBlock

class AssistantMessages extends BlockContainer {
  /** 流式文本/思考块以模型返回的 blockId 为键，工具块另存一份，避免两种键空间互相污染。 */
  private blocks = new Map<string | number, AssistantBlock>()
  private toolBlocks = new Map<string, ToolBlock>()
  private readonly thinkingVisibility: ThinkingVisibility
  private readonly toolVisibility: ToolVisibility

  constructor(thinkingVisibility: ThinkingVisibility, toolVisibility: ToolVisibility) {
    super()
    this.thinkingVisibility = thinkingVisibility
    this.toolVisibility = toolVisibility
  }

  /** 把已显示的思考块对齐到共享的展开状态，新建块直接读取同一份状态。 */
  public syncThinkingVisibility(): void {
    for (const block of this.blocks.values()) {
      if (block instanceof ThinkingBlock) {
        block.setExpanded(this.thinkingVisibility.expanded)
      }
    }
  }

  /** 把已显示的工具块对齐到共享的展开状态。 */
  public syncToolVisibility(): void {
    for (const block of this.toolBlocks.values()) {
      block.setExpanded(this.toolVisibility.expanded)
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
      ? new ThinkingBlock(text, this.thinkingVisibility.expanded)
      : new TextBlock(text)
    this.blocks.set(blockId, newBlock)
    this.addChild(newBlock)
  }

  public addToolCall(id: string, name: string, args: unknown): void {
    if (this.toolBlocks.has(id)) return

    const block = new ToolBlock(name, args, this.toolVisibility.expanded)
    this.toolBlocks.set(id, block)
    this.addChild(block)
  }
}

export {
  AssistantMessages,
  type AssistantContentType
}

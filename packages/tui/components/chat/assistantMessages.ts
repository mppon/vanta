import { Box, Container, Markdown } from "@earendil-works/pi-tui";
import chalk from "chalk";
import { getMarkdownTheme } from "../theme";
type AssistantContentType =
  | 'text'
  | 'thinking'

interface AssistantContentBlock {
  id: string | number
  type: AssistantContentType
  content: string
  box: Box
  markdown: Markdown
}

class AssistantMessages extends Container {
  private blocks: AssistantContentBlock[] = []
  public updateMessage(text: string, type: AssistantContentType, blockId: string | number) {
    if (!text) {
      return
    }

    const block = this.blocks.find(item => item?.id === blockId)
    if (block) {
      block.content = text
      block.markdown.setText(block.content)
      return
    }

    const newBlock = this.createBlock(text, type, blockId)
    this.blocks.push(newBlock)
    this.addChild(newBlock.box)
  }

  private createBlock(content: string, type: AssistantContentType, blockId: string | number) {
    const markdown =
      new Markdown(
        content,
        0,
        0,
        getMarkdownTheme(),
        type === 'thinking'
          ? {
            color: chalk.gray,
            italic: true
          }
          : undefined
      )

    const box = new Box(1, 1, text => text)
    box.addChild(markdown)

    return {
      id: blockId,
      type,
      content,
      markdown,
      box
    }
  }
}

export {
  AssistantMessages
}

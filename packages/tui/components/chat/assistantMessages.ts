import { Box, Container, Markdown } from "@earendil-works/pi-tui";
import chalk from "chalk";
import { getMarkdownTheme } from "../theme";
type AssistantContentType =
  | 'text'
  | 'thinking'

interface AssistantContentBlock {
  type: AssistantContentType
  content: string
  box: Box
  markdown: Markdown
}

class AssistantMessages extends Container {
  private blocks: AssistantContentBlock[] = []
  public updateMessage(text: string, type: AssistantContentType = 'text') {
    if (!text) {
      return
    }

    const latest = this.blocks.at(-1)
    if (latest && latest.type === type) {
      latest.content += text
      latest.markdown.setText(latest.content)
      return
    }

    const block = this.createBlock(text, type)
    this.blocks.push(block)
    this.addChild(block.box)
  }

  private createBlock(content: string, type: AssistantContentType) {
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

    const box = new Box(0.5, 0.5, text => text)
    box.addChild(markdown)

    return {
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
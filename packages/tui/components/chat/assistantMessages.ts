import { Box, Container, Markdown } from "@earendil-works/pi-tui";
import chalk from "chalk";
import { getMarkdownTheme } from "../theme";

type AssistantContentType = 'text' | 'thinking'

interface AssistantContentBlock {
  type: AssistantContentType
  content: string
  markdown: Markdown
}

class AssistantMessages extends Container {
  private blocks: AssistantContentBlock[]

  constructor() {
    super()
    this.blocks = []
  }

  /** 合并连续的同类型流片段，并仅更新对应的持久化 Markdown 组件。 */
  public updateMessage(text: string, type: AssistantContentType = 'text') {
    if (text.length === 0) return

    const latestBlock = this.blocks.at(-1)
    if (latestBlock?.type === type) {
      latestBlock.content += text
      latestBlock.markdown.setText(latestBlock.content)
    } else {
      this.blocks.push(this.createBlock(text, type))
    }
  }

  /** 为一种 assistant 内容创建独立且可持续更新的 Box 与 Markdown 组件。 */
  private createBlock(content: string, type: AssistantContentType): AssistantContentBlock {
    const thinkingStyle = type === 'thinking'
      ? { color: (text: string) => chalk.gray(text), italic: true }
      : undefined
    const markdown = new Markdown(
      content,
      0,
      0,
      getMarkdownTheme(),
      thinkingStyle
    )
    const box = new Box(0.5, 0.5, text => text)
    box.addChild(markdown)
    this.addChild(box)
    return { type, content, markdown }
  }
}

export {
  AssistantMessages
}

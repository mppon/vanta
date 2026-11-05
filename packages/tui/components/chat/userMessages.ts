import { Box, Container, Markdown } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "../theme";
import chalk from "chalk";
import { parseSkillInvocation } from '../../../skill/invocation'

class UserMessages extends Container {
  constructor(content: string) {
    super()
    const invocation = parseSkillInvocation(content)
    const display = invocation
      ? `/skill:${invocation.name}${invocation.task ? ` ${invocation.task}` : ''}`
      : content
    const markdown = new Markdown(
      `❯ ${display}`,
      0,
      0,
      getMarkdownTheme()
    )
    const box = new Box(
      1, 1, (text) => chalk.bgGray(text)
    )
    box.addChild(markdown)
    this.addChild(box)
  }

}

export {
  UserMessages
}
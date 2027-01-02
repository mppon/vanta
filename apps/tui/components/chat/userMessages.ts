import { Box, Container, Markdown } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "../shared/theme";
import chalk from "chalk";
import { formatSkillInvocation } from '../../../../packages/application'

class UserMessages extends Container {
  /** 渲染用户消息，skill 调用按简洁命令形式展示。 */
  constructor(content: string) {
    super()
    const display = formatSkillInvocation(content)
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
import { Box, Container, Markdown } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "../theme";
import chalk from "chalk";
class UserMessages extends Container {
  private text: string
  constructor(text: string) {
    super()
    this.text = text
    const markdown = new Markdown(
      `❯ ${this.text}`,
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
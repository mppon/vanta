import { type MarkdownTheme, type SelectListTheme } from "@earendil-works/pi-tui";
import chalk from "chalk";

const markdownTheme: MarkdownTheme = {
  heading: (text: string) => chalk.cyan(text),
  link: (text: string) => chalk.cyan(text),
  linkUrl: (text: string) => chalk.gray(text),
  code: (text: string) => chalk.yellow(text),
  codeBlock: (text: string) => chalk.cyan(text),
  codeBlockBorder: (text: string) => chalk.dim(text),
  quote: (text: string) => chalk.gray(text),
  quoteBorder: (text: string) => chalk.cyan(text),
  hr: (text: string) => chalk.gray(text),
  listBullet: (text: string) => chalk.cyan(text),
  bold: (text: string) => chalk.bold(text),
  italic: (text: string) => chalk.italic(text),
  underline: (text: string) => chalk.underline(text),
  strikethrough: (text: string) => chalk.dim(chalk.strikethrough(text)),
  codeBlockIndent: "  "
};

// 选择器和自动补全列表共用的高亮配色，选中行统一用青色。
const selectListTheme: SelectListTheme = {
  selectedPrefix: (text: string) => chalk.cyan(text),
  selectedText: (text: string) => chalk.cyan(text),
  description: (text: string) => chalk.gray(text),
  scrollInfo: (text: string) => chalk.gray(text),
  noMatch: (text: string) => chalk.gray(text)
};

// 复用同一份主题配置，确保不同消息中的 Markdown 展示保持一致。
export function getMarkdownTheme(): MarkdownTheme {
  return markdownTheme;
}

// 复用同一份列表主题，确保选择器与 slash command 菜单的选中行高亮一致。
export function getSelectListTheme(): SelectListTheme {
  return selectListTheme;
}

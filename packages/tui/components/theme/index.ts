import { type MarkdownTheme } from "@earendil-works/pi-tui";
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

// 复用同一份主题配置，确保不同消息中的 Markdown 展示保持一致。
export function getMarkdownTheme(): MarkdownTheme {
  return markdownTheme;
}

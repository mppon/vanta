import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import TurndownService from 'turndown'
import type { HtmlExtractionResult, WebFetchFormat } from '../types'

const BOILERPLATE_SELECTORS = 'script,style,noscript,iframe,svg,canvas,template,nav,header,footer,aside,form,dialog'

interface ArticleExtraction {
  title?: string
  content?: string
  textContent?: string
}

interface FallbackExtraction {
  title?: string
  html: string
  textContent: string
}

/** 规范化页面标题中的空白字符。 */
function normalizeTitle(value: string | null | undefined): string | undefined {
  const normalized = value?.replace(/\s+/g, ' ').trim()
  return normalized || undefined
}

/** 创建带 base URL 的 DOM 文档，便于解析相对链接。 */
function createDocument(html: string, baseUrl: string): ReturnType<typeof parseHTML>['document'] {
  const { document } = parseHTML(html)
  const existingBase = document.querySelector('base[href]')
  if (!existingBase) {
    const base = document.createElement('base')
    base.setAttribute('href', baseUrl)
    const head = document.querySelector('head')
    if (head) head.appendChild(base)
    else document.documentElement?.appendChild(base)
  }
  return document
}

/** 从 DOM 中移除脚本、导航、页眉页脚等非正文元素。 */
function removeBoilerplate(document: ReturnType<typeof parseHTML>['document']): void {
  const elements = document.querySelectorAll(BOILERPLATE_SELECTORS)
  for (let index = 0; index < elements.length; index += 1) {
    elements[index]?.remove()
  }
}

/** 使用 Readability 提取文章标题、正文 HTML 和纯文本。 */
function extractArticle(html: string, baseUrl: string): ArticleExtraction | null {
  const document = createDocument(html, baseUrl)
  removeBoilerplate(document)
  const documentTitle = normalizeTitle(document.querySelector('title')?.textContent)
  try {
    const article = new Readability(document, { charThreshold: 100 }).parse()
    if (!article) return null
    return {
      title: normalizeTitle(article.title) ?? documentTitle,
      content: typeof article.content === 'string' ? article.content : undefined,
      textContent: typeof article.textContent === 'string' ? article.textContent : undefined
    }
  } catch {
    return null
  }
}

/** 在 Readability 失败时从清理后的 body 中提取回退内容。 */
function extractFallback(html: string, baseUrl: string): FallbackExtraction {
  const document = createDocument(html, baseUrl)
  const title = normalizeTitle(document.querySelector('title')?.textContent)
  removeBoilerplate(document)

  const body = document.body
  const root = document.documentElement
  return {
    title,
    html: body?.innerHTML ?? root?.innerHTML ?? html,
    textContent: body?.textContent ?? root?.textContent ?? ''
  }
}

/** 创建适合网页内容转换的 Turndown 服务。 */
function createTurndownService(): TurndownService {
  const service = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    fence: '```',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined'
  })
  service.remove(['script', 'style', 'noscript', 'iframe', 'svg', 'canvas', 'template'])
  return service
}

/** 规范化 Markdown 内容的换行和首尾空白。 */
function normalizeMarkdown(content: string): string {
  return content
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

/** 规范化纯文本内容的换行、行尾空白和多余空行。 */
function normalizePlainText(content: string): string {
  return content
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 从 HTML 中提取标题和 Markdown 或纯文本正文。 */
export function extractHtml(
  html: string,
  baseUrl: string,
  format: WebFetchFormat
): HtmlExtractionResult {
  const article = extractArticle(html, baseUrl)
  const fallback = article ? undefined : extractFallback(html, baseUrl)
  const title = article?.title ?? fallback?.title

  if (format === 'text') {
    const text = normalizePlainText(article?.textContent ?? fallback?.textContent ?? '')
    if (!text) throw new Error('No readable text content found in HTML.')
    return { title, content: text }
  }

  const htmlContent = article?.content || fallback?.html || ''
  if (!htmlContent.trim()) throw new Error('No readable content found in HTML.')

  const turndown = createTurndownService()
  const markdown = normalizeMarkdown(turndown.turndown(htmlContent))
  if (!markdown) {
    const text = normalizePlainText(article?.textContent ?? fallback?.textContent ?? '')
    if (!text) throw new Error('No readable content found in HTML.')
    return { title, content: text }
  }
  return { title, content: markdown }
}

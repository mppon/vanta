export type WebFetchFormat = 'markdown' | 'text'

export interface WebFetchInput {
  url: string
  format?: WebFetchFormat
  maxChars?: number
}

export interface HtmlExtractionResult {
  title?: string
  content: string
}

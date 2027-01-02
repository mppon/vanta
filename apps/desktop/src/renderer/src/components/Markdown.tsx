import { memo } from 'react'
import ReactMarkdown, { type Components, type Options } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import { cn } from '@/lib/utils'

type PluginList = NonNullable<Options['rehypePlugins']>

const remarkPlugins: PluginList = [remarkGfm]
// 只对带语言标注的代码块高亮，避免 highlight.js 对每个代码块做语言探测。
const rehypePlugins: PluginList = [[rehypeHighlight, { ignoreMissing: true }]]

const components: Components = {
  /** 拦截链接点击，交给主进程用系统浏览器打开。 */
  a: ({ href, children, ...props }) => (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        event.preventDefault()
        if (href) void window.vanta.openExternal(href)
      }}
    >
      {children}
    </a>
  )
}

interface MarkdownProps {
  content: string
  className?: string
}

/** 渲染助手文本内容，支持 GFM 表格、任务列表和代码高亮。 */
export const Markdown = memo(function Markdown({ content, className }: MarkdownProps) {
  return (
    <div className={cn('prose dark:prose-invert max-w-none markdown-body', className)}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
})

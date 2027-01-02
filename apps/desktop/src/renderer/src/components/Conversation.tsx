import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  ArrowDown,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Loader2,
  Wrench,
  X
} from 'lucide-react'
import type { AssistantBlock, ConversationItem } from '@/lib/state'
import { cn } from '@/lib/utils'
import { Markdown } from './Markdown'
import { Button } from './ui/button'

interface ConversationProps {
  items: readonly ConversationItem[]
  running: boolean
  statusLine: string | null
  /** 会话历史版本号，切换会话时递增，用于重置渲染窗口。 */
  historyVersion: number
}

/** 把工具参数整理成一行摘要，供折叠态展示。 */
function summarizeArgs(args: unknown): string {
  if (args === undefined || args === null) return ''
  if (typeof args === 'string') return args.length > 120 ? `${args.slice(0, 117)}...` : args
  try {
    const text = JSON.stringify(args)
    if (!text) return ''
    return text.length > 120 ? `${text.slice(0, 117)}...` : text
  } catch {
    return String(args)
  }
}

/** 以缩进 JSON 或原始字符串展示工具参数。 */
function formatArgs(args: unknown): string {
  if (args === undefined || args === null) return ''
  if (typeof args === 'string') return args
  try {
    return JSON.stringify(args, null, 2) ?? String(args)
  } catch {
    return String(args)
  }
}

/** 展示单个工具调用的折叠块，带成功或失败状态标记。 */
const ToolBlock = memo(function ToolBlock({ block }: { block: Extract<AssistantBlock, { type: 'tool' }> }) {
  const [expanded, setExpanded] = useState(false)
  const summary = summarizeArgs(block.args)
  const icon = block.status === 'done'
    ? <Check className="h-3.5 w-3.5 text-success" />
    : block.status === 'error'
      ? <X className="h-3.5 w-3.5 text-danger" />
      : <Loader2 className="h-3.5 w-3.5 animate-spin text-muted" />

  return (
    <div className="rounded-lg border border-border/70 bg-panel/60">
      <button
        type="button"
        onClick={() => setExpanded(value => !value)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs"
      >
        {expanded ? <ChevronDown className="h-3.5 w-3.5 text-muted" /> : <ChevronRight className="h-3.5 w-3.5 text-muted" />}
        <Wrench className="h-3.5 w-3.5 text-muted" />
        <span className="font-medium text-foreground">{block.name}</span>
        {!expanded && summary && (
          <span className="ml-2 flex-1 truncate font-mono text-[11px] text-muted">{summary}</span>
        )}
        {expanded && <span className="flex-1" />}
        {icon}
      </button>
      {expanded && (
        <pre className="max-h-72 overflow-auto border-t border-border/70 px-3 py-2 font-mono text-[11px] leading-relaxed text-muted">
          {formatArgs(block.args) || '(no arguments)'}
        </pre>
      )}
    </div>
  )
})

/** 展示思考内容，默认折叠，点击标题展开或收起。 */
const ThinkingBlock = memo(function ThinkingBlock({ block }: { block: Extract<AssistantBlock, { type: 'thinking' }> }) {
  const [expanded, setExpanded] = useState(false)
  const firstLine = block.text.trim().split('\n')[0] ?? ''

  return (
    <div className="rounded-lg border border-border/50 bg-panel/40">
      <button
        type="button"
        onClick={() => setExpanded(value => !value)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-muted"
      >
        {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        <Brain className="h-3.5 w-3.5" />
        <span className="font-medium">Thinking</span>
        {!expanded && firstLine && (
          <span className="ml-1 flex-1 truncate text-[11px] opacity-70">{firstLine}</span>
        )}
      </button>
      {expanded && (
        <div className="whitespace-pre-wrap border-t border-border/50 px-3 py-2 text-xs leading-relaxed text-muted">
          {block.text}
        </div>
      )}
    </div>
  )
})

/** 渲染一条助手消息内的全部文本、思考与工具块。 */
const AssistantGroup = memo(function AssistantGroup({ item }: { item: Extract<ConversationItem, { kind: 'assistant' }> }) {
  return (
    <div className="space-y-2">
      {item.blocks.map((block, index) => {
        if (block.type === 'text') {
          return <Markdown key={`${block.blockKey}-${index}`} content={block.text} />
        }
        if (block.type === 'thinking') {
          return <ThinkingBlock key={`${block.blockKey}-${index}`} block={block} />
        }
        return <ToolBlock key={`${block.id}-${index}`} block={block} />
      })}
    </div>
  )
})

/** 每次向上展开更早消息时追加的条目数。 */
const PAGE_SIZE = 60

/** 渲染单条对话条目，供窗口化的消息体复用。 */
function renderItem(item: ConversationItem) {
  if (item.kind === 'user') {
    // 图片标记只服务于模型上下文，界面上由缩略图代替它。
    const text = item.content.replace(/\[Image #\d+\]/g, '').trim()
    return (
      <div key={item.id} className="flex flex-col items-end gap-2">
        {item.images && item.images.length > 0 && (
          <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
            {item.images.map((image, index) => (
              <img
                key={`${item.id}-image-${index}`}
                src={`data:${image.mimeType};base64,${image.data}`}
                alt={`Attachment ${index + 1}`}
                className="max-h-48 max-w-[260px] rounded-xl border border-border object-contain"
              />
            ))}
          </div>
        )}
        {text && (
          <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-elevated px-4 py-2.5 text-[0.8125rem] leading-relaxed text-foreground">
            {text}
          </div>
        )}
      </div>
    )
  }
  if (item.kind === 'assistant') {
    return (
      <div key={item.id} className="flex flex-col gap-2">
        <AssistantGroup item={item} />
      </div>
    )
  }
  if (item.kind === 'compaction') {
    return (
      <div key={item.id} className="flex items-center gap-3 py-1 text-[11px] uppercase tracking-wide text-muted">
        <span className="h-px flex-1 bg-border" />
        Context compacted
        <span className="h-px flex-1 bg-border" />
      </div>
    )
  }
  return (
    <div
      key={item.id}
      className={cn(
        'flex items-start gap-2 rounded-lg border px-3 py-2 text-xs',
        item.level === 'error'
          ? 'border-danger/40 bg-danger/10 text-danger'
          : 'border-border/70 bg-panel/60 text-muted'
      )}
    >
      {item.level === 'error' && <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
      <span className="whitespace-pre-wrap">{item.content}</span>
    </div>
  )
}

interface ConversationBodyProps {
  items: readonly ConversationItem[]
  running: boolean
  statusLine: string | null
  startIndex: number
  onLoadEarlier: () => void
  bottomRef: RefObject<HTMLDivElement | null>
}

/** 对话消息体，只渲染窗口内条目，滚动状态变化不会重新渲染整段历史。 */
const ConversationBody = memo(function ConversationBody({
  items,
  running,
  statusLine,
  startIndex,
  onLoadEarlier,
  bottomRef
}: ConversationBodyProps) {
  return (
    <>
      {items.length === 0 && !running && (
        <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center text-center">
          <p className="text-sm font-medium text-foreground">Start a conversation</p>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">
            Ask Vanta to explore, edit or run something in this workspace.
            Type <span className="font-mono text-foreground">/</span> for commands such as
            {' '}<span className="font-mono text-foreground">/new</span>,
            {' '}<span className="font-mono text-foreground">/resume</span> or
            {' '}<span className="font-mono text-foreground">/compact</span>,
            and paste images directly into the input.
          </p>
        </div>
      )}
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        {startIndex > 0 && (
          <button
            type="button"
            onClick={onLoadEarlier}
            className="mx-auto rounded-full border border-border/70 bg-panel/60 px-3 py-1 text-xs text-muted transition-colors hover:border-border hover:text-foreground"
          >
            Load earlier messages ({startIndex})
          </button>
        )}
        {items.slice(startIndex).map(renderItem)}

        {running && statusLine && (
          <div className="flex items-center gap-2 text-xs text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>{statusLine}</span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>
    </>
  )
})

/** 对话流主体，自动跟随到底部并在底部展示运行状态。 */
export function Conversation({ items, running, statusLine, historyVersion }: ConversationProps) {
  const bottomRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const jumping = useRef(false)
  const jumpTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingAnchor = useRef<{ height: number; top: number } | null>(null)
  const [showJumpToBottom, setShowJumpToBottom] = useState(false)
  /** 记录渲染窗口的起始下标，version 不一致时说明会话已切换需要重置。 */
  const [windowState, setWindowState] = useState<{ version: number; start: number | null }>({
    version: historyVersion,
    start: null
  })

  /** 结束平滑回到底部的屏蔽状态，让快捷按钮可以重新出现。 */
  const endJump = () => {
    jumping.current = false
    if (jumpTimer.current) {
      clearTimeout(jumpTimer.current)
      jumpTimer.current = null
    }
  }

  // 切换会话后重置渲染窗口，只显示尾部条目。
  const currentWindow = windowState.version === historyVersion ? windowState : { version: historyVersion, start: null }
  const tailStart = Math.max(0, items.length - PAGE_SIZE)
  const startIndex = currentWindow.start === null ? tailStart : Math.min(currentWindow.start, tailStart)

  /** 展开更早的一页消息，并记录滚动位置用于保持视图不跳动。 */
  const loadEarlier = useCallback(() => {
    const element = containerRef.current
    if (!element) return
    pendingAnchor.current = { height: element.scrollHeight, top: element.scrollTop }
    setWindowState({ version: historyVersion, start: Math.max(0, startIndex - PAGE_SIZE) })
  }, [historyVersion, startIndex])

  /** 记录用户是否停留在底部附近，避免向上翻阅时被强制滚动。 */
  const handleScroll = () => {
    const element = containerRef.current
    if (!element) return
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    stickToBottom.current = distance < 80
    // 平滑回到底部期间不重新露出按钮，滚到末端后立刻解除标记。
    if (distance < 4) endJump()
    setShowJumpToBottom(distance > 80 && !jumping.current)
  }

  /** 平滑滚回对话末尾，并恢复自动跟随。 */
  const jumpToBottom = () => {
    const element = containerRef.current
    if (!element) return
    jumping.current = true
    stickToBottom.current = true
    setShowJumpToBottom(false)
    if (jumpTimer.current) clearTimeout(jumpTimer.current)
    // 动画被中断或窗口不可见导致不滚动时，兜底恢复按钮。
    jumpTimer.current = setTimeout(endJump, 600)
    element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
  }

  // 切换会话后回到跟随尾部，并收起回到底部按钮。
  useEffect(() => {
    endJump()
    stickToBottom.current = true
    setShowJumpToBottom(false)
  }, [historyVersion])

  useEffect(() => {
    if (!stickToBottom.current) return
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [items, statusLine, startIndex])

  // 展开更早消息后补偿滚动位置，避免正在阅读的内容发生跳动。
  useLayoutEffect(() => {
    const anchor = pendingAnchor.current
    const element = containerRef.current
    if (!anchor || !element) return
    pendingAnchor.current = null
    element.scrollTop = element.scrollHeight - anchor.height + anchor.top
  }, [windowState])

  useEffect(() => () => {
    if (jumpTimer.current) clearTimeout(jumpTimer.current)
  }, [])

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        // 用户主动滚动会打断平滑回到底部，此时允许快捷按钮重新出现。
        onWheel={endJump}
        className="absolute inset-0 overflow-y-auto px-6 py-6"
      >
        <ConversationBody
          items={items}
          running={running}
          statusLine={statusLine}
          startIndex={startIndex}
          onLoadEarlier={loadEarlier}
          bottomRef={bottomRef}
        />
      </div>

      {showJumpToBottom && (
        <Button
          variant="secondary"
          size="icon"
          className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-border"
          title="Scroll to bottom"
          onClick={jumpToBottom}
        >
          <ArrowDown className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  )
}

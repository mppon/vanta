import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction
} from 'react'
import { ArrowUp, ListRestart, Square, X } from 'lucide-react'
import type { ImageContentBlock } from 'vanta'
import type { QueuedSnapshot } from '../../../shared/ipc'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'

export interface CommandSuggestion {
  name: string
  description: string
}

interface ComposerProps {
  text: string
  onTextChange: Dispatch<SetStateAction<string>>
  running: boolean
  queued: QueuedSnapshot
  commands: readonly CommandSuggestion[]
  onSubmit: (text: string, images: ImageContentBlock[], target: 'steer' | 'followUp') => Promise<void>
  onAbort: () => void
  onRestoreQueue: () => void
  onNotice: (level: 'info' | 'error', content: string) => void
}

/** 展示一条排队中的消息，区分 steer 与 follow-up 并保留完整文本提示。 */
function QueuedMessage({ label, content }: { label: 'steer' | 'follow-up'; content: string }) {
  return (
    <li className="flex items-baseline gap-2" title={content}>
      <span className="shrink-0 rounded border border-border/70 px-1 text-[10px] uppercase tracking-wide text-muted">
        {label}
      </span>
      <span className="truncate text-foreground/80">{content}</span>
    </li>
  )
}

interface PendingImage {
  marker: string
  image: ImageContentBlock
}

/** 把剪贴板图片文件读成统一协议需要的 base64 结构。 */
function readFileAsImage(file: File): Promise<ImageContentBlock> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Failed to read pasted image.'))
    reader.onload = () => {
      const result = String(reader.result)
      const data = result.includes(',') ? result.slice(result.indexOf(',') + 1) : result
      resolve({ type: 'image', data, mimeType: file.type || 'image/png' })
    }
    reader.readAsDataURL(file)
  })
}

/** 输入区：多行文本、粘贴图片、slash 命令补全、运行中排队与中断。 */
export function Composer({
  text,
  onTextChange,
  running,
  queued,
  commands,
  onSubmit,
  onAbort,
  onRestoreQueue,
  onNotice
}: ComposerProps) {
  const setText = onTextChange
  const [images, setImages] = useState<PendingImage[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [suggestionIndex, setSuggestionIndex] = useState(0)
  const suggestionListRef = useRef<HTMLDivElement>(null)
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const nextImageNumber = useRef(1)

  const pendingCount = queued.steering.length + queued.followUp.length

  /** 根据当前输入是否为未完成的斜杠命令计算补全候选。 */
  const suggestions = useMemo(() => {
    if (!text.startsWith('/') || /\s/.test(text)) return []
    const query = text.slice(1).toLowerCase()
    return commands.filter(command => command.name.toLowerCase().startsWith(query))
  }, [commands, text])

  useEffect(() => {
    setSuggestionIndex(0)
  }, [suggestions.length])

  /** 让当前高亮的补全项始终滚动到可见范围内。 */
  useEffect(() => {
    const list = suggestionListRef.current
    if (!list) return
    const item = list.children[suggestionIndex] as HTMLElement | undefined
    if (!item) return
    const style = getComputedStyle(list)
    const paddingTop = Number.parseFloat(style.paddingTop) || 0
    const paddingBottom = Number.parseFloat(style.paddingBottom) || 0
    const itemTop = item.offsetTop
    const itemBottom = itemTop + item.offsetHeight
    if (itemTop < list.scrollTop + paddingTop) {
      list.scrollTop = itemTop - paddingTop
    } else if (itemBottom > list.scrollTop + list.clientHeight - paddingBottom) {
      list.scrollTop = itemBottom - list.clientHeight + paddingBottom
    }
  }, [suggestionIndex, suggestions])

  /** 只有指针真实移动时才按悬停切换选中项，忽略滚动触发的假鼠标事件。 */
  const handleSuggestionHover = (event: ReactMouseEvent<HTMLButtonElement>, index: number) => {
    const last = lastPointerRef.current
    if (last && last.x === event.clientX && last.y === event.clientY) return
    lastPointerRef.current = { x: event.clientX, y: event.clientY }
    setSuggestionIndex(index)
  }

  /** 自动调整输入框高度，最高不超过 240px。 */
  const resize = () => {
    const element = textareaRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 240)}px`
  }

  useEffect(resize, [text])

  /** 插入图片标记并登记待发送图片附件。 */
  const appendImage = (image: ImageContentBlock) => {
    const marker = `[Image #${nextImageNumber.current++}]`
    setImages(previous => [...previous, { marker, image }])
    setText(previous => `${previous}${previous && !previous.endsWith(' ') ? ' ' : ''}${marker} `)
  }

  /** 处理粘贴事件，优先把图片作为附件，其余交给浏览器默认行为。 */
  const handlePaste = async (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
    if (files.length === 0) return
    event.preventDefault()
    for (const file of files) {
      try {
        appendImage(await readFileAsImage(file))
      } catch (error) {
        onNotice('error', error instanceof Error ? error.message : String(error))
      }
    }
  }

  /** 只保留文本中仍然出现的图片标记对应的附件。 */
  const takeImages = (input: string): ImageContentBlock[] => {
    const selected = images.filter(item => input.includes(item.marker)).map(item => item.image)
    setImages([])
    return selected
  }

  /** 统一提交入口，处理补全确认、命令、skill 调用和普通消息。 */
  const submit = async (target: 'steer' | 'followUp') => {
    if (submitting) return
    const trimmed = text.trim()
    if (!trimmed) return
    /** 输入已经是完整命令时直接执行，只有仍需补全时才补全到命令行。 */
    const exactMatch = suggestions.some(command => `/${command.name}` === trimmed)
    if (suggestions.length > 0 && !exactMatch) {
      const active = suggestions[suggestionIndex] ?? suggestions[0]
      if (active) {
        setText(`/${active.name} `)
        return
      }
    }
    setSubmitting(true)
    try {
      const attachments = takeImages(trimmed)
      await onSubmit(trimmed, attachments, running ? target : 'steer')
      setText('')
    } catch (error) {
      onNotice('error', error instanceof Error ? error.message : String(error))
    } finally {
      setSubmitting(false)
    }
  }

  /** 处理键盘快捷键：Enter 提交、Shift+Enter 换行、Cmd/Ctrl+Enter 进入 follow-up、Esc 中断。 */
  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setSuggestionIndex(index => (index + delta + suggestions.length) % suggestions.length)
      return
    }
    if (event.key === 'Tab' && suggestions.length > 0) {
      event.preventDefault()
      const active = suggestions[suggestionIndex] ?? suggestions[0]
      if (active) setText(`/${active.name} `)
      return
    }
    if (event.key === 'Escape') {
      if (suggestions.length > 0) {
        event.preventDefault()
        setText('')
      } else if (running) {
        event.preventDefault()
        onAbort()
      }
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit(event.metaKey || event.ctrlKey ? 'followUp' : 'steer')
    }
  }

  return (
    <div className="px-6 py-4">
      <div className="mx-auto w-full max-w-3xl">
        {pendingCount > 0 && (
          <div className="mb-2 rounded-lg border border-border/70 bg-panel px-3 py-2 text-xs text-muted">
            <div className="flex items-center gap-2">
              <span className="font-medium text-foreground">Queued</span>
              <span>{pendingCount}</span>
              <Button variant="ghost" size="sm" className="ml-auto h-6 gap-1 px-2" onClick={onRestoreQueue}>
                <ListRestart className="h-3 w-3" />
                Restore to editor
              </Button>
            </div>
            <ul className="mt-2 flex max-h-28 flex-col gap-1 overflow-y-auto">
              {queued.steering.map((content, index) => (
                <QueuedMessage key={`steer-${index}`} label="steer" content={content} />
              ))}
              {queued.followUp.map((content, index) => (
                <QueuedMessage key={`follow-up-${index}`} label="follow-up" content={content} />
              ))}
            </ul>
          </div>
        )}

        {images.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {images.map(item => (
              <span
                key={item.marker}
                className="group relative overflow-hidden rounded-md border border-border/70 bg-panel"
                title={item.marker}
              >
                <img
                  src={`data:${item.image.mimeType};base64,${item.image.data}`}
                  alt={item.marker}
                  className="h-14 w-14 object-cover"
                />
                <button
                  type="button"
                  className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white transition-colors hover:bg-black/80"
                  title={`Remove ${item.marker}`}
                  onClick={() => {
                    setImages(previous => previous.filter(entry => entry.marker !== item.marker))
                    setText(previous => previous.replace(item.marker, '').replace(/\s+/g, ' ').trimStart())
                  }}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="relative">
          {suggestions.length > 0 && (
            <div
              ref={suggestionListRef}
              className="absolute bottom-full left-0 mb-2 max-h-72 w-full overflow-y-auto rounded-lg border border-border bg-panel p-1"
            >
              {suggestions.map((command, index) => (
                <button
                  key={command.name}
                  type="button"
                  onMouseMove={event => handleSuggestionHover(event, index)}
                  onClick={() => setText(`/${command.name} `)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-md px-2.5 py-1.5 text-left text-xs',
                    index === suggestionIndex ? 'bg-elevated text-foreground' : 'text-muted'
                  )}
                >
                  <span className="font-mono text-foreground">/{command.name}</span>
                  <span className="truncate text-[11px]">{command.description}</span>
                </button>
              ))}
            </div>
          )}

          <div className="rounded-xl border border-border bg-panel focus-within:border-accent/60">
            <textarea
              ref={textareaRef}
              value={text}
              onChange={event => setText(event.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              rows={1}
              placeholder={running ? 'Steer the running task...' : undefined}
              className="max-h-60 w-full resize-none bg-transparent px-4 pt-3 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted"
            />
            <div className="flex items-center gap-2 px-3 pb-2.5 pt-1">
              <span className="text-[11px] text-muted">
                Enter to send · Shift+Enter newline · {running ? '⌘Enter follow-up · Esc stop' : 'paste images to attach'}
              </span>
              <div className="flex-1" />
              {running ? (
                <Button variant="secondary" size="icon" onClick={onAbort} title="Stop">
                  <Square className="h-3.5 w-3.5" />
                </Button>
              ) : (
                <Button
                  size="icon"
                  disabled={!text.trim() || submitting}
                  onClick={() => void submit('steer')}
                  title="Send"
                >
                  <ArrowUp className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

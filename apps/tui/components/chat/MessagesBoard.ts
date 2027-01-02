import type { TUI } from "@earendil-works/pi-tui";
import { UserMessages } from "./userMessages";
import { AssistantMessages, type AssistantContentType } from './assistantMessages'
import { createThinkingVisibility } from './thinkingVisibility'
import { createToolVisibility } from './toolVisibility'
import { ErrorBlock } from './errorBlock'
import { NoticeBlock } from './noticeBlock'
import type { SessionHistoryEntry } from '../../../../packages/application'
import { CompactionBlock } from './compactionBlock'
import { BlockContainer } from './blockContainer'
import type { ToolStatus } from './toolBlock'

type MessagesType =
  | { role: 'user', content: string }
  | { role: 'error', content: string }
  | { role: 'notice', content: string }
  | { role: 'compaction' }
  | {
    role: 'assistant'
    content: string
    contentType: AssistantContentType
    blockId: string | number
    isNewMessage: boolean
  }
  | {
    role: 'tool'
    id: string
    name: string
    arguments: unknown
    isNewMessage: boolean
  }
  | {
    role: 'tool_status'
    id: string
    isError: boolean
  }
class MessagesBoard extends BlockContainer {
  private tui: TUI
  private currentMessage: AssistantMessages
  /** 思考块展开状态的真源；所有消息中的思考块都读取这一份。 */
  private readonly thinkingVisibility = createThinkingVisibility()
  /** 工具块展开状态的真源；所有消息中的工具块都读取这一份。 */
  private readonly toolVisibility = createToolVisibility()
  constructor(tui: TUI) {
    super()
    this.tui = tui
    /** 占位消息保证首条消息到达前也有可更新对象，真正挂载仍由 appendMessages 完成。 */
    this.currentMessage = new AssistantMessages(this.thinkingVisibility, this.toolVisibility)
  }

  /** 切换所有已显示思考块及后续思考块的展开状态。 */
  public toggleThinking(): boolean {
    this.thinkingVisibility.expanded = !this.thinkingVisibility.expanded
    for (const message of this.children) {
      if (message instanceof AssistantMessages) {
        message.syncThinkingVisibility()
      }
    }
    this.tui.requestRender()
    return this.thinkingVisibility.expanded
  }

  /** 切换所有已显示工具块及后续工具块的展开状态。 */
  public toggleTools(): boolean {
    this.toolVisibility.expanded = !this.toolVisibility.expanded
    for (const message of this.children) {
      if (message instanceof AssistantMessages) {
        message.syncToolVisibility()
      }
    }
    this.tui.requestRender()
    return this.toolVisibility.expanded
  }

  public appendMessages(messages: MessagesType) {
    switch (messages.role) {
      case 'user': {
        const msg = new UserMessages(messages.content)
        this.addChild(msg)
        this.tui.requestRender()
        break
      }
      case 'error': {
        this.addChild(new ErrorBlock(messages.content))
        this.tui.requestRender()
        break
      }
      case 'notice': {
        this.addChild(new NoticeBlock(messages.content))
        this.tui.requestRender()
        break
      }
      case 'compaction': {
        this.addChild(new CompactionBlock())
        this.tui.requestRender()
        break
      }
      case 'assistant': {
        this.ensureCurrentMessage(messages.isNewMessage)
        this.currentMessage.updateMessage(messages.content, messages.contentType, messages.blockId)
        this.tui.requestRender()
        break
      }
      case 'tool': {
        this.ensureCurrentMessage(messages.isNewMessage)
        this.currentMessage.addToolCall(messages.id, messages.name, messages.arguments)
        this.tui.requestRender()
        break
      }
      case 'tool_status': {
        this.applyToolStatus(messages.id, { isError: messages.isError })
        this.tui.requestRender()
        break
      }
    }
  }

  /** 用已保存的 transcript 历史重建当前 session 的可见历史。 */
  public loadConversation(entries: readonly SessionHistoryEntry[]): void {
    this.clear()
    this.currentMessage = new AssistantMessages(this.thinkingVisibility, this.toolVisibility)
    let isNewMessage = true
    let blockId = 0

    for (const entry of entries) {
      if (entry.type === 'compaction') {
        this.addChild(new CompactionBlock())
        isNewMessage = true
        continue
      }

      const message = entry.message
      if (message.role === 'user') {
        this.addChild(new UserMessages(message.content))
        isNewMessage = true
        continue
      }
      if (message.role === 'tool') {
        for (const result of message.toolResults) {
          this.applyToolStatus(result.id, { isError: result.isError })
        }
        continue
      }
      if (message.role !== 'assistant') continue

      for (const block of message.content) {
        if (block.type === 'text' || block.type === 'thinking') {
          this.ensureCurrentMessage(isNewMessage)
          this.currentMessage.updateMessage(
            block.text,
            block.type,
            `history:${blockId++}`
          )
          isNewMessage = false
        } else if (block.type === 'tool_call') {
          this.ensureCurrentMessage(isNewMessage)
          this.currentMessage.addToolCall(block.id, block.name, block.arguments)
          isNewMessage = false
        }
      }
    }
    this.tui.requestRender()
  }

  /** 从最新的消息组向前查找持有该工具调用的块并写入终态，找不到时忽略。 */
  private applyToolStatus(id: string, status: ToolStatus): void {
    for (let index = this.children.length - 1; index >= 0; index--) {
      const message = this.children[index]
      if (message instanceof AssistantMessages && message.setToolResult(id, status)) return
    }
  }

  private ensureCurrentMessage(isNewMessage: boolean): void {
    if (!isNewMessage) return
    this.currentMessage = new AssistantMessages(this.thinkingVisibility, this.toolVisibility)
    this.addChild(this.currentMessage)
  }
}
export {
  MessagesBoard
}

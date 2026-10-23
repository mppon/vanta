import { Container, type TUI } from "@earendil-works/pi-tui";
import { UserMessages } from "./userMessages";
import { AssistantMessages, type AssistantContentType } from './assistantMessages'
import { createThinkingVisibility } from './thinkingVisibility'

type MessagesType =
  | { role: 'user', content: string }
  | {
    role: 'assistant'
    content: string
    contentType: AssistantContentType
    blockId: string | number
    isNewMessage: boolean
  }
class MessagesBoard extends Container {
  private tui: TUI
  private currentMessage: AssistantMessages
  /** 思考块展开状态的真源；所有消息中的思考块都读取这一份。 */
  private readonly thinkingVisibility = createThinkingVisibility()
  constructor(tui: TUI) {
    super()
    this.tui = tui
    /** 占位消息保证首条消息到达前也有可更新对象，真正挂载仍由 appendMessages 完成。 */
    this.currentMessage = new AssistantMessages(this.thinkingVisibility)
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

  public appendMessages(messages: MessagesType) {
    switch (messages.role) {
      case 'user': {
        const msg = new UserMessages(messages.content)
        this.addChild(msg)
        this.tui.requestRender()
        break
      }
      case 'assistant': {
        if (messages.isNewMessage) {
          this.currentMessage = new AssistantMessages(this.thinkingVisibility)
          this.addChild(this.currentMessage)
        }
        this.currentMessage.updateMessage(messages.content, messages.contentType, messages.blockId)
        this.tui.requestRender()
        break
      }
    }
  }
}
export {
  MessagesBoard
}

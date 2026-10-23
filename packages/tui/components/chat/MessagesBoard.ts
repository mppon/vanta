import { Container, type TUI } from "@earendil-works/pi-tui";
import { UserMessages } from "./userMessages";
import { AssistantMessages } from './assistantMessages'
type MessagesType =
  | { role: 'user', content: string }
  | {
    role: 'assistant'
    content: string
    contentType: 'text' | 'thinking'
    blockId: string | number
    isNewMessage: boolean
  }
class MessagesBoard extends Container {
  private tui: TUI
  private currentMessage: AssistantMessages
  private thinkingExpanded = false
  constructor(tui: TUI) {
    super()
    this.tui = tui
    this.currentMessage = new AssistantMessages()
  }

  /** 切换所有已显示思考块及后续思考块的展开状态。 */
  public toggleThinking(): boolean {
    this.thinkingExpanded = !this.thinkingExpanded
    for (const message of this.children) {
      if (message instanceof AssistantMessages) {
        message.setThinkingExpanded(this.thinkingExpanded)
      }
    }
    this.tui.requestRender()
    return this.thinkingExpanded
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
          this.currentMessage = new AssistantMessages(this.thinkingExpanded)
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

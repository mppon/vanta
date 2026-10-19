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
  constructor(tui: TUI) {
    super()
    this.tui = tui
    this.currentMessage = new AssistantMessages()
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
          this.currentMessage = new AssistantMessages()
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

import { Container, TuiMainScreen } from "@earendil-works/pi-tui";
import { UserMessages } from "./userMessages";
import { AssistantMessages } from './assistantMessages'
interface MessagesType {
  role: 'assistant' | 'user',
  content: string
  contentType?: 'text' | 'thinking'
  isNewMessage?: boolean
}
class MessagesBoard extends Container {
  private tui: TuiMainScreen
  private currentMessage: AssistantMessages
  constructor(tui: TuiMainScreen) {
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
        this.currentMessage.updateMessage(messages.content, messages.contentType ?? 'text')
        this.tui.requestRender()
        break
      }
    }
  }
}
export {
  MessagesBoard
}

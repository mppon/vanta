import {
  Container,
  matchesKey,
  ProcessTerminal,
  TuiMainScreen,
} from "@earendil-works/pi-tui";
import type { VantaAgent } from "../agent";
import { MessagesBoard } from './components/chat/MessagesBoard'
import { EditorComponent } from './components/chat/editorComponent'

class VantaUI {
  private tui: TuiMainScreen
  private agent: VantaAgent
  private msgboard: MessagesBoard
  private editor: EditorComponent

  constructor(agent: VantaAgent) {
    this.agent = agent
    const terminal = new ProcessTerminal();
    this.tui = new TuiMainScreen(terminal);
    const container = new Container();
    this.msgboard = new MessagesBoard(this.tui)
    this.editor = new EditorComponent(this.tui, (text) => this.onSumit(text))
    container.addChild(this.msgboard)
    container.addChild(this.editor)
    this.tui.addChild(container)
    this.tui.addInputListener((data) => {
      if (matchesKey(data, 'ctrl+c')) {
        this.tui.stop();
      }
    });
  }

  private async onSumit(text: string) {
    if (!text.trim()) return
    const user_msg = this.agent.createUserMessages(text)
    this.msgboard.appendMessages(user_msg)
    let isNewMessage = true
    for await (const msg of this.agent.run(user_msg)) {
      if (msg.type === 'message_start') {
        isNewMessage = true
      }
      if (msg.type === 'text' || msg.type === 'thinking') {
        this.msgboard.appendMessages({
          role: 'assistant',
          content: msg.partial,
          contentType: msg.type,
          isNewMessage
        })
        isNewMessage = false
      }
    }
  }


  public run() {
    console.clear()
    this.tui.setFocus(this.editor);
    this.tui.start();
  }
}

export {
  VantaUI
}

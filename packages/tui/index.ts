import {
  Container,
  matchesKey,
  ProcessTerminal,
  TuiMainScreen,
  CancellableLoader
} from "@earendil-works/pi-tui";
import type { VantaAgent } from "../agent";
import { MessagesBoard } from './components/chat/MessagesBoard'
import { EditorComponent } from './components/chat/editorComponent'
import chalk from "chalk";

class VantaUI {
  private tui: TuiMainScreen
  private container: Container
  private loaderContainer: Container
  private agent: VantaAgent
  private msgboard: MessagesBoard
  private editor: EditorComponent
  private loader?: CancellableLoader

  constructor(agent: VantaAgent) {
    this.agent = agent
    const terminal = new ProcessTerminal();
    this.tui = new TuiMainScreen(terminal);
    this.container = new Container();
    this.loaderContainer = new Container();
    this.msgboard = new MessagesBoard(this.tui)
    this.editor = new EditorComponent(this.tui, (text) => this.onSumit(text))
    this.container.addChild(this.msgboard)
    this.container.addChild(this.loaderContainer)
    this.container.addChild(this.editor)
    this.tui.addChild(this.container)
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
    this.editor.setDisabled(true)
    let isNewMessage = true
    try {
      for await (const msg of this.agent.run(user_msg)) {
        if (msg.type === 'message_start') {
          isNewMessage = true
          this.showLoader('Running...')
        }
        if (msg.type === 'text' || msg.type === 'thinking') {
          this.msgboard.appendMessages({
            role: 'assistant',
            content: msg.partial,
            contentType: msg.type,
            isNewMessage
          })
          isNewMessage = false
          const message = msg.type === 'text' ? 'Responding...' : 'Thinking...'
          this.loader?.setMessage(message)
        }
      }
    } catch (error) {
      this.msgboard.appendMessages({
        role: 'assistant',
        content: `Error: ${error instanceof Error ? error.message : String(error)}`,
        contentType: 'text',
        isNewMessage: true
      })
    } finally {
      this.hideLoader()
      this.editor.setDisabled(false)
      this.tui.requestRender()
    }
  }

  // 仅在模型消息开始后创建并挂载 Loader，避免空闲时占用界面布局。
  private showLoader(message: string) {
    if (!this.loader) {
      this.loader = new CancellableLoader(
        this.tui,
        (s) => chalk.cyan(s),
        (s) => chalk.gray(s),
        message
      )
      this.loaderContainer.addChild(this.loader)
    } else {
      this.loader.setMessage(message)
      this.loader.start()
    }
    this.tui.requestRender()
  }

  // 请求结束后销毁并移除 Loader，确保动画和占用的布局同时消失。
  private hideLoader() {
    if (!this.loader) return
    this.loader.dispose()
    this.loaderContainer.removeChild(this.loader)
    this.loader = undefined
    this.tui.requestRender()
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

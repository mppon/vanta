import {
  Container,
  matchesKey,
  ProcessTerminal,
  TuiMainScreen,
  CancellableLoader,
  Text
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
  private isNewMessage: boolean
  private stopText: Text

  constructor(agent: VantaAgent) {
    this.agent = agent
    const terminal = new ProcessTerminal();
    this.tui = new TuiMainScreen(terminal);
    this.container = new Container();
    this.loaderContainer = new Container();
    this.msgboard = new MessagesBoard(this.tui)
    this.editor = new EditorComponent(this.tui, (text) => this.onSubmit(text))
    this.stopText = new Text("", 1, 1, (text) => chalk.bgGray(text));
    this.container.addChild(this.msgboard)
    this.container.addChild(this.loaderContainer)
    this.container.addChild(this.editor)
    this.container.addChild(this.stopText)
    this.tui.addChild(this.container)
    this.tui.addInputListener((data) => {
      if (matchesKey(data, 'ctrl+c')) {
        this.tui.stop();
      }
    });
    this.isNewMessage = true
    this.agent.subscribe({
      onStart: this.onStart.bind(this),
      onTexting: this.onTexting.bind(this),
      onThinking: this.onThinking.bind(this),
      onStop: this.onStop.bind(this)
    })
  }

  private onTexting(content: string) {
    this.msgboard.appendMessages({
      role: 'assistant',
      content: content,
      contentType: 'text',
      isNewMessage: this.isNewMessage
    })
    this.isNewMessage = false
    const message = 'Responding...'
    this.loader?.setMessage(message)
  }

  private onThinking(content: string) {
    this.msgboard.appendMessages({
      role: 'assistant',
      content: content,
      contentType: 'thinking',
      isNewMessage: this.isNewMessage
    })
    this.isNewMessage = false
    const message = 'Thinking...'
    this.loader?.setMessage(message)
  }
  private onStart() {
    this.stopText.setText(``)
    this.isNewMessage = true
    this.showLoader('Running...')
  }

  private onStop(stopReason: string) {
    this.stopText.setText(`Stop Reason: ${stopReason}`)
    this.tui.requestRender()
  }


  private async onSubmit(text: string) {
    if (!text.trim()) return
    const user_msg = this.agent.createUserMessages(text)
    this.msgboard.appendMessages(user_msg)
    this.editor.setDisabled(true)
    await this.agent.run(user_msg)
    this.hideLoader()
    this.editor.setDisabled(false)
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

import {
  Container,
  matchesKey,
  ProcessTerminal,
  ScrollView,
  TuiAltScreen,
  VStack,
  CancellableLoader,
  Text
} from "@earendil-works/pi-tui";
import type { VantaAgent } from "../agent";
import { MessagesBoard } from './components/chat/MessagesBoard'
import { EditorComponent } from './components/chat/editorComponent'
import { Footer } from './components/footer'
import chalk from "chalk";

class VantaUI {
  private tui: TuiAltScreen
  private loaderContainer: Container
  private agent: VantaAgent
  private msgboard: MessagesBoard
  private editor: EditorComponent
  private loader?: CancellableLoader
  private loaderMessage?: string
  private isNewMessage: boolean
  private stopText: Text
  private footer: Footer

  constructor(agent: VantaAgent) {
    this.agent = agent
    const terminal = new ProcessTerminal();
    this.tui = new TuiAltScreen(terminal);
    this.loaderContainer = new Container();
    this.msgboard = new MessagesBoard(this.tui)
    this.editor = new EditorComponent(this.tui, (text) => this.onSubmit(text))
    this.stopText = new Text("", 1, 1, (text) => chalk.bgGray(text));
    this.footer = new Footer(agent)
    const controls = new Container()
    controls.addChild(this.loaderContainer)
    controls.addChild(this.editor)
    controls.addChild(this.footer)
    controls.addChild(this.stopText)
    this.tui.setLayoutRoot(new VStack([
      {
        component: new ScrollView(this.msgboard, {
          follow: 'end',
          primary: true,
          overscroll: 'chain'
        }),
        basis: 0,
        grow: 1,
        minSize: 1
      },
      {
        component: controls,
        basis: 'auto',
        shrink: 1,
        minSize: 1
      }
    ]))
    this.tui.addInputListener((data) => {
      if (matchesKey(data, 'ctrl+c')) {
        this.agent.abort();
        this.tui.stop();
      }
      if (matchesKey(data, 'escape')) {
        this.agent.abort();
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
    this.setLoaderMessage('Responding...')
  }

  private onThinking(content: string) {
    this.msgboard.appendMessages({
      role: 'assistant',
      content: content,
      contentType: 'thinking',
      isNewMessage: this.isNewMessage
    })
    this.isNewMessage = false
    this.setLoaderMessage('Thinking...')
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
      this.loader.onAbort = () => {
        this.agent.abort()
      }
      this.loaderContainer.addChild(this.loader)
    } else {
      this.loader.setMessage(message)
      this.loader.start()
    }
    this.loaderMessage = message
    this.tui.requestRender()
  }

  private setLoaderMessage(message: string) {
    if (!this.loader || this.loaderMessage === message) return
    this.loaderMessage = message
    this.loader.setMessage(message)
  }

  // 请求结束后销毁并移除 Loader，确保动画和占用的布局同时消失。
  private hideLoader() {
    if (!this.loader) return
    this.loader.dispose()
    this.loaderContainer.removeChild(this.loader)
    this.loader = undefined
    this.loaderMessage = undefined
    this.tui.requestRender()
  }


  public run() {
    this.tui.setFocus(this.editor);
    this.tui.start();
  }
}

export {
  VantaUI
}

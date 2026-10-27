import {
  Container,
  ProcessTerminal,
  ScrollView,
  TuiAltScreen,
  VStack,
  CancellableLoader,
  Text
} from "@earendil-works/pi-tui";
import type { ToolCallEvent, ToolStartEvent, VantaAgent } from "../agent";
import { MessagesBoard } from './components/chat/MessagesBoard'
import { EditorComponent } from './components/chat/editorComponent'
import { Footer } from './components/footer'
import { SelectorHost } from './components/selectorHost'
import chalk from "chalk";
import { matchesBinding } from './keybindings'
import { SlashCommandRegistry } from './commands'
import { createEffortCommand } from './commands/effort'

class VantaUI {
  private tui: TuiAltScreen
  private loaderContainer: Container
  private agent: VantaAgent
  private msgboard: MessagesBoard
  private editor: EditorComponent
  private selectorHost: SelectorHost
  private loader?: CancellableLoader
  private isNewMessage: boolean
  private stopText: Text
  private footer: Footer
  private commandRegistry: SlashCommandRegistry

  constructor(agent: VantaAgent) {
    this.agent = agent
    const terminal = new ProcessTerminal();
    this.tui = new TuiAltScreen(terminal);
    this.loaderContainer = new Container();
    this.msgboard = new MessagesBoard(this.tui)
    this.commandRegistry = new SlashCommandRegistry(
      [
        createEffortCommand({
          agent,
          showSelector: create => this.selectorHost.show(create),
          showMessage: message => this.showStatus(message)
        })
      ],
      commandName => this.showStatus(`Unknown command: /${commandName}`)
    )
    this.editor = new EditorComponent(
      this.tui,
      (text) => this.onSubmit(text),
      () => this.agent.abort(),
      () => {
        const expanded = this.msgboard.toggleThinking()
        this.showStatus(`Thinking blocks ${expanded ? 'expanded' : 'collapsed'}.`)
      },
      () => {
        const expanded = this.msgboard.toggleTools()
        this.showStatus(`Tool blocks ${expanded ? 'expanded' : 'collapsed'}.`)
      },
      this.commandRegistry.getAutocompleteCommands()
    )
    this.selectorHost = new SelectorHost(this.tui, this.editor)
    this.stopText = new Text("", 1, 1, (text) => chalk.bgGray(text));
    this.footer = new Footer(agent)
    const controls = new Container()
    controls.addChild(this.loaderContainer)
    controls.addChild(this.selectorHost)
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
      if (!matchesBinding(data, 'vanta.app.quit')) return
      this.agent.abort();
      this.tui.stop();
      /** 退出后不再把按键交给编辑器，避免焦点组件再处理一次。 */
      return { consume: true }
    });
    this.isNewMessage = true
    this.agent.subscribe({
      onStart: this.onStart.bind(this),
      onTexting: this.onTexting.bind(this),
      onThinking: this.onThinking.bind(this),
      onToolCall: this.onToolCall.bind(this),
      onToolStart: this.onToolStart.bind(this),
      onStop: this.onStop.bind(this)
    })
  }

  private onTexting(content: string, blockId: string | number) {
    this.msgboard.appendMessages({
      role: 'assistant',
      content: content,
      contentType: 'text',
      blockId,
      isNewMessage: this.isNewMessage
    })
    this.isNewMessage = false
    this.showLoader('Responding...')
  }

  private onThinking(content: string, blockId: string | number) {
    this.msgboard.appendMessages({
      role: 'assistant',
      content: content,
      contentType: 'thinking',
      blockId,
      isNewMessage: this.isNewMessage
    })
    this.isNewMessage = false
    this.showLoader('Thinking...')
  }
  private onStart() {
    this.stopText.setText(``)
    this.isNewMessage = true
    this.showLoader('Running...')
  }

  private onToolCall(event: ToolCallEvent) {
    this.msgboard.appendMessages({
      role: 'tool',
      id: event.id,
      name: event.name,
      arguments: event.arguments,
      isNewMessage: this.isNewMessage
    })
    this.isNewMessage = false
  }

  private onToolStart(event: ToolStartEvent) {
    this.showLoader(`${event.displayName}...`)
  }

  private onStop(stopReason: string) {
    this.showStatus(`Stop Reason: ${stopReason}`)
  }


  private async onSubmit(text: string) {
    try {
      /** 去除输入首尾空白后再进行命令匹配或发送消息。 */
      const normalizedText = text.trim()
      if (!normalizedText) return

      const commandHandled = await this.commandRegistry.execute(normalizedText)
      if (commandHandled) return
      this.editor.setDisabled(true)
      const user_msg = this.agent.createUserMessages(normalizedText)
      this.msgboard.appendMessages(user_msg)

      try {
        await this.agent.run(user_msg)
      } catch (error) {
        /** SDK 请求抛出的错误直接显示在对话中，避免底部状态被后续更新覆盖。 */
        const content = error instanceof Error ? error.message : String(error)
        this.msgboard.appendMessages({ role: 'error', content })
      } finally {
        this.hideLoader()
        this.editor.setDisabled(false)
      }
    } catch (error) {
      this.showStatus(`Error: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 统一更新底部状态文本并触发界面刷新。 */
  private showStatus(message: string) {
    this.stopText.setText(message)
    this.tui.requestRender()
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
    this.tui.setFocus(this.editor);
    this.tui.start();
  }
}

export {
  VantaUI
}

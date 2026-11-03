import {
  Container,
  ProcessTerminal,
  ScrollView,
  TuiAltScreen,
  VStack,
  CancellableLoader
} from "@earendil-works/pi-tui";
import type { ToolCallEvent, ToolStartEvent, VantaAgent } from "../agent";
import { createModelClient, type ClientProfile } from '../agent/client'
import { MessagesBoard } from './components/chat/MessagesBoard'
import { EditorComponent } from './components/chat/editorComponent'
import { Footer } from './components/footer'
import { SelectorHost } from './components/selectorHost'
import chalk from "chalk";
import { matchesBinding } from './keybindings'
import { SlashCommandRegistry } from './commands'
import { createEffortCommand } from './commands/effort'
import { createCompactCommand } from './commands/compact'
import { createModelCommand } from './commands/model'

class VantaUI {
  private tui: TuiAltScreen
  private loaderContainer: Container
  private agent: VantaAgent
  private msgboard: MessagesBoard
  private editor: EditorComponent
  private selectorHost: SelectorHost
  private loader?: CancellableLoader
  private isNewMessage: boolean
  private footer: Footer
  private commandRegistry: SlashCommandRegistry

  constructor(agent: VantaAgent, models: readonly ClientProfile[], saveModelSelection: (id: string) => void) {
    this.agent = agent
    const terminal = new ProcessTerminal();
    this.tui = new TuiAltScreen(terminal);
    this.loaderContainer = new Container();
    this.msgboard = new MessagesBoard(this.tui)
    this.commandRegistry = new SlashCommandRegistry([
      createEffortCommand({
        agent,
        showSelector: create => this.selectorHost.show(create)
      }),
      createCompactCommand({
        agent,
        setBusy: busy => {
          this.editor.setDisabled(busy)
          if (busy) this.showLoader('Compacting...')
          else this.hideLoader()
        },
        showStatus: content => this.msgboard.appendMessages({ role: 'notice', content })
      }),
      createModelCommand({
        models,
        currentId: () => agent.getModelSettings().id,
        showSelector: create => this.selectorHost.show(create),
        showStatus: content => this.msgboard.appendMessages({ role: 'notice', content }),
        select: id => {
          const profile = models.find(model => model.id === id)!
          if (agent.isRunning) throw new Error('Cannot switch model while the agent is running.')
          agent.switchClient(createModelClient({ ...profile, baseURL: profile.baseURL || undefined }))
          try {
            saveModelSelection(id)
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            throw new Error(`Model switched to ${id}, but failed to save selection: ${message}`)
          }
          this.tui.requestRender()
        }
      })
    ])
    this.editor = new EditorComponent(
      this.tui,
      (text) => this.onSubmit(text),
      () => this.agent.abort(),
      () => this.msgboard.toggleThinking(),
      () => this.msgboard.toggleTools(),
      this.commandRegistry.getAutocompleteCommands()
    )
    this.selectorHost = new SelectorHost(this.tui, this.editor)
    this.footer = new Footer(agent, process.cwd(), () => this.tui.requestRender())
    const controls = new Container()
    controls.addChild(this.loaderContainer)
    controls.addChild(this.selectorHost)
    controls.addChild(this.footer)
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
      this.footer.dispose();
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
      onToolStart: this.onToolStart.bind(this)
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
        this.showLoader('Connecting...')
        await this.agent.run(user_msg)
      } catch (error) {
        /** SDK 请求抛出的错误直接显示在对话中。 */
        const content = error instanceof Error ? error.message : String(error)
        this.msgboard.appendMessages({ role: 'error', content })
      } finally {
        this.hideLoader()
        this.editor.setDisabled(false)
      }
    } catch (error) {
      /** 命令或提交失败时在对话中保留错误，避免异常被静默丢弃。 */
      const content = error instanceof Error ? error.message : String(error)
      this.msgboard.appendMessages({ role: 'error', content })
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
    if (process.stdout.isTTY) {
      process.stdout.write('\x1b]0;β\x07');
    }
  }
}

export {
  VantaUI
}

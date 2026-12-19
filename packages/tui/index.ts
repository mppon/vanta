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
import { createSessionCommands } from './commands/session'
import { createMcpCommands } from './commands/mcp'
import type { McpManager } from '../mcp'
import { createSkillCommands } from './commands/skill'
import type { SkillRegistry } from '../skill'
import { expandSkillInvocation } from '../skill/invocation'
import type { Session } from '../agent/session'

interface SessionActions {
  /** 返回当前 session id。 */
  currentId(): string | undefined
  /** 列出可恢复的 session。 */
  list(): Promise<import('../agent/session').SessionSummary[]>
  /** 创建新的 session。 */
  create(): Promise<Session>
  /** 恢复指定 session。 */
  resume(id: string): Promise<Session>
  /** Fork 指定或当前 session。 */
  fork(id?: string): Promise<Session>
  /** 删除指定 session，并在需要时返回新的当前 session。 */
  remove(id: string): Promise<Session | undefined>
}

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
  private readonly skills: SkillRegistry
  private pendingSkillLoad?: AbortController
  private submitting = false

  /** 初始化 TUI、命令、会话控制和 Agent 事件订阅。 */
  constructor(agent: VantaAgent, models: readonly ClientProfile[], saveModelSelection: (id: string) => void, skills: SkillRegistry, mcp: McpManager, sessions: SessionActions, onQuit?: () => void) {
    this.agent = agent
    this.skills = skills
    const terminal = new ProcessTerminal();
    this.tui = new TuiAltScreen(terminal);
    this.loaderContainer = new Container();
    this.msgboard = new MessagesBoard(this.tui)
    this.commandRegistry = new SlashCommandRegistry([
      ...createSessionCommands({
        currentId: () => sessions.currentId(),
        list: () => sessions.list(),
        create: () => sessions.create(),
        resume: id => sessions.resume(id),
        fork: id => sessions.fork(id),
        remove: id => sessions.remove(id),
        showSelector: create => this.selectorHost.show(create),
        onChanged: session => this.onSessionChanged(session),
        showStatus: content => this.msgboard.appendMessages({ role: 'notice', content })
      }),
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
          agent.switchClient(createModelClient(profile))
          try {
            saveModelSelection(id)
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            throw new Error(`Model switched to ${id}, but failed to save selection: ${message}`)
          }
          this.tui.requestRender()
        }
      }),
      ...createSkillCommands(skills.list(), (name, task) => this.submitTask(task, name)),
      ...createMcpCommands({
        manager: mcp,
        showStatus: content => this.msgboard.appendMessages({ role: 'notice', content })
      })
    ])
    this.editor = new EditorComponent(
      this.tui,
      (text) => this.onSubmit(text),
      () => this.abort(),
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
      this.abort();
      this.footer.dispose();
      this.tui.stop();
      onQuit?.();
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

  /** 切换可见历史并显示当前 session 状态。 */
  private onSessionChanged(session: Session) {
    if (this.agent.isRunning) throw new Error('Cannot switch session while the agent is running.')
    this.msgboard.loadConversation(session.messages)
    this.isNewMessage = true
    this.hideLoader()
    this.msgboard.appendMessages({
      role: 'notice',
      content: `Session ${session.metadata.title || session.metadata.id} is active.`
    })
  }

  private async onSubmit(text: string) {
    try {
      /** 去除输入首尾空白后再进行命令匹配或发送消息。 */
      const normalizedText = text.trim()
      if (!normalizedText) return

      const commandHandled = await this.commandRegistry.execute(normalizedText)
      if (commandHandled) return
      await this.submitTask(normalizedText)
    } catch (error) {
      /** 命令或提交失败时在对话中保留错误，避免异常被静默丢弃。 */
      const content = error instanceof Error ? error.message : String(error)
      this.msgboard.appendMessages({ role: 'error', content })
    }
  }

  /** 命令与普通消息共用提交入口；仅展示原始命令，模型接收展开后的 Skill。 */
  private async submitTask(task: string, skillName?: string) {
    if (this.submitting || this.agent.isRunning) throw new Error('Agent is already running.')
    this.submitting = true
    this.editor.setDisabled(true)
    try {
      this.showLoader(skillName ? 'Loading skill...' : 'Connecting...')
      let content = task
      if (skillName) {
        const controller = new AbortController()
        this.pendingSkillLoad = controller
        content = await expandSkillInvocation(this.skills, skillName, task, controller.signal)
        if (controller.signal.aborted) throw new Error('Operation aborted')
        this.pendingSkillLoad = undefined
      }
      const userMessage = this.agent.createUserMessages(content)
      this.msgboard.appendMessages(userMessage)
      this.showLoader('Connecting...')
      await this.agent.run(userMessage)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.msgboard.appendMessages({ role: 'error', content: message })
    } finally {
      this.pendingSkillLoad = undefined
      this.hideLoader()
      this.editor.setDisabled(false)
      this.submitting = false
    }
  }

  private abort() {
    this.pendingSkillLoad?.abort()
    this.agent.abort()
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
        this.abort()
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

import {
  Container,
  ProcessTerminal,
  ScrollView,
  TuiAltScreen,
  VStack,
  CancellableLoader
} from "@earendil-works/pi-tui";
import type { ConversationMessage, ImageContentBlock, ToolCallEvent, ToolStartEvent, VantaAgent } from "../agent";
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
import { isImageTooLargeError } from '../utils/image'
import { readClipboardContent } from './image-clipboard'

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

interface PendingImage {
  marker: string
  image: ImageContentBlock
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
  private readonly pendingImages: PendingImage[] = []
  private nextImageNumber = 1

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
      this.commandRegistry.getAutocompleteCommands(),
      () => this.readClipboardContentForEditor()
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

  /** 读取剪贴板内容，将图片注册为待发送附件或返回普通文本。 */
  private async readClipboardContentForEditor(): Promise<string | undefined> {
    try {
      const content = await readClipboardContent()
      if (content.type === 'text') return content.text
      if (content.type === 'empty') {
        this.msgboard.appendMessages({
          role: 'notice',
          content: 'Clipboard does not contain supported image or text content.'
        })
        return undefined
      }

      const marker = `[Image #${this.nextImageNumber++}]`
      this.pendingImages.push({
        marker,
        image: {
          type: 'image',
          data: content.image.data,
          mimeType: content.image.mimeType
        }
      })
      return marker
    } catch (error) {
      if (isImageTooLargeError(error)) {
        this.msgboard.appendMessages({
          role: 'notice',
          content: error.message
        })
        return undefined
      }
      throw error
    }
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
    this.pendingImages.length = 0
    this.syncNextImageNumber(session.messages)
    this.msgboard.loadConversation(session.messages)
    this.isNewMessage = true
    this.hideLoader()
    this.msgboard.appendMessages({
      role: 'notice',
      content: `Session ${session.metadata.title || session.metadata.id} is active.`
    })
  }

  /** 根据已恢复消息中的图片标记计算下一个可用序号。 */
  private syncNextImageNumber(messages: readonly ConversationMessage[]): void {
    let highestNumber = 0
    const markerPattern = /\[Image #(\d+)\]/g
    for (const message of messages) {
      if (message.role !== 'user') continue
      for (const match of message.content.matchAll(markerPattern)) {
        highestNumber = Math.max(highestNumber, Number(match[1]))
      }
    }
    this.nextImageNumber = highestNumber + 1
  }

  /** 处理编辑器提交，并把引用的剪贴板图片附加到用户消息。 */
  private async onSubmit(text: string) {
    try {
      /** 去除输入首尾空白后再进行命令匹配或发送消息。 */
      const normalizedText = text.trim()
      if (!normalizedText) return

      const commandHandled = await this.commandRegistry.execute(normalizedText)
      if (commandHandled) {
        this.pendingImages.length = 0
        return
      }
      const images = this.takePendingImages(normalizedText)
      await this.submitTask(normalizedText, undefined, images)
    } catch (error) {
      /** 命令或提交失败时在对话中保留错误，避免异常被静默丢弃。 */
      const content = error instanceof Error ? error.message : String(error)
      this.msgboard.appendMessages({ role: 'error', content })
    }
  }

  /** 命令与普通消息共用提交入口；普通消息可以携带剪贴板图片附件。 */
  private async submitTask(task: string, skillName?: string, images: ImageContentBlock[] = []) {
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
      const userMessage = this.agent.createUserMessages(content, images)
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

  /** 只提取仍然存在于输入文本中的图片标记，并清空待发送附件。 */
  private takePendingImages(text: string): ImageContentBlock[] {
    const images = this.pendingImages
      .filter(item => text.includes(item.marker))
      .map(item => item.image)
    this.pendingImages.length = 0
    return images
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

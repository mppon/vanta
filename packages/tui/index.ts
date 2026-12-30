import {
  Container,
  ProcessTerminal,
  ScrollView,
  Spacer,
  TuiAltScreen,
  VStack,
  CancellableLoader
} from "@earendil-works/pi-tui";
import type { ConversationMessage, ImageContentBlock, QueuedMessages, RetryEvent, ToolCallEvent, ToolStartEvent, UserMessage, VantaAgent } from "../agent";
import { createModelClient, type ClientProfile } from '../agent/client'
import { MessagesBoard } from './components/chat/MessagesBoard'
import { PendingQueue } from './components/pendingQueue'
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
import { createSkillCompletions } from './commands/skill'
import { parseSubmission, type InlineSubmission } from './commands/parse'
import type { SkillRegistry } from '../skill'
import { expandSkillInvocation, formatSkillInvocation } from '../skill/invocation'
import type { Session } from '../agent/session'
import { isImageTooLargeError } from '../utils/image'
import { readClipboardContent } from './image-clipboard'

interface SessionActions {
  /** 返回当前 session id。 */
  currentId(): string | undefined
  /** 确保当前 session 已创建，供首次发送消息前调用。 */
  ensure(): Promise<Session>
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

/** 运行中提交目标：steer 进入 steering 队列，followUp 进入 follow-up 队列。 */
type QueueTarget = 'steer' | 'followUp'

class VantaUI {
  private tui: TuiAltScreen
  private loaderContainer: Container
  private agent: VantaAgent
  private msgboard: MessagesBoard
  private pendingQueue: PendingQueue
  private editor: EditorComponent
  private selectorHost: SelectorHost
  private loader?: CancellableLoader
  private topGap: Spacer
  private isNewMessage: boolean
  private footer: Footer
  private commandRegistry: SlashCommandRegistry
  private readonly skills: SkillRegistry
  private readonly sessions: SessionActions
  private pendingSkillLoad?: AbortController
  private submitting = false
  private readonly pendingImages: PendingImage[] = []
  private nextImageNumber = 1

  /** 初始化 TUI、命令、会话控制和 Agent 事件订阅。 */
  constructor(agent: VantaAgent, models: readonly ClientProfile[], saveModelSelection: (id: string) => void, skills: SkillRegistry, mcp: McpManager, sessions: SessionActions, onQuit?: () => void) {
    this.agent = agent
    this.skills = skills
    this.sessions = sessions
    const terminal = new ProcessTerminal();
    this.tui = new TuiAltScreen(terminal);
    this.loaderContainer = new Container();
    this.msgboard = new MessagesBoard(this.tui)
    this.pendingQueue = new PendingQueue()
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
      ...createMcpCommands({
        manager: mcp,
        showStatus: content => this.msgboard.appendMessages({ role: 'notice', content })
      })
    ])
    this.editor = new EditorComponent(
      this.tui,
      (text) => this.onSubmit(text),
      (text) => this.onFollowUpSubmit(text),
      () => this.abort(),
      () => this.handleDequeue(),
      () => this.msgboard.toggleThinking(),
      () => this.msgboard.toggleTools(),
      [
        ...this.commandRegistry.list(),
        ...createSkillCompletions(skills.list())
      ],
      () => this.readClipboardContentForEditor()
    )
    this.selectorHost = new SelectorHost(this.tui, this.editor)
    this.footer = new Footer(agent, process.cwd(), () => this.tui.requestRender())
    const controls = new Container()
    this.topGap = new Spacer(1)
    controls.addChild(this.topGap)
    controls.addChild(this.loaderContainer)
    controls.addChild(this.pendingQueue)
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
      onToolStart: this.onToolStart.bind(this),
      onRetry: this.onRetry.bind(this),
      onQueueChanged: this.onQueueChanged.bind(this),
      onUserMessageDequeued: this.onUserMessageDequeued.bind(this),
      onCompacted: this.onCompacted.bind(this)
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

  /** 在底部 loader 展示模型请求重试进度和等待时间。 */
  private onRetry(event: RetryEvent) {
    const delay = event.delayMs >= 1000
      ? `${(event.delayMs / 1000).toFixed(event.delayMs % 1000 === 0 ? 0 : 1)}s`
      : `${Math.round(event.delayMs)}ms`
    this.showLoader(`Retrying in ${delay} (${event.attempt}/${event.maxAttempts})...`)
  }

  /** 同步底部排队区里的 steering 与 follow-up 预览。 */
  private onQueueChanged(queued: QueuedMessages) {
    this.pendingQueue.setQueues(
      queued.steering.map(message => formatSkillInvocation(message.content)),
      queued.followUp.map(message => formatSkillInvocation(message.content))
    )
    this.tui.requestRender()
  }

  /** 压缩完成后立即把压缩标题插入当前可见历史。 */
  private onCompacted() {
    this.msgboard.appendMessages({ role: 'compaction' })
    this.isNewMessage = true
  }

  /** 队列消息真正发送时作为普通用户消息上屏，并开启新的助手消息块。 */
  private onUserMessageDequeued(message: UserMessage) {
    this.msgboard.appendMessages({ role: 'user', content: message.content })
    this.isNewMessage = true
    this.showLoader('Running...')
  }

  /** 切换可见历史并显示当前 session 状态。 */
  private onSessionChanged(session: Session) {
    if (this.agent.isRunning) throw new Error('Cannot switch session while the agent is running.')
    this.pendingImages.length = 0
    this.syncNextImageNumber(session.messages)
    this.msgboard.loadConversation(session.history)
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

  /** 处理 Enter 提交：运行中进入 steering 队列，空闲时启动新任务。 */
  private async onSubmit(text: string) {
    await this.submitInput(text, 'steer')
  }

  /** 处理 alt+enter 提交：运行中进入 follow-up 队列，空闲时与 Enter 走同一路径。 */
  private async onFollowUpSubmit(text: string) {
    await this.submitInput(text, 'followUp')
  }

  /** 统一提交入口：先解析为命令、skill 或普通消息，再按当前运行状态发送或入队。 */
  private async submitInput(text: string, target: QueueTarget) {
    try {
      /** 去除输入首尾空白后再进行解析，空输入直接忽略。 */
      const normalizedText = text.trim()
      if (!normalizedText) return

      const submission = parseSubmission(normalizedText, this.commandRegistry.list(), this.skills.list())
      if (submission.type === 'command') {
        await submission.command.execute(submission.argumentText)
        this.pendingImages.length = 0
        return
      }
      const images = this.takePendingImages(normalizedText)
      if (submission.type === 'skill' && this.agent.isRunning) {
        await this.queueSkillInvocation(submission.name, submission.task, images, target)
        return
      }
      if (submission.type === 'message' && this.agent.isRunning) {
        /** 运行中的消息真正发送时才上屏和落盘。 */
        this.enqueueUserMessage(submission.text, images, target)
        return
      }
      await this.submitTask(submission, images)
    } catch (error) {
      /** 命令或提交失败时在对话中保留错误，避免异常被静默丢弃。 */
      this.showError(error)
    }
  }

  /** 空闲时提交普通文本或 skill，负责并发保护、skill 展开与错误展示。 */
  private async submitTask(submission: InlineSubmission, images: ImageContentBlock[]) {
    if (this.submitting) throw new Error('Another request is already being submitted.')
    this.submitting = true
    try {
      this.showLoader(submission.type === 'skill' ? 'Loading skill...' : 'Connecting...')
      let content: string
      if (submission.type === 'skill') {
        /** 展开 skill 正文期间禁用提交，避免窗口内的回车撞上 submitting 校验而报错。 */
        this.editor.setDisabled(true)
        try {
          content = await this.loadSkillContent(submission.name, submission.task)
        } finally {
          this.editor.setDisabled(false)
        }
      } else {
        content = submission.text
      }
      await this.runUserMessage(this.agent.createUserMessages(content, images))
    } catch (error) {
      this.showError(error)
    } finally {
      this.hideLoader()
      this.submitting = false
    }
  }

  /** 展开 skill 正文并登记当前加载句柄，供 Esc 中止展开。 */
  private async loadSkillContent(name: string, task: string): Promise<string> {
    const controller = new AbortController()
    this.pendingSkillLoad = controller
    try {
      const content = await expandSkillInvocation(this.skills, name, task, controller.signal)
      if (controller.signal.aborted) throw new Error('Operation aborted')
      return content
    } finally {
      if (this.pendingSkillLoad === controller) this.pendingSkillLoad = undefined
    }
  }

  /** 把异常信息作为错误消息展示到对话中。 */
  private showError(error: unknown): void {
    const content = error instanceof Error ? error.message : String(error)
    this.msgboard.appendMessages({ role: 'error', content })
  }

  /** 上屏并发送一条已构造好的用户消息，首次发送前确保 session 已创建。 */
  private async runUserMessage(userMessage: UserMessage) {
    await this.sessions.ensure()
    this.msgboard.appendMessages({ role: 'user', content: userMessage.content })
    this.showLoader('Connecting...')
    try {
      await this.agent.run(userMessage)
    } finally {
      this.hideLoader()
    }
  }

  /** 按提交目标把一条消息送入对应的运行中队列。 */
  private enqueueUserMessage(content: string, images: ImageContentBlock[], target: QueueTarget): void {
    const userMessage = this.agent.createUserMessages(content, images)
    if (target === 'steer') this.agent.steer(userMessage)
    else this.agent.followUp(userMessage)
  }

  /** 运行中先展开 skill 调用再按目标类型入队，展开期间本轮结束时降级为普通提交。 */
  private async queueSkillInvocation(name: string, task: string, images: ImageContentBlock[], target: QueueTarget): Promise<void> {
    const content = await this.loadSkillContent(name, task)
    /** 展开期间本轮可能已经结束，此时降级为普通提交，避免消息在入队时被丢弃。 */
    if (!this.agent.isRunning) {
      await this.runUserMessage(this.agent.createUserMessages(content, images))
      return
    }
    this.enqueueUserMessage(content, images, target)
  }

  /** 只提取仍然存在于输入文本中的图片标记，并清空待发送附件。 */
  private takePendingImages(text: string): ImageContentBlock[] {
    const images = this.pendingImages
      .filter(item => text.includes(item.marker))
      .map(item => item.image)
    this.pendingImages.length = 0
    return images
  }

  /** 按 pi 的 dequeue 语义把排队消息回填编辑器，保留当前输入并提示结果。 */
  private handleDequeue(): void {
    const restored = this.restoreQueuedMessages(true)
    if (restored > 0) {
      this.msgboard.appendMessages({
        role: 'notice',
        content: `Restored ${restored} queued message${restored > 1 ? 's' : ''} to editor.`
      })
    }
    this.tui.requestRender()
  }

  /** 取出全部排队消息并拼回编辑器，steering 在前、follow-up 在后。 */
  private restoreQueuedMessages(showEmptyNotice: boolean): number {
    const queued = this.agent.clearQueuedMessages()
    if (queued.length === 0) {
      if (showEmptyNotice) {
        this.msgboard.appendMessages({ role: 'notice', content: 'No queued messages to restore.' })
      }
      return 0
    }
    /** 全部消息由 Agent 按 steering 在前、follow-up 在后返回，这里只做文本拼接。 */
    const queuedText = queued.map(message => message.content).join('\n\n')
    const currentText = this.editor.getText()
    const combinedText = [queuedText, currentText].filter(text => text.trim()).join('\n\n')
    this.editor.setText(combinedText)
    for (const message of queued) this.restorePendingImages(message)
    return queued.length
  }

  /** 回填文本中仍存在的图片标记对应的图片附件，并推进后续图片序号。 */
  private restorePendingImages(message: UserMessage): void {
    if (!message.images || message.images.length === 0) return
    const markers = [...message.content.matchAll(/\[Image #(\d+)\]/g)]
    message.images.forEach((image, index) => {
      const match = markers[index]
      if (!match) return
      this.pendingImages.push({ marker: match[0], image: { ...image } })
      this.nextImageNumber = Math.max(this.nextImageNumber, Number(match[1]) + 1)
    })
  }

  private abort() {
    this.pendingSkillLoad?.abort()
    /** 中断前先把排队消息回填编辑器，避免未发送的输入被丢弃。 */
    if (this.agent.isRunning) this.restoreQueuedMessages(false)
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
    /** Loader 自带一行空行，运行时隐藏固定间隔，避免底部多出两行空白。 */
    this.topGap.setLines(0)
    this.tui.requestRender()
  }

  // 请求结束后销毁并移除 Loader，确保动画和占用的布局同时消失。
  private hideLoader() {
    this.topGap.setLines(1)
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

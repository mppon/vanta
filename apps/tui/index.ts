import {
  Container,
  ProcessTerminal,
  ScrollView,
  Spacer,
  TuiAltScreen,
  VStack,
  CancellableLoader
} from "@earendil-works/pi-tui";
import {
  formatSkillInvocation,
  type ApplicationQueueTarget,
  type ConversationMessage,
  type ImageContentBlock,
  type QueuedMessages,
  type RetryEvent,
  type Session,
  type ToolCallEvent,
  type ToolResultEvent,
  type ToolStartEvent,
  type UserMessage,
  type VantaApplication
} from '../../packages/application'
import { MessagesBoard } from './components/chat/MessagesBoard'
import { PendingQueue } from './components/input/pendingQueue'
import { EditorComponent } from './components/input/editorComponent'
import { Footer } from './components/footer'
import { PermissionApprovalComponent } from './components/selectors/permissionApproval'
import { SelectorHost } from './components/selectors/selectorHost'
import chalk from "chalk";
import { matchesBinding } from './keybindings'
import { SlashCommandRegistry } from './commands'
import { createEffortCommand } from './commands/effort'
import { createCompactCommand } from './commands/compact'
import { createModelCommand } from './commands/model'
import { createSessionCommands } from './commands/session'
import { createMcpCommands } from './commands/mcp'
import { createPermissionsCommand } from './commands/permissions'
import { createSkillCompletions } from './commands/skill'
import { parseSubmission } from './commands/parse'
import { isImageTooLargeError } from '../../packages/utils/image'
import { readClipboardContent } from './image-clipboard'
import type {
  PermissionApprovalChoice,
  PermissionApprovalRequest
} from '../../packages/permission'

interface PendingImage {
  marker: string
  image: ImageContentBlock
}

interface PendingPermissionApproval {
  request: PermissionApprovalRequest
  resolve: (choice: PermissionApprovalChoice) => void
  settled: boolean
  abortListener?: () => void
}

class VantaUI {
  private tui: TuiAltScreen
  private loaderContainer: Container
  private readonly application: VantaApplication
  private msgboard: MessagesBoard
  private pendingQueue: PendingQueue
  private editor: EditorComponent
  private selectorHost: SelectorHost
  private loader?: CancellableLoader
  private topGap: Spacer
  private isNewMessage: boolean
  private footer: Footer
  private commandRegistry: SlashCommandRegistry
  private unsubscribeApplication?: () => void
  private readonly pendingImages: PendingImage[] = []
  private nextImageNumber = 1
  private pendingApprovals: PendingPermissionApproval[] = []
  private activeApproval?: PendingPermissionApproval

  /** 初始化 TUI、命令和应用事件订阅。 */
  constructor(application: VantaApplication) {
    this.application = application
    const terminal = new ProcessTerminal();
    this.tui = new TuiAltScreen(terminal);
    this.loaderContainer = new Container();
    this.msgboard = new MessagesBoard(this.tui)
    this.pendingQueue = new PendingQueue()
    this.commandRegistry = new SlashCommandRegistry([
      ...createSessionCommands({
        currentId: () => application.currentSessionId(),
        list: () => application.listSessions(),
        create: () => application.createSession(),
        resume: id => application.resumeSession(id),
        fork: id => application.forkSession(id),
        remove: id => application.deleteSession(id),
        showSelector: create => this.selectorHost.show(create),
        showStatus: content => this.msgboard.appendMessages({ role: 'notice', content })
      }),
      createEffortCommand({
        application,
        showSelector: create => this.selectorHost.show(create)
      }),
      createCompactCommand({
        application,
        setBusy: busy => {
          this.editor.setDisabled(busy)
          if (busy) this.showLoader('Compacting...')
          else this.hideLoader()
        },
        showStatus: content => this.msgboard.appendMessages({ role: 'notice', content })
      }),
      createModelCommand({
        models: application.listModels(),
        currentId: () => application.getModelSettings().id,
        showSelector: create => this.selectorHost.show(create),
        showStatus: content => this.msgboard.appendMessages({ role: 'notice', content }),
        select: id => {
          application.selectModel(id)
          this.tui.requestRender()
        }
      }),
      createPermissionsCommand({
        currentMode: () => application.getPermissionMode(),
        setMode: mode => application.setPermissionMode(mode),
        showSelector: create => this.selectorHost.show(create),
        showStatus: content => this.msgboard.appendMessages({ role: 'notice', content }),
        requestRender: () => this.tui.requestRender()
      }),
      ...createMcpCommands({
        statuses: application.getMcpStatuses(),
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
        ...createSkillCompletions(application.listSkills())
      ],
      () => this.readClipboardContentForEditor()
    )
    this.selectorHost = new SelectorHost(this.tui, this.editor)
    this.footer = new Footer(application, process.cwd(), () => this.tui.requestRender())
    this.application.setApprovalHandler(request => this.requestPermissionApproval(request))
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
      this.unsubscribeApplication?.()
      this.footer.dispose();
      this.tui.stop();
      void this.application.shutdown()
      /** 退出后不再把按键交给编辑器，避免焦点组件再处理一次。 */
      return { consume: true }
    });
    this.isNewMessage = true
    this.unsubscribeApplication = this.application.subscribe({
      onStart: this.onStart.bind(this),
      onTexting: this.onTexting.bind(this),
      onThinking: this.onThinking.bind(this),
      onToolCall: this.onToolCall.bind(this),
      onToolStart: this.onToolStart.bind(this),
      onToolResult: this.onToolResult.bind(this),
      onRetry: this.onRetry.bind(this),
      onQueueChanged: this.onQueueChanged.bind(this),
      onUserMessageDequeued: this.onUserMessageDequeued.bind(this),
      onCompacted: this.onCompacted.bind(this),
      onUserMessageSubmitted: this.onUserMessageSubmitted.bind(this),
      onSkillLoadingChanged: this.onSkillLoadingChanged.bind(this),
      onRunFinished: this.onRunFinished.bind(this),
      onSessionChanged: this.onSessionChanged.bind(this)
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

  /** 工具执行结束后把成败状态转给对应的工具块展示。 */
  private onToolResult(event: ToolResultEvent) {
    this.msgboard.appendMessages({
      role: 'tool_status',
      id: event.id,
      isError: event.isError
    })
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

  /** 直接提交的用户消息在 session 准备完成后上屏并显示连接状态。 */
  private onUserMessageSubmitted(message: UserMessage) {
    this.msgboard.appendMessages({ role: 'user', content: message.content })
    this.showLoader('Connecting...')
  }

  /** 同步 Skill 正文加载期间的编辑器禁用和 loader 提示。 */
  private onSkillLoadingChanged(loading: boolean) {
    this.editor.setDisabled(loading)
    if (loading) this.showLoader('Loading skill...')
  }

  /** Agent 回合结束后移除底部 loader。 */
  private onRunFinished() {
    this.clearPermissionApprovals()
    this.hideLoader()
  }

  /** 将工具权限审批请求加入队列，并等待用户选择三个英文选项之一。 */
  private requestPermissionApproval(request: PermissionApprovalRequest): Promise<PermissionApprovalChoice> {
    return new Promise(resolve => {
      const entry: PendingPermissionApproval = {
        request,
        resolve,
        settled: false
      }
      const onAbort = (): void => this.cancelPermissionApproval(entry)
      entry.abortListener = onAbort
      request.signal?.addEventListener('abort', onAbort, { once: true })
      if (request.signal?.aborted) {
        entry.settled = true
        request.signal.removeEventListener('abort', onAbort)
        resolve('deny')
        return
      }
      this.pendingApprovals.push(entry)
      this.showNextPermissionApproval()
    })
  }

  /** 按顺序展示下一条尚未处理的权限审批请求。 */
  private showNextPermissionApproval(): void {
    if (this.activeApproval) return
    const next = this.pendingApprovals.shift()
    if (!next) return
    if (next.settled) {
      this.showNextPermissionApproval()
      return
    }

    this.activeApproval = next
    this.showLoader('Waiting for approval...')
    this.selectorHost.show(done => {
      const selector = new PermissionApprovalComponent(
        next.request,
        choice => this.completePermissionApproval(next, choice, done),
        () => this.completePermissionApproval(next, 'deny', done)
      )
      return { component: selector, focus: selector }
    })
  }

  /** 结算当前审批，恢复 loader 并继续展示下一条审批。 */
  private completePermissionApproval(
    entry: PendingPermissionApproval,
    choice: PermissionApprovalChoice,
    done: () => void
  ): void {
    if (!entry.settled) {
      entry.settled = true
      if (entry.abortListener) {
        entry.request.signal?.removeEventListener('abort', entry.abortListener)
      }
      entry.resolve(choice)
    }
    if (this.activeApproval === entry) this.activeApproval = undefined
    done()
    if (this.pendingApprovals.length > 0) {
      this.showNextPermissionApproval()
      return
    }
    if (this.application.isRunning) {
      this.showLoader(`${entry.request.displayName}...`)
    } else {
      this.hideLoader()
    }
  }

  /** 在工具调用取消时移除对应审批并失败关闭。 */
  private cancelPermissionApproval(entry: PendingPermissionApproval): void {
    if (entry.settled) return
    entry.settled = true
    if (entry.abortListener) {
      entry.request.signal?.removeEventListener('abort', entry.abortListener)
    }
    const index = this.pendingApprovals.indexOf(entry)
    if (index >= 0) this.pendingApprovals.splice(index, 1)
    entry.resolve('deny')

    if (this.activeApproval !== entry) return
    this.activeApproval = undefined
    this.selectorHost.close()
    if (this.pendingApprovals.length > 0) {
      this.showNextPermissionApproval()
    } else if (this.application.isRunning) {
      this.showLoader(`${entry.request.displayName}...`)
    } else {
      this.hideLoader()
    }
  }

  /** 清除所有尚未结算的审批请求，用于回合结束或异常退出。 */
  private clearPermissionApprovals(): void {
    const hadActive = Boolean(this.activeApproval)
    const entries = [
      ...this.activeApproval ? [this.activeApproval] : [],
      ...this.pendingApprovals
    ]
    this.activeApproval = undefined
    this.pendingApprovals = []
    for (const entry of entries) {
      if (entry.settled) continue
      entry.settled = true
      if (entry.abortListener) {
        entry.request.signal?.removeEventListener('abort', entry.abortListener)
      }
      entry.resolve('deny')
    }
    if (hadActive) this.selectorHost.close()
  }

  /** 切换可见历史并显示当前 session 状态。 */
  private onSessionChanged(session: Session) {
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
  private async submitInput(text: string, target: ApplicationQueueTarget) {
    try {
      /** 去除输入首尾空白后再进行解析，空输入直接忽略。 */
      const normalizedText = text.trim()
      if (!normalizedText) return

      const submission = parseSubmission(
        normalizedText,
        this.commandRegistry.list(),
        this.application.listSkills()
      )
      if (submission.type === 'command') {
        await submission.command.execute(submission.argumentText)
        this.pendingImages.length = 0
        return
      }
      const images = this.takePendingImages(normalizedText)
      /** 空闲消息立即显示连接状态，Skill 提交由应用层加载事件更新 loader。 */
      if (submission.type === 'message' && !this.application.isRunning) {
        this.showLoader('Connecting...')
      }
      await this.application.submit(submission, images, target)
    } catch (error) {
      /** 命令或提交失败时在对话中保留错误，避免异常被静默丢弃。 */
      this.showError(error)
      if (!this.application.isRunning) this.hideLoader()
    }
  }

  /** 把异常信息作为错误消息展示到对话中。 */
  private showError(error: unknown): void {
    const content = error instanceof Error ? error.message : String(error)
    this.msgboard.appendMessages({ role: 'error', content })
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
    const queued = this.application.clearQueuedMessages()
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

  /** 中断当前请求前先回填排队输入，再交由应用层取消任务。 */
  private abort() {
    /** 中断前先把排队消息回填编辑器，避免未发送的输入被丢弃。 */
    if (this.application.isRunning) this.restoreQueuedMessages(false)
    this.application.abort()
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

export type {
  ApplicationListener,
  ContextUsage,
  ModelInfo,
  ModelSettings,
  VantaApplication
} from '../../packages/application'

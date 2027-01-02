import type {
  AppState,
  HostEvent,
  QueuedSnapshot
} from '../../../shared/ipc'
import type { ImageContentBlock, SessionHistoryEntry } from 'vanta'
import type { ApprovalRequestPayload } from '../../../shared/ipc'

/** 助手消息组内的单个块，文本和思考以 blockKey 去重，工具块以调用 id 去重。 */
export type AssistantBlock =
  | { type: 'text'; blockKey: string; text: string }
  | { type: 'thinking'; blockKey: string; text: string }
  | { type: 'tool'; id: string; name: string; args: unknown; status?: 'done' | 'error' }

/** 对话流中渲染的一条顶层条目。 */
export type ConversationItem =
  | { kind: 'user'; id: string; content: string; images?: ImageContentBlock[] }
  | { kind: 'assistant'; id: string; blocks: AssistantBlock[] }
  | { kind: 'compaction'; id: string }
  | { kind: 'notice'; id: string; level: 'info' | 'error'; content: string }

/** 渲染进程保存的完整界面状态。 */
export interface UiState {
  appState: AppState
  items: ConversationItem[]
  running: boolean
  statusLine: string | null
  queued: QueuedSnapshot
  approvals: ApprovalRequestPayload[]
  /** 标记当前助手消息组是否已创建，决定下一个内容块是否另起一组。 */
  openAssistant: boolean
  nextId: number
  /** 会话历史版本号，每次替换整段历史时递增。 */
  historyVersion: number
}

/** 创建初始界面状态。 */
export function createInitialState(appState: AppState): UiState {
  return {
    appState,
    items: [],
    running: false,
    statusLine: null,
    queued: { steering: [], followUp: [] },
    approvals: [],
    openAssistant: false,
    nextId: 1,
    historyVersion: 0
  }
}

/** 生成界面条目所需的稳定自增 id。 */
function nextItemId(state: UiState): { id: string; nextId: number } {
  return { id: `item-${state.nextId}`, nextId: state.nextId + 1 }
}

/** 把 session 历史记录转换成对话流条目，规则与 TUI 的恢复逻辑保持一致。 */
export function buildHistoryItems(history: readonly SessionHistoryEntry[]): ConversationItem[] {
  const items: ConversationItem[] = []
  let nextId = 1
  const makeId = (): string => `item-${nextId++}`
  let currentAssistant: Extract<ConversationItem, { kind: 'assistant' }> | undefined
  let blockCounter = 0

  const ensureAssistant = (): Extract<ConversationItem, { kind: 'assistant' }> => {
    if (!currentAssistant) {
      currentAssistant = { kind: 'assistant', id: makeId(), blocks: [] }
      items.push(currentAssistant)
    }
    return currentAssistant
  }

  for (const entry of history) {
    if (entry.type === 'compaction') {
      items.push({ kind: 'compaction', id: makeId() })
      currentAssistant = undefined
      continue
    }

    const message = entry.message
    if (message.role === 'user') {
      items.push({ kind: 'user', id: makeId(), content: message.content, images: message.images })
      currentAssistant = undefined
      continue
    }
    if (message.role === 'tool') {
      for (const result of message.toolResults) {
        for (let index = items.length - 1; index >= 0; index--) {
          const item = items[index]
          if (item.kind !== 'assistant') continue
          const block = item.blocks.find(entry => entry.type === 'tool' && entry.id === result.id)
          if (block && block.type === 'tool') {
            block.status = result.isError ? 'error' : 'done'
            break
          }
        }
      }
      continue
    }
    if (message.role !== 'assistant') continue

    for (const block of message.content) {
      if (block.type === 'text' || block.type === 'thinking') {
        const group = ensureAssistant()
        group.blocks.push({
          type: block.type,
          blockKey: `history:${blockCounter++}`,
          text: block.text
        })
      } else if (block.type === 'tool_call') {
        const group = ensureAssistant()
        group.blocks.push({
          type: 'tool',
          id: block.id,
          name: block.name,
          args: block.arguments
        })
      }
    }
    currentAssistant = undefined
  }

  return items
}

/** 把最新的状态快照中的会话替换为历史记录，重置流式分组标记。 */
function applySessionSnapshot(state: UiState, history: readonly SessionHistoryEntry[]): UiState {
  return {
    ...state,
    items: buildHistoryItems(history),
    historyVersion: state.historyVersion + 1,
    openAssistant: false,
    running: false,
    statusLine: null,
    queued: { steering: [], followUp: [] },
    approvals: []
  }
}

/** 向当前助手消息组追加或更新文本、思考块。 */
function applyStreamBlock(
  state: UiState,
  kind: 'text' | 'thinking',
  blockId: string | number,
  delta: string,
  reset: boolean
): UiState {
  const blockKey = `${kind}:${String(blockId)}`
  const items = [...state.items]
  let openAssistant = state.openAssistant
  let nextId = state.nextId
  let group: Extract<ConversationItem, { kind: 'assistant' }>

  const last = items[items.length - 1]
  if (openAssistant && last && last.kind === 'assistant') {
    group = { ...last, blocks: [...last.blocks] }
    items[items.length - 1] = group
  } else {
    const created = nextItemId({ ...state, nextId })
    nextId = created.nextId
    group = { kind: 'assistant', id: created.id, blocks: [] }
    items.push(group)
    openAssistant = true
  }

  const index = group.blocks.findIndex(block => block.type !== 'tool' && block.blockKey === blockKey)
  if (index >= 0) {
    const existing = group.blocks[index]
    if (existing && existing.type !== 'tool') {
      const text = reset ? delta : existing.text + delta
      group.blocks[index] = { ...existing, text }
    }
  } else {
    group.blocks.push({ type: kind, blockKey, text: delta })
  }

  return {
    ...state,
    items,
    openAssistant,
    nextId,
    statusLine: kind === 'thinking' ? 'Thinking...' : 'Responding...'
  }
}

/** 向当前助手消息组追加工具调用块。 */
function applyToolCall(state: UiState, id: string, name: string, args: unknown): UiState {
  const items = [...state.items]
  let openAssistant = state.openAssistant
  let nextId = state.nextId
  let group: Extract<ConversationItem, { kind: 'assistant' }>

  const last = items[items.length - 1]
  if (openAssistant && last && last.kind === 'assistant') {
    group = { ...last, blocks: [...last.blocks] }
    items[items.length - 1] = group
  } else {
    const created = nextItemId({ ...state, nextId })
    nextId = created.nextId
    group = { kind: 'assistant', id: created.id, blocks: [] }
    items.push(group)
    openAssistant = true
  }

  if (!group.blocks.some(block => block.type === 'tool' && block.id === id)) {
    group.blocks.push({ type: 'tool', id, name, args })
  }

  return { ...state, items, openAssistant, nextId }
}

/** 按工具调用 id 从后往前写入终态。 */
function applyToolResult(state: UiState, id: string, isError: boolean): UiState {
  const items = [...state.items]
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (!item || item.kind !== 'assistant') continue
    const blockIndex = item.blocks.findIndex(block => block.type === 'tool' && block.id === id)
    if (blockIndex < 0) continue
    const blocks = [...item.blocks]
    const block = blocks[blockIndex]
    if (block && block.type === 'tool') {
      blocks[blockIndex] = { ...block, status: isError ? 'error' : 'done' }
    }
    items[index] = { ...item, blocks }
    return { ...state, items }
  }
  return state
}

/** 追加一条本地提示或错误消息。 */
export function appendNotice(state: UiState, level: 'info' | 'error', content: string): UiState {
  const created = nextItemId(state)
  return {
    ...state,
    nextId: created.nextId,
    items: [...state.items, { kind: 'notice', id: created.id, level, content }]
  }
}

/** 追加一条用户消息并关闭当前助手消息组，同时保留随消息发送的图片。 */
function applyUserMessage(state: UiState, content: string, images?: ImageContentBlock[]): UiState {
  const created = nextItemId(state)
  return {
    ...state,
    nextId: created.nextId,
    items: [...state.items, { kind: 'user', id: created.id, content, images }],
    openAssistant: false,
    running: true
  }
}

/** 处理主进程推送的事件，产出新的界面状态。 */
export function reduceHostEvent(state: UiState, event: HostEvent): UiState {
  switch (event.type) {
    case 'state':
      return { ...state, appState: event.state }
    case 'run_started':
      return { ...state, running: true, openAssistant: false, statusLine: 'Running...' }
    case 'text':
      return { ...applyStreamBlock(state, 'text', event.blockId, event.delta, event.reset), running: true }
    case 'thinking':
      return { ...applyStreamBlock(state, 'thinking', event.blockId, event.delta, event.reset), running: true }
    case 'tool_call':
      return { ...applyToolCall(state, event.id, event.name, event.arguments), running: true }
    case 'tool_start':
      return { ...state, statusLine: `${event.displayName}...` }
    case 'tool_result':
      return applyToolResult(state, event.id, event.isError)
    case 'retry': {
      const delay = event.delayMs >= 1000
        ? `${(event.delayMs / 1000).toFixed(event.delayMs % 1000 === 0 ? 0 : 1)}s`
        : `${Math.round(event.delayMs)}ms`
      return {
        ...state,
        statusLine: `Retrying in ${delay} (${event.attempt}/${event.maxAttempts})...`
      }
    }
    case 'queue_changed':
      return { ...state, queued: event.queued }
    case 'user_submitted':
      return { ...applyUserMessage(state, event.content, event.images), statusLine: 'Connecting...' }
    case 'user_dequeued':
      return { ...applyUserMessage(state, event.content, event.images), statusLine: 'Running...' }
    case 'compacted': {
      const created = nextItemId(state)
      return {
        ...state,
        nextId: created.nextId,
        items: [...state.items, { kind: 'compaction', id: created.id }],
        openAssistant: false
      }
    }
    case 'run_finished':
      return { ...state, running: false, statusLine: null, approvals: [] }
    case 'sessions_changed':
      // 只用于触发会话列表刷新，界面状态本身不变。
      return state
    case 'session_changed':
      return applySessionSnapshot(state, event.session.history)
    case 'notice':
      return appendNotice(state, event.kind === 'error' ? 'error' : 'info', event.content)
    case 'approval_request':
      return { ...state, approvals: [...state.approvals, event.request] }
    case 'approval_cancel':
      return { ...state, approvals: state.approvals.filter(item => item.id !== event.id) }
  }
}

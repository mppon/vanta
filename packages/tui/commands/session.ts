import type { Session, SessionSummary } from '../../agent/session'
import { SessionSelectorComponent } from '../components/sessionSelector'
import type { SelectorFactory } from '../components/selectorHost'
import type { TuiCommand } from './types'

export interface SessionCommandActions {
  /** 返回当前 session id。 */
  currentId(): string | undefined
  /** 读取当前项目的 session 列表。 */
  list(): Promise<SessionSummary[]>
  /** 创建一个新 session。 */
  create(): Promise<Session>
  /** 恢复指定 session。 */
  resume(id: string): Promise<Session>
  /** Fork 指定或当前 session。 */
  fork(id?: string): Promise<Session>
  /** 删除指定 session，并在需要时返回新的当前 session。 */
  remove(id: string): Promise<Session | undefined>
  /** 显示交互式选择器。 */
  showSelector(create: SelectorFactory): void
  /** 应用切换后的 session。 */
  onChanged(session: Session): void
  /** 显示命令状态提示。 */
  showStatus(message: string): void
}

/** 创建 /new 命令并启动一个空 session。 */
function createSessionCommand(actions: SessionCommandActions): TuiCommand {
  return {
    name: 'new',
    description: 'Start a new session',
    /** 执行新 session 创建操作。 */
    async execute(argumentText) {
      if (argumentText.trim()) return
      actions.onChanged(await actions.create())
    }
  }
}

/** 创建 /resume 命令并支持列表选择或 session id 恢复。 */
function createResumeCommand(actions: SessionCommandActions): TuiCommand {
  return {
    name: 'resume',
    description: 'Resume a session by selecting it or entering its id',
    /** 执行显式 session 恢复操作。 */
    async execute(argumentText) {
      const id = argumentText.trim()
      if (id) {
        actions.onChanged(await actions.resume(id))
        return
      }

      const sessions = await actions.list()
      if (sessions.length === 0) {
        actions.showStatus('No saved sessions.')
        return
      }
      actions.showSelector(done => {
        const selector = new SessionSelectorComponent(
          actions.currentId(),
          sessions,
          id => {
            void actions.resume(id)
              .then(session => actions.onChanged(session))
              .catch(error => actions.showStatus(error instanceof Error ? error.message : String(error)))
              .finally(done)
          },
          done
        )
        return { component: selector, focus: selector }
      })
    }
  }
}

/** 创建 /fork 命令并复制当前或指定 session。 */
function createForkCommand(actions: SessionCommandActions): TuiCommand {
  return {
    name: 'fork',
    description: 'Fork the current session',
    /** 执行 session fork 操作。 */
    async execute(argumentText) {
      const id = argumentText.trim() || undefined
      actions.onChanged(await actions.fork(id))
    }
  }
}

/** 创建 /delete 命令并支持列表选择或 session id 删除。 */
function createDeleteCommand(actions: SessionCommandActions): TuiCommand {
  return {
    name: 'delete',
    description: 'Delete a session by selecting it or entering its id',
    /** 执行 session 删除操作。 */
    async execute(argumentText) {
      const id = argumentText.trim()
      if (id) {
        const replacement = await actions.remove(id)
        if (replacement) actions.onChanged(replacement)
        actions.showStatus(`Deleted session ${id}.`)
        return
      }

      const sessions = await actions.list()
      if (sessions.length === 0) {
        actions.showStatus('No saved sessions.')
        return
      }
      actions.showSelector(done => {
        const selector = new SessionSelectorComponent(
          actions.currentId(),
          sessions,
          id => {
            void actions.remove(id)
              .then(replacement => {
                if (replacement) actions.onChanged(replacement)
                actions.showStatus(`Deleted session ${id}.`)
              })
              .catch(error => actions.showStatus(error instanceof Error ? error.message : String(error)))
              .finally(done)
          },
          done
        )
        return { component: selector, focus: selector }
      })
    }
  }
}

/** 组装 session 相关的全部 slash commands。 */
export function createSessionCommands(actions: SessionCommandActions): TuiCommand[] {
  return [
    createSessionCommand(actions),
    createResumeCommand(actions),
    createForkCommand(actions),
    createDeleteCommand(actions)
  ]
}


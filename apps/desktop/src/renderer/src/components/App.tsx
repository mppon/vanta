import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { FolderOpen } from 'lucide-react'
import type { ImageContentBlock, PermissionApprovalChoice, SessionSummary } from 'vanta'
import type {
  AppState,
  HostError,
  McpServerSnapshot,
  SkillSnapshot,
  WorkspaceInfo,
  WorkspaceOpenResult
} from '../../../shared/ipc'
import {
  appendNotice,
  createInitialState,
  reduceHostEvent,
  type UiState
} from '@/lib/state'
import {
  applyTheme,
  loadThemePreference,
  saveThemePreference,
  type ThemePreference
} from '@/lib/theme'
import { loadSidebarCollapsed, saveSidebarCollapsed } from '@/lib/sidebar'
import { loadActiveWorkspace, saveActiveWorkspace } from '@/lib/active-workspace'
import { cn } from '@/lib/utils'
import { ApprovalDialog } from './ApprovalDialog'
import { Composer, type CommandSuggestion } from './Composer'
import { ConfirmDialog } from './ConfirmDialog'
import { Conversation } from './Conversation'
import {
  EffortPickerDialog,
  McpPanelDialog,
  ModelPickerDialog,
  PermissionPickerDialog,
  SessionPickerDialog
} from './SelectorDialogs'
import { Sidebar, type SidebarWorkspace } from './Sidebar'
import { TopBar } from './TopBar'
import { Button } from './ui/button'

const EFFORT_OPTIONS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

type DialogKind = 'model' | 'effort' | 'permission' | 'mcp' | 'sessions' | null

/** 等待二次确认的删除目标。 */
interface PendingDelete {
  path: string
  id: string
  label: string
  /** 从会话选择器发起时，确认结束后回到选择器列表。 */
  fromPicker: boolean
}

/** 等待二次确认的关闭工作区目标。 */
interface PendingClose {
  path: string
  name: string
  sessions: number
}

/** 单个已打开工作区在渲染进程保存的全部状态。 */
interface WorkspaceEntry {
  info: WorkspaceInfo
  ui: UiState
  sessions: SessionSummary[]
  skills: SkillSnapshot[]
  composerText: string
}

const EMPTY_UI: UiState = createInitialState({
  workspace: null,
  models: [],
  modelSettings: null,
  contextUsage: null,
  permissionMode: null,
  currentSessionId: null
})
const EMPTY_SESSIONS: SessionSummary[] = []
const EMPTY_SKILLS: SkillSnapshot[] = []

/** 用打开工作区得到的状态创建一份界面状态。 */
function createWorkspaceEntry(info: WorkspaceInfo, appState: AppState): WorkspaceEntry {
  return {
    info,
    ui: createInitialState(appState),
    sessions: [],
    skills: [],
    composerText: ''
  }
}

/** 桌面客户端根组件，负责连接 IPC、组织布局和分发命令。 */
export function App() {
  const [entries, setEntries] = useState<WorkspaceEntry[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [mcps, setMcps] = useState<McpServerSnapshot[]>([])
  const [hostError, setHostError] = useState<HostError | null>(null)
  const [dialog, setDialog] = useState<DialogKind>(null)
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)
  const [pendingClose, setPendingClose] = useState<PendingClose | null>(null)
  const [themePreference, setThemePreference] = useState<ThemePreference>(loadThemePreference)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(loadSidebarCollapsed)
  const refreshSignatures = useRef(new Map<string, string>())

  const activeEntry = entries.find(entry => entry.info.path === activePath) ?? null
  const workspace = activeEntry?.info ?? null
  const ui = activeEntry?.ui ?? EMPTY_UI
  const sessions = activeEntry?.sessions ?? EMPTY_SESSIONS
  const skills = activeEntry?.skills ?? EMPTY_SKILLS
  const composerText = activeEntry?.composerText ?? ''
  const running = ui.running
  const currentSessionId = ui.appState.currentSessionId

  /** 按路径更新单个工作区的界面状态。 */
  const updateEntry = useCallback((path: string, updater: (entry: WorkspaceEntry) => WorkspaceEntry) => {
    setEntries(previous => previous.map(entry => (entry.info.path === path ? updater(entry) : entry)))
  }, [])

  /** 刷新指定工作区的会话列表。 */
  const refreshSessions = useCallback(async (path: string) => {
    try {
      const list = await window.vanta.listSessions(path)
      updateEntry(path, entry => ({ ...entry, sessions: list }))
    } catch {
      // 读取失败时保留原有列表。
    }
  }, [updateEntry])

  /** 刷新指定工作区的 Skill 列表。 */
  const refreshSkills = useCallback(async (path: string) => {
    try {
      const list = await window.vanta.listSkills(path)
      updateEntry(path, entry => ({ ...entry, skills: list }))
    } catch {
      // 读取失败时保留原有列表。
    }
  }, [updateEntry])

  useEffect(() => {
    applyTheme(themePreference)
    if (themePreference !== 'system') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => applyTheme('system')
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [themePreference])

  /** 保存并立即应用新的主题偏好。 */
  const selectTheme = useCallback((preference: ThemePreference) => {
    saveThemePreference(preference)
    setThemePreference(preference)
  }, [])

  useEffect(() => {
    saveSidebarCollapsed(sidebarCollapsed)
  }, [sidebarCollapsed])

  /** 切换侧边栏展开或折叠。 */
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed(previous => !previous)
  }, [])

  useEffect(() => {
    /** 响应 Cmd/Ctrl+B 切换侧边栏。 */
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
      if (event.key.toLowerCase() !== 'b') return
      event.preventDefault()
      toggleSidebar()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleSidebar])

  useEffect(() => {
    let active = true
    void window.vanta.getState().then((state) => {
      if (!active) return
      const info = state.workspace
      if (!info) return
      setEntries(previous => (
        previous.some(entry => entry.info.path === info.path)
          ? previous.map(entry => (
            entry.info.path === info.path ? { ...entry, ui: { ...entry.ui, appState: state } } : entry
          ))
          : [...previous, createWorkspaceEntry(info, state)]
      ))
      setActivePath(previous => previous ?? info.path)
    })
    const unsubscribe = window.vanta.onEvent(({ workspace: workspacePath, event }) => {
      if (event.type === 'sessions_changed') void refreshSessions(workspacePath)
      setEntries(previous => previous.map(entry => (
        entry.info.path === workspacePath
          ? { ...entry, ui: reduceHostEvent(entry.ui, event) }
          : entry
      )))
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [refreshSessions])

  useEffect(() => {
    const preferred = loadActiveWorkspace()
    let cancelled = false
    void (async () => {
      const paths = await window.vanta.listWorkspaces()
      if (cancelled) return
      const opened: string[] = []
      let failure: HostError | null = null
      for (const path of paths) {
        if (cancelled) return
        const result = await window.vanta.openWorkspace(path)
        if (cancelled) return
        if (!result.ok) {
          if (!result.canceled) failure = result.error
          continue
        }
        const info = result.state.workspace
        if (!info) continue
        opened.push(info.path)
        setEntries(previous => (
          previous.some(entry => entry.info.path === info.path)
            ? previous
            : [...previous, createWorkspaceEntry(info, result.state)]
        ))
        void refreshSkills(info.path)
      }
      if (cancelled) return
      if (opened.length === 0) {
        if (failure) setHostError(failure)
        return
      }
      const target = preferred && opened.includes(preferred) ? preferred : opened[0]
      if (target) setActivePath(target)
    })()
    return () => {
      cancelled = true
    }
  }, [refreshSkills])

  useEffect(() => {
    saveActiveWorkspace(activePath)
  }, [activePath])

  useEffect(() => {
    for (const entry of entries) {
      const signature = `${entry.ui.appState.currentSessionId ?? ''}|${entry.ui.running}`
      if (refreshSignatures.current.get(entry.info.path) === signature) continue
      refreshSignatures.current.set(entry.info.path, signature)
      void refreshSessions(entry.info.path)
    }
    for (const path of [...refreshSignatures.current.keys()]) {
      if (!entries.some(entry => entry.info.path === path)) refreshSignatures.current.delete(path)
    }
  }, [entries, refreshSessions])

  /** 在对话流末尾追加一条提示。 */
  const notice = useCallback((level: 'info' | 'error', content: string) => {
    if (!activePath) return
    updateEntry(activePath, entry => ({ ...entry, ui: appendNotice(entry.ui, level, content) }))
  }, [activePath, updateEntry])

  /** 调用可能失败的工作区操作，并把异常转成对话中的错误提示。 */
  const guard = useCallback(async (action: () => Promise<void>) => {
    try {
      await action()
    } catch (error) {
      notice('error', error instanceof Error ? error.message : String(error))
    }
  }, [notice])

  /** 处理打开工作区的结果，成功时加入列表并切换过去。 */
  const applyOpenResult = useCallback((result: WorkspaceOpenResult) => {
    if (!result.ok) {
      if (result.canceled) return
      setHostError(result.error)
      if (activePath) {
        updateEntry(activePath, entry => ({
          ...entry,
          ui: appendNotice(entry.ui, 'error', result.error.message)
        }))
      }
      return
    }
    const info = result.state.workspace
    if (!info) return
    setHostError(null)
    setDialog(null)
    setEntries(previous => (
      previous.some(entry => entry.info.path === info.path)
        ? previous.map(entry => (
          entry.info.path === info.path
            ? { ...entry, info, ui: { ...entry.ui, appState: result.state } }
            : entry
        ))
        : [...previous, createWorkspaceEntry(info, result.state)]
    ))
    setActivePath(info.path)
    void refreshSkills(info.path)
  }, [activePath, refreshSkills, updateEntry])

  const openFolder = useCallback(async () => {
    applyOpenResult(await window.vanta.openWorkspaceFolder())
  }, [applyOpenResult])

  /** 切换当前工作区，运行中的其他工作区保持后台继续。 */
  const selectWorkspace = useCallback((path: string) => {
    setDialog(null)
    setActivePath(path)
  }, [])

  /** 校验运行状态后执行 session 相关操作。 */
  const runSessionAction = useCallback((action: (path: string) => Promise<unknown>) => {
    if (!activePath) return Promise.resolve()
    const path = activePath
    return guard(async () => {
      await action(path)
    })
  }, [activePath, guard])

  /** 更新当前工作区的输入框文本。 */
  const setComposerText = useCallback<Dispatch<SetStateAction<string>>>((value) => {
    if (!activePath) return
    updateEntry(activePath, entry => ({
      ...entry,
      composerText: typeof value === 'function' ? value(entry.composerText) : value
    }))
  }, [activePath, updateEntry])

  /** 读取并展示当前工作区的 MCP 状态。 */
  const openMcpPanel = useCallback(() => {
    if (!activePath) return
    const path = activePath
    void guard(async () => {
      setMcps(await window.vanta.getMcpStatuses(path))
      setDialog('mcp')
    })
  }, [activePath, guard])

  const commands = useMemo<CommandSuggestion[]>(() => [
    { name: 'new', description: 'Start a new session' },
    { name: 'resume', description: 'Resume a session by id or pick from the list' },
    { name: 'fork', description: 'Fork the current session' },
    { name: 'delete', description: 'Delete a session by id or pick from the list' },
    { name: 'compact', description: 'Summarize the conversation to free context' },
    { name: 'model', description: 'Select a model' },
    { name: 'effort', description: 'Select reasoning effort' },
    { name: 'permissions', description: 'Select permission mode' },
    { name: 'mcp', description: 'Show MCP server status' },
    ...skills.map(skill => ({
      name: `skill:${skill.name}`,
      description: skill.description
    }))
  ], [skills])

  /** 把文本中的图片标记对应的附件挑选出来交给主进程。 */
  const submitMessage = useCallback(async (
    text: string,
    images: ImageContentBlock[],
    target: 'steer' | 'followUp'
  ) => {
    if (!activePath) return
    const path = activePath
    await guard(async () => {
      await window.vanta.submit({ kind: 'message', text, images, target }, path)
    })
  }, [activePath, guard])

  /** 处理 slash 命令；未知命令按普通消息发送。 */
  const executeCommand = useCallback(async (raw: string): Promise<boolean> => {
    const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(raw)
    if (!match) return false
    const name = match[1] ?? ''
    const argument = (match[2] ?? '').trim()
    if (!activePath) return false
    const path = activePath

    if (name.startsWith('skill:')) {
      const skillName = name.slice('skill:'.length)
      if (!skills.some(skill => skill.name === skillName)) return false
      await guard(async () => {
        await window.vanta.submit({ kind: 'skill', skillName, text: argument, images: [], target: 'steer' }, path)
      })
      return true
    }

    switch (name) {
      case 'new':
        if (argument) return true
        await runSessionAction(target => window.vanta.createSession(target))
        return true
      case 'resume':
        if (argument) {
          await runSessionAction(target => window.vanta.resumeSession(argument, target))
        } else {
          await guard(async () => {
            await refreshSessions(path)
            setDialog('sessions')
          })
        }
        return true
      case 'fork':
        await runSessionAction(target => window.vanta.forkSession(argument || undefined, target))
        return true
      case 'delete':
        if (argument) {
          requestDelete(path, argument)
        } else {
          await guard(async () => {
            await refreshSessions(path)
            setDialog('sessions')
          })
        }
        return true
      case 'compact':
        await guard(async () => {
          const compacted = await window.vanta.compact(path)
          notice('info', compacted ? 'Context compacted.' : 'Nothing to compact.')
        })
        return true
      case 'model':
        setDialog('model')
        return true
      case 'effort':
        setDialog('effort')
        return true
      case 'permissions':
        if (argument === 'workspace' || argument === 'full') {
          await guard(async () => {
            await window.vanta.setPermissionMode(argument, path)
          })
        } else if (!argument) {
          setDialog('permission')
        } else {
          notice('error', 'Usage: /permissions [workspace|full]')
        }
        return true
      case 'mcp':
        openMcpPanel()
        return true
      default:
        return false
    }
  }, [activePath, guard, notice, openMcpPanel, refreshSessions, runSessionAction, skills])

  /** 从输入区提交内容，先尝试命令解析再按普通消息发送。 */
  const handleSubmit = useCallback(async (
    text: string,
    images: ImageContentBlock[],
    target: 'steer' | 'followUp'
  ) => {
    const trimmed = text.trim()
    if (!trimmed) return
    if (trimmed.startsWith('/')) {
      const handled = await executeCommand(trimmed)
      if (handled) return
    }
    await submitMessage(trimmed, images, target)
  }, [executeCommand, submitMessage])

  /** 把排队消息回填到输入框。 */
  const restoreQueue = useCallback(() => {
    if (!activePath) return
    const path = activePath
    void guard(async () => {
      const queued = await window.vanta.clearQueue(path)
      if (queued.length === 0) {
        notice('info', 'No queued messages to restore.')
        return
      }
      const queuedText = queued.map(message => message.content).join('\n\n')
      setComposerText(current => [queuedText, current].filter(item => item.trim()).join('\n\n'))
    })
  }, [activePath, guard, notice, setComposerText])

  /** 提交权限审批选择。 */
  const respondApproval = useCallback((choice: PermissionApprovalChoice) => {
    if (!activePath) return
    const active = activeEntry?.ui.approvals[0]
    if (!active) return
    updateEntry(activePath, entry => ({
      ...entry,
      ui: { ...entry.ui, approvals: entry.ui.approvals.slice(1) }
    }))
    void window.vanta.respondApproval(active.id, choice)
  }, [activeEntry, activePath, updateEntry])

  /** 执行模型切换并在失败时提示。 */
  const selectModel = useCallback((id: string) => {
    setDialog(null)
    if (!activePath) return
    const path = activePath
    void guard(async () => {
      await window.vanta.selectModel(id, path)
    })
  }, [activePath, guard])

  /** 执行思考强度切换并在失败时提示。 */
  const selectEffort = useCallback((effort: typeof EFFORT_OPTIONS[number]) => {
    setDialog(null)
    if (!activePath) return
    const path = activePath
    void guard(async () => {
      await window.vanta.setEffort(effort, path)
    })
  }, [activePath, guard])

  /** 执行权限模式切换并在失败时提示。 */
  const selectPermissionMode = useCallback((mode: 'workspace' | 'full') => {
    setDialog(null)
    if (!activePath) return
    const path = activePath
    void guard(async () => {
      await window.vanta.setPermissionMode(mode, path)
    })
  }, [activePath, guard])

  /** 在指定工作区新建会话并切换过去。 */
  const newSessionAt = useCallback((path: string) => {
    setDialog(null)
    setActivePath(path)
    void guard(async () => {
      await window.vanta.createSession(path)
    })
  }, [guard])

  /** 切换工作区并恢复其中的指定会话。 */
  const resumeAt = useCallback((path: string, id: string) => {
    setDialog(null)
    setActivePath(path)
    void guard(async () => {
      await window.vanta.resumeSession(id, path)
    })
  }, [guard])

  /** Fork 指定工作区下的会话。 */
  const forkAt = useCallback((path: string, id: string) => {
    void guard(async () => {
      await window.vanta.forkSession(id, path)
    })
  }, [guard])

  /** 取出会话在确认弹窗里展示的名称或预览文本。 */
  const describeSession = useCallback((path: string, id: string): string => {
    const entry = entries.find(item => item.info.path === path)
    const session = entry?.sessions.find(item => item.id === id)
    return session?.title || session?.preview || id
  }, [entries])

  /** 打开删除确认弹窗，确认前不执行删除。 */
  const requestDelete = useCallback((path: string, id: string, fromPicker = false) => {
    setPendingDelete({ path, id, label: describeSession(path, id), fromPicker })
  }, [describeSession])

  /** 关闭删除确认弹窗，从选择器发起时回到会话列表。 */
  const cancelDelete = useCallback(() => {
    const target = pendingDelete
    setPendingDelete(null)
    if (target?.fromPicker) setDialog('sessions')
  }, [pendingDelete])

  /** 用户确认后执行删除并刷新会话列表，从选择器发起时回到会话列表。 */
  const confirmDelete = useCallback(() => {
    const target = pendingDelete
    if (!target) return
    setPendingDelete(null)
    if (target.fromPicker) setDialog('sessions')
    void guard(async () => {
      await window.vanta.deleteSession(target.id, target.path)
      // 删除非当前会话不会触发会话切换事件，这里主动刷新列表避免残留旧条目。
      await refreshSessions(target.path)
    })
  }, [guard, pendingDelete, refreshSessions])

  /** 请求删除指定工作区下的会话。 */
  const deleteAt = useCallback((path: string, id: string) => {
    requestDelete(path, id)
  }, [requestDelete])

  /** 打开关闭工作区确认弹窗，确认前不释放实例也不改配置。 */
  const requestCloseWorkspace = useCallback((path: string) => {
    const entry = entries.find(item => item.info.path === path)
    if (!entry || entry.ui.running) return
    setPendingClose({ path, name: entry.info.name, sessions: entry.sessions.length })
  }, [entries])

  /** 关闭工作区确认弹窗。 */
  const cancelCloseWorkspace = useCallback(() => {
    setPendingClose(null)
  }, [])

  /** 用户确认后关闭工作区：从列表移除并释放实例，已有会话保留在磁盘上。 */
  const confirmCloseWorkspace = useCallback(() => {
    const target = pendingClose
    if (!target) return
    setPendingClose(null)
    const path = target.path
    void guard(async () => {
      await window.vanta.removeWorkspace(path)
      refreshSignatures.current.delete(path)
      const remaining = entries.filter(entry => entry.info.path !== path)
      setEntries(remaining)
      setActivePath(previous => (previous === path ? remaining[0]?.info.path ?? null : previous))
      setDialog(null)
      setPendingDelete(previous => (previous?.path === path ? null : previous))
    })
  }, [entries, guard, pendingClose])

  const sidebarWorkspaces = useMemo<SidebarWorkspace[]>(() => entries.map(entry => ({
    path: entry.info.path,
    name: entry.info.name,
    running: entry.ui.running,
    approvals: entry.ui.approvals.length,
    currentId: entry.ui.appState.currentSessionId ?? null,
    sessions: entry.sessions
  })), [entries])

  const activeSession = sessions.find(session => session.id === currentSessionId)
  const sessionTitle = activeSession?.title || activeSession?.preview || 'New session'

  return (
    <div className="flex h-full bg-background text-foreground">
      <div
        aria-hidden={sidebarCollapsed}
        className={cn(
          'shrink-0 overflow-hidden transition-[width] duration-200',
          sidebarCollapsed ? 'pointer-events-none w-0' : 'w-64'
        )}
      >
        <Sidebar
          workspaces={sidebarWorkspaces}
          activePath={activePath}
          onSelectWorkspace={selectWorkspace}
          onAddWorkspace={() => void openFolder()}
          onNewSession={newSessionAt}
          onCloseWorkspace={requestCloseWorkspace}
          onResume={resumeAt}
          onFork={forkAt}
          onDelete={deleteAt}
        />
      </div>

      <main className="flex min-w-0 flex-1 flex-col">
        {workspace ? (
          <>
            <TopBar
              appState={ui.appState}
              workspaceName={workspace.name}
              sessionTitle={sessionTitle}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={toggleSidebar}
              themePreference={themePreference}
              onSelectTheme={selectTheme}
              onOpenEffortPicker={() => setDialog('effort')}
              onOpenMcpPanel={openMcpPanel}
              onSelectModel={selectModel}
              onSelectEffort={selectEffort}
              onSelectPermissionMode={selectPermissionMode}
            />

            <Conversation items={ui.items} running={running} statusLine={ui.statusLine} historyVersion={ui.historyVersion} />

            <Composer
              key={activePath ?? 'none'}
              text={composerText}
              onTextChange={setComposerText}
              running={running}
              queued={ui.queued}
              commands={commands}
              onSubmit={handleSubmit}
              onAbort={() => {
                if (!activePath) return
                const path = activePath
                void guard(async () => {
                  await window.vanta.abort(path)
                })
              }}
              onRestoreQueue={restoreQueue}
              onNotice={notice}
            />
          </>
        ) : (
          <>
            <header className="drag-region flex h-11 shrink-0 items-center border-b border-border" />
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-sm font-medium text-foreground">No workspace open</p>
              <p className="max-w-sm text-xs leading-relaxed text-muted">
                Add a folder to start working. Sessions, tools and permissions are scoped to each workspace.
              </p>
              {hostError && (
                <div className="w-full max-w-sm rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-left text-xs text-danger">
                  <p>{hostError.message}</p>
                  {hostError.code === 'no_model' && hostError.configPath && (
                    <p className="mt-1 font-mono text-[11px] opacity-80">{hostError.configPath}</p>
                  )}
                </div>
              )}
              <Button className="mt-1 gap-2" onClick={() => void openFolder()}>
                <FolderOpen className="h-4 w-4" />
                Add workspace folder
              </Button>
            </div>
          </>
        )}
      </main>

      <ApprovalDialog
        request={ui.approvals[0] ?? null}
        remaining={Math.max(0, ui.approvals.length - 1)}
        onRespond={respondApproval}
      />

      <ModelPickerDialog
        open={dialog === 'model'}
        models={ui.appState.models}
        currentId={ui.appState.modelSettings?.id ?? null}
        onSelect={selectModel}
        onClose={() => setDialog(null)}
      />

      <EffortPickerDialog
        open={dialog === 'effort'}
        current={ui.appState.modelSettings?.reasoningEffort ?? 'medium'}
        options={EFFORT_OPTIONS}
        onSelect={selectEffort}
        onClose={() => setDialog(null)}
      />

      <PermissionPickerDialog
        open={dialog === 'permission'}
        current={ui.appState.permissionMode ?? 'workspace'}
        onSelect={selectPermissionMode}
        onClose={() => setDialog(null)}
      />

      <McpPanelDialog
        open={dialog === 'mcp'}
        statuses={mcps}
        onClose={() => setDialog(null)}
      />

      <SessionPickerDialog
        open={dialog === 'sessions'}
        sessions={sessions}
        currentId={currentSessionId}
        onResume={(id) => {
          setDialog(null)
          void runSessionAction(path => window.vanta.resumeSession(id, path))
        }}
        onFork={(id) => {
          setDialog(null)
          void runSessionAction(path => window.vanta.forkSession(id, path))
        }}
        onDelete={(id) => {
          if (!activePath) return
          setDialog(null)
          requestDelete(activePath, id, true)
        }}
        onClose={() => setDialog(null)}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete session"
        description={pendingDelete
          ? `This will permanently delete “${pendingDelete.label}”. This cannot be undone.`
          : ''}
        confirmLabel="Delete"
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
      />

      <ConfirmDialog
        open={pendingClose !== null}
        title="Close workspace"
        description={pendingClose
          ? `“${pendingClose.name}” will be removed from the workspace list. Its ${pendingClose.sessions} session${pendingClose.sessions === 1 ? '' : 's'} stay on disk and show up again when you reopen this folder.`
          : ''}
        confirmLabel="Close workspace"
        confirmVariant="default"
        onConfirm={confirmCloseWorkspace}
        onCancel={cancelCloseWorkspace}
      />
    </div>
  )
}

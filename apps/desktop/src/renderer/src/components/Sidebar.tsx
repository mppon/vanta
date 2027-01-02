import { useState } from 'react'
import {
  ChevronRight,
  FolderOpen,
  FolderPlus,
  GitFork,
  Loader2,
  MessageSquare,
  Plus,
  Trash2,
  X
} from 'lucide-react'
import type { SessionSummary } from 'vanta'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'

/** 侧边栏里展示的工作区条目，包含其会话列表。 */
export interface SidebarWorkspace {
  path: string
  name: string
  running: boolean
  approvals: number
  currentId: string | null
  sessions: readonly SessionSummary[]
}

interface SidebarProps {
  workspaces: readonly SidebarWorkspace[]
  activePath: string | null
  onSelectWorkspace: (path: string) => void
  onAddWorkspace: () => void
  onNewSession: (path: string) => void
  onCloseWorkspace: (path: string) => void
  onResume: (path: string, id: string) => void
  onFork: (path: string, id: string) => void
  onDelete: (path: string, id: string) => void
}

/** 把时间戳格式化成相对时间，供会话列表展示。 */
function formatRelativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return 'just now'
  if (diff < hour) return `${Math.floor(diff / minute)}m ago`
  if (diff < day) return `${Math.floor(diff / hour)}h ago`
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`
  return new Date(timestamp).toLocaleDateString()
}

/** 左侧栏：工作区与会话的树状列表，会话挂在各自工作区下面。 */
export function Sidebar({
  workspaces,
  activePath,
  onSelectWorkspace,
  onAddWorkspace,
  onNewSession,
  onCloseWorkspace,
  onResume,
  onFork,
  onDelete
}: SidebarProps) {
  const [hoveredSession, setHoveredSession] = useState<string | null>(null)
  const [hoveredWorkspace, setHoveredWorkspace] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())

  /** 展开或收起指定工作区下的会话列表。 */
  const toggleWorkspace = (path: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }

  /** 在指定工作区下新建会话前先确保它是展开的。 */
  const createSessionIn = (path: string) => {
    setCollapsed((previous) => {
      if (!previous.has(path)) return previous
      const next = new Set(previous)
      next.delete(path)
      return next
    })
    onNewSession(path)
  }

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-border bg-panel/60">
      <div className="drag-region flex h-11 items-center px-3" />

      <div className="flex items-center justify-between px-4 pb-1 pt-1 text-[11px] uppercase tracking-wide text-muted">
        <span>Workspaces</span>
        <Button
          variant="ghost"
          size="icon-sm"
          className="no-drag"
          onClick={onAddWorkspace}
          title="Add workspace folder"
        >
          <FolderPlus className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {workspaces.length === 0 && (
          <p className="px-2 py-3 text-xs text-muted">No workspaces yet.</p>
        )}
        <ul className="space-y-0.5">
          {workspaces.map((workspace) => {
            const active = workspace.path === activePath
            const expanded = !collapsed.has(workspace.path)
            const hovered = hoveredWorkspace === workspace.path
            return (
              <li key={workspace.path}>
                <div
                  onMouseEnter={() => setHoveredWorkspace(workspace.path)}
                  onMouseLeave={() => setHoveredWorkspace(null)}
                  className={cn(
                    'flex h-7 items-center gap-1 rounded-md px-1.5 text-xs transition-colors',
                    active ? 'bg-elevated text-foreground' : 'text-muted hover:bg-elevated/70 hover:text-foreground'
                  )}
                >
                  <button
                    type="button"
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted hover:text-foreground"
                    onClick={() => toggleWorkspace(workspace.path)}
                    title={expanded ? 'Collapse sessions' : 'Expand sessions'}
                  >
                    <ChevronRight
                      className={cn(
                        'h-3 w-3 transition-transform duration-200 ease-out',
                        expanded && 'rotate-90'
                      )}
                    />
                  </button>
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    onClick={() => {
                      onSelectWorkspace(workspace.path)
                      if (!expanded) toggleWorkspace(workspace.path)
                    }}
                    title={workspace.path}
                  >
                    <FolderOpen className={cn('h-3.5 w-3.5 shrink-0', active && 'text-accent')} />
                    <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
                    {workspace.running && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-accent" />}
                    {workspace.approvals > 0 && (
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                        title="Waiting for approval"
                      />
                    )}
                  </button>
                  {hovered && (
                    <span className="flex shrink-0 items-center gap-0.5">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="h-5 w-5 shrink-0"
                        title={workspace.running ? 'Wait for the current run to finish' : 'New session in this workspace'}
                        disabled={workspace.running}
                        onClick={() => createSessionIn(workspace.path)}
                      >
                        <Plus className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="h-5 w-5 shrink-0"
                        title={workspace.running ? 'Wait for the current run to finish' : 'Close workspace (keeps sessions)'}
                        disabled={workspace.running}
                        onClick={() => onCloseWorkspace(workspace.path)}
                      >
                        <X className="h-3 w-3" />
                      </Button>
                    </span>
                  )}
                </div>

                <div
                  className={cn(
                    'grid transition-[grid-template-rows,opacity] duration-200 ease-out',
                    expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                  )}
                  inert={!expanded}
                >
                  <div className="min-h-0 overflow-hidden">
                    <div className="ml-3 pl-2">
                      {workspace.sessions.length === 0 && (
                        <p className="py-1.5 pl-2 text-[11px] text-muted/80">No sessions yet.</p>
                      )}
                      <ul className="space-y-0.5 py-0.5">
                        {workspace.sessions.map((session) => {
                          const isCurrent = session.id === workspace.currentId
                          const title = session.title || session.preview || 'Untitled session'
                          const blocked = workspace.running && !isCurrent
                          return (
                            <li
                              key={session.id}
                              onMouseEnter={() => setHoveredSession(session.id)}
                              onMouseLeave={() => setHoveredSession(null)}
                              className={cn(
                                'group flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors',
                                isCurrent
                                  ? 'bg-elevated text-foreground'
                                  : 'text-muted hover:bg-elevated/70 hover:text-foreground'
                              )}
                            >
                              <button
                                type="button"
                                className="flex min-w-0 flex-1 items-start gap-2 text-left"
                                onClick={() => onResume(workspace.path, session.id)}
                                disabled={blocked}
                                title={blocked ? 'Cannot switch session while the agent is running' : title}
                              >
                                <MessageSquare
                                  className={cn(
                                    'mt-0.5 h-3 w-3 shrink-0',
                                    isCurrent && active && 'text-accent'
                                  )}
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate">{title}</span>
                                  <span className="block truncate text-[11px] text-muted">
                                    {formatRelativeTime(session.updatedAt)}
                                  </span>
                                </span>
                              </button>
                              {hoveredSession === session.id && !workspace.running && (
                                <span className="flex shrink-0 items-center gap-0.5">
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    title="Fork session"
                                    onClick={() => onFork(workspace.path, session.id)}
                                  >
                                    <GitFork className="h-3 w-3" />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    title="Delete session"
                                    onClick={() => onDelete(workspace.path, session.id)}
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </Button>
                                </span>
                              )}
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
    </aside>
  )
}

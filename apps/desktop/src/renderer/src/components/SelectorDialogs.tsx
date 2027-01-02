import { Check } from 'lucide-react'
import type { ModelInfo, SessionSummary } from 'vanta'
import type { McpServerSnapshot } from '../../../shared/ipc'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog'

interface ModelPickerProps {
  open: boolean
  models: readonly ModelInfo[]
  currentId: string | null
  onSelect: (id: string) => void
  onClose: () => void
}

/** 模型选择对话框，展示模型标识和协议。 */
export function ModelPickerDialog({ open, models, currentId, onSelect, onClose }: ModelPickerProps) {
  return (
    <Dialog open={open} onOpenChange={value => !value && onClose()}>
      <DialogContent>
        <DialogTitle>Select model</DialogTitle>
        <DialogDescription className="mt-1">Switching models is disabled while a task is running.</DialogDescription>
        <div className="mt-4 space-y-1">
          {models.map(model => (
            <button
              key={model.id}
              type="button"
              onClick={() => onSelect(model.id)}
              className={cn(
                'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-xs transition-colors hover:bg-elevated',
                model.id === currentId && 'bg-elevated'
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-foreground">{model.model}</span>
                <span className="block truncate text-[11px] text-muted">{model.id} · {model.protocol}</span>
              </span>
              {model.id === currentId && <Check className="h-3.5 w-3.5 text-accent" />}
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}

interface EffortPickerProps {
  open: boolean
  current: string
  options: readonly string[]
  onSelect: (effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max') => void
  onClose: () => void
}

/** 思考强度选择对话框。 */
export function EffortPickerDialog({ open, current, options, onSelect, onClose }: EffortPickerProps) {
  return (
    <Dialog open={open} onOpenChange={value => !value && onClose()}>
      <DialogContent>
        <DialogTitle>Reasoning effort</DialogTitle>
        <DialogDescription className="mt-1">How much reasoning the model spends before replying.</DialogDescription>
        <div className="mt-4 space-y-1">
          {options.map(effort => (
            <button
              key={effort}
              type="button"
              onClick={() => onSelect(effort as 'low' | 'medium' | 'high' | 'xhigh' | 'max')}
              className={cn(
                'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-xs capitalize transition-colors hover:bg-elevated',
                effort === current && 'bg-elevated'
              )}
            >
              <span className="flex-1">{effort}</span>
              {effort === current && <Check className="h-3.5 w-3.5 text-accent" />}
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}

interface PermissionPickerProps {
  open: boolean
  current: string
  onSelect: (mode: 'workspace' | 'full') => void
  onClose: () => void
}

/** 权限模式选择对话框。 */
export function PermissionPickerDialog({ open, current, onSelect, onClose }: PermissionPickerProps) {
  return (
    <Dialog open={open} onOpenChange={value => !value && onClose()}>
      <DialogContent>
        <DialogTitle>Permission mode</DialogTitle>
        <DialogDescription className="mt-1">Workspace restricts changes to the current project directory.</DialogDescription>
        <div className="mt-4 space-y-1">
          {(['workspace', 'full'] as const).map(mode => (
            <button
              key={mode}
              type="button"
              onClick={() => onSelect(mode)}
              className={cn(
                'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-xs transition-colors hover:bg-elevated',
                mode === current && 'bg-elevated'
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block capitalize text-foreground">{mode}</span>
                <span className="block text-[11px] text-muted">
                  {mode === 'workspace' ? 'Only paths inside the workspace' : 'Any path on this machine'}
                </span>
              </span>
              {mode === current && <Check className="h-3.5 w-3.5 text-accent" />}
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}

interface McpPanelProps {
  open: boolean
  statuses: readonly McpServerSnapshot[]
  onClose: () => void
}

/** 只读的 MCP 服务状态面板。 */
export function McpPanelDialog({ open, statuses, onClose }: McpPanelProps) {
  return (
    <Dialog open={open} onOpenChange={value => !value && onClose()}>
      <DialogContent>
        <DialogTitle>MCP servers</DialogTitle>
        <DialogDescription className="mt-1">Connection state discovered when the workspace opened.</DialogDescription>
        <div className="mt-4 space-y-2">
          {statuses.length === 0 && <p className="text-xs text-muted">No MCP servers configured.</p>}
          {statuses.map(status => (
            <div key={status.name} className="rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-medium text-foreground">{status.name}</span>
                <span className="ml-auto text-[11px] text-muted">{status.state}</span>
              </div>
              {status.error && <p className="mt-1 text-[11px] text-danger">{status.error}</p>}
              {status.tools.length > 0 && (
                <p className="mt-1 truncate text-[11px] text-muted">{status.tools.length} tools</p>
              )}
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}

interface SessionPickerProps {
  open: boolean
  sessions: readonly SessionSummary[]
  currentId: string | null
  onResume: (id: string) => void
  onFork: (id: string) => void
  onDelete: (id: string) => void
  onClose: () => void
}

/** 会话选择对话框，支持恢复、Fork 和删除。 */
export function SessionPickerDialog({
  open,
  sessions,
  currentId,
  onResume,
  onFork,
  onDelete,
  onClose
}: SessionPickerProps) {
  return (
    <Dialog open={open} onOpenChange={value => !value && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogTitle>Sessions</DialogTitle>
        <DialogDescription className="mt-1">Switch, fork or delete sessions in this workspace.</DialogDescription>
        <div className="mt-4 max-h-80 space-y-1 overflow-y-auto">
          {sessions.length === 0 && <p className="text-xs text-muted">No saved sessions.</p>}
          {sessions.map(session => (
            <div key={session.id} className="flex items-center gap-2 rounded-md px-3 py-2 text-xs hover:bg-elevated">
              <button
                type="button"
                className="min-w-0 flex-1 text-left"
                onClick={() => onResume(session.id)}
              >
                <span className="block truncate text-foreground">
                  {session.title || session.preview || 'Untitled session'}
                </span>
                <span className="block truncate text-[11px] text-muted">{session.id}</span>
              </button>
              {session.id === currentId && <span className="text-[11px] text-accent">current</span>}
              <Button variant="ghost" size="sm" className="h-6 px-2" onClick={() => onFork(session.id)}>Fork</Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-danger hover:text-danger"
                onClick={() => onDelete(session.id)}
              >
                Delete
              </Button>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}

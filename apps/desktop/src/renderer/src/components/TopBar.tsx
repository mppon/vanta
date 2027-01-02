import {
  Brain,
  ChevronDown,
  Cpu,
  Gauge,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Server,
  Shield,
  Sun
} from 'lucide-react'
import type { AppState } from '../../../shared/ipc'
import { cn } from '@/lib/utils'
import type { ThemePreference } from '@/lib/theme'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from './ui/dropdown-menu'

interface TopBarProps {
  appState: AppState
  workspaceName: string
  sessionTitle: string
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  themePreference: ThemePreference
  onSelectTheme: (preference: ThemePreference) => void
  onOpenEffortPicker: () => void
  onOpenMcpPanel: () => void
  onSelectModel: (id: string) => void
  onSelectEffort: (effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max') => void
  onSelectPermissionMode: (mode: 'workspace' | 'full') => void
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const PERMISSION_MODES = ['workspace', 'full'] as const

const SIDEBAR_SHORTCUT = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac') ? '⌘B' : 'Ctrl+B'

/** 顶栏：展示当前会话标题、模型、重试强度、权限模式和上下文占用。 */
export function TopBar({
  appState,
  workspaceName,
  sessionTitle,
  sidebarCollapsed,
  onToggleSidebar,
  themePreference,
  onSelectTheme,
  onOpenEffortPicker,
  onOpenMcpPanel,
  onSelectModel,
  onSelectEffort,
  onSelectPermissionMode
}: TopBarProps) {
  const usage = appState.contextUsage
  const settings = appState.modelSettings
  const percent = usage ? Math.min(100, usage.percent) : 0

  return (
    <header className="drag-region flex h-11 shrink-0 items-center gap-3 border-b border-border px-4">
      {/* 侧边栏展开时窗口控制按钮被它挡住，收起后才需要给红绿灯留出位置。 */}
      <div className={cn('no-drag flex shrink-0 items-center', sidebarCollapsed && 'ml-20')}>
        <Button
          variant="ghost"
          size="icon"
          onClick={onToggleSidebar}
          title={`${sidebarCollapsed ? 'Show' : 'Hide'} sidebar (${SIDEBAR_SHORTCUT})`}
        >
          {sidebarCollapsed
            ? <PanelLeftOpen className="h-3.5 w-3.5" />
            : <PanelLeftClose className="h-3.5 w-3.5" />}
        </Button>
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
        <span className="shrink-0 font-medium text-foreground">{workspaceName}</span>
        <span className="shrink-0 text-muted/60">/</span>
        <span className="truncate text-muted">{sessionTitle}</span>
      </div>

      <div className="no-drag flex items-center gap-1.5">
        {usage && (
          <span
            className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-muted"
            title={`${usage.tokens} tokens · cache hit ${usage.cacheHitPercent}%`}
          >
            <Gauge className="h-3.5 w-3.5" />
            <span className="relative h-1.5 w-16 overflow-hidden rounded-full bg-border">
              <span
                className="absolute inset-y-0 left-0 rounded-full bg-accent"
                style={{ width: `${percent}%` }}
              />
            </span>
            <span>{usage.percent}%</span>
            <span className="text-muted/70">· cache {usage.cacheHitPercent}%</span>
          </span>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" title="Select model">
              <Cpu className="h-3.5 w-3.5" />
              <span className="max-w-40 truncate">{settings?.model ?? 'No model'}</span>
              <ChevronDown className="h-3 w-3 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
            <DropdownMenuLabel>Model</DropdownMenuLabel>
            {appState.models.map(model => (
              <DropdownMenuItem
                key={model.id}
                selected={settings?.id === model.id}
                onSelect={() => onSelectModel(model.id)}
              >
                <span title={`${model.id} · ${model.protocol}`}>{model.model}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" title="Reasoning effort">
              <Brain className="h-3.5 w-3.5" />
              <span className="capitalize">{settings?.reasoningEffort ?? 'medium'}</span>
              <ChevronDown className="h-3 w-3 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Reasoning effort</DropdownMenuLabel>
            {EFFORTS.map(effort => (
              <DropdownMenuItem
                key={effort}
                selected={settings?.reasoningEffort === effort}
                onSelect={() => onSelectEffort(effort)}
              >
                <span className="capitalize">{effort}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onOpenEffortPicker}>
              All effort levels
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" title="Permission mode">
              <Shield className="h-3.5 w-3.5" />
              <span className="capitalize">{appState.permissionMode ?? 'workspace'}</span>
              <ChevronDown className="h-3 w-3 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Permission mode</DropdownMenuLabel>
            {PERMISSION_MODES.map(mode => (
              <DropdownMenuItem
                key={mode}
                selected={(appState.permissionMode ?? 'workspace') === mode}
                onSelect={() => onSelectPermissionMode(mode)}
              >
                <span className="capitalize">{mode}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <Button variant="ghost" size="icon" onClick={onOpenMcpPanel} title="MCP servers">
          <Server className="h-3.5 w-3.5" />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" title="Appearance">
              {themePreference === 'light'
                ? <Sun className="h-3.5 w-3.5" />
                : themePreference === 'dark'
                  ? <Moon className="h-3.5 w-3.5" />
                  : <Monitor className="h-3.5 w-3.5" />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Appearance</DropdownMenuLabel>
            <DropdownMenuItem selected={themePreference === 'system'} onSelect={() => onSelectTheme('system')}>
              <span className="flex items-center gap-2"><Monitor className="h-3.5 w-3.5" />System</span>
            </DropdownMenuItem>
            <DropdownMenuItem selected={themePreference === 'light'} onSelect={() => onSelectTheme('light')}>
              <span className="flex items-center gap-2"><Sun className="h-3.5 w-3.5" />Light</span>
            </DropdownMenuItem>
            <DropdownMenuItem selected={themePreference === 'dark'} onSelect={() => onSelectTheme('dark')}>
              <span className="flex items-center gap-2"><Moon className="h-3.5 w-3.5" />Dark</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  )
}

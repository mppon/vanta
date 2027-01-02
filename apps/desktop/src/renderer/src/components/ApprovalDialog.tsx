import type { PermissionApprovalChoice } from 'vanta'
import type { ApprovalRequestPayload } from '../../../shared/ipc'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from './ui/dialog'

interface ApprovalDialogProps {
  request: ApprovalRequestPayload | null
  remaining: number
  onRespond: (choice: PermissionApprovalChoice) => void
}

/** 把权限动作转换成界面展示的英文标签。 */
function actionLabel(action: ApprovalRequestPayload['action']): string {
  switch (action) {
    case 'read':
      return 'Read'
    case 'write':
      return 'Write'
    case 'execute':
      return 'Execute'
    default:
      return 'Tool access'
  }
}

/** 工具权限审批弹窗，展示工具、动作、原因与路径并提供三个选项。 */
export function ApprovalDialog({ request, remaining, onRespond }: ApprovalDialogProps) {
  if (!request) return null

  return (
    <Dialog open onOpenChange={(open) => {
      if (!open) onRespond('deny')
    }}>
      <DialogContent hideClose className="max-w-lg">
        <DialogTitle>Permission required</DialogTitle>
        <DialogDescription className="mt-1">
          {request.displayName} wants to run a {actionLabel(request.action).toLowerCase()} operation.
          {remaining > 0 && ` ${remaining} more request${remaining > 1 ? 's' : ''} waiting.`}
        </DialogDescription>

        <dl className="mt-4 space-y-1.5 rounded-lg border border-border/70 bg-background/60 p-3 text-xs">
          <div className="flex gap-2">
            <dt className="w-16 shrink-0 text-muted">Tool</dt>
            <dd className="text-foreground">{request.displayName}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-16 shrink-0 text-muted">Mode</dt>
            <dd className="capitalize text-foreground">{request.mode}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-16 shrink-0 text-muted">Action</dt>
            <dd className="text-foreground">{actionLabel(request.action)}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-16 shrink-0 text-muted">Reason</dt>
            <dd className="text-foreground">{request.reason}</dd>
          </div>
          {request.paths.length > 0 && (
            <div className="flex gap-2">
              <dt className="w-16 shrink-0 text-muted">Paths</dt>
              <dd className="min-w-0 space-y-1 font-mono text-[11px] text-foreground">
                {request.paths.map(path => (
                  <div key={path} className="break-all">{path}</div>
                ))}
              </dd>
            </div>
          )}
        </dl>

        <DialogFooter>
          <Button variant="outline" onClick={() => onRespond('deny')}>Deny</Button>
          <Button variant="secondary" onClick={() => onRespond('allow_session')}>Allow for this session</Button>
          <Button onClick={() => onRespond('allow_once')}>Allow once</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

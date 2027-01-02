import type { ReactNode } from 'react'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from './ui/dialog'

interface ConfirmDialogProps {
  open: boolean
  title: string
  description: ReactNode
  confirmLabel: string
  /** 确认按钮样式，破坏性操作默认为 danger。 */
  confirmVariant?: 'danger' | 'default'
  onConfirm: () => void
  onCancel: () => void
}

/** 危险操作前的二次确认弹窗，确认后才执行回调。 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  confirmVariant = 'danger',
  onConfirm,
  onCancel
}: ConfirmDialogProps) {
  if (!open) return null

  return (
    <Dialog open onOpenChange={(next) => {
      if (!next) onCancel()
    }}>
      <DialogContent className="max-w-sm">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription asChild>
          <div className="mt-1 break-words leading-relaxed">{description}</div>
        </DialogDescription>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button variant={confirmVariant} onClick={onConfirm}>{confirmLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

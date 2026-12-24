import { useEffect, useId, useRef } from 'react'
import type { ReactNode } from 'react'
import { IconButton } from './Button.js'
import { ErrorBanner } from './Feedback.js'

export interface ModalProps {
  open: boolean
  title: string
  onClose?: () => void
  children?: ReactNode
  footer?: ReactNode
  wide?: boolean
  error?: unknown
  /** 关闭按钮的 aria-label 与标题。 */
  closeLabel?: string
}

/** 轻量模态框：固定遮罩 + role=dialog，Esc 关闭，点击遮罩关闭。 */
export function Modal({ open, title, onClose, children, footer, wide, error, closeLabel = '关闭' }: ModalProps) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement | null>(null)
  // 用 ref 持有最新 onClose：避免父组件每次重渲染（如输入时）都重建监听并把焦点抢回弹窗。
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusables = (): HTMLElement[] =>
      dialog
        ? Array.from(
            dialog.querySelectorAll<HTMLElement>(
              'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          ).filter((el) => el.getAttribute('aria-hidden') !== 'true')
        : []
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current?.()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        event.preventDefault()
        dialog?.focus()
        return
      }
      const first = items[0]!
      const last = items[items.length - 1]!
      const active = document.activeElement
      if (event.shiftKey) {
        if (active === first || !dialog?.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || !dialog?.contains(active)) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    const timer = window.setTimeout(() => {
      // 初始焦点：优先正文输入控件，其次底部操作按钮，最后弹窗本身（避免直接落到关闭图标）。
      const preferred =
        dialog?.querySelector<HTMLElement>(
          '.modal-body input:not([disabled]), .modal-body textarea:not([disabled]), .modal-body select:not([disabled])',
        ) ??
        dialog?.querySelector<HTMLElement>('.modal-actions .btn:not([disabled])') ??
        focusables()[0] ??
        dialog
      preferred?.focus?.()
    }, 0)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.clearTimeout(timer)
      // 关闭后把焦点还给触发弹窗的控件（仍在 DOM 时）。
      if (previous && document.contains(previous)) previous.focus?.()
    }
  }, [open])

  if (!open) return null

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.()
      }}
    >
      <div
        ref={dialogRef}
        className={`modal ${wide ? 'wide' : ''}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          {onClose ? <IconButton icon="close" label={closeLabel} onClick={onClose} /> : null}
        </div>
        <div className="modal-body">
          {error ? <ErrorBanner error={error} /> : null}
          {children}
        </div>
        {footer ? <div className="modal-actions">{footer}</div> : null}
      </div>
    </div>
  )
}

export interface ConfirmDialogProps {
  open: boolean
  title: string
  children?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  onConfirm: () => void
  onCancel: () => void
  busy?: boolean
  danger?: boolean
  error?: unknown
  confirmDisabled?: boolean
}

/** 二次确认弹窗：用于取消运行、解绑工作区、全部忽略审查意见等。 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel = '取消',
  onConfirm,
  onCancel,
  busy = false,
  danger = false,
  error,
  confirmDisabled = false,
}: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={busy ? undefined : onCancel}
      error={error}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'danger-solid' : 'primary'}`}
            onClick={onConfirm}
            disabled={busy || confirmDisabled}
          >
            {busy ? <span className="spinner" aria-hidden="true" /> : null}
            <span>{confirmLabel}</span>
          </button>
        </>
      }
    >
      {children}
    </Modal>
  )
}

import type { ReactNode } from 'react'
import { ApiError, describeError } from '../transport/api.js'
import { Icon } from './icons.js'
import type { IconName } from './icons.js'

export function Spinner({ label = '加载中', size = 'md' }: { label?: string; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={`spinner size-${size}`} role="status" aria-label={label}>
      <span className="sr-only">{label}</span>
    </span>
  )
}

export function LoadingBlock({ label = '加载中…' }: { label?: string }) {
  return (
    <div className="loading-block" role="status" aria-live="polite">
      <Spinner label={label} />
      <span>{label}</span>
    </div>
  )
}

export interface EmptyStateProps {
  icon?: IconName
  title: string
  children?: ReactNode
  action?: ReactNode
  compact?: boolean
}

export function EmptyState({ icon = 'info', title, children, action, compact }: EmptyStateProps) {
  return (
    <div className={`empty-state ${compact ? 'compact' : ''}`.trim()}>
      <span className="empty-icon" aria-hidden="true">
        <Icon name={icon} />
      </span>
      <p className="empty-title">{title}</p>
      {children ? <div className="empty-desc">{children}</div> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  )
}

export interface ErrorBannerProps {
  error: unknown
  title?: string
  onRetry?: () => void
  retryLabel?: string
  compact?: boolean
}

/** 可读错误条：展示 message、错误码与 requestId，409 等冲突可重试/自动刷新。 */
export function ErrorBanner({ error, title = '操作未完成', onRetry, retryLabel = '重试', compact }: ErrorBannerProps) {
  if (!error) return null
  const apiError = error instanceof ApiError ? error : null
  const message = apiError ? apiError.message : error instanceof Error ? error.message : typeof error === 'string' ? error : describeError(error)
  const code = apiError?.code
  const requestId = apiError?.requestId
  const retryable = apiError?.retryable ?? false
  return (
    <div className={`error-banner ${compact ? 'compact' : ''}`.trim()} role="alert">
      <span className="error-icon" aria-hidden="true">
        <Icon name="alert" />
      </span>
      <div className="error-body">
        <b>{title}</b>
        <p>{message}</p>
        {code || requestId ? (
          <p className="error-meta">
            {code ? <span>错误码 {code}</span> : null}
            {code && requestId ? <span aria-hidden="true"> · </span> : null}
            {requestId ? <span>requestId {requestId}</span> : null}
            {retryable ? <span> · 可重试</span> : null}
          </p>
        ) : null}
      </div>
      {onRetry ? (
        <button type="button" className="btn sm" onClick={onRetry}>
          <Icon name="refresh" />
          <span>{retryLabel}</span>
        </button>
      ) : null}
    </div>
  )
}

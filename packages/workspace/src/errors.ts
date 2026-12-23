import type { ErrorCode } from '@se-workflow/contracts'

/**
 * 工作区层统一错误。调用方（tools / server）捕获后可直接把 `code` 映射为 ToolResult.errorCode。
 * 所有错误信息为中文，便于直接展示给模型与用户。
 */
export class WorkspaceError extends Error {
  readonly code: ErrorCode
  readonly details?: Record<string, unknown>

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'WorkspaceError'
    this.code = code
    if (details) this.details = details
  }
}

export function isWorkspaceError(error: unknown): error is WorkspaceError {
  return error instanceof WorkspaceError
}

/** 把任意异常规整为 WorkspaceError；非 WorkspaceError 默认归为 INTERNAL。 */
export function toWorkspaceError(error: unknown, code: ErrorCode = 'INTERNAL', prefix = ''): WorkspaceError {
  if (error instanceof WorkspaceError) return error
  const raw = error instanceof Error ? error.message : String(error)
  return new WorkspaceError(code, `${prefix}${raw}`)
}

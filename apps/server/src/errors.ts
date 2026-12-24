import {
  DEFAULT_ERROR_STATUS,
  ERROR_CODES,
  isRetryableCode,
  type ApiErrorBody,
  type ErrorCode,
} from '@se-workflow/contracts'

/** 业务错误：路由层统一映射为失败 envelope（code、message、requestId、retryable、details）。 */
export class ApiError extends Error {
  readonly code: ErrorCode
  readonly status: number
  readonly retryable: boolean
  readonly details?: Record<string, unknown>

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>, status?: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status ?? DEFAULT_ERROR_STATUS[code] ?? 500
    this.retryable = isRetryableCode(code)
    if (details !== undefined) this.details = details
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  const message = error instanceof Error ? error.message : String(error)
  return new ApiError('INTERNAL', message)
}

export function errorBody(error: ApiError, requestId: string): ApiErrorBody {
  return {
    code: error.code,
    message: error.message,
    requestId,
    retryable: error.retryable,
    ...(error.details ? { details: error.details } : {}),
  }
}

export function isKnownErrorCode(code: string): code is ErrorCode {
  return (ERROR_CODES as readonly string[]).includes(code)
}

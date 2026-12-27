/**
 * 统一业务异常与 HTTP 映射（DES-48、DES-40；上游 7.4 第 3、4 条）。
 *
 * - `AppError { code, branch, params, field?, details? }`：`code` 为上游表 A-1 的 25 个原因码联合类型
 *   （编译期阻止自造码）；`message` 在构造时由 `messages.render(code, branch, params)` 按表 A-3 模板渲染；
 * - HTTP 状态映射固定（上游 7.4 第 4 条）：`E_SESSION_EXPIRED` / `E_AUTH_FAILED` → 401；
 *   `E_FORBIDDEN` / `E_ACCOUNT_LOCKED` / `E_ACCOUNT_DISABLED` / `E_MUST_CHANGE_PWD` → 403；
 *   `E_NOT_FOUND` → 404；`E_VALIDATION` / `E_PARAM_RANGE` → 400；其余业务冲突 → 409；
 * - 本类的实例满足 `app.ts` 的 `AppErrorLike`（`code` + `message` + 可选 `field` / `details` / `httpStatus`），
 *   因此 `registerErrorHandler` 会按 `httpStatus` 原样输出失败响应体 `{ code, message, field?, details? }`。
 *
 * 注意：本文件不导入 `app.ts`（避免 `app → routes → service → errors → app` 的运行时循环依赖），
 * HTTP 映射在此独立声明，并由单元测试与 `app.ts` 的 `HTTP_STATUS_BY_CODE` 逐项比对一致性。
 */

import { render, type MessageParams, type ReasonCode } from './messages';

/** 上游 7.4 第 4 条：HTTP 状态码与原因码的固定对应。 */
export const HTTP_STATUS_BY_REASON: Readonly<Record<ReasonCode, number>> = Object.freeze({
  E_SESSION_EXPIRED: 401,
  E_AUTH_FAILED: 401,
  E_FORBIDDEN: 403,
  E_ACCOUNT_LOCKED: 403,
  E_ACCOUNT_DISABLED: 403,
  E_MUST_CHANGE_PWD: 403,
  E_NOT_FOUND: 404,
  E_VALIDATION: 400,
  E_PARAM_RANGE: 400,
  E_DUPLICATE_CARD: 409,
  E_DUPLICATE_COPY: 409,
  E_INVALID_STATE: 409,
  E_FROZEN_OVERDUE: 409,
  E_FROZEN_FINE: 409,
  E_FROZEN_DAMAGE: 409,
  E_LOAN_LIMIT: 409,
  E_COPY_NOT_AVAILABLE: 409,
  E_RENEW_LIMIT: 409,
  E_RENEW_RESERVED: 409,
  E_RESERVATION_NOT_ALLOWED: 409,
  E_RESERVATION_LIMIT: 409,
  E_RESERVATION_DUPLICATE: 409,
  E_HOLD_EXPIRED: 409,
  E_HOLD_NOT_READY: 409,
  E_FINE_ALREADY_PAID: 409,
});

/** 按原因码取 HTTP 状态码。 */
export function httpStatusForReason(code: ReasonCode): number {
  return HTTP_STATUS_BY_REASON[code];
}

/** `AppError` 的可选附加信息。 */
export interface AppErrorOptions {
  /** 出错的表单字段名（写入响应体 `field`） */
  field?: string;
  /** 附加明细（写入响应体 `details`，如冻结场景的 `{ freezeReasons: [...] }`）；不得放口令 / 令牌 */
  details?: Record<string, unknown>;
  /** 原始错误（仅用于排查，不回响应） */
  cause?: unknown;
}

/** 统一失败响应体（上游 7.4 第 3 条）：`{ code, message, field?, details? }`。 */
export interface AppErrorBody {
  code: ReasonCode;
  message: string;
  field?: string;
  details?: Record<string, unknown>;
}

/**
 * 统一业务异常。
 *
 * 构造签名：`new AppError(code, branch?, params?, options?)`
 * - `branch`：表 A-3 的业务分支键；单分支原因码可省略或传 `'DEFAULT'`；
 * - `params`：表 A-3 模板占位符参数（如 `{ 对象名称: '读者' }`），构造时立即按模板渲染 `message`；
 * - `options.field` / `options.details`：可选定位字段与明细。
 *
 * @example
 * new AppError('E_NOT_FOUND', 'DEFAULT', { 对象名称: '读者' })        // 404「读者不存在，请核对后重试」
 * new AppError('E_COPY_NOT_AVAILABLE', 'RESERVED_BY_OTHER')           // 409「该副本已被他人预约保留，请刷新后重试」
 * new AppError('E_PARAM_RANGE', 'DEFAULT', { 参数名称: '借阅上限', 约束: '整数 1–100 册' }, { field: 'loan_limit' })
 */
export class AppError extends Error {
  readonly code: ReasonCode;
  readonly branch?: string;
  readonly params: MessageParams;
  readonly field?: string;
  readonly details?: Record<string, unknown>;
  readonly httpStatus: number;

  constructor(code: ReasonCode, branch?: string, params: MessageParams = {}, options: AppErrorOptions = {}) {
    super(render(code, branch, params), options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.branch = branch;
    this.params = Object.freeze({ ...params });
    this.field = options.field;
    this.details = options.details === undefined ? undefined : Object.freeze({ ...options.details });
    this.httpStatus = httpStatusForReason(code);
  }

  /** 转统一失败响应体（与 `app.ts` 的 `errorBody` 同形）。 */
  toBody(): AppErrorBody {
    const body: AppErrorBody = { code: this.code, message: this.message };
    if (this.field !== undefined) body.field = this.field;
    if (this.details !== undefined) body.details = this.details as Record<string, unknown>;
    return body;
  }
}

/** 运行时判断是否为 `AppError` 实例。 */
export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

/** `E_NOT_FOUND` 的 `{对象名称}` 取值域（表 A-3）。 */
export const NOT_FOUND_OBJECT_NAMES = ['读者', '书目', '副本', '借阅记录', '预约', '罚款记录', '通知'] as const;
export type NotFoundObjectName = (typeof NOT_FOUND_OBJECT_NAMES)[number];

/** 构造「对象不存在」异常（`E_NOT_FOUND`，404）。 */
export function notFoundError(objectName: NotFoundObjectName, options: AppErrorOptions = {}): AppError {
  return new AppError('E_NOT_FOUND', 'DEFAULT', { 对象名称: objectName }, options);
}

/** 构造字段级输入校验异常（`E_VALIDATION` 的 `FIELD_INVALID` 分支，400）。 */
export function fieldValidationError(field: string, 违规项: string, options: AppErrorOptions = {}): AppError {
  return new AppError('E_VALIDATION', 'FIELD_INVALID', { 字段名: field, 违规项 }, { ...options, field: options.field ?? field });
}

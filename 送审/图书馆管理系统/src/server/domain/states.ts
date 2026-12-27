/**
 * 状态枚举、迁移表与终态原因值域（上游 7.1、7.2；DES-35、DES-36、DES-61）。
 *
 * 本文件只做纯数据与纯判定：不读写数据库、不取时间。
 * 所有取值与 `src/server/db/schema.sql` 的 CHECK 约束**逐字一致**（测试中校验）。
 *
 * 迁移表（上游 7.2）：
 * - 副本：在馆 →（借出 / 预约保留 / 下架 / 丢失）；借出 →（在馆 / 预约保留 / 丢失）；
 *   预约保留 →（借出 / 在馆 / 丢失）；下架 →（在馆）；丢失 →（在馆，管理员找回）；
 * - 借阅：在借 →（已归还 / 丢失结案），终态后不再变更；
 * - 预约：排队中 →（已到书待取 / 已取消）；已到书待取 →（已完成 / 已取消 / 已失效）；其余为终态；
 * - 罚款：待缴 → 已缴；
 * - 读者账号：正常 → 停用；停用 → 正常。
 * 表外迁移统一 `E_INVALID_STATE`（表 A-3「非法状态迁移 / 重复登记丢失」分支）。
 */

import { AppError } from '../errors';

/* ------------------------------------------------------------------ *
 * 1. 状态与枚举值域（与 schema.sql 的 CHECK 逐字一致）
 * ------------------------------------------------------------------ */

/** 读者类型（三选一，不新增类型；REQ-13）。 */
export const READER_TYPES = ['学生', '教师', '其他读者'] as const;
export type ReaderType = (typeof READER_TYPES)[number];

/** 读者账号状态（REQ-12）。 */
export const READER_STATUSES = ['正常', '停用'] as const;
export type ReaderStatus = (typeof READER_STATUSES)[number];

/** 书目状态（REQ-07）。 */
export const BIBLIO_STATUSES = ['正常', '已注销'] as const;
export type BiblioStatus = (typeof BIBLIO_STATUSES)[number];

/** 副本状态（REQ-08、REQ-27、7.2）。 */
export const COPY_STATUSES = ['在馆', '借出', '预约保留', '下架', '丢失'] as const;
export type CopyStatus = (typeof COPY_STATUSES)[number];

/** 副本损坏标记（独立于副本状态；REQ-27）。 */
export const COPY_DAMAGE_FLAGS = ['无', '未处理', '已处理'] as const;
export type CopyDamageFlag = (typeof COPY_DAMAGE_FLAGS)[number];

/** 借阅结案方式（7.1；`在借` 表示未结）。 */
export const LOAN_CLOSE_TYPES = ['在借', '已归还', '丢失结案'] as const;
export type LoanCloseType = (typeof LOAN_CLOSE_TYPES)[number];

/** 预约状态（REQ-12、REQ-21、REQ-23、REQ-27）。 */
export const RESERVATION_STATUSES = ['排队中', '已到书待取', '已完成', '已取消', '已失效'] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** 罚款状态（REQ-25）。 */
export const FINE_STATUSES = ['待缴', '已缴'] as const;
export type FineStatus = (typeof FINE_STATUSES)[number];

/** 预约终态原因值域（Q-45；仅在「已取消」「已失效」填写，其余状态必须为空）。 */
export const TERMINAL_REASONS = ['到期未取', '锁定副本丢失', '读者主动取消', '管理员取消', '读者账号停用'] as const;
export type TerminalReason = (typeof TERMINAL_REASONS)[number];

/** 有效预约 = 排队中 或 已到书待取（DEC-06、表 A-1 `E_RESERVATION_DUPLICATE` 口径）。 */
export const ACTIVE_RESERVATION_STATUSES = ['排队中', '已到书待取'] as const satisfies readonly ReservationStatus[];
/** 预约终态。 */
export const TERMINAL_RESERVATION_STATUSES = ['已完成', '已取消', '已失效'] as const satisfies readonly ReservationStatus[];

/* ------------------------------------------------------------------ *
 * 2. 终态原因值域（按状态）
 * ------------------------------------------------------------------ */

/** 各预约状态允许的终态原因：终态原因的单一字段口径（DEC-11、Q-45）。 */
export const TERMINAL_REASONS_BY_STATUS: Readonly<Record<ReservationStatus, readonly TerminalReason[]>> = Object.freeze({
  排队中: Object.freeze([]),
  已到书待取: Object.freeze([]),
  已完成: Object.freeze([]),
  已失效: Object.freeze(['到期未取', '锁定副本丢失'] as const),
  已取消: Object.freeze(['读者主动取消', '管理员取消', '读者账号停用'] as const),
});

/** 预约是否处于有效（在途）状态：排队中 / 已到书待取。 */
export function isActiveReservationStatus(status: ReservationStatus): boolean {
  return (ACTIVE_RESERVATION_STATUSES as readonly string[]).includes(status);
}

/** 预约是否已进入终态：已完成 / 已取消 / 已失效。 */
export function isTerminalReservationStatus(status: ReservationStatus): boolean {
  return (TERMINAL_RESERVATION_STATUSES as readonly string[]).includes(status);
}

/**
 * 校验「(预约状态, 终态原因)」组合是否合法（Q-45）：
 * - 已失效 → 只能是 `到期未取` / `锁定副本丢失`；
 * - 已取消 → 只能是 `读者主动取消` / `管理员取消` / `读者账号停用`；
 * - 已完成 / 排队中 / 已到书待取 → 必须为空（`null` / `''` / `undefined` 视为空）。
 */
export function isValidTerminalReason(
  status: ReservationStatus,
  reason: TerminalReason | string | null | undefined,
): boolean {
  const allowed = TERMINAL_REASONS_BY_STATUS[status];
  const isEmpty = reason === null || reason === undefined || reason === '';
  if (allowed.length === 0) return isEmpty;
  return !isEmpty && (allowed as readonly string[]).includes(reason as string);
}

/** 某预约状态要求的终态原因取值集合（非终态为空数组）。 */
export function terminalReasonsFor(status: ReservationStatus): readonly TerminalReason[] {
  return TERMINAL_REASONS_BY_STATUS[status];
}

/* ------------------------------------------------------------------ *
 * 3. 迁移表（上游 7.2）
 * ------------------------------------------------------------------ */

export const COPY_TRANSITIONS: Readonly<Record<CopyStatus, readonly CopyStatus[]>> = Object.freeze({
  在馆: Object.freeze(['借出', '预约保留', '下架', '丢失'] as const),
  借出: Object.freeze(['在馆', '预约保留', '丢失'] as const),
  预约保留: Object.freeze(['借出', '在馆', '丢失'] as const),
  下架: Object.freeze(['在馆'] as const),
  丢失: Object.freeze(['在馆'] as const),
});

export const LOAN_TRANSITIONS: Readonly<Record<LoanCloseType, readonly LoanCloseType[]>> = Object.freeze({
  在借: Object.freeze(['已归还', '丢失结案'] as const),
  已归还: Object.freeze([] as const),
  丢失结案: Object.freeze([] as const),
});

export const RESERVATION_TRANSITIONS: Readonly<Record<ReservationStatus, readonly ReservationStatus[]>> = Object.freeze({
  排队中: Object.freeze(['已到书待取', '已取消'] as const),
  已到书待取: Object.freeze(['已完成', '已取消', '已失效'] as const),
  已完成: Object.freeze([] as const),
  已取消: Object.freeze([] as const),
  已失效: Object.freeze([] as const),
});

export const FINE_TRANSITIONS: Readonly<Record<FineStatus, readonly FineStatus[]>> = Object.freeze({
  待缴: Object.freeze(['已缴'] as const),
  已缴: Object.freeze([] as const),
});

export const READER_TRANSITIONS: Readonly<Record<ReaderStatus, readonly ReaderStatus[]>> = Object.freeze({
  正常: Object.freeze(['停用'] as const),
  停用: Object.freeze(['正常'] as const),
});

/** 状态机种类。 */
export type StateMachineKind = 'copy' | 'loan' | 'reservation' | 'fine' | 'reader';

/** 状态机种类 → 状态值域。 */
export const STATUSES_BY_KIND: Readonly<Record<StateMachineKind, readonly string[]>> = Object.freeze({
  copy: COPY_STATUSES,
  loan: LOAN_CLOSE_TYPES,
  reservation: RESERVATION_STATUSES,
  fine: FINE_STATUSES,
  reader: READER_STATUSES,
});

/** 状态机种类 → 迁移表。 */
export const TRANSITIONS_BY_KIND: Readonly<Record<StateMachineKind, Readonly<Record<string, readonly string[]>>>> =
  Object.freeze({
    copy: COPY_TRANSITIONS,
    loan: LOAN_TRANSITIONS,
    reservation: RESERVATION_TRANSITIONS,
    fine: FINE_TRANSITIONS,
    reader: READER_TRANSITIONS,
  });

/** 状态机种类 → 写入表 A-3 `{对象名称}` 的对象名。 */
export const OBJECT_NAME_BY_KIND: Readonly<Record<StateMachineKind, string>> = Object.freeze({
  copy: '副本',
  loan: '借阅记录',
  reservation: '预约',
  fine: '罚款记录',
  reader: '读者账号',
});

/* ------------------------------------------------------------------ *
 * 4. 操作名称（表 A-3 `{操作名称}` 与 `{当前状态}` 的取值）
 * ------------------------------------------------------------------ */

/** 常用操作名称（表 A-3 模板 `{操作名称}` 的候选；保持措辞统一）。 */
export const OPERATION_NAMES = Object.freeze({
  BORROW: '借出',
  RETURN: '归还',
  RENEW: '续借',
  RESERVE: '预约',
  LOCK_COPY: '到书锁定',
  PICKUP: '取书',
  CANCEL_RESERVATION: '取消预约',
  EXPIRE_RESERVATION: '置为已失效',
  MARK_DAMAGE: '登记损坏',
  MARK_LOST: '登记丢失',
  FIND_BACK: '找回',
  SHELVE_OFF: '下架',
  SHELVE_ON: '恢复上架',
  PAY_FINE: '核销',
  DISABLE_READER: '停用',
  ENABLE_READER: '重新启用',
  CHANGE_PASSWORD: '修改口令',
  RESET_PASSWORD: '重置口令',
} as const);

/** 状态机种类 →（from → to）→ 默认操作名称；未列出的迁移返回 `undefined`。 */
export const OPERATION_BY_TRANSITION: Readonly<Record<StateMachineKind, Readonly<Record<string, string>>>> =
  Object.freeze({
    copy: Object.freeze({
      '在馆->借出': OPERATION_NAMES.BORROW,
      '在馆->预约保留': OPERATION_NAMES.LOCK_COPY,
      '在馆->下架': OPERATION_NAMES.SHELVE_OFF,
      '在馆->丢失': OPERATION_NAMES.MARK_LOST,
      '借出->在馆': OPERATION_NAMES.RETURN,
      '借出->预约保留': OPERATION_NAMES.LOCK_COPY,
      '借出->丢失': OPERATION_NAMES.MARK_LOST,
      '预约保留->借出': OPERATION_NAMES.PICKUP,
      '预约保留->在馆': OPERATION_NAMES.CANCEL_RESERVATION,
      '预约保留->丢失': OPERATION_NAMES.MARK_LOST,
      '下架->在馆': OPERATION_NAMES.SHELVE_ON,
      '丢失->在馆': OPERATION_NAMES.FIND_BACK,
    }),
    loan: Object.freeze({
      '在借->已归还': OPERATION_NAMES.RETURN,
      '在借->丢失结案': OPERATION_NAMES.MARK_LOST,
    }),
    reservation: Object.freeze({
      '排队中->已到书待取': OPERATION_NAMES.LOCK_COPY,
      '排队中->已取消': OPERATION_NAMES.CANCEL_RESERVATION,
      '已到书待取->已完成': OPERATION_NAMES.PICKUP,
      '已到书待取->已取消': OPERATION_NAMES.CANCEL_RESERVATION,
      '已到书待取->已失效': OPERATION_NAMES.EXPIRE_RESERVATION,
    }),
    fine: Object.freeze({
      '待缴->已缴': OPERATION_NAMES.PAY_FINE,
    }),
    reader: Object.freeze({
      '正常->停用': OPERATION_NAMES.DISABLE_READER,
      '停用->正常': OPERATION_NAMES.ENABLE_READER,
    }),
  });

/** 默认操作名称：按 `(kind, from, to)` 查表；查不到返回 `undefined`。 */
export function operationNameFor(kind: StateMachineKind, from: string, to: string): string | undefined {
  return OPERATION_BY_TRANSITION[kind][`${from}->${to}`];
}

/* ------------------------------------------------------------------ *
 * 5. 纯判定与错误构造
 * ------------------------------------------------------------------ */

/** `from → to` 是否属于合法迁移（同状态不算迁移，返回 false）。 */
export function canTransition(kind: StateMachineKind, from: string, to: string): boolean {
  const allowed = TRANSITIONS_BY_KIND[kind][from];
  return allowed !== undefined && allowed.includes(to);
}

/** 某状态是否为终态（无可迁移目标）。未知状态返回 false。 */
export function isTerminalStatus(kind: StateMachineKind, status: string): boolean {
  const allowed = TRANSITIONS_BY_KIND[kind][status];
  return allowed !== undefined && allowed.length === 0;
}

/** 某状态的全部合法目标状态；未知状态返回空数组。 */
export function nextStatusesOf(kind: StateMachineKind, from: string): readonly string[] {
  return TRANSITIONS_BY_KIND[kind][from] ?? [];
}

/** 非法迁移时的上下文（`{操作名称}` 未给时按迁移表推断，推断不到用 `操作`）。 */
export interface TransitionContext {
  /** 表 A-3 `{操作名称}`；缺省按 `(kind, from, to)` 查 `OPERATION_BY_TRANSITION`，仍查不到则用 `操作` */
  operationName?: string;
  /** 表 A-3 `{对象名称}`；缺省按 `OBJECT_NAME_BY_KIND[kind]` */
  objectName?: string;
  /** 写入 `details`（如 `{ kind, from, to }`） */
  details?: Record<string, unknown>;
}

/**
 * 非法迁移 → `AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', { 对象名称, 当前状态, 操作名称 })`；
 * 合法迁移返回 `null`（调用方：`const err = transitionError(...); if (err) throw err;`）。
 */
export function transitionError(
  kind: StateMachineKind,
  from: string,
  to: string,
  ctx: TransitionContext = {},
): AppError | null {
  if (canTransition(kind, from, to)) return null;
  const objectName = ctx.objectName ?? OBJECT_NAME_BY_KIND[kind];
  const operationName = ctx.operationName ?? operationNameFor(kind, from, to) ?? '操作';
  return new AppError(
    'E_INVALID_STATE',
    'ILLEGAL_TRANSITION',
    { 对象名称: objectName, 当前状态: from, 操作名称: operationName },
    { details: { kind, from, to, ...(ctx.details ?? {}) } },
  );
}

/** 非法迁移直接抛 `AppError`；合法则返回（供 service 在条件写前做静态校验）。 */
export function assertTransition(
  kind: StateMachineKind,
  from: string,
  to: string,
  ctx: TransitionContext = {},
): void {
  const error = transitionError(kind, from, to, ctx);
  if (error) throw error;
}

/**
 * 预约「非活动状态」下的取消/取书 → 表 A-3 `E_INVALID_STATE` 的 `RESERVATION_NOT_ACTIVE` 分支。
 * 仅当预约处于终态（已完成 / 已取消 / 已失效）时返回 `AppError`；在途状态返回 `null`
 * （排队中取书属 `E_HOLD_NOT_READY`，由调用方按取书校验顺序单独判定）。
 */
export function reservationNotActiveError(
  status: ReservationStatus,
  operationName: string,
  details?: Record<string, unknown>,
): AppError | null {
  if (!isTerminalReservationStatus(status)) return null;
  return new AppError(
    'E_INVALID_STATE',
    'RESERVATION_NOT_ACTIVE',
    { 当前状态: status, 操作名称: operationName },
    details === undefined ? {} : { details },
  );
}

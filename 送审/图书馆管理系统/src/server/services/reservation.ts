/**
 * 预约模块业务层（DES-35、DES-44、DES-47、DES-74～DES-76、DES-79、DES-81；
 * REQ-20～REQ-23、REQ-26、REQ-28、NFR-04、NFR-05、NFR-14、DEC-02、DEC-06、DEC-09、DEC-11）。
 *
 * 五类用例（路由见 `routes/reader/reservations.ts`、`routes/admin/reservations.ts`、`routes/admin/pickups.ts`）：
 * - **下单** `createReservationByReader` / `createReservationByAdmin`：
 *   校验顺序固定（首个失败即返回唯一码）：
 *   书目存在（`E_NOT_FOUND / 书目`）→ 账号正常（`E_ACCOUNT_DISABLED`）→ 冻结三序（逾期 → 欠费 → 损坏未处理，
 *   `E_FROZEN_*`）→ 预约上限（在途预约数 ≥ `reserve_limit` → `E_RESERVATION_LIMIT`）→
 *   该书目存在可借副本即拒（`E_RESERVATION_NOT_ALLOWED / AVAILABLE_COPY_EXISTS`，口径同
 *   `domain/rules.ts` 的 `isAvailableCopy`：在馆且损坏未处理不算可借）→ 重复预约
 *   （`E_RESERVATION_DUPLICATE`，同一读者同一书目至多一条有效预约，部分唯一索引
 *   `ux_reservation_active_reader_biblio` 兜底）→ 本人有该书目未还借阅
 *   （`E_RESERVATION_NOT_ALLOWED / ALREADY_BORROWED`）。
 *   写入 `reservation`（状态固定「排队中」，`snap_hold_days` = 下单瞬间的 `hold_days` 快照，NFR-15）。
 * - **队列推进** `advanceQueue(tx, biblioId, releasedCopyId, readyDate)`（DES-35、DES-47、DES-72、DES-78）：
 *   在**调用方已有事务**内同步执行（不自行 BEGIN/COMMIT），供 T-06 还书（`setQueueAdvancer` 接入点）
 *   与 T-03 停用读者（`DisableReaderHooks.advanceQueue`）单点调用：
 *   队首「排队中」（`created_at ASC, id ASC`）→「已到书待取」、`ready_date = readyDate`、
 *   `hold_deadline = readyDate + snap_hold_days`、`locked_copy_id = releasedCopyId`；
 *   释放副本 →「预约保留」（条件写，来源态 借出 / 预约保留 / 在馆）；
 *   同事务写「预约到书」通知（`notification.type = '预约到书'`）。
 *   没有「排队中」预约时：副本回「在馆」（借出 → 在馆、预约保留 → 在馆；其它状态不动）。
 * - **取书** `pickupReservation(db, { reservationId?, copyCode?, cardNo? })`（REQ-22、DEC-09②、DEC-11、DES-76）：
 *   校验顺序固定（7 步，DES-34）：读者存在 → 账号正常 → 预约存在（+ 归属，越权 `E_FORBIDDEN`）→
 *   预约「已到书待取」（「排队中」→ `E_HOLD_NOT_READY`；终态 → `E_INVALID_STATE / RESERVATION_NOT_ACTIVE`）→
 *   未过保留期（`today() <= hold_deadline` 有效；`today() > hold_deadline` → 同事务置「已失效 / 到期未取」+
 *   写「预约失效」通知 + 释放锁定副本并按队列顺延，**提交后**再抛 `E_HOLD_EXPIRED`）→
 *   取书所指副本 = 锁定副本（否则 `E_INVALID_STATE / PICKUP_COPY_MISMATCH`）→ 借阅上限
 *   （`E_LOAN_LIMIT`）。**取书不检查冻结**（DEC-02：`domain/freeze.ts`、`domain/order.ts` 明确禁止）。
 *   通过后同事务：副本「预约保留」→「借出」、写借阅（含 `snap_*` 快照，取书时当前规则参数）、
 *   预约「已到书待取」→「已完成」（`terminal_reason` / `terminal_at` 留空，DEC-11）。
 * - **取消** `cancelReservationByReader` / `cancelReservationByAdmin`：
 *   「排队中」或「已到书待取」→「已取消」（终态原因：读者主动取消 / 管理员取消；读者账号停用走 T-03）；
 *   终态预约取消 → `E_INVALID_STATE / RESERVATION_NOT_ACTIVE`；
 *   取消「已到书待取」时释放其锁定副本并交给 `advanceQueue`（顺延 / 回在馆）。
 * - **到期失效清扫** `sweepExpiredHolds(db, refDate?)`：逐个处理已过保留截止日的「已到书待取」
 *   （独立事务；`terminal_reason = '到期未取'`、写「预约失效」通知、释放锁定副本并顺延），
 *   单条失败不影响其余（结果含 scans / expired / skipped / failed 计数）。
 *
 * 并发口径（NFR-05、DES-79）：全部状态迁移均为条件写并检查 `changes`；败者映射到既有原因码，
 * 不新增原因码；唯一约束冲突按约束兜底映射（`ux_reservation_active_reader_biblio` → 重复预约，
 * `ux_reservation_locked_copy_ready` → 该副本已被其它「已到书待取」锁定，不顺延）。
 *
 * 证件号统一脱敏输出（DEC-02：`****` + 后 4 位）；业务时间一律取 `domain/clock.ts` 的
 * `now()` / `today()`，日期计算用 `domain/rules.ts`（禁止直接 `new Date()` / `Date.now()`）。
 */

import { isUniqueConstraintError, withImmediateTransaction, type Database } from '../db/connection';
import { now, today } from '../domain/clock';
import {
  computeDueDate,
  computeHoldDeadline,
  hasAvailableCopy,
  isHoldExpired,
  isLoanLimitReached,
  isReservationLimitReached,
  loanSnapshot,
  reservationSnapshot,
} from '../domain/rules';
import {
  OPERATION_NAMES,
  RESERVATION_STATUSES,
  reservationNotActiveError,
  type CopyStatus,
  type ReaderType,
  type ReservationStatus,
  type TerminalReason,
} from '../domain/states';
import { AppError, fieldValidationError, notFoundError } from '../errors';
import { findReaderByCardNo, findReaderById, type ReaderRow } from '../repo/auth';
import { findBiblioById, findCopyByCode, findCopyById, listCopiesByBiblio, markCopyStatus, type CopyRow } from '../repo/catalog';
import { findLoanDetailById, insertLoan } from '../repo/loan';
import {
  findActiveReservationByReaderBiblio,
  findLatestReservationByReaderBiblio,
  findNextQueuedReservation,
  findReservationById,
  findReservationDetailById,
  hasOpenLoanForReaderBiblio,
  insertNotification,
  insertReservation,
  listOverdueReadyReservations,
  listReservations,
  markReservationCompleted,
  markReservationReady,
  markReservationTerminal,
  type ReservationDetailRow,
  type ReservationListFilters,
  type ReservationRow,
} from '../repo/reservation';
import { maskCardNo, normalizeCardNo } from './auth';
import { setQueueAdvancer } from './loan';
import { assertReaderNotFrozen, countActiveReservations, countOpenLoans, ruleParam, ruleParamValues } from './rule';

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

/** 预约列表默认每页条数。 */
export const RESERVATION_PAGE_SIZE_DEFAULT = 20;
/** 预约列表每页条数上限。 */
export const RESERVATION_PAGE_SIZE_MAX = 100;
/** 文本入参（证件号 / 副本编号）最大长度。 */
export const RESERVATION_TEXT_MAX_LENGTH = 64;

/** 列表状态筛选值域（五个预约状态，REQ-21）。 */
export const RESERVATION_LIST_STATUSES: readonly ReservationStatus[] = RESERVATION_STATUSES;

/** 站内通知类型（只允许三类，与 `notification.type` 的 CHECK 一致；本模块只写「预约到书」与「预约失效」）。 */
export const NOTIFICATION_TYPE_READY = '预约到书' as const;
export const NOTIFICATION_TYPE_EXPIRED = '预约失效' as const;

/** 本模块写入的终态原因（值域见 `domain/states.ts` 的 `TERMINAL_REASONS`）。 */
export const CANCEL_REASON_BY_READER: TerminalReason = '读者主动取消';
export const CANCEL_REASON_BY_ADMIN: TerminalReason = '管理员取消';
export const EXPIRE_REASON_NOT_PICKED: TerminalReason = '到期未取';

/* ------------------------------------------------------------------ *
 * 输入解析助手
 * ------------------------------------------------------------------ */

function requireText(value: unknown, label: string, field: string, maxLength = RESERVATION_TEXT_MAX_LENGTH): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw fieldValidationError(label, '不能为空', { field });
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw fieldValidationError(label, `长度不得超过 ${maxLength} 位`, { field });
  }
  return text;
}

function optionalText(value: unknown, label: string, field: string, maxLength = RESERVATION_TEXT_MAX_LENGTH): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw fieldValidationError(label, '须为文本', { field });
  const text = value.trim();
  if (text.length === 0) return null;
  if (text.length > maxLength) throw fieldValidationError(label, `长度不得超过 ${maxLength} 位`, { field });
  return text;
}

function parsePositiveInt(value: unknown, label: string, field: string, max?: number): number {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^\d+$/.test(text)) throw fieldValidationError(label, '须为正整数', { field });
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw fieldValidationError(label, '须为正整数', { field });
  if (max !== undefined && parsed > max) throw fieldValidationError(label, `不得超过 ${max}`, { field });
  return parsed;
}

function optionalPositiveInt(value: unknown, fallback: number, label: string, field: string, max?: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  return parsePositiveInt(value, label, field, max);
}

/** 路径参数 `:id`（预约编号）：非正整数按「预约不存在」404 处理（不提示对象是否存在，DES-81）。 */
function parseReservationIdOrNotFound(raw: unknown): number {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw : '';
  if (!/^[1-9]\d*$/.test(text)) throw notFoundError('预约');
  const id = Number(text);
  if (!Number.isSafeInteger(id)) throw notFoundError('预约');
  return id;
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function likePattern(text: string): string {
  return `%${escapeLike(text)}%`;
}

/* ------------------------------------------------------------------ *
 * 行 → 视图
 * ------------------------------------------------------------------ */

/** 预约视图（读者端「我的预约」、管理员端「预约管理」与下单/取消响应共用）。 */
export interface ReservationView {
  id: number;
  biblioId: number;
  /** 书名 */
  title: string;
  readerId: number;
  /** 读者姓名 */
  readerName: string;
  /** 证件号（脱敏：`****` + 后 4 位，DEC-02） */
  cardNo: string;
  readerType: ReaderType;
  /** 读者账号状态（正常 / 停用） */
  readerStatus: string;
  status: ReservationStatus;
  createdAt: string;
  /** 下单时的到书保留天数快照 */
  snapHoldDays: number;
  /** 到书日（`已到书待取` 及之后才有值） */
  readyDate: string | null;
  /** 保留截止日（= 到书日 + snap_hold_days；截止日当天仍可取书，DES-76） */
  holdDeadline: string | null;
  /** 锁定副本编号（`已到书待取` 时非空） */
  lockedCopyId: number | null;
  lockedCopyCode: string | null;
  lockedCopyLocation: string | null;
  lockedCopyStatus: CopyStatus | null;
  /** 终态原因（仅 `已取消` / `已失效` 非空，DEC-11） */
  terminalReason: TerminalReason | null;
  terminalAt: string | null;
  /** 排在该预约身前的「排队中」条数（0 = 队首；仅 `排队中` 有意义） */
  queuedAhead: number;
  /** 队列位次：`排队中` = queuedAhead + 1；`已到书待取` = 1（已锁定副本）；终态 = null */
  queuePosition: number | null;
}

function queuePositionOf(row: Pick<ReservationDetailRow, 'status' | 'queued_ahead'>): number | null {
  if (row.status === '排队中') return row.queued_ahead + 1;
  if (row.status === '已到书待取') return 1;
  return null;
}

function toReservationView(row: ReservationDetailRow): ReservationView {
  return {
    id: row.id,
    biblioId: row.biblio_id,
    title: row.title,
    readerId: row.reader_id,
    readerName: row.reader_name,
    cardNo: maskCardNo(row.card_no_norm),
    readerType: row.reader_type,
    readerStatus: row.reader_status,
    status: row.status,
    createdAt: row.created_at,
    snapHoldDays: row.snap_hold_days,
    readyDate: row.ready_date,
    holdDeadline: row.hold_deadline,
    lockedCopyId: row.locked_copy_id,
    lockedCopyCode: row.locked_copy_code,
    lockedCopyLocation: row.locked_copy_location,
    lockedCopyStatus: row.locked_copy_status,
    terminalReason: row.terminal_reason,
    terminalAt: row.terminal_at,
    queuedAhead: row.queued_ahead,
    queuePosition: queuePositionOf(row),
  };
}

function loadReservationView(db: Database, id: number): ReservationView {
  const row = findReservationDetailById(db, id);
  if (row === undefined) throw new Error(`预约写入后未找到预约 #${id}`);
  return toReservationView(row);
}

/* ------------------------------------------------------------------ *
 * 一、队列推进（DES-35、DES-47、DES-72、DES-78）
 * ------------------------------------------------------------------ */

/** `advanceQueue` 的执行结果（供调用方与装配日志使用；不进入 HTTP 响应）。 */
export interface AdvanceQueueResult {
  /** 被顺延的预约编号；null = 未顺延（无「排队中」预约，或队首/副本状态不满足顺延条件） */
  reservationId: number | null;
  /** 被释放的副本编号（= 入参 releasedCopyId） */
  copyId: number;
  /** 推进后副本状态：`预约保留`（顺延成功）/ `在馆`（无队列）/ 其它（未顺延或副本不存在时为 null） */
  copyStatus: CopyStatus | null;
  /** 写入的「预约到书」通知编号；未顺延为 null */
  notificationId: number | null;
  /** 顺延后的保留截止日（= readyDate + 该预约的 snap_hold_days）；未顺延为 null */
  holdDeadline: string | null;
}

/** 站内通知的标题/正文模板（统一在本模块生成；`type` 只用 预约到书 / 预约失效）。 */
function readyNotificationText(title: string, reservationId: number, holdDeadline: string): { title: string; body: string } {
  return {
    title: `《${title}》预约到书`,
    body: `您预约的《${title}》已到书（预约编号 #${reservationId}），请于 ${holdDeadline} 前到馆办理取书。`,
  };
}

function expiredNotificationText(title: string, reservationId: number, holdDeadline: string | null): { title: string; body: string } {
  const deadline = holdDeadline === null ? '' : `未于 ${holdDeadline} 前取书，`;
  return {
    title: `《${title}》预约失效`,
    body: `您预约的《${title}》${deadline}预约已失效（预约编号 #${reservationId}），如需请重新预约。`,
  };
}

/**
 * 写一条「预约到书」通知（在调用方事务内）。返回通知编号。
 * 约定（DES-47、NFR-04）：通知与预约 / 副本状态变更处于同一事务；`notification` 不设（类型，预约 ID）唯一约束。
 */
function writeReadyNotification(tx: Database, row: ReservationRow, holdDeadline: string): number {
  const biblio = findBiblioById(tx, row.biblio_id);
  const title = biblio?.title ?? `书目 #${row.biblio_id}`;
  const text = readyNotificationText(title, row.id, holdDeadline);
  return insertNotification(tx, {
    readerId: row.reader_id,
    biblioId: row.biblio_id,
    reservationId: row.id,
    type: NOTIFICATION_TYPE_READY,
    title: text.title,
    body: text.body,
    createdAt: now(),
  });
}

/** 写一条「预约失效」通知（在调用方事务内）。返回通知编号。 */
function writeExpiredNotification(tx: Database, row: ReservationRow): number {
  const biblio = findBiblioById(tx, row.biblio_id);
  const title = biblio?.title ?? `书目 #${row.biblio_id}`;
  const text = expiredNotificationText(title, row.id, row.hold_deadline);
  return insertNotification(tx, {
    readerId: row.reader_id,
    biblioId: row.biblio_id,
    reservationId: row.id,
    type: NOTIFICATION_TYPE_EXPIRED,
    title: text.title,
    body: text.body,
    createdAt: now(),
  });
}

/**
 * 队列推进（DES-35、DES-47、DES-72、DES-78）：**在调用方已有事务内同步执行**，不自行 BEGIN/COMMIT，
 * 不抛业务原因码（调用方的事务整体提交或回滚）。
 *
 * 步骤：
 * 1. 队首 = 该书目下 `status = '排队中'` 按 `(created_at ASC, id ASC)` 的最小一条；
 * 2. 无队首：副本回「在馆」（`借出 → 在馆` / `预约保留 → 在馆`，条件写；`在馆` 及 `下架` / `丢失` 不动）；
 * 3. 有队首：释放副本须可锁定（`借出` / `预约保留` / `在馆`）；副本不存在或 `下架` / `丢失` 时不顺延
 *    （队首保持「排队中」，等待其它副本或下次释放）；
 * 4. 队首条件写（`排队中 → 已到书待取`）：`ready_date = readyDate`、
 *    `hold_deadline = computeHoldDeadline(readyDate, snap_hold_days)`（用该预约下单时的保留天数快照，
 *    重新起算，DES-76）、`locked_copy_id = releasedCopyId`；`changes !== 1` 视为并发 / 数据已被处置，不顺延；
 *    部分唯一索引 `ux_reservation_locked_copy_ready` 冲突（该副本已被其它「已到书待取」锁定）同样不顺延；
 * 5. 副本条件写（来源态 → `预约保留`）；`changes !== 1` 说明事务内状态被意外改变 → 抛内部错误回滚；
 * 6. 同事务写「预约到书」通知（`type = '预约到书'`）。
 */
export function advanceQueue(
  tx: Database,
  biblioId: number,
  releasedCopyId: number,
  readyDate: string,
): AdvanceQueueResult {
  const next = findNextQueuedReservation(tx, biblioId);
  const copy = findCopyById(tx, releasedCopyId);

  if (next === undefined) {
    // 无「排队中」预约 → 副本回「在馆」
    let copyStatus: CopyStatus | null = copy?.status ?? null;
    if (copy !== undefined) {
      if (copy.status === '借出') {
        if (markCopyStatus(tx, releasedCopyId, '在馆', '借出') === 1) copyStatus = '在馆';
      } else if (copy.status === '预约保留') {
        if (markCopyStatus(tx, releasedCopyId, '在馆', '预约保留') === 1) copyStatus = '在馆';
      }
    }
    return { reservationId: null, copyId: releasedCopyId, copyStatus, notificationId: null, holdDeadline: null };
  }

  // 有「排队中」预约：释放副本必须可锁定
  if (copy === undefined) {
    return { reservationId: null, copyId: releasedCopyId, copyStatus: null, notificationId: null, holdDeadline: null };
  }
  if (copy.status !== '借出' && copy.status !== '预约保留' && copy.status !== '在馆') {
    return { reservationId: null, copyId: releasedCopyId, copyStatus: copy.status, notificationId: null, holdDeadline: null };
  }

  const holdDeadline = computeHoldDeadline(readyDate, next.snap_hold_days);
  let marked: number;
  try {
    marked = markReservationReady(tx, { id: next.id, copyId: releasedCopyId, readyDate, holdDeadline });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      // ux_reservation_locked_copy_ready：该副本已被其它「已到书待取」锁定（数据异常）→ 不顺延、不改副本
      return { reservationId: null, copyId: releasedCopyId, copyStatus: copy.status, notificationId: null, holdDeadline: null };
    }
    throw error;
  }
  if (marked !== 1) {
    // 队首已不处于「排队中」（并发 / 数据已被处置）→ 不顺延
    return { reservationId: null, copyId: releasedCopyId, copyStatus: copy.status, notificationId: null, holdDeadline: null };
  }

  const locked = markCopyStatus(tx, releasedCopyId, '预约保留', copy.status);
  if (locked !== 1) {
    throw new Error(`队列顺延锁定副本失败：副本 #${releasedCopyId} 状态在事务内被意外改变`);
  }

  const notificationId = writeReadyNotification(tx, next, holdDeadline);
  return { reservationId: next.id, copyId: releasedCopyId, copyStatus: '预约保留', notificationId, holdDeadline };
}

// 模块加载即接入 T-06 还书后的队列推进（`services/loan.ts` 的 `setQueueAdvancer` 接入点）。
// `loan.ts` 不反向依赖本模块，无循环依赖；未加载本模块时还书走 loan.ts 的安全降级路径。
setQueueAdvancer(advanceQueue);

/* ------------------------------------------------------------------ *
 * 二、下单（DES-34、DES-44、DES-74；REQ-20、REQ-26）
 * ------------------------------------------------------------------ */

export interface CreateReservationByReaderInput {
  biblioId?: unknown;
}

export interface CreateReservationByAdminInput {
  cardNo?: unknown;
  readerId?: unknown;
  biblioId?: unknown;
}

/**
 * 下单写事务体（**调用方须已在事务内**）。
 *
 * 校验顺序固定（首个失败即返回唯一码，DES-34、DES-74）：
 * 1. 书目存在 → `E_NOT_FOUND / 书目`；
 * 2. 账号正常 → `E_ACCOUNT_DISABLED`；
 * 3. 冻结三序（逾期 → 欠费 → 损坏未处理）→ `E_FROZEN_OVERDUE / E_FROZEN_FINE / E_FROZEN_DAMAGE`；
 * 4. 预约上限（在途预约数 ≥ 读者类型的 `reserve_limit`）→ `E_RESERVATION_LIMIT`；
 * 5. 该书目存在可借副本 → `E_RESERVATION_NOT_ALLOWED / AVAILABLE_COPY_EXISTS`；
 * 6. 已有有效预约（同一读者同一书目）→ `E_RESERVATION_DUPLICATE`；
 * 7. 本人有该书目未还借阅 → `E_RESERVATION_NOT_ALLOWED / ALREADY_BORROWED`。
 * 通过后写 `reservation`：状态固定「排队中」，`snap_hold_days` = 当前规则参数 `hold_days`。
 */
function placeReservationInTx(
  tx: Database,
  reader: ReaderRow,
  biblioId: number,
  field: string,
  readerField: string,
): ReservationView {
  // 步 1：书目存在
  const biblio = findBiblioById(tx, biblioId);
  if (biblio === undefined) throw notFoundError('书目', { field });

  // 步 2：账号正常
  if (reader.status !== '正常') {
    throw new AppError('E_ACCOUNT_DISABLED', 'DEFAULT', {}, { field: readerField });
  }

  const refDate = today();

  // 步 3：冻结三序（逾期 → 欠费 → 损坏未处理）
  assertReaderNotFrozen(tx, reader.id, refDate);

  // 步 4：预约上限（在途预约数 ≥ reserve_limit）
  const rule = ruleParam(tx, reader.reader_type);
  if (isReservationLimitReached(countActiveReservations(tx, reader.id), rule.reserveLimit)) {
    throw new AppError('E_RESERVATION_LIMIT', 'DEFAULT', { 上限: rule.reserveLimit }, { field });
  }

  // 步 5：该书目尚有可借副本 → 不允预约（口径同 domain/rules.ts 的 isAvailableCopy）
  if (hasAvailableCopy(listCopiesByBiblio(tx, biblioId))) {
    throw new AppError('E_RESERVATION_NOT_ALLOWED', 'AVAILABLE_COPY_EXISTS', {}, { field });
  }

  // 步 6：同一读者同一书目至多一条有效预约
  if (findActiveReservationByReaderBiblio(tx, reader.id, biblioId) !== undefined) {
    throw new AppError('E_RESERVATION_DUPLICATE', 'DEFAULT', {}, { field });
  }

  // 步 7：本人已有该书目未还借阅
  if (hasOpenLoanForReaderBiblio(tx, reader.id, biblioId)) {
    throw new AppError('E_RESERVATION_NOT_ALLOWED', 'ALREADY_BORROWED', {}, { field });
  }

  // 写入（snap_hold_days 为下单瞬间的规则参数快照，NFR-15）
  const snapshot = reservationSnapshot(ruleParamValues(tx, reader.reader_type));
  let reservationId: number;
  try {
    reservationId = insertReservation(tx, {
      biblioId,
      readerId: reader.id,
      snapHoldDays: snapshot.snap_hold_days,
      createdAt: now(),
    });
  } catch (error) {
    // 部分唯一索引 ux_reservation_active_reader_biblio：并发重复预约（DES-79）
    if (isUniqueConstraintError(error)) {
      throw new AppError('E_RESERVATION_DUPLICATE', 'DEFAULT', {}, { field });
    }
    throw error;
  }

  return loadReservationView(tx, reservationId);
}

/**
 * 读者下单（POST `/api/reader/reservations`，DES-44、DES-74；REQ-20）。
 * 读者 id 一律取自会话主体（路由层传入），不接受请求体里的读者 id。
 */
export function createReservationByReader(
  db: Database,
  readerId: number,
  input: CreateReservationByReaderInput,
): ReservationView {
  const biblioId = parsePositiveInt(input.biblioId, '书目编号', 'biblioId');

  return withImmediateTransaction(db, () => {
    const reader = findReaderById(db, readerId);
    if (reader === undefined) throw notFoundError('读者');
    return placeReservationInTx(db, reader, biblioId, 'biblioId', 'biblioId');
  });
}

/**
 * 管理员代读者下单（POST `/api/admin/reservations`，DES-44、DES-74）。
 * 读者定位：优先 `cardNo`（规范化后匹配），否则 `readerId`；两者都未给 → 字段校验错误。
 */
export function createReservationByAdmin(db: Database, input: CreateReservationByAdminInput): ReservationView {
  const cardNo = optionalText(input.cardNo, '证件号', 'cardNo');
  const hasReaderId = input.readerId !== undefined && input.readerId !== null && input.readerId !== '';
  if (cardNo === null && !hasReaderId) {
    throw fieldValidationError('证件号', '不能为空', { field: 'cardNo' });
  }
  const readerId = cardNo === null ? parsePositiveInt(input.readerId, '读者编号', 'readerId') : null;
  const biblioId = parsePositiveInt(input.biblioId, '书目编号', 'biblioId');

  return withImmediateTransaction(db, () => {
    const reader =
      cardNo !== null ? findReaderByCardNo(db, normalizeCardNo(cardNo)) : findReaderById(db, readerId as number);
    if (reader === undefined) {
      throw notFoundError('读者', { field: cardNo !== null ? 'cardNo' : 'readerId' });
    }
    return placeReservationInTx(db, reader, biblioId, 'biblioId', cardNo !== null ? 'cardNo' : 'readerId');
  });
}

/* ------------------------------------------------------------------ *
 * 三、取书（DES-34、DES-44、DES-76；REQ-22、DEC-02、DEC-09②、DEC-11）
 * ------------------------------------------------------------------ */

export interface PickupInput {
  /** 预约编号（路径 A：按预约取书） */
  reservationId?: unknown;
  /** 副本编号（路径 B：预约编号 + 副本编号；或 副本编号 + 证件号） */
  copyCode?: unknown;
  /** 读者证件号（路径 B：副本编号 + 证件号） */
  cardNo?: unknown;
}

/** 取书成功的结果（借阅摘要 + 预约摘要，供 A5 处置摘要原样展示）。 */
export interface PickupResult {
  reservationId: number;
  /** 取书后预约状态（固定「已完成」） */
  reservationStatus: ReservationStatus;
  /** 取书时的保留截止日 */
  holdDeadline: string;
  loanId: number;
  biblioId: number;
  copyId: number;
  copyCode: string;
  copyLocation: string;
  copyStatus: CopyStatus;
  title: string;
  readerId: number;
  readerName: string;
  /** 证件号（脱敏） */
  cardNo: string;
  readerType: ReaderType;
  loanDate: string;
  dueDate: string;
  snapLoanDays: number;
  snapMaxRenew: number;
  snapRenewDays: number;
  remainingRenew: number;
  renewedCount: number;
  closeType: string;
  createdAt: string;
}

/** 取书事务体的两种结局：完成（提交）或保留期已过（同事务失效处置后提交，再抛 `E_HOLD_EXPIRED`）。 */
type PickupOutcome =
  | { kind: 'done'; result: PickupResult }
  | { kind: 'expired'; holdDeadline: string };

function holdExpiredError(holdDeadline: string, field: string): AppError {
  return new AppError('E_HOLD_EXPIRED', 'DEFAULT', { 保留截止日: holdDeadline }, { field });
}

/**
 * 「已到书待取」预约的失效处置（在调用方事务内，用于取书超期与到期失效清扫）：
 * 1. 条件写：`已到书待取 → 已失效`，`terminal_reason = '到期未取'`，`terminal_at = now()`；
 * 2. 写「预约失效」通知（同事务）；
 * 3. 释放其锁定副本并交给 `advanceQueue`（有「排队中」→ 顺延队首并写「预约到书」通知；无 → 副本回「在馆」）。
 * 条件写未命中（并发 / 已被处置）→ 抛 `E_INVALID_STATE / RESERVATION_NOT_ACTIVE`。
 */
function expireReadyReservationInTx(tx: Database, row: ReservationRow, refDate: string): void {
  const marked = markReservationTerminal(tx, {
    id: row.id,
    fromStatus: '已到书待取',
    toStatus: '已失效',
    terminalReason: EXPIRE_REASON_NOT_PICKED,
    terminalAt: now(),
  });
  if (marked !== 1) {
    const current = findReservationById(tx, row.id);
    const status = current?.status ?? row.status;
    const error =
      reservationNotActiveError(status, OPERATION_NAMES.EXPIRE_RESERVATION) ??
      new AppError(
        'E_INVALID_STATE',
        'RESERVATION_NOT_ACTIVE',
        { 当前状态: status, 操作名称: OPERATION_NAMES.EXPIRE_RESERVATION },
        { details: { kind: 'reservation', from: status, to: '已失效' } },
      );
    throw error;
  }

  writeExpiredNotification(tx, row);

  if (row.locked_copy_id !== null) {
    advanceQueue(tx, row.biblio_id, row.locked_copy_id, refDate);
  }
}

function copyPickupResult(tx: Database, loanId: number, reservationId: number, holdDeadline: string): PickupResult {
  const detail = findLoanDetailById(tx, loanId);
  if (detail === undefined) throw new Error(`取书写入后未找到借阅记录 #${loanId}`);
  return {
    reservationId,
    reservationStatus: '已完成',
    holdDeadline,
    loanId: detail.id,
    biblioId: detail.biblio_id,
    copyId: detail.copy_id,
    copyCode: detail.copy_code,
    copyLocation: detail.copy_location,
    copyStatus: detail.copy_status,
    title: detail.title,
    readerId: detail.reader_id,
    readerName: detail.reader_name,
    cardNo: maskCardNo(detail.card_no_norm),
    readerType: detail.reader_type,
    loanDate: detail.loan_date,
    dueDate: detail.due_date,
    snapLoanDays: detail.snap_loan_days,
    snapMaxRenew: detail.snap_max_renew,
    snapRenewDays: detail.snap_renew_days,
    remainingRenew: detail.remaining_renew,
    renewedCount: detail.renewed_count,
    closeType: detail.close_type,
    createdAt: detail.created_at,
  };
}

/**
 * 取书事务体（**调用方须已在事务内**；调用方负责「读者存在 → 账号正常 → 预约存在」的定位）。
 *
 * 校验顺序固定（7 步，DES-34；**取书不检查冻结**，DEC-02）：
 * 4. 预约状态：`排队中` → `E_HOLD_NOT_READY`；终态 → `E_INVALID_STATE / RESERVATION_NOT_ACTIVE`；
 * 5. 未过保留期：`today() > hold_deadline` → 同事务失效处置（见 `expireReadyReservationInTx`），
 *    本函数返回 `expired` 结局，由调用方在**事务提交后**抛 `E_HOLD_EXPIRED`（截止日当天仍可取书，DES-76）；
 * 6. 取书所指副本 = 锁定副本：路径 B 传入的扫描副本与 `locked_copy_id` 不一致 →
 *    `E_INVALID_STATE / PICKUP_COPY_MISMATCH`；锁定副本行缺失按非法状态迁移处理；
 * 7. 借阅上限：在借笔数 ≥ `loan_limit` → `E_LOAN_LIMIT`。
 * 通过后同事务：副本 `预约保留 → 借出`（条件写）、写借阅（快照取取书时规则参数）、
 * 预约 `已到书待取 → 已完成`（`terminal_reason` / `terminal_at` 留空，DEC-11）。
 */
function performPickupInTx(
  tx: Database,
  reader: ReaderRow,
  row: ReservationRow,
  scannedCopy: CopyRow | undefined,
  field: string,
): PickupOutcome {
  const refDate = today();

  // 步 4：预约状态
  if (row.status === '排队中') {
    throw new AppError('E_HOLD_NOT_READY', 'DEFAULT', {}, { field });
  }
  const notActive = reservationNotActiveError(row.status, OPERATION_NAMES.PICKUP);
  if (notActive !== null) {
    throw new AppError(notActive.code, notActive.branch, notActive.params, {
      field,
      ...(notActive.details === undefined ? {} : { details: notActive.details }),
    });
  }

  // 步 5：保留期（截止日当天仍可取书；次日 → 失效处置后抛 E_HOLD_EXPIRED）
  const holdDeadline = row.hold_deadline;
  if (holdDeadline === null || row.locked_copy_id === null) {
    // 「已到书待取」缺锁定信息：数据异常，按非法状态迁移处理（不静默成功）
    throw new AppError(
      'E_INVALID_STATE',
      'RESERVATION_NOT_ACTIVE',
      { 当前状态: row.status, 操作名称: OPERATION_NAMES.PICKUP },
      { field, details: { kind: 'reservation', from: row.status, to: '已完成' } },
    );
  }
  if (isHoldExpired(holdDeadline, refDate)) {
    expireReadyReservationInTx(tx, row, refDate);
    return { kind: 'expired', holdDeadline };
  }

  // 步 6：取书所指副本 = 锁定副本
  const lockedCopy = findCopyById(tx, row.locked_copy_id);
  if (lockedCopy === undefined) {
    throw new AppError(
      'E_INVALID_STATE',
      'ILLEGAL_TRANSITION',
      { 对象名称: '副本', 当前状态: '未知', 操作名称: OPERATION_NAMES.PICKUP },
      { field, details: { kind: 'copy', from: '未知', to: '借出' } },
    );
  }
  if (scannedCopy !== undefined && scannedCopy.id !== lockedCopy.id) {
    throw new AppError(
      'E_INVALID_STATE',
      'PICKUP_COPY_MISMATCH',
      { 副本编号: scannedCopy.copy_code, 锁定副本编号: lockedCopy.copy_code },
      { field: 'copyCode' },
    );
  }

  // 步 7：借阅上限（取书不检查冻结，DEC-02）
  const rule = ruleParam(tx, reader.reader_type);
  if (isLoanLimitReached(countOpenLoans(tx, reader.id), rule.loanLimit)) {
    throw new AppError('E_LOAN_LIMIT', 'DEFAULT', { 上限: rule.loanLimit }, { field });
  }

  // 副本：预约保留 → 借出（条件写，DES-79）
  const taken = markCopyStatus(tx, lockedCopy.id, '借出', '预约保留');
  if (taken !== 1) {
    const current = findCopyById(tx, lockedCopy.id);
    const currentStatus = current === undefined ? '未知' : current.status;
    throw new AppError(
      'E_INVALID_STATE',
      'ILLEGAL_TRANSITION',
      { 对象名称: '副本', 当前状态: currentStatus, 操作名称: OPERATION_NAMES.PICKUP },
      { field: 'copyCode', details: { kind: 'copy', from: currentStatus, to: '借出' } },
    );
  }

  // 写借阅（快照取取书时当前规则参数，NFR-15）
  const loanDate = refDate;
  const snapshot = loanSnapshot({
    loan_days: rule.loanDays,
    max_renew: rule.maxRenew,
    renew_days: rule.renewDays,
  });
  const dueDate = computeDueDate(loanDate, snapshot.snap_loan_days);
  let loanId: number;
  try {
    loanId = insertLoan(tx, {
      biblioId: row.biblio_id,
      copyId: lockedCopy.id,
      readerId: reader.id,
      loanDate,
      dueDate,
      snapLoanDays: snapshot.snap_loan_days,
      snapMaxRenew: snapshot.snap_max_renew,
      snapRenewDays: snapshot.snap_renew_days,
      remainingRenew: snapshot.remaining_renew,
      renewedCount: snapshot.renewed_count,
      createdAt: now(),
    });
  } catch (error) {
    // 部分唯一索引 ux_loan_open_copy：同一副本并发借出（DES-79）
    if (isUniqueConstraintError(error)) {
      throw new AppError(
        'E_INVALID_STATE',
        'ILLEGAL_TRANSITION',
        { 对象名称: '副本', 当前状态: '预约保留', 操作名称: OPERATION_NAMES.PICKUP },
        { field: 'copyCode', details: { kind: 'copy', from: '预约保留', to: '借出' } },
      );
    }
    throw error;
  }

  // 预约：已到书待取 → 已完成（terminal_reason / terminal_at 留空，DEC-11）
  const completed = markReservationCompleted(tx, row.id, lockedCopy.id);
  if (completed !== 1) {
    throw new AppError(
      'E_INVALID_STATE',
      'RESERVATION_NOT_ACTIVE',
      { 当前状态: row.status, 操作名称: OPERATION_NAMES.PICKUP },
      { field, details: { kind: 'reservation', from: row.status, to: '已完成' } },
    );
  }

  return { kind: 'done', result: copyPickupResult(tx, loanId, row.id, holdDeadline) };
}

/** 路径 A：按预约编号取书（可选 `copyCode` 作二次核对）。 */
function pickupByReservationIdInTx(tx: Database, reservationId: number, copyCode: string | null): PickupOutcome {
  const row = findReservationById(tx, reservationId);
  if (row === undefined) throw notFoundError('预约', { field: 'reservationId' });

  const reader = findReaderById(tx, row.reader_id);
  if (reader === undefined) throw notFoundError('读者', { field: 'reservationId' });
  if (reader.status !== '正常') {
    throw new AppError('E_ACCOUNT_DISABLED', 'DEFAULT', {}, { field: 'reservationId' });
  }

  let scanned: CopyRow | undefined;
  if (copyCode !== null) {
    const copy = findCopyByCode(tx, copyCode);
    if (copy === undefined) throw notFoundError('副本', { field: 'copyCode' });
    scanned = copy;
  }

  return performPickupInTx(tx, reader, row, scanned, 'reservationId');
}

/**
 * 路径 B：副本编号 + 证件号取书。
 * 定位顺序：读者存在（`E_NOT_FOUND / 读者`）→ 账号正常（`E_ACCOUNT_DISABLED`）→ 副本存在
 * （`E_NOT_FOUND / 副本`）→ 该读者在该书目上的有效预约；无有效预约时取该读者在该书目上的最近一条预约
 * （用于返回终态原因码：非活动 → `E_INVALID_STATE / RESERVATION_NOT_ACTIVE`）；都没有 → `E_NOT_FOUND / 预约`。
 */
function pickupByCopyAndCardInTx(tx: Database, copyCode: string, cardNoNorm: string): PickupOutcome {
  const reader = findReaderByCardNo(tx, cardNoNorm);
  if (reader === undefined) throw notFoundError('读者', { field: 'cardNo' });
  if (reader.status !== '正常') {
    throw new AppError('E_ACCOUNT_DISABLED', 'DEFAULT', {}, { field: 'cardNo' });
  }

  const copy = findCopyByCode(tx, copyCode);
  if (copy === undefined) throw notFoundError('副本', { field: 'copyCode' });

  const row =
    findActiveReservationByReaderBiblio(tx, reader.id, copy.biblio_id) ??
    findLatestReservationByReaderBiblio(tx, reader.id, copy.biblio_id);
  if (row === undefined) throw notFoundError('预约', { field: 'copyCode' });

  return performPickupInTx(tx, reader, row, copy, 'copyCode');
}

/**
 * 预约取书（POST `/api/admin/pickups`，DES-44、DES-34、DES-76；REQ-22）。
 *
 * 两种输入方式（DES-44）：
 * - `reservationId`（可附 `copyCode` 核对）：按预约取书；
 * - `copyCode` + `cardNo`：按读者在该书目上的预约取书。
 *
 * 一次请求只返回首个命中码（顺序见 `performPickupInTx`）；`E_HOLD_EXPIRED` 之前已提交的失效处置
 * （预约置「已失效 / 到期未取」+「预约失效」通知 + 释放副本并顺延）不随该错误回滚（REQ-22：
 * 超期仍来取书时预约判为到期未取）。
 */
export function pickupReservation(db: Database, input: PickupInput): PickupResult {
  const hasReservationId =
    input.reservationId !== undefined && input.reservationId !== null && input.reservationId !== '';

  if (hasReservationId) {
    const reservationId = parsePositiveInt(input.reservationId, '预约编号', 'reservationId');
    const copyCode = optionalText(input.copyCode, '副本编号', 'copyCode');
    const outcome = withImmediateTransaction(db, () => pickupByReservationIdInTx(db, reservationId, copyCode));
    if (outcome.kind === 'expired') throw holdExpiredError(outcome.holdDeadline, 'reservationId');
    return outcome.result;
  }

  const copyCode = requireText(input.copyCode, '副本编号', 'copyCode');
  const cardNoNorm = normalizeCardNo(requireText(input.cardNo, '证件号', 'cardNo'));
  const outcome = withImmediateTransaction(db, () => pickupByCopyAndCardInTx(db, copyCode, cardNoNorm));
  if (outcome.kind === 'expired') throw holdExpiredError(outcome.holdDeadline, 'copyCode');
  return outcome.result;
}

/* ------------------------------------------------------------------ *
 * 四、取消（DES-44、DES-75；REQ-21、REQ-23、DEC-11）
 * ------------------------------------------------------------------ */

/** 取消结果（含被释放的副本与队列推进结果）。 */
export interface CancelReservationResult {
  reservation: ReservationView;
  /** 取消前的状态（`排队中` 或 `已到书待取`） */
  cancelledFromStatus: '排队中' | '已到书待取';
  /** 被解除锁定的副本编号（仅取消「已到书待取」时非空） */
  releasedCopyId: number | null;
  /** 队列推进结果（仅取消「已到书待取」时非空：顺延队首 / 副本回在馆） */
  queueAdvanced: AdvanceQueueResult | null;
}

/**
 * 取消事务体（**调用方须已在事务内**）：
 * - 预约须处于「排队中」或「已到书待取」（终态 → `E_INVALID_STATE / RESERVATION_NOT_ACTIVE`）；
 * - 条件写 `→ 已取消`（`terminal_reason` = 读者主动取消 / 管理员取消，`terminal_at = now()`；DEC-11）；
 * - 若取消前为「已到书待取」且已锁定副本：释放并交给 `advanceQueue`（顺延队首 / 副本回在馆）。
 */
function cancelInTx(
  tx: Database,
  reservationId: number,
  terminalReason: TerminalReason,
): CancelReservationResult {
  const row = findReservationById(tx, reservationId);
  if (row === undefined) throw notFoundError('预约');

  const notActive = reservationNotActiveError(row.status, OPERATION_NAMES.CANCEL_RESERVATION);
  if (notActive !== null) throw notActive;

  const fromStatus = row.status as '排队中' | '已到书待取';
  const marked = markReservationTerminal(tx, {
    id: row.id,
    fromStatus,
    toStatus: '已取消',
    terminalReason,
    terminalAt: now(),
  });
  if (marked !== 1) {
    const current = findReservationById(tx, row.id);
    const status = current?.status ?? row.status;
    throw (
      reservationNotActiveError(status, OPERATION_NAMES.CANCEL_RESERVATION) ??
      new AppError(
        'E_INVALID_STATE',
        'RESERVATION_NOT_ACTIVE',
        { 当前状态: status, 操作名称: OPERATION_NAMES.CANCEL_RESERVATION },
        { details: { kind: 'reservation', from: status, to: '已取消' } },
      )
    );
  }

  let releasedCopyId: number | null = null;
  let queueAdvanced: AdvanceQueueResult | null = null;
  if (fromStatus === '已到书待取' && row.locked_copy_id !== null) {
    releasedCopyId = row.locked_copy_id;
    queueAdvanced = advanceQueue(tx, row.biblio_id, row.locked_copy_id, today());
  }

  return { reservation: loadReservationView(tx, row.id), cancelledFromStatus: fromStatus, releasedCopyId, queueAdvanced };
}

/**
 * 读者取消本人预约（POST `/api/reader/reservations/:id/cancel`，DES-44；REQ-21）。
 * 顺序（DES-81）：预约存在（`E_NOT_FOUND / 预约`）→ 归属（非本人 → `E_FORBIDDEN`，不泄露对象信息）→
 * 状态（非「排队中」/「已到书待取」→ `E_INVALID_STATE / RESERVATION_NOT_ACTIVE`）。
 */
export function cancelReservationByReader(
  db: Database,
  readerId: number,
  rawReservationId: unknown,
): CancelReservationResult {
  const reservationId = parseReservationIdOrNotFound(rawReservationId);

  const probe = findReservationById(db, reservationId);
  if (probe === undefined) throw notFoundError('预约');
  if (probe.reader_id !== readerId) throw new AppError('E_FORBIDDEN', 'DEFAULT');

  return withImmediateTransaction(db, () => cancelInTx(db, reservationId, CANCEL_REASON_BY_READER));
}

/**
 * 管理员取消 / 释放预约（POST `/api/admin/reservations/:id/cancel`，DES-44；REQ-21、REQ-23）。
 * 取消「已到书待取」时释放锁定副本并顺延队首（`advanceQueue`）；取消「排队中」只改状态、不动副本。
 */
export function cancelReservationByAdmin(db: Database, rawReservationId: unknown): CancelReservationResult {
  const reservationId = parseReservationIdOrNotFound(rawReservationId);
  return withImmediateTransaction(db, () => cancelInTx(db, reservationId, CANCEL_REASON_BY_ADMIN));
}

/* ------------------------------------------------------------------ *
 * 五、到期失效清扫（DES-76；REQ-22、REQ-23、DEC-11）
 * ------------------------------------------------------------------ */

export interface HoldExpiryFailure {
  reservationId: number;
  message: string;
}

/** 到期失效清扫结果（扫描 / 成功 / 跳过 / 失败条数）。 */
export interface HoldExpirySweepResult {
  refDate: string;
  scanned: number;
  expired: number;
  skipped: number;
  failed: number;
  advanced: number;
  failures: HoldExpiryFailure[];
}

/**
 * 到期未取清扫（DES-76；REQ-22）：`status = '已到书待取'` 且 `hold_deadline < refDate`
 * （即 `today() > hold_deadline`，截止日当天不算过期）逐条置「已失效 / 到期未取」：
 * 同事务写「预约失效」通知、释放锁定副本并交给 `advanceQueue`（顺延或回在馆）。
 *
 * 每条独立事务（`BEGIN IMMEDIATE`），单条失败只回滚该条并记入 `failures`，不影响其余。
 * `refDate` 缺省取 `today()`；供脚本 / 测试注入固定日期。
 */
export function sweepExpiredHolds(db: Database, refDate: string = today()): HoldExpirySweepResult {
  const rows = listOverdueReadyReservations(db, refDate);
  const result: HoldExpirySweepResult = {
    refDate,
    scanned: rows.length,
    expired: 0,
    skipped: 0,
    failed: 0,
    advanced: 0,
    failures: [],
  };

  for (const row of rows) {
    try {
      const outcome = withImmediateTransaction(db, (): { kind: 'expired' | 'skipped'; advanced: boolean } => {
        const marked = markReservationTerminal(db, {
          id: row.id,
          fromStatus: '已到书待取',
          toStatus: '已失效',
          terminalReason: EXPIRE_REASON_NOT_PICKED,
          terminalAt: now(),
        });
        if (marked !== 1) return { kind: 'skipped', advanced: false }; // 条件写未命中：已被并发处置
        writeExpiredNotification(db, row);
        let advanced = false;
        if (row.locked_copy_id !== null) {
          const adv = advanceQueue(db, row.biblio_id, row.locked_copy_id, refDate);
          advanced = adv.reservationId !== null;
        }
        return { kind: 'expired', advanced };
      });
      if (outcome.kind === 'skipped') {
        result.skipped += 1;
        continue;
      }
      result.expired += 1;
      if (outcome.advanced) result.advanced += 1;
    } catch (error) {
      result.failed += 1;
      result.failures.push({
        reservationId: row.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (process.env.NODE_ENV !== 'test') {
    console.log(
      `[预约到期失效] 日期 ${refDate}：扫描 ${result.scanned} 条，成功 ${result.expired} 条，跳过 ${result.skipped} 条，失败 ${result.failed} 条`,
    );
  }
  return result;
}

/* ------------------------------------------------------------------ *
 * 六、预约列表（DES-43、DES-44；REQ-21）
 * ------------------------------------------------------------------ */

export interface ReservationListQuery {
  /** 状态（五值之一；读者端与管理员端均可用） */
  status?: unknown;
  /** 书目编号（管理员筛选） */
  biblioId?: unknown;
  /** 证件号（管理员筛选；规范化后模糊匹配） */
  cardNo?: unknown;
  /** 读者姓名（管理员筛选；别名 `readerName`） */
  name?: unknown;
  readerName?: unknown;
  /** 书名关键字（管理员筛选；别名 `keyword`） */
  title?: unknown;
  keyword?: unknown;
  page?: unknown;
  pageSize?: unknown;
}

export interface ReservationListResult {
  items: ReservationView[];
  pagination: { total: number; page: number; pageSize: number };
}

const EMPTY_RESERVATION_QUERY: ReservationListQuery = {};

function parseStatusFilter(value: unknown): ReservationStatus | undefined {
  const text = optionalText(value, '状态', 'status', 16);
  if (text === null) return undefined;
  if (!(RESERVATION_LIST_STATUSES as readonly string[]).includes(text)) {
    throw fieldValidationError('状态', `须为 ${RESERVATION_LIST_STATUSES.join(' / ')} 之一`, { field: 'status' });
  }
  return text as ReservationStatus;
}

interface NormalizedReservationQuery {
  filters: ReservationListFilters;
  page: number;
  pageSize: number;
}

function normalizeListQuery(query: ReservationListQuery, readerId?: number): NormalizedReservationQuery {
  const filters: ReservationListFilters = {};
  if (readerId !== undefined) filters.readerId = readerId;

  if (readerId === undefined) {
    const hasBiblioId = query.biblioId !== undefined && query.biblioId !== null && query.biblioId !== '';
    if (hasBiblioId) filters.biblioId = parsePositiveInt(query.biblioId, '书目编号', 'biblioId');

    const cardNo = optionalText(query.cardNo, '证件号', 'cardNo');
    if (cardNo !== null) filters.cardNoPattern = likePattern(normalizeCardNo(cardNo));

    const name = optionalText(query.name, '姓名', 'name') ?? optionalText(query.readerName, '姓名', 'readerName');
    if (name !== null) filters.namePattern = likePattern(name);

    const title = optionalText(query.title, '书名关键字', 'title') ?? optionalText(query.keyword, '书名关键字', 'keyword');
    if (title !== null) filters.titlePattern = likePattern(title);
  }

  const status = parseStatusFilter(query.status);
  if (status !== undefined) filters.status = status;

  const page = optionalPositiveInt(query.page, 1, '页码', 'page');
  const pageSize = optionalPositiveInt(
    query.pageSize,
    RESERVATION_PAGE_SIZE_DEFAULT,
    '每页条数',
    'pageSize',
    RESERVATION_PAGE_SIZE_MAX,
  );

  return { filters, page, pageSize };
}

function runReservationList(db: Database, normalized: NormalizedReservationQuery): ReservationListResult {
  const offset = (normalized.page - 1) * normalized.pageSize;
  const { rows, total } = listReservations(db, normalized.filters, normalized.pageSize, offset);
  return {
    items: rows.map(toReservationView),
    pagination: { total, page: normalized.page, pageSize: normalized.pageSize },
  };
}

/**
 * 预约管理列表（GET `/api/admin/reservations`，DES-43、DES-44；REQ-21）。
 * 筛选：状态 / 书目编号 / 证件号 / 姓名 / 书名关键字；排序固定 `created_at DESC, id DESC`，
 * 分页默认每页 20（上限 100）。每行附 `queuePosition`（排队中 = 身前条数 + 1；已到书待取 = 1；终态 = null）。
 */
export function listAdminReservations(
  db: Database,
  query: ReservationListQuery = EMPTY_RESERVATION_QUERY,
): ReservationListResult {
  return runReservationList(db, normalizeListQuery(query));
}

/**
 * 我的预约（GET `/api/reader/reservations`，DES-43、DES-44；REQ-21）：固定只查本人，
 * 忽略管理员专属筛选条件（书目编号 / 证件号 / 姓名 / 书名），仅支持状态与分页。
 */
export function listMyReservations(
  db: Database,
  readerId: number,
  query: ReservationListQuery = EMPTY_RESERVATION_QUERY,
): ReservationListResult {
  return runReservationList(
    db,
    normalizeListQuery({ status: query.status, page: query.page, pageSize: query.pageSize }, readerId),
  );
}

/* ------------------------------------------------------------------ *
 * 供其他模块复用的只读口径（不写库、不做权限判定）
 * ------------------------------------------------------------------ */

/** 该预约当前是否处于有效（在途）状态：排队中 / 已到书待取。 */
export function isActiveReservation(row: Pick<ReservationRow, 'status'>): boolean {
  return row.status === '排队中' || row.status === '已到书待取';
}

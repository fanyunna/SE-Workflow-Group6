/**
 * 借阅模块业务层（DES-34、DES-43、DES-13、DES-71～DES-73、DES-79、DES-81；
 * REQ-14～REQ-19、REQ-26、NFR-04、NFR-05、NFR-13、NFR-14、DEC-01、DEC-02、DEC-06）。
 *
 * 四类用例（路由见 `routes/admin/loans.ts` 与 `routes/reader/loans.ts`）：
 * - **借出** `borrowBook(db, { cardNo, copyCode })`：校验顺序固定
 *   读者存在 → 账号正常 → 冻结三序（逾期 → 欠费 → 损坏未处理）→ 借阅上限 → 该副本「在馆」且未损坏；
 *   通过后同事务写 `loan`（含 `snap_*` 快照）并把副本置「借出」（`markCopyBorrowed` 条件写，DES-71）。
 *   **不设书目级占位**：只校验被借出的这一个副本，同书目其他在馆副本仍可借出（DEC-06②）。
 *   抢占失败（条件写 `changes === 0` 或部分唯一索引 `ux_loan_open_copy` 冲突）→ `E_COPY_NOT_AVAILABLE`。
 * - **还书结案** `returnBook(db, { copyCode })`：无未结借阅 / 重复还书 → `E_INVALID_STATE`（`NO_OPEN_LOAN`）；
 *   `closeLoanAsReturned` 条件写（`changes === 1`）→ 逾期天数 = `max(0, 结案日 − 应还日)`；
 *   `> 0` 时**同事务**一次性生成唯一一条「待缴」罚款（单价取当前 `fine_unit_fen` 并写 `snap_unit_fen`，DEC-01）；
 *   副本去向：该书目有「排队中」预约 → 交由 T-07 的队列推进（`advanceQueue`，见 `setQueueAdvancer` 接入点），
 *   无 → 副本回「在馆」（`markCopyStatus` 条件写）。以上全部在同一 `BEGIN IMMEDIATE` 事务内（DES-72）。
 * - **续借** `renewLoanByAdmin(db, { copyCode })` / `renewLoanByReader(db, readerId, loanId)`：
 *   记录存在（`E_NOT_FOUND`）→ 归属（读者仅本人，`E_FORBIDDEN`）→ 在借（`E_INVALID_STATE`）→
 *   账号正常（`E_ACCOUNT_DISABLED`）→ 冻结三序（`E_FROZEN_*`）→ 书目无「排队中」/「已到书待取」预约
 *   （`E_RENEW_RESERVED`）→ 剩余续借次数 > 0（`E_RENEW_LIMIT`）；通过后 `due_date += snap_renew_days`、
 *   `remaining_renew − 1`、`renewed_count + 1`（条件写失败同样 → `E_RENEW_LIMIT`，DES-73 / DES-79）。
 * - **借阅记录查询** `listLoanRecords` / `getLoanDetail` / `listMyLoans` / `getMyLoanDetail`：
 *   管理员按证件号 / 姓名 / 副本编号 / 书名 / 状态 / 借出日区间筛选，读者仅本人；
 *   `overdueDays` 为派生值（在借 = `max(0, today − due_date)`，已结案 = 落库的 `overdue_days_closed`）；
 *   状态筛选「逾期」= 在借且 `due_date < today`，**不依赖罚款是否存在**（DEC-01 / DEC-06）；
 *   排序固定 `loan_date DESC, id DESC`（REQ-18），每页 20（`pageSize` 上限 100）。
 *
 * 并发口径（NFR-05、DES-79）：所有抢占/状态迁移均为条件写并检查 `changes`，失败即抛错回滚（不留部分写入）；
 * 被抢占的败者按上表映射到既有原因码，不新增原因码。
 *
 * 证件号输出统一脱敏（DEC-02：`****` + 后 4 位）；筛选入参按 normalizeCardNo 归一后匹配 `card_no_norm`。
 */

import { isUniqueConstraintError, withImmediateTransaction, type Database } from '../db/connection';
import { isValidDateString, now, today } from '../domain/clock';
import {
  computeDueDate,
  computeFineFen,
  computeOverdueDays,
  computeRenewedDueDate,
  formatYuan,
  isLoanLimitReached,
  isRenewQuotaExhausted,
  loanSnapshot,
} from '../domain/rules';
import {
  OPERATION_NAMES,
  type CopyStatus,
  type FineStatus,
  type LoanCloseType,
  type ReaderType,
} from '../domain/states';
import { AppError, fieldValidationError, notFoundError } from '../errors';
import { findReaderByCardNo, findReaderById, hasQueuedReservation, type ReaderRow } from '../repo/auth';
import { findCopyByCode, findCopyById, markCopyBorrowed, markCopyStatus, type CopyRow } from '../repo/catalog';
import {
  closeLoanAsReturned,
  findLoanById,
  findLoanDetailById,
  findOpenLoanByCopyId,
  insertFine,
  insertLoan,
  listLoans,
  renewOpenLoan,
  type LoanDetailRow,
  type LoanListFilters,
  type LoanListStatus,
  type LoanRow,
} from '../repo/loan';
import { maskCardNo, normalizeCardNo } from './auth';
import { assertReaderNotFrozen, countOpenLoans, fineUnitFen, ruleParam, type RuleParamView } from './rule';

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

/** 借阅记录列表默认每页条数（REQ-18：每页 20）。 */
export const LOAN_PAGE_SIZE_DEFAULT = 20;
/** 借阅记录列表每页条数上限。 */
export const LOAN_PAGE_SIZE_MAX = 100;
/** 文本输入（证件号 / 副本编号 / 筛选关键字）最大长度。 */
export const LOAN_TEXT_MAX_LENGTH = 64;

/** 列表状态筛选值域（REQ-18：在借 / 已归还 / 逾期；另支持丢失结案以覆盖全部 `close_type`）。 */
export const LOAN_LIST_STATUSES: readonly LoanListStatus[] = Object.freeze(['在借', '已归还', '丢失结案', '逾期']);

/* ------------------------------------------------------------------ *
 * 还书后的队列推进接入点（T-07 `services/reservation.ts` 的 advanceQueue）
 * ------------------------------------------------------------------ */

/**
 * 队列推进实现签名：`advanceQueue(tx, biblioId, releasedCopyId, refDate)`。
 * 约定（DES-72、DES-34）：还书后若该书目存在「排队中」预约，由队列推进把队首置「已到书待取」、
 * 把归还副本锁定为「预约保留」并写通知；无排队中预约时副本回「在馆」（本文件自行完成）。
 */
export type QueueAdvancer = (
  tx: Database,
  biblioId: number,
  releasedCopyId: number,
  refDate: string,
) => void;

let queueAdvancer: QueueAdvancer | null = null;

/**
 * 注册还书后的队列推进实现（只注册一次）。
 *
 * `services/reservation.ts` 属 T-07，尚未交付，故本文件不直接 import 它，而是保留该接入点：
 * T-07 交付后由其模块加载时（或 T-10 在 `routes/index.ts` 装配时）调用
 * `setQueueAdvancer(advanceQueue)` 即可接入；未注册时的降级行为见 `releaseCopyAfterReturn`。
 */
export function setQueueAdvancer(advancer: QueueAdvancer | null): void {
  queueAdvancer = advancer;
}

/** 当前是否已接入队列推进实现（供装配 / 测试断言）。 */
export function hasQueueAdvancer(): boolean {
  return queueAdvancer !== null;
}

/* ------------------------------------------------------------------ *
 * 输入解析助手
 * ------------------------------------------------------------------ */

function requireText(value: unknown, label: string, field: string, maxLength = LOAN_TEXT_MAX_LENGTH): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw fieldValidationError(label, '不能为空', { field });
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw fieldValidationError(label, `长度不得超过 ${maxLength} 位`, { field });
  }
  return text;
}

function optionalText(value: unknown, label: string, field: string, maxLength = LOAN_TEXT_MAX_LENGTH): string | null {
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

function optionalDate(value: unknown, label: string, field: string): string | null {
  const text = optionalText(value, label, field, 10);
  if (text === null) return null;
  if (!isValidDateString(text)) {
    throw fieldValidationError(label, '须为合法的 YYYY-MM-DD 日期', { field });
  }
  return text;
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

/** 借阅记录视图（管理员端列表 / 详情与读者端列表 / 详情共用；金额以「分」为原值并附两位小数文本）。 */
export interface LoanRecordView {
  id: number;
  biblioId: number;
  copyId: number;
  readerId: number;
  /** 书名 */
  title: string;
  /** 副本编号 */
  copyCode: string;
  copyLocation: string;
  copyStatus: CopyStatus;
  /** 读者姓名 */
  readerName: string;
  /** 证件号（脱敏：`****` + 后 4 位，DEC-02） */
  cardNo: string;
  readerType: ReaderType;
  loanDate: string;
  dueDate: string;
  returnDate: string | null;
  closedAt: string | null;
  closeType: LoanCloseType;
  snapLoanDays: number;
  snapMaxRenew: number;
  snapRenewDays: number;
  remainingRenew: number;
  renewedCount: number;
  /** 派生逾期天数：在借 = `max(0, today − due_date)`；已结案 = 落库的 `overdue_days_closed` */
  overdueDays: number;
  overdueDaysClosed: number | null;
  fineId: number | null;
  fineOverdueDays: number | null;
  fineSnapUnitFen: number | null;
  fineAmountFen: number | null;
  fineAmountYuan: string | null;
  fineStatus: FineStatus | null;
  fineCreatedAt: string | null;
  finePaidAt: string | null;
  createdAt: string;
}

/** 逾期天数派生口径（在借按当天算，已结案取结案时落库值）。 */
export function derivedOverdueDays(row: Pick<LoanDetailRow, 'close_type' | 'due_date' | 'overdue_days_closed'>, refDate: string): number {
  if (row.close_type === '在借') return computeOverdueDays(row.due_date, refDate);
  return row.overdue_days_closed ?? 0;
}

function toLoanView(row: LoanDetailRow, refDate: string): LoanRecordView {
  return {
    id: row.id,
    biblioId: row.biblio_id,
    copyId: row.copy_id,
    readerId: row.reader_id,
    title: row.title,
    copyCode: row.copy_code,
    copyLocation: row.copy_location,
    copyStatus: row.copy_status,
    readerName: row.reader_name,
    cardNo: maskCardNo(row.card_no_norm),
    readerType: row.reader_type,
    loanDate: row.loan_date,
    dueDate: row.due_date,
    returnDate: row.return_date,
    closedAt: row.closed_at,
    closeType: row.close_type,
    snapLoanDays: row.snap_loan_days,
    snapMaxRenew: row.snap_max_renew,
    snapRenewDays: row.snap_renew_days,
    remainingRenew: row.remaining_renew,
    renewedCount: row.renewed_count,
    overdueDays: derivedOverdueDays(row, refDate),
    overdueDaysClosed: row.overdue_days_closed,
    fineId: row.fine_id,
    fineOverdueDays: row.fine_overdue_days,
    fineSnapUnitFen: row.fine_snap_unit_fen,
    fineAmountFen: row.fine_amount_fen,
    fineAmountYuan: row.fine_amount_fen === null ? null : formatYuan(row.fine_amount_fen),
    fineStatus: row.fine_status,
    fineCreatedAt: row.fine_created_at,
    finePaidAt: row.fine_paid_at,
    createdAt: row.created_at,
  };
}

/* ------------------------------------------------------------------ *
 * 一、借出（DES-34、DES-71；REQ-15、REQ-26）
 * ------------------------------------------------------------------ */

export interface BorrowInput {
  cardNo?: unknown;
  copyCode?: unknown;
}

/** 借出成功的结果（A5 处置摘要原样展示）。 */
export interface BorrowResult {
  loanId: number;
  biblioId: number;
  copyId: number;
  copyCode: string;
  copyLocation: string;
  copyStatus: CopyStatus;
  title: string;
  readerId: number;
  readerName: string;
  cardNo: string;
  readerType: ReaderType;
  loanDate: string;
  dueDate: string;
  snapLoanDays: number;
  snapMaxRenew: number;
  snapRenewDays: number;
  remainingRenew: number;
  renewedCount: number;
  closeType: LoanCloseType;
  createdAt: string;
}

function toBorrowResult(detail: LoanDetailRow): BorrowResult {
  return {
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
 * 不可借原因（表 A-3 `E_COPY_NOT_AVAILABLE/UNAVAILABLE` 的 `{原因}`）：
 * `已借出 / 已预约保留 / 已下架 / 已丢失 / 正在被他人操作`。
 * 说明：值域里没有「损坏」一档，`在馆但损坏未处理` 与并发抢占失败统一落到「正在被他人操作」（通用不可借文案）。
 */
function unavailableReason(copy: CopyRow | undefined): string {
  if (copy === undefined) return '正在被他人操作';
  switch (copy.status) {
    case '借出':
      return '已借出';
    case '预约保留':
      return '已预约保留';
    case '下架':
      return '已下架';
    case '丢失':
      return '已丢失';
    default:
      return '正在被他人操作';
  }
}

function copyNotAvailable(reason: string): AppError {
  return new AppError('E_COPY_NOT_AVAILABLE', 'UNAVAILABLE', { 原因: reason });
}

/** 借出前的副本口径校验：须「在馆」且未损坏未处理（损坏已处理 / 无损不妨碍借出）。 */
function assertCopyBorrowable(copy: CopyRow): void {
  if (copy.status !== '在馆' || copy.damage_flag === '未处理') {
    throw copyNotAvailable(unavailableReason(copy));
  }
}

/**
 * 借出写事务体（**调用方须已在事务内**，DES-71 / DES-13）：写借阅行（含快照）并把副本置「借出」。
 *
 * 供 T-06 借出与 T-07 取书（`services/reservation.ts`）复用：
 * - 调用方负责完成各自的校验顺序（借出：读者 / 账号 / 冻结 / 上限；取书：预约与保留期等）；
 * - 本函数只做「副本抢占（条件写）→ 写借阅行」这一步，快照取自传入的 `rule`（调用方在事务内
 *   `ruleParam(db, reader.reader_type)` 取到的当前值），保证与校验用同一份规则参数；
 * - 抢占失败（条件写 `changes === 0` 或 `ux_loan_open_copy` 唯一冲突）→ `E_COPY_NOT_AVAILABLE/UNAVAILABLE`，
 *   由外层事务回滚，不留下部分写入。
 */
export function createLoanInTx(
  tx: Database,
  reader: ReaderRow,
  copy: CopyRow,
  rule: RuleParamView,
  loanDate: string,
): BorrowResult {
  const createdAt = now();
  const snapshot = loanSnapshot({
    loan_days: rule.loanDays,
    max_renew: rule.maxRenew,
    renew_days: rule.renewDays,
  });
  const dueDate = computeDueDate(loanDate, snapshot.snap_loan_days);

  // 副本抢占（条件写：仅当 status='在馆' AND damage_flag <> '未处理'）
  const taken = markCopyBorrowed(tx, copy.id);
  if (taken !== 1) {
    const current = findCopyById(tx, copy.id);
    throw copyNotAvailable(unavailableReason(current));
  }

  let loanId: number;
  try {
    loanId = insertLoan(tx, {
      biblioId: copy.biblio_id,
      copyId: copy.id,
      readerId: reader.id,
      loanDate,
      dueDate,
      snapLoanDays: snapshot.snap_loan_days,
      snapMaxRenew: snapshot.snap_max_renew,
      snapRenewDays: snapshot.snap_renew_days,
      remainingRenew: snapshot.remaining_renew,
      renewedCount: snapshot.renewed_count,
      createdAt,
    });
  } catch (error) {
    // 部分唯一索引 ux_loan_open_copy：同一副本并发借出（DES-79）
    if (isUniqueConstraintError(error)) throw copyNotAvailable('正在被他人操作');
    throw error;
  }

  const detail = findLoanDetailById(tx, loanId);
  if (detail === undefined) throw new Error(`借出写入后未找到借阅记录 #${loanId}`);
  return toBorrowResult(detail);
}

/**
 * 借出（POST `/api/admin/loans`，DES-34、DES-71；REQ-15、REQ-26）。
 *
 * 校验顺序固定（首个失败即返回唯一码）：
 * 1. 读者存在 → `E_NOT_FOUND / 读者`（`field: cardNo`）；
 * 2. 账号正常 → `E_ACCOUNT_DISABLED`；
 * 3. 冻结三序 逾期 → 欠费 → 损坏未处理 → `E_FROZEN_OVERDUE / E_FROZEN_FINE / E_FROZEN_DAMAGE`
 *    （`details.freezeReasons` 全列）；
 * 4. 借阅上限 → `E_LOAN_LIMIT`（`{上限}` = 当前规则参数的 `loan_limit`）；
 * 5. 该副本存在 → `E_NOT_FOUND / 副本`；在馆且未损坏 → 否则 `E_COPY_NOT_AVAILABLE / UNAVAILABLE`。
 * 通过后同事务写借阅（含快照）与副本「借出」。
 */
export function borrowBook(db: Database, input: BorrowInput): BorrowResult {
  const cardNoRaw = requireText(input.cardNo, '证件号', 'cardNo');
  const copyCode = requireText(input.copyCode, '副本编号', 'copyCode');
  const cardNoNorm = normalizeCardNo(cardNoRaw);

  return withImmediateTransaction(db, () => {
    // 步 1：读者存在
    const reader = findReaderByCardNo(db, cardNoNorm);
    if (reader === undefined) throw notFoundError('读者', { field: 'cardNo' });

    // 步 2：账号正常
    if (reader.status !== '正常') {
      throw new AppError('E_ACCOUNT_DISABLED', 'DEFAULT', {}, { field: 'cardNo' });
    }

    const loanDate = today();

    // 步 3：冻结三序（逾期 → 欠费 → 损坏未处理）
    assertReaderNotFrozen(db, reader.id, loanDate);

    // 步 4：借阅上限（在借笔数 ≥ loan_limit）
    const rule = ruleParam(db, reader.reader_type);
    if (isLoanLimitReached(countOpenLoans(db, reader.id), rule.loanLimit)) {
      throw new AppError('E_LOAN_LIMIT', 'DEFAULT', { 上限: rule.loanLimit }, { field: 'cardNo' });
    }

    // 步 5：该副本存在、在馆且未损坏（不设书目级占位，只看这一个副本）
    const copy = findCopyByCode(db, copyCode);
    if (copy === undefined) throw notFoundError('副本', { field: 'copyCode' });
    assertCopyBorrowable(copy);

    return createLoanInTx(db, reader, copy, rule, loanDate);
  });
}

/* ------------------------------------------------------------------ *
 * 二、还书结案（DES-34、DES-72；REQ-16、REQ-25、DEC-01）
 * ------------------------------------------------------------------ */

export interface ReturnInput {
  copyCode?: unknown;
}

/** 还书结案的结果（含逾期天数、罚款与副本去向）。 */
export interface ReturnResult {
  loanId: number;
  biblioId: number;
  copyId: number;
  copyCode: string;
  title: string;
  readerId: number;
  readerName: string;
  cardNo: string;
  loanDate: string;
  dueDate: string;
  /** 结案日（= 当天） */
  returnDate: string;
  closeType: LoanCloseType;
  /** 逾期天数 = max(0, 结案日 − 应还日) */
  overdueDays: number;
  fineId: number | null;
  fineOverdueDays: number | null;
  fineSnapUnitFen: number | null;
  fineAmountFen: number;
  fineAmountYuan: string;
  fineStatus: FineStatus | null;
  /** 还书后副本的当前状态（未接入队列推进且有排队中预约时仍为「借出」） */
  copyStatus: CopyStatus;
  /** 是否为「有排队中预约、等待 T-07 队列推进」的情形 */
  queuePending: boolean;
}

/**
 * 还书后副本去向：
 * - 已接入队列推进（T-07 `advanceQueue`）→ 交给它（有排队中预约时锁定副本，否则放回在馆）；
 * - 未接入且该书目**有**「排队中」预约 → **保留接入点**，不改动副本（不把副本放回「在馆」，
 *   避免抢占队首的顺延权 / 被他人借走）；
 * - 未接入且**无**「排队中」预约 → 副本回「在馆」（条件写：仅当当前为「借出」）。
 */
function releaseCopyAfterReturn(tx: Database, biblioId: number, copyId: number, refDate: string): void {
  if (queueAdvancer !== null) {
    queueAdvancer(tx, biblioId, copyId, refDate);
    return;
  }
  if (hasQueuedReservation(tx, biblioId)) return;

  const changed = markCopyStatus(tx, copyId, '在馆', '借出');
  if (changed !== 1) {
    // 副本不在「借出」：数据异常或并发动作抢先，按非法状态迁移回滚整个还书事务（DES-79）
    const current = findCopyById(tx, copyId);
    const currentStatus = current === undefined ? '未知' : current.status;
    throw new AppError(
      'E_INVALID_STATE',
      'ILLEGAL_TRANSITION',
      { 对象名称: '副本', 当前状态: currentStatus, 操作名称: OPERATION_NAMES.RETURN },
      { details: { kind: 'copy', from: currentStatus, to: '在馆' } },
    );
  }
}

/**
 * 还书结案（POST `/api/admin/loans/return`，DES-34、DES-72；REQ-16）。
 *
 * 步骤（同一 `BEGIN IMMEDIATE` 事务）：
 * 1. 按副本编号定位副本（`E_NOT_FOUND / 副本`）与其未结借阅（无 → `E_INVALID_STATE / NO_OPEN_LOAN`）；
 * 2. 条件写关闭借阅（`changes === 1`，否则同样 `E_INVALID_STATE / NO_OPEN_LOAN`——重复还书 / 并发还书败者）；
 * 3. 逾期天数 = `max(0, 结案日 − 应还日)`；`> 0` 时同事务生成**唯一一条**「待缴」罚款
 *    （`overdue_days`、`snap_unit_fen` = 当前单价、`amount_fen = 天数 × 单价`，`UNIQUE(loan_id)` 保证唯一）；
 * 4. 副本去向（见 `releaseCopyAfterReturn`）。
 */
export function returnBook(db: Database, input: ReturnInput): ReturnResult {
  const copyCode = requireText(input.copyCode, '副本编号', 'copyCode');

  return withImmediateTransaction(db, () => {
    const copy = findCopyByCode(db, copyCode);
    if (copy === undefined) throw notFoundError('副本', { field: 'copyCode' });

    const loan = findOpenLoanByCopyId(db, copy.id);
    if (loan === undefined) {
      throw new AppError('E_INVALID_STATE', 'NO_OPEN_LOAN', { 副本编号: copyCode }, { field: 'copyCode' });
    }

    const returnDate = today();
    const overdueDays = computeOverdueDays(loan.due_date, returnDate);

    // 步 2：条件写关闭借阅（changes === 1 才算成功）
    const closed = closeLoanAsReturned(db, { id: loan.id, returnDate, overdueDays });
    if (closed !== 1) {
      throw new AppError('E_INVALID_STATE', 'NO_OPEN_LOAN', { 副本编号: copyCode }, { field: 'copyCode' });
    }

    // 步 3：逾期 → 同事务生成唯一一条「待缴」罚款
    let fineId: number | null = null;
    let fineAmountFen = 0;
    if (overdueDays > 0) {
      const unitFen = fineUnitFen(db);
      fineAmountFen = computeFineFen(overdueDays, unitFen);
      fineId = insertFine(db, {
        loanId: loan.id,
        readerId: loan.reader_id,
        overdueDays,
        snapUnitFen: unitFen,
        amountFen: fineAmountFen,
        createdAt: now(),
      });
    }

    // 步 4：副本去向（队列推进 / 回在馆）
    const queuePending = queueAdvancer === null && hasQueuedReservation(db, loan.biblio_id);
    releaseCopyAfterReturn(db, loan.biblio_id, copy.id, returnDate);

    const detail = findLoanDetailById(db, loan.id);
    if (detail === undefined) throw new Error(`还书结案后未找到借阅记录 #${loan.id}`);

    return {
      loanId: detail.id,
      biblioId: detail.biblio_id,
      copyId: detail.copy_id,
      copyCode: detail.copy_code,
      title: detail.title,
      readerId: detail.reader_id,
      readerName: detail.reader_name,
      cardNo: maskCardNo(detail.card_no_norm),
      loanDate: detail.loan_date,
      dueDate: detail.due_date,
      returnDate,
      closeType: detail.close_type,
      overdueDays,
      fineId,
      fineOverdueDays: detail.fine_overdue_days,
      fineSnapUnitFen: detail.fine_snap_unit_fen,
      fineAmountFen,
      fineAmountYuan: formatYuan(fineAmountFen),
      fineStatus: detail.fine_status,
      copyStatus: detail.copy_status,
      queuePending,
    };
  });
}

/* ------------------------------------------------------------------ *
 * 三、续借（DES-34、DES-73；REQ-17）
 * ------------------------------------------------------------------ */

export interface RenewAdminInput {
  copyCode?: unknown;
}

/** 续借成功的结果。 */
export interface RenewResult {
  loanId: number;
  biblioId: number;
  copyId: number;
  copyCode: string;
  title: string;
  readerId: number;
  readerName: string;
  cardNo: string;
  loanDate: string;
  /** 续借前的应还日 */
  previousDueDate: string;
  /** 续借后的应还日（= 原应还日 + snap_renew_days） */
  dueDate: string;
  snapRenewDays: number;
  snapMaxRenew: number;
  remainingRenew: number;
  renewedCount: number;
  closeType: LoanCloseType;
}

/**
 * 续借业务体（**调用方须已在事务内**；调用方负责「记录存在」定位）。
 *
 * `readerId === null` 表示管理员代办（不做归属校验）；否则为读者自助续借，须 `loan.reader_id === readerId`。
 * 顺序（DES-34）：归属（读者仅本人）→ 在借 → 账号正常 → 冻结三序 → 书目无有效预约 →
 * 剩余续借次数 → 条件写（`changes === 1`，失败 → `E_RENEW_LIMIT`）。
 */
export function renewLoanInTx(db: Database, loan: LoanRow, readerId: number | null): RenewResult {
  // 归属：读者仅本人（越权统一 E_FORBIDDEN）
  if (readerId !== null && loan.reader_id !== readerId) {
    throw new AppError('E_FORBIDDEN', 'DEFAULT');
  }

  // 在借：已归还 / 丢失结案 → 非法状态迁移
  if (loan.close_type !== '在借') {
    throw new AppError(
      'E_INVALID_STATE',
      'ILLEGAL_TRANSITION',
      { 对象名称: '借阅记录', 当前状态: loan.close_type, 操作名称: OPERATION_NAMES.RENEW },
      { details: { kind: 'loan', from: loan.close_type, to: '在借' } },
    );
  }

  const reader = findReaderById(db, loan.reader_id);
  if (reader === undefined) throw notFoundError('读者');

  // 账号正常
  if (reader.status !== '正常') throw new AppError('E_ACCOUNT_DISABLED', 'DEFAULT');

  // 冻结三序（逾期 → 欠费 → 损坏未处理）
  const refDate = today();
  assertReaderNotFrozen(db, reader.id, refDate);

  // 书目存在有效预约（排队中 / 已到书待取）→ 不可续借
  const activeReservations = countActiveReservationsOfBiblio(db, loan.biblio_id);
  if (activeReservations > 0) throw new AppError('E_RENEW_RESERVED', 'DEFAULT');

  // 剩余续借次数
  if (isRenewQuotaExhausted(loan.remaining_renew)) {
    throw new AppError('E_RENEW_LIMIT', 'DEFAULT', { 次数: loan.snap_max_renew });
  }

  // 续借：应还日顺延 snap_renew_days（在当前应还日上加，不在借出日上加）
  const newDueDate = computeRenewedDueDate(loan.due_date, loan.snap_renew_days);
  const changed = renewOpenLoan(db, { id: loan.id, newDueDate });
  if (changed !== 1) {
    // 并发续借败者 / 并发结案：统一按续借次数用尽反馈（DES-79）
    throw new AppError('E_RENEW_LIMIT', 'DEFAULT', { 次数: loan.snap_max_renew });
  }

  const detail = findLoanDetailById(db, loan.id);
  if (detail === undefined) throw new Error(`续借写入后未找到借阅记录 #${loan.id}`);

  return {
    loanId: detail.id,
    biblioId: detail.biblio_id,
    copyId: detail.copy_id,
    copyCode: detail.copy_code,
    title: detail.title,
    readerId: detail.reader_id,
    readerName: detail.reader_name,
    cardNo: maskCardNo(detail.card_no_norm),
    loanDate: detail.loan_date,
    previousDueDate: loan.due_date,
    dueDate: detail.due_date,
    snapRenewDays: detail.snap_renew_days,
    snapMaxRenew: detail.snap_max_renew,
    remainingRenew: detail.remaining_renew,
    renewedCount: detail.renewed_count,
    closeType: detail.close_type,
  };
}

/** 书目有效预约数（`排队中` + `已到书待取`）。 */
function countActiveReservationsOfBiblio(db: Database, biblioId: number): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM reservation WHERE biblio_id = ? AND status IN ('排队中', '已到书待取')")
    .get(biblioId) as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

/**
 * 代办续借（POST `/api/admin/loans/renew`，DES-34、DES-73；REQ-17）。
 * 输入为副本编号：按副本定位其未结借阅（副本不存在 → `E_NOT_FOUND / 副本`；无未结借阅 → `E_NOT_FOUND / 借阅记录`）。
 */
export function renewLoanByAdmin(db: Database, input: RenewAdminInput): RenewResult {
  const copyCode = requireText(input.copyCode, '副本编号', 'copyCode');

  return withImmediateTransaction(db, () => {
    const copy = findCopyByCode(db, copyCode);
    if (copy === undefined) throw notFoundError('副本', { field: 'copyCode' });
    const loan = findOpenLoanByCopyId(db, copy.id);
    if (loan === undefined) throw notFoundError('借阅记录', { field: 'copyCode' });
        return renewLoanInTx(db, loan, null);
  });
}

/**
 * 读者自助续借（POST `/api/reader/loans/:id/renew`，DES-34、DES-73；REQ-17）。
 * 顺序：记录存在（`E_NOT_FOUND / 借阅记录`）→ 归属（非本人 → `E_FORBIDDEN`）→ 其余同代办续借。
 */
export function renewLoanByReader(db: Database, readerId: number, rawLoanId: unknown): RenewResult {
  const loanId = parsePositiveInt(rawLoanId, '借阅记录编号', 'id');

  return withImmediateTransaction(db, () => {
    const loan = findLoanById(db, loanId);
    if (loan === undefined) throw notFoundError('借阅记录');
        return renewLoanInTx(db, loan, readerId);
  });
}

/* ------------------------------------------------------------------ *
 * 四、借阅记录查询（DES-34、DES-43；REQ-18、REQ-19）
 * ------------------------------------------------------------------ */

export interface LoanListQuery {
  /** 证件号（管理员筛选；按规范化后的证件号模糊匹配） */
  cardNo?: unknown;
  /** 读者姓名（别名 `readerName`） */
  name?: unknown;
  readerName?: unknown;
  /** 副本编号 */
  copyCode?: unknown;
  /** 书名关键字（别名 `keyword`） */
  title?: unknown;
  keyword?: unknown;
  /** 状态：在借 / 已归还 / 丢失结案 / 逾期 */
  status?: unknown;
  /** 借出日起（含，YYYY-MM-DD；别名 `dateFrom`） */
  loanDateFrom?: unknown;
  dateFrom?: unknown;
  /** 借出日止（含，YYYY-MM-DD；别名 `dateTo`） */
  loanDateTo?: unknown;
  dateTo?: unknown;
  page?: unknown;
  pageSize?: unknown;
}

export interface LoanListResult {
  items: LoanRecordView[];
  pagination: { total: number; page: number; pageSize: number };
}

const EMPTY_LOAN_QUERY: LoanListQuery = {};

interface NormalizedListQuery {
  filters: LoanListFilters;
  page: number;
  pageSize: number;
}

function parseStatusFilter(value: unknown): LoanListStatus | undefined {
  const text = optionalText(value, '状态', 'status', 16);
  if (text === null) return undefined;
  if (!(LOAN_LIST_STATUSES as readonly string[]).includes(text)) {
    throw fieldValidationError('状态', `须为 ${LOAN_LIST_STATUSES.join(' / ')} 之一`, { field: 'status' });
  }
  return text as LoanListStatus;
}

function normalizeListQuery(query: LoanListQuery, readerId?: number): NormalizedListQuery {
  const refDate = today();
  const filters: LoanListFilters = { refDate };

  if (readerId !== undefined) filters.readerId = readerId;

  if (readerId === undefined) {
    const cardNo = optionalText(query.cardNo, '证件号', 'cardNo');
    if (cardNo !== null) filters.cardNoPattern = likePattern(normalizeCardNo(cardNo));

    const name = optionalText(query.name, '姓名', 'name') ?? optionalText(query.readerName, '姓名', 'readerName');
    if (name !== null) filters.namePattern = likePattern(name);

    const copyCode = optionalText(query.copyCode, '副本编号', 'copyCode');
    if (copyCode !== null) filters.copyCodePattern = likePattern(copyCode);

    const title = optionalText(query.title, '书名关键字', 'title') ?? optionalText(query.keyword, '书名关键字', 'keyword');
    if (title !== null) filters.titlePattern = likePattern(title);

    const from = optionalDate(query.loanDateFrom ?? query.dateFrom, '借出日起', 'loanDateFrom');
    const to = optionalDate(query.loanDateTo ?? query.dateTo, '借出日止', 'loanDateTo');
    if (from !== null && to !== null && from > to) {
      throw fieldValidationError('借出日起', '不得晚于借出日止', { field: 'loanDateFrom' });
    }
    if (from !== null) filters.loanDateFrom = from;
    if (to !== null) filters.loanDateTo = to;
  }

  const status = parseStatusFilter(query.status);
  if (status !== undefined) filters.status = status;

  const page = optionalPositiveInt(query.page, 1, '页码', 'page');
  const pageSize = optionalPositiveInt(query.pageSize, LOAN_PAGE_SIZE_DEFAULT, '每页条数', 'pageSize', LOAN_PAGE_SIZE_MAX);

  return { filters, page, pageSize };
}

function runLoanList(db: Database, normalized: NormalizedListQuery): LoanListResult {
  const refDate = normalized.filters.refDate;
  const offset = (normalized.page - 1) * normalized.pageSize;
  const { rows, total } = listLoans(db, normalized.filters, normalized.pageSize, offset);
  return {
    items: rows.map((row) => toLoanView(row, refDate)),
    pagination: { total, page: normalized.page, pageSize: normalized.pageSize },
  };
}

/**
 * 借阅记录列表（管理员，GET `/api/admin/loans`；REQ-18、REQ-19）。
 * 筛选：证件号 / 姓名 / 副本编号 / 书名关键字 / 状态（在借 · 已归还 · 丢失结案 · 逾期）/ 借出日区间；
 * 排序 `loan_date DESC, id DESC`，分页默认每页 20（上限 100）。状态「逾期」= 在借且 `due_date < today`，
 * 不依赖罚款记录是否存在（DEC-01）。
 */
export function listLoanRecords(db: Database, query: LoanListQuery = EMPTY_LOAN_QUERY): LoanListResult {
  return runLoanList(db, normalizeListQuery(query));
}

/**
 * 我的借阅（读者，GET `/api/reader/loans`；REQ-18、REQ-19）：固定只查本人，忽略管理员专属筛选条件
 * （证件号 / 姓名 / 副本编号 / 书名 / 借出日区间），仅支持状态与分页。
 */
export function listMyLoans(
  db: Database,
  readerId: number,
  query: LoanListQuery = EMPTY_LOAN_QUERY,
): LoanListResult {
  return runLoanList(db, normalizeListQuery({ status: query.status, page: query.page, pageSize: query.pageSize }, readerId));
}

/** 借阅记录详情（管理员，GET `/api/admin/loans/:id`）。含快照与罚款信息；逾期天数为派生值。 */
export function getLoanDetail(db: Database, rawId: unknown): LoanRecordView {
  const id = parsePositiveInt(rawId, '借阅记录编号', 'id');
  const row = findLoanDetailById(db, id);
  if (row === undefined) throw notFoundError('借阅记录');
  return toLoanView(row, today());
}

/** 我的借阅详情（读者，GET `/api/reader/loans/:id`）：记录存在 → 归属（非本人 → `E_FORBIDDEN`）。 */
export function getMyLoanDetail(db: Database, readerId: number, rawId: unknown): LoanRecordView {
  const id = parsePositiveInt(rawId, '借阅记录编号', 'id');
  const row = findLoanDetailById(db, id);
  if (row === undefined) throw notFoundError('借阅记录');
  if (row.reader_id !== readerId) throw new AppError('E_FORBIDDEN', 'DEFAULT');
  return toLoanView(row, today());
}

/* ------------------------------------------------------------------ *
 * 供 T-07 / T-08 复用的只读口径（不写库）
 * ------------------------------------------------------------------ */

/** 借阅记录是否存在且处于未结状态（供其他模块做前置判断；不做权限判定）。 */
export function isOpenLoan(row: Pick<LoanRow, 'close_type'>): boolean {
  return row.close_type === '在借';
}

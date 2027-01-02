/**
 * 罚款与损坏 / 丢失 / 找回业务层（DES-36、DES-45、DES-77；REQ-24～REQ-27、NFR-04、NFR-05、DEC-01、DEC-06、DEC-07）。
 *
 * 路由见 `routes/admin/fines.ts`、`routes/reader/fines.ts`、`routes/admin/damage-lost.ts`：
 * - **罚款列表** `listAdminFines`（管理员）：筛选「证件号（规范化后模糊）+ 状态」+ 分页
 *   （默认 `page=1`、`pageSize=20`、上限 100）；`items` 行与 A-7 对齐（camelCase、金额整数分），
 *   合计 `totalAmountFen / unpaidAmountFen / paidAmountFen` 按**当前筛选全量**统计、不受分页影响；
 * - **核销** `payoffFine`：`BEGIN IMMEDIATE` → 条件写 `status='待缴' → '已缴'` 并写 `paid_at` / `paid_by`
 *   → `changes !== 1`（已缴或并发败者）→ `E_FINE_ALREADY_PAID`（含 `{核销时间}`）；不存在 → `E_NOT_FOUND / 罚款记录`；
 *   不提供撤销；核销后冻结由三条件实时重算自然解冻（REQ-26 规则④）；
 * - **我的罚款** `listReaderFines`：仅本人（`readerId` 由路由从会话主体取得），支持状态筛选 + 分页；
 * - **损坏登记** `registerDamage`：`damage_flag → '未处理'`（副本状态不变）+ 可空关联借阅；
 *   借用「损坏未处理」冻结口径（`damage_flag='未处理'` 且 `damage_loan_id` 关联该读者借阅）使读者进入
 *   `E_FROZEN_DAMAGE` 判定；重复登记 / 已丢失副本 → `E_INVALID_STATE / ILLEGAL_TRANSITION`；
 * - **损坏置已处理** `resolveDamage`：`:id` 为**副本 ID**；仅 `damage_flag='未处理'` 可置「已处理」；
 * - **丢失登记** `registerLost`（DES-77 单事务）：副本 →「丢失」；若存在未结借阅则按「丢失结案」
 *   （结案日 = `today()`）并按逾期天数 × 当前单价生成罚款（`overdueDays > 0` 才生成，一条借阅至多一条）；
 *   若副本为「预约保留」且锁定「已到书待取」预约，按两分支同事务处置：
 *     A 可顶替（同书目 `status='在馆' AND damage_flag <> '未处理'` 中 `copy_code` 最小者）→ 该副本置「预约保留」，
 *       **只替换** `locked_copy_id`，预约保持「已到书待取」、`ready_date` / `hold_deadline` 不变，写 1 条「到书副本变更」通知；
 *     B 不可顶替 → 预约「已失效」（终态原因「锁定副本丢失」）+ 1 条「预约失效」通知；其余「排队中」保持排队；
 *   返回处置摘要对象（camelCase）供 A-5 原样展示；
 * - **找回** `registerFound`：仅「丢失」→「在馆」；此前因丢失而失效的预约**不恢复**。
 *
 * 并发口径（NFR-05、DES-79）：全部状态迁移为条件写并检查 `changes`，败者映射既有原因码，不新增原因码。
 * 证件号输出统一脱敏（`maskCardNo`：`****` + 后 4 位）；业务时间一律取 `domain/clock.ts` 的 `now()` / `today()`。
 */

import { withImmediateTransaction, type Database } from '../db/connection';
import { now, today } from '../domain/clock';
import { computeFineFen, computeOverdueDays, formatYuan } from '../domain/rules';
import { FINE_STATUSES, OPERATION_NAMES, type CopyStatus, type FineStatus } from '../domain/states';
import { AppError, fieldValidationError, notFoundError, type NotFoundObjectName } from '../errors';
import { findReaderById } from '../repo/auth';
import { findBiblioById, findCopyById, listAvailableCopiesByBiblio, markCopyStatus } from '../repo/catalog';
import {
  closeLoanAsLost,
  countFines,
  findFineDetailById,
  findReadyReservationByLockedCopy,
  listFines,
  markCopyDamaged,
  markCopyDamageResolved,
  markCopyFound,
  markCopyLost,
  markFinePaid,
  replaceReservationLockedCopy,
  sumFines,
  type FineDetailRow,
  type FineListFilters,
} from '../repo/fine';
import { findLoanById, findOpenLoanByCopyId, insertFine } from '../repo/loan';
import { markReservationTerminal } from '../repo/reservation';
import { maskCardNo, normalizeCardNo } from './auth';
import {
  NOTIFICATION_TYPE,
  copyChangedNotificationText,
  insertNotification,
  lostExpiredNotificationText,
  type NotificationType,
} from './notify';
import { fineUnitFen } from './rule';

/* ------------------------------------------------------------------ *
 * 1. 常量
 * ------------------------------------------------------------------ */

/** 罚款列表默认每页条数。 */
export const FINE_PAGE_SIZE_DEFAULT = 20;
/** 罚款列表每页条数上限。 */
export const FINE_PAGE_SIZE_MAX = 100;
/** 证件号入参最大长度（与 `reader.card_no_norm` 长度约束一致）。 */
export const CARD_NO_MAX_LENGTH = 32;
/** 处置备注（`note`）最大长度。 */
export const DAMAGE_NOTE_MAX_LENGTH = 200;
/** 「损坏置已处理」操作名称（`OPERATION_NAMES` 未内置该动作，此处统一措辞）。 */
const OP_RESOLVE_DAMAGE = '置为已处理';

/* ------------------------------------------------------------------ *
 * 2. 返回类型（camelCase；处分类接口 data 供 A-5 原样展示）
 * ------------------------------------------------------------------ */

/** 分页信息（成功响应包络的 `pagination`）。 */
export interface FinePagination {
  total: number;
  page: number;
  pageSize: number;
}

/** 管理员罚款列表行（A-7 罚款管理列字段）。 */
export interface FineAdminItem {
  id: number;
  fineId: number;
  loanId: number;
  readerId: number;
  readerName: string;
  /** 脱敏证件号（`****` + 后 4 位） */
  cardNo: string;
  title: string;
  copyCode: string;
  overdueDays: number;
  snapUnitFen: number;
  amountFen: number;
  amountYuan: string;
  status: FineStatus;
  createdAt: string;
  paidAt: string | null;
  loanDate: string;
  dueDate: string;
  closedAt: string | null;
}

/** 管理员罚款列表结果（`data` 为对象、`pagination` 另挂包络）。 */
export interface FineAdminListResult {
  items: FineAdminItem[];
  totalAmountFen: number;
  unpaidAmountFen: number;
  paidAmountFen: number;
  pagination: FinePagination;
}

/** 核销结果（A-7 核销成功后的摘要展示）。 */
export interface FinePayoffResult {
  fineId: number;
  loanId: number;
  readerId: number;
  readerName: string;
  cardNo: string;
  title: string;
  copyCode: string;
  overdueDays: number;
  snapUnitFen: number;
  amountFen: number;
  amountYuan: string;
  status: '已缴';
  createdAt: string;
  paidAt: string;
  paidBy: number;
}

/** 读者「我的罚款」行（R-3 我的借阅 / 罚款展示字段）。 */
export interface ReaderFineItem {
  id: number;
  loanId: number;
  title: string;
  copyCode: string;
  overdueDays: number;
  amountFen: number;
  amountYuan: string;
  status: FineStatus;
  createdAt: string;
  paidAt: string | null;
}

/** 读者「我的罚款」列表结果。 */
export interface ReaderFineListResult {
  items: ReaderFineItem[];
  pagination: FinePagination;
}

/** 损坏登记结果（A-5 处置摘要）。 */
export interface DamageRegistrationResult {
  copyId: number;
  copyCode: string;
  copyStatus: CopyStatus;
  damageFlag: '未处理';
  damageLoanId: number | null;
  readerId: number | null;
  readerName: string | null;
  cardNo: string | null;
  note: string | null;
  summary: string;
}

/** 损坏置已处理结果（A-5 处置摘要）。 */
export interface DamageResolveResult {
  copyId: number;
  copyCode: string;
  copyStatus: CopyStatus;
  damageFlag: '已处理';
  damageLoanId: number | null;
  note: string | null;
  summary: string;
}

/** 丢失登记预约分支结果（`null` = 无需处置预约）。 */
export type LostReservationOutcome = '可顶替' | '不可顶替' | null;

/** 丢失登记结果（A-5 处置摘要；含预约两分支与处置明细）。 */
export interface LostRegistrationResult {
  copyId: number;
  copyCode: string;
  previousStatus: CopyStatus;
  copyStatus: '丢失';
  damageFlag: string;
  closedLoanId: number | null;
  overdueDays: number | null;
  fineId: number | null;
  fineAmountFen: number | null;
  fineAmountYuan: string | null;
  reservationId: number | null;
  reservationOutcome: LostReservationOutcome;
  replacementCopyId: number | null;
  replacementCopyCode: string | null;
  replacementCopyLocation: string | null;
  holdDeadline: string | null;
  notificationId: number | null;
  notificationType: NotificationType | null;
  note: string | null;
  summary: string;
}

/** 找回结果（A-5 处置摘要）。 */
export interface FoundResult {
  copyId: number;
  copyCode: string;
  previousStatus: '丢失';
  copyStatus: '在馆';
  damageFlag: string;
  note: string | null;
  summary: string;
}

/** 罚款列表查询（原始 query value，由本模块校验）。 */
export interface FineListQuery {
  cardNo?: unknown;
  status?: unknown;
  page?: unknown;
  pageSize?: unknown;
}

/** 读者罚款列表查询（仅状态 + 分页）。 */
export interface ReaderFineListQuery {
  status?: unknown;
  page?: unknown;
  pageSize?: unknown;
}

/* ------------------------------------------------------------------ *
 * 3. 内部校验与映射工具
 * ------------------------------------------------------------------ */

/** 解析路径编号：正整数（数字或数字字符串）；非法 → `E_NOT_FOUND / {对象名称}`。 */
function parsePathId(raw: unknown, objectName: NotFoundObjectName): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw.trim())) return Number(raw.trim());
  throw notFoundError(objectName);
}

function parseIntegerParam(field: string, raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
  if (!Number.isInteger(value)) throw fieldValidationError(field, '须为正整数');
  return value;
}

function parsePagination(query: { page?: unknown; pageSize?: unknown }): { page: number; pageSize: number } {
  const page = parseIntegerParam('page', query.page, 1);
  if (page < 1) throw fieldValidationError('page', '须为正整数');
  const pageSize = parseIntegerParam('pageSize', query.pageSize, FINE_PAGE_SIZE_DEFAULT);
  if (pageSize < 1 || pageSize > FINE_PAGE_SIZE_MAX) {
    throw fieldValidationError('pageSize', `须为 1–${FINE_PAGE_SIZE_MAX} 的整数`);
  }
  return { page, pageSize };
}

/** 状态筛选：空值忽略；非空必须是 `FINE_STATUSES` 之一。 */
function parseFineStatusFilter(raw: unknown): FineStatus | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') throw fieldValidationError('status', '须为「待缴」或「已缴」');
  const text = raw.trim();
  if (text === '') return undefined;
  if (!(FINE_STATUSES as readonly string[]).includes(text)) {
    throw fieldValidationError('status', '须为「待缴」或「已缴」');
  }
  return text as FineStatus;
}

/** 证件号筛选：空值忽略；否则按 `normalizeCardNo` 归一（大写、去空白）并转义为 LIKE 模式。 */
function parseCardNoPattern(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') throw fieldValidationError('cardNo', '须为字符串');
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  const normalized = normalizeCardNo(trimmed);
  if (normalized.length === 0 || normalized.length > CARD_NO_MAX_LENGTH) {
    throw fieldValidationError('cardNo', `长度须为 1–${CARD_NO_MAX_LENGTH} 个字符`);
  }
  const escaped = normalized.replace(/[\\%_]/g, (ch) => `\\${ch}`);
  return `%${escaped}%`;
}

/** 备注：可空；字符串去空白后长度 ≤ 200，空串按未填处理；其它类型 → `E_VALIDATION / field=note`。 */
function parseNote(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw fieldValidationError('note', `须为不超过 ${DAMAGE_NOTE_MAX_LENGTH} 个字符的文本`);
  }
  const text = raw.trim();
  if (text === '') return null;
  if (text.length > DAMAGE_NOTE_MAX_LENGTH) {
    throw fieldValidationError('note', `长度不得超过 ${DAMAGE_NOTE_MAX_LENGTH} 个字符`);
  }
  return text;
}

/** 可选借阅编号：空值 → null；否则必须为正整数。 */
function parseOptionalLoanId(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
  if (!Number.isInteger(value) || value < 1) throw fieldValidationError('loanId', '须为正整数');
  return value;
}

/** 核销时间文本（表 A-3 `{核销时间}`）：`YYYY-MM-DD HH:mm`（取库内时间戳文本前 16 位）。 */
export function formatPaidAtText(stamp: string | null): string {
  if (stamp === null) return '—';
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(stamp);
  return match === null ? stamp : `${match[1]} ${match[2]}`;
}

function toAdminItem(row: FineDetailRow): FineAdminItem {
  return {
    id: row.id,
    fineId: row.id,
    loanId: row.loan_id,
    readerId: row.reader_id,
    readerName: row.reader_name,
    cardNo: maskCardNo(row.card_no_norm),
    title: row.title,
    copyCode: row.copy_code,
    overdueDays: row.overdue_days,
    snapUnitFen: row.snap_unit_fen,
    amountFen: row.amount_fen,
    amountYuan: formatYuan(row.amount_fen),
    status: row.status,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    loanDate: row.loan_date,
    dueDate: row.due_date,
    closedAt: row.closed_at,
  };
}

function toReaderItem(row: FineDetailRow): ReaderFineItem {
  return {
    id: row.id,
    loanId: row.loan_id,
    title: row.title,
    copyCode: row.copy_code,
    overdueDays: row.overdue_days,
    amountFen: row.amount_fen,
    amountYuan: formatYuan(row.amount_fen),
    status: row.status,
    createdAt: row.created_at,
    paidAt: row.paid_at,
  };
}

/* ------------------------------------------------------------------ *
 * 4. 罚款列表（管理员）与我的罚款（读者）
 * ------------------------------------------------------------------ */

/**
 * 管理员罚款列表：`cardNo`（规范化后模糊）+ `status` 筛选 + 分页；合计按当前筛选全量统计。
 * 排序：开单时间倒序（`created_at DESC, id DESC`）。
 */
export function listAdminFines(db: Database, query: FineListQuery = {}): FineAdminListResult {
  const cardNoPattern = parseCardNoPattern(query.cardNo);
  const status = parseFineStatusFilter(query.status);
  const { page, pageSize } = parsePagination(query);

  const filters: FineListFilters = {};
  if (cardNoPattern !== undefined) filters.cardNoPattern = cardNoPattern;
  if (status !== undefined) filters.status = status;

  const total = countFines(db, filters);
  const offset = (page - 1) * pageSize;
  const rows = total === 0 || offset >= total ? [] : listFines(db, filters, pageSize, offset);
  const totals = sumFines(db, filters);

  return {
    items: rows.map(toAdminItem),
    totalAmountFen: totals.totalFen,
    unpaidAmountFen: totals.unpaidFen,
    paidAmountFen: totals.paidFen,
    pagination: { total, page, pageSize },
  };
}

/**
 * 读者「我的罚款」（仅本人；状态筛选 + 分页；忽略任何管理员筛选条件）。
 */
export function listReaderFines(
  db: Database,
  readerId: number,
  query: ReaderFineListQuery = {},
): ReaderFineListResult {
  const status = parseFineStatusFilter(query.status);
  const { page, pageSize } = parsePagination(query);

  const filters: FineListFilters = { readerId };
  if (status !== undefined) filters.status = status;

  const total = countFines(db, filters);
  const offset = (page - 1) * pageSize;
  const rows = total === 0 || offset >= total ? [] : listFines(db, filters, pageSize, offset);

  return {
    items: rows.map(toReaderItem),
    pagination: { total, page, pageSize },
  };
}

/* ------------------------------------------------------------------ *
 * 5. 罚款核销
 * ------------------------------------------------------------------ */

/**
 * 核销罚款（DES-36）：`BEGIN IMMEDIATE` → 读罚款（不存在 → `E_NOT_FOUND / 罚款记录`）→
 * 已缴或条件写 `changes !== 1` → `E_FINE_ALREADY_PAID`（含 `{核销时间}`）→ 写 `paid_at = now()` / `paid_by = 管理员 id`。
 * 不提供撤销（O-01）；核销后冻结按三条件实时重算（不在本函数内做任何解冻写）。
 */
export function payoffFine(db: Database, idRaw: unknown, adminId: number): FinePayoffResult {
  const fineId = parsePathId(idRaw, '罚款记录');

  return withImmediateTransaction(db, () => {
    const row = findFineDetailById(db, fineId);
    if (row === undefined) throw notFoundError('罚款记录');
    if (row.status === '已缴') {
      throw new AppError('E_FINE_ALREADY_PAID', 'DEFAULT', { 核销时间: formatPaidAtText(row.paid_at) });
    }

    const paidAt = now();
    const changes = markFinePaid(db, { id: fineId, paidAt, paidBy: adminId });
    if (changes !== 1) {
      // 并发败者：重读已缴时间用于文案（读不到则回退当前时间）
      const latest = findFineDetailById(db, fineId);
      const stamp = latest?.paid_at ?? paidAt;
      throw new AppError('E_FINE_ALREADY_PAID', 'DEFAULT', { 核销时间: formatPaidAtText(stamp) });
    }

    return {
      fineId: row.id,
      loanId: row.loan_id,
      readerId: row.reader_id,
      readerName: row.reader_name,
      cardNo: maskCardNo(row.card_no_norm),
      title: row.title,
      copyCode: row.copy_code,
      overdueDays: row.overdue_days,
      snapUnitFen: row.snap_unit_fen,
      amountFen: row.amount_fen,
      amountYuan: formatYuan(row.amount_fen),
      status: '已缴' as const,
      createdAt: row.created_at,
      paidAt,
      paidBy: adminId,
    };
  });
}

/* ------------------------------------------------------------------ *
 * 6. 损坏登记与置已处理
 * ------------------------------------------------------------------ */

/**
 * 登记损坏（`POST /api/admin/copies/:id/damage`，body `{ loanId?, note? }`）：
 * `damage_flag → '未处理'`（副本状态不变），可空关联借阅（须为该副本的借阅记录）；
 * 副本已「丢失」或已处于「损坏未处理」→ `E_INVALID_STATE / ILLEGAL_TRANSITION`。
 */
export function registerDamage(
  db: Database,
  copyIdRaw: unknown,
  body: Record<string, unknown> = {},
): DamageRegistrationResult {
  const copyId = parsePathId(copyIdRaw, '副本');
  const loanId = parseOptionalLoanId(body.loanId);
  const note = parseNote(body.note);

  return withImmediateTransaction(db, () => {
    const copy = findCopyById(db, copyId);
    if (copy === undefined) throw notFoundError('副本');
    if (copy.status === '丢失') {
      throw new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', {
        对象名称: '副本',
        当前状态: copy.status,
        操作名称: OPERATION_NAMES.MARK_DAMAGE,
      });
    }

    let readerId: number | null = null;
    let readerName: string | null = null;
    let cardNo: string | null = null;
    if (loanId !== null) {
      const loan = findLoanById(db, loanId);
      if (loan === undefined) throw notFoundError('借阅记录');
      if (loan.copy_id !== copyId) throw fieldValidationError('loanId', '须为该副本的借阅记录');
      const reader = findReaderById(db, loan.reader_id);
      if (reader !== undefined) {
        readerId = reader.id;
        readerName = reader.name;
        cardNo = maskCardNo(reader.card_no_norm);
      }
    }

    const changes = markCopyDamaged(db, { copyId, loanId });
    if (changes !== 1) {
      throw new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', {
        对象名称: '副本',
        当前状态: '损坏未处理',
        操作名称: OPERATION_NAMES.MARK_DAMAGE,
      });
    }

    const parts: string[] = [
      `副本 ${copy.copy_code} 已登记损坏（未处理），置为已处理前该副本不可借出、不计入可借副本数`,
    ];
    if (loanId !== null && readerName !== null) {
      parts.push(
        `关联借阅记录 #${loanId}（读者 ${readerName}${cardNo === null ? '' : ` ${cardNo}`}），该读者在损坏处理完成前判定为「损坏未处理」冻结`,
      );
    }
    if (note !== null) parts.push(`备注：${note}`);

    return {
      copyId: copy.id,
      copyCode: copy.copy_code,
      copyStatus: copy.status,
      damageFlag: '未处理' as const,
      damageLoanId: loanId,
      readerId,
      readerName,
      cardNo,
      note,
      summary: parts.join('；'),
    };
  });
}

/**
 * 损坏标记置已处理（`POST /api/admin/damages/:id/resolve`；`:id` 为**副本 ID**）：
 * 仅 `damage_flag = '未处理'` 可置「已处理」；否则 `E_INVALID_STATE / ILLEGAL_TRANSITION`。
 */
export function resolveDamage(
  db: Database,
  copyIdRaw: unknown,
  body: Record<string, unknown> = {},
): DamageResolveResult {
  const copyId = parsePathId(copyIdRaw, '副本');
  const note = parseNote(body.note);

  return withImmediateTransaction(db, () => {
    const copy = findCopyById(db, copyId);
    if (copy === undefined) throw notFoundError('副本');
    if (copy.damage_flag !== '未处理') {
      const current = copy.damage_flag === '无' ? '无损坏标记' : '损坏已处理';
      throw new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', {
        对象名称: '副本',
        当前状态: current,
        操作名称: OP_RESOLVE_DAMAGE,
      });
    }

    const changes = markCopyDamageResolved(db, copyId);
    if (changes !== 1) {
      throw new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', {
        对象名称: '副本',
        当前状态: '损坏已处理',
        操作名称: OP_RESOLVE_DAMAGE,
      });
    }

    const parts: string[] = [`副本 ${copy.copy_code} 损坏已置为「已处理」，相关「损坏未处理」冻结条件解除`];
    if (note !== null) parts.push(`备注：${note}`);

    return {
      copyId: copy.id,
      copyCode: copy.copy_code,
      copyStatus: copy.status,
      damageFlag: '已处理' as const,
      damageLoanId: copy.damage_loan_id,
      note,
      summary: parts.join('；'),
    };
  });
}

/* ------------------------------------------------------------------ *
 * 7. 丢失登记（含锁定副本丢失两分支）与找回
 * ------------------------------------------------------------------ */

/**
 * 登记丢失（`POST /api/admin/copies/:id/lost`，DES-77 单事务）：
 * 1. 副本不存在 → `E_NOT_FOUND / 副本`；已「丢失」→ `E_INVALID_STATE / ILLEGAL_TRANSITION`；
 * 2. 未结借阅（`close_type='在借'`）→ 丢失结案（`closed_at = today()`，`overdue_days_closed = max(0, 今日 − 应还日)`），
 *    逾期天数 > 0 时按「逾期天数 × 结案时单价」生成 1 条待缴罚款（一条借阅至多一条）；
 * 3. 副本原为「预约保留」且存在锁定「已到书待取」预约时两分支：
 *    A 可顶替：同书目可借副本（`status='在馆' AND damage_flag <> '未处理'`，`copy_code` 升序最小）→ 置「预约保留」，
 *      只替换 `locked_copy_id`，`ready_date` / `hold_deadline` 不变，写「到书副本变更」通知；
 *    B 不可顶替：预约「已失效 / 锁定副本丢失」+「预约失效」通知；其余「排队中」保持排队；
 * 4. 副本 →「丢失」；返回处置摘要（含两分支明细）。
 */
export function registerLost(
  db: Database,
  copyIdRaw: unknown,
  body: Record<string, unknown> = {},
): LostRegistrationResult {
  const copyId = parsePathId(copyIdRaw, '副本');
  const note = parseNote(body.note);

  return withImmediateTransaction(db, () => {
    const copy = findCopyById(db, copyId);
    if (copy === undefined) throw notFoundError('副本');
    if (copy.status === '丢失') {
      throw new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', {
        对象名称: '副本',
        当前状态: '丢失',
        操作名称: OPERATION_NAMES.MARK_LOST,
      });
    }
    const previousStatus = copy.status;
    const refDate = today();
    const parts: string[] = [`副本 ${copy.copy_code} 已登记为丢失（原状态：${previousStatus}）`];

    // --- 未结借阅：丢失结案 + 逾期罚款（结案时一次性生成） ---
    let closedLoanId: number | null = null;
    let overdueDays: number | null = null;
    let fineId: number | null = null;
    let fineAmountFen: number | null = null;

    const openLoan = findOpenLoanByCopyId(db, copyId);
    if (openLoan === undefined) {
      parts.push('该副本无未结借阅，无需结案与计罚');
    } else {
      const days = computeOverdueDays(openLoan.due_date, refDate);
      const closed = closeLoanAsLost(db, { loanId: openLoan.id, closedAt: refDate, overdueDays: days });
      if (closed !== 1) {
        throw new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', {
          对象名称: '借阅记录',
          当前状态: '已结案',
          操作名称: '丢失结案',
        });
      }
      closedLoanId = openLoan.id;
      overdueDays = days;
      parts.push(
        `未结借阅记录 #${openLoan.id} 已按「丢失结案」结案（结案日 ${refDate}，结案时逾期 ${days} 天）`,
      );
      if (days > 0) {
        const unitFen = fineUnitFen(db);
        const amountFen = computeFineFen(days, unitFen);
        fineId = insertFine(db, {
          loanId: openLoan.id,
          readerId: openLoan.reader_id,
          overdueDays: days,
          snapUnitFen: unitFen,
          amountFen,
          createdAt: now(),
        });
        fineAmountFen = amountFen;
        parts.push(
          `已按 ${unitFen} 分/册/天 生成罚款 ${amountFen} 分（${formatYuan(amountFen)} 元），状态「待缴」`,
        );
      } else {
        parts.push('结案时未逾期，不生成罚款');
      }
    }

    // --- 锁定副本丢失：预约两分支（DEC-06 / DEC-07） ---
    let reservationId: number | null = null;
    let reservationOutcome: LostReservationOutcome = null;
    let replacementCopyId: number | null = null;
    let replacementCopyCode: string | null = null;
    let replacementCopyLocation: string | null = null;
    let holdDeadline: string | null = null;
    let notificationId: number | null = null;
    let notificationType: NotificationType | null = null;

    const lockedReady =
      previousStatus === '预约保留' ? findReadyReservationByLockedCopy(db, copyId) : undefined;

    if (previousStatus === '预约保留' && lockedReady === undefined) {
      parts.push('该副本当前无「已到书待取」的锁定预约，无需处置预约');
    }

    if (lockedReady !== undefined) {
      reservationId = lockedReady.id;
      holdDeadline = lockedReady.hold_deadline;
      const biblio = findBiblioById(db, lockedReady.biblio_id);
      const biblioTitle = biblio?.title ?? `书目 #${lockedReady.biblio_id}`;
      const candidates = listAvailableCopiesByBiblio(db, lockedReady.biblio_id);
      const alt = candidates[0];

      let takenOver = false;
      if (alt !== undefined) {
        // 分支 A：可顶替 —— 仅替换 locked_copy_id，日期不变，写「到书副本变更」通知
        const locked = markCopyStatus(db, alt.id, '预约保留', '在馆');
        if (locked === 1) {
          const replaced = replaceReservationLockedCopy(db, {
            reservationId: lockedReady.id,
            fromCopyId: copyId,
            toCopyId: alt.id,
          });
          if (replaced !== 1) {
            throw new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', {
              对象名称: '预约',
              当前状态: '状态已变更',
              操作名称: '改挂锁定副本',
            });
          }
          const text = copyChangedNotificationText(
            biblioTitle,
            lockedReady.id,
            alt.copy_code,
            alt.location,
            lockedReady.hold_deadline,
          );
          notificationId = insertNotification(db, {
            readerId: lockedReady.reader_id,
            biblioId: lockedReady.biblio_id,
            reservationId: lockedReady.id,
            type: NOTIFICATION_TYPE.COPY_CHANGED,
            title: text.title,
            body: text.body,
            createdAt: now(),
          });
          notificationType = NOTIFICATION_TYPE.COPY_CHANGED;
          reservationOutcome = '可顶替';
          replacementCopyId = alt.id;
          replacementCopyCode = alt.copy_code;
          replacementCopyLocation = alt.location;
          takenOver = true;
          parts.push(
            `锁定预约 #${lockedReady.id} 保持「已到书待取」，锁定副本改挂副本 ${alt.copy_code}（馆藏位置：${alt.location}），保留截止日仍为 ${lockedReady.hold_deadline ?? '—'}，已写入「到书副本变更」通知 #${notificationId}`,
          );
        }
      }

      if (!takenOver) {
        // 分支 B：不可顶替 —— 预约「已失效 / 锁定副本丢失」+「预约失效」通知；其余排队中保持排队
        const expired = markReservationTerminal(db, {
          id: lockedReady.id,
          fromStatus: '已到书待取',
          toStatus: '已失效',
          terminalReason: '锁定副本丢失',
          terminalAt: now(),
        });
        if (expired !== 1) {
          throw new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', {
            对象名称: '预约',
            当前状态: '非已到书待取',
            操作名称: OPERATION_NAMES.EXPIRE_RESERVATION,
          });
        }
        const text = lostExpiredNotificationText(biblioTitle, lockedReady.id);
        notificationId = insertNotification(db, {
          readerId: lockedReady.reader_id,
          biblioId: lockedReady.biblio_id,
          reservationId: lockedReady.id,
          type: NOTIFICATION_TYPE.EXPIRED,
          title: text.title,
          body: text.body,
          createdAt: now(),
        });
        notificationType = NOTIFICATION_TYPE.EXPIRED;
        reservationOutcome = '不可顶替';
        parts.push(
          `该书目暂无可借副本可顶替：锁定预约 #${lockedReady.id} 已置为「已失效」（原因：锁定副本丢失），已写入「预约失效」通知 #${notificationId}；其余「排队中」预约保持排队`,
        );
      }
    }

    // --- 副本 → 丢失 ---
    const lost = markCopyLost(db, copyId);
    if (lost !== 1) {
      throw new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', {
        对象名称: '副本',
        当前状态: '丢失',
        操作名称: OPERATION_NAMES.MARK_LOST,
      });
    }

    if (note !== null) parts.push(`备注：${note}`);

    return {
      copyId: copy.id,
      copyCode: copy.copy_code,
      previousStatus,
      copyStatus: '丢失' as const,
      damageFlag: copy.damage_flag,
      closedLoanId,
      overdueDays,
      fineId,
      fineAmountFen,
      fineAmountYuan: fineAmountFen === null ? null : formatYuan(fineAmountFen),
      reservationId,
      reservationOutcome,
      replacementCopyId,
      replacementCopyCode,
      replacementCopyLocation,
      holdDeadline,
      notificationId,
      notificationType,
      note,
      summary: parts.join('；'),
    };
  });
}

/**
 * 找回（`POST /api/admin/copies/:id/found`）：仅「丢失」→「在馆」；已失效 / 已取消的预约**不恢复**。
 */
export function registerFound(
  db: Database,
  copyIdRaw: unknown,
  body: Record<string, unknown> = {},
): FoundResult {
  const copyId = parsePathId(copyIdRaw, '副本');
  const note = parseNote(body.note);

  return withImmediateTransaction(db, () => {
    const copy = findCopyById(db, copyId);
    if (copy === undefined) throw notFoundError('副本');
    if (copy.status !== '丢失') {
      throw new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', {
        对象名称: '副本',
        当前状态: copy.status,
        操作名称: OPERATION_NAMES.FIND_BACK,
      });
    }

    const changes = markCopyFound(db, copyId);
    if (changes !== 1) {
      throw new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', {
        对象名称: '副本',
        当前状态: copy.status,
        操作名称: OPERATION_NAMES.FIND_BACK,
      });
    }

    const parts: string[] = [
      `副本 ${copy.copy_code} 已找回并恢复为「在馆」`,
      '此前因丢失而失效的预约不恢复，需读者重新预约',
    ];
    if (note !== null) parts.push(`备注：${note}`);

    return {
      copyId: copy.id,
      copyCode: copy.copy_code,
      previousStatus: '丢失' as const,
      copyStatus: '在馆' as const,
      damageFlag: copy.damage_flag,
      note,
      summary: parts.join('；'),
    };
  });
}

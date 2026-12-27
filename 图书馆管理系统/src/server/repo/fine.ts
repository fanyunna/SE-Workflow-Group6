/**
 * 罚款与损坏 / 丢失 / 找回数据访问层（DES-36、DES-45、DES-77；REQ-24～REQ-27，L2 repo 层）。
 *
 * 约定：
 * - 纯 SQL 读写，不做业务判定、不抛业务原因码（DES-11 / DES-13）；
 * - 写入一律条件写并返回 `changes`，由 service 依据 `changes` 映射原因码（DES-79）；
 * - 金额为整数分；`snap_unit_fen` / `amount_fen` 由 service 依 `domain/rules.ts` 计算后传入；
 * - 本文件的 `loan` / `copy` / `reservation` 相关条件写属于「丢失 / 找回 / 损坏」处置的专属写入口，
 *   与 `repo/loan.ts`（借阅主流程）、`repo/catalog.ts`（馆藏主流程）的写函数互不冲突。
 */

import type { Database } from '../db/connection';
import type { FineStatus, ReaderType } from '../domain/states';

/* ------------------------------------------------------------------ *
 * 1. 行类型
 * ------------------------------------------------------------------ */

/** `fine` 行（列与 schema.sql 逐项对应）。 */
export interface FineRow {
  id: number;
  loan_id: number;
  reader_id: number;
  overdue_days: number;
  snap_unit_fen: number;
  amount_fen: number;
  status: FineStatus;
  created_at: string;
  paid_at: string | null;
  paid_by: number | null;
}

/** 罚款视图行：`fine` + 借阅 + 读者 + 副本 + 书目。 */
export interface FineDetailRow extends FineRow {
  reader_name: string;
  card_no_norm: string;
  reader_type: ReaderType;
  biblio_id: number;
  title: string;
  copy_id: number;
  copy_code: string;
  loan_date: string;
  due_date: string;
  close_type: string;
  closed_at: string | null;
}

/** 罚款列表筛选（由 service 校验并归一后传入；LIKE 模式已转义并包裹 `%…%`）。 */
export interface FineListFilters {
  /** 仅本人罚款（读者端 / 归属过滤） */
  readerId?: number;
  /** 证件号模糊（匹配 `reader.card_no_norm`，已归一为大写并以 `%…%` 包裹、已转义） */
  cardNoPattern?: string;
  /** 罚款状态（待缴 / 已缴） */
  status?: FineStatus;
}

/** 罚款合计（分，按当前筛选全量统计，不受分页影响）。 */
export interface FineTotals {
  totalFen: number;
  unpaidFen: number;
  paidFen: number;
}

/** 锁定副本的「已到书待取」预约（丢失登记两分支用）。 */
export interface LockedReadyReservationRow {
  id: number;
  biblio_id: number;
  reader_id: number;
  status: '已到书待取';
  ready_date: string | null;
  hold_deadline: string | null;
  locked_copy_id: number | null;
}

/* ------------------------------------------------------------------ *
 * 2. 罚款读取
 * ------------------------------------------------------------------ */

const FINE_COLUMNS =
  'f.id, f.loan_id, f.reader_id, f.overdue_days, f.snap_unit_fen, f.amount_fen, f.status, f.created_at, f.paid_at, f.paid_by';

const FINE_DETAIL_SELECT = `
  SELECT ${FINE_COLUMNS},
         r.name AS reader_name,
         r.card_no_norm AS card_no_norm,
         r.reader_type AS reader_type,
         l.biblio_id AS biblio_id,
         b.title AS title,
         l.copy_id AS copy_id,
         c.copy_code AS copy_code,
         l.loan_date AS loan_date,
         l.due_date AS due_date,
         l.close_type AS close_type,
         l.closed_at AS closed_at
    FROM fine f
    JOIN loan l ON l.id = f.loan_id
    JOIN reader r ON r.id = f.reader_id
    JOIN copy c ON c.id = l.copy_id
    JOIN biblio b ON b.id = l.biblio_id`;

/** 按编号取罚款行。 */
export function findFineById(db: Database, id: number): FineRow | undefined {
  return db.prepare(`SELECT ${FINE_COLUMNS} FROM fine f WHERE f.id = ?`).get(id) as FineRow | undefined;
}

/** 按编号取罚款视图行（含读者 / 书目 / 副本信息）。 */
export function findFineDetailById(db: Database, id: number): FineDetailRow | undefined {
  return db.prepare(`${FINE_DETAIL_SELECT} WHERE f.id = ?`).get(id) as FineDetailRow | undefined;
}

/** 按借阅取罚款行（`UNIQUE(loan_id)`：一条借阅至多一条罚款）。 */
export function findFineByLoanId(db: Database, loanId: number): FineRow | undefined {
  return db.prepare(`SELECT ${FINE_COLUMNS} FROM fine f WHERE f.loan_id = ?`).get(loanId) as FineRow | undefined;
}

function buildFineWhere(filters: FineListFilters): { where: string; args: unknown[] } {
  const clauses: string[] = [];
  const args: unknown[] = [];
  if (filters.readerId !== undefined) {
    clauses.push('f.reader_id = ?');
    args.push(filters.readerId);
  }
  if (filters.cardNoPattern !== undefined) {
    clauses.push("r.card_no_norm LIKE ? ESCAPE '\\'");
    args.push(filters.cardNoPattern);
  }
  if (filters.status !== undefined) {
    clauses.push('f.status = ?');
    args.push(filters.status);
  }
  return { where: clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`, args };
}

/** 罚款列表（按开单时间倒序 `f.created_at DESC, f.id DESC`）。 */
export function listFines(
  db: Database,
  filters: FineListFilters,
  limit: number,
  offset: number,
): FineDetailRow[] {
  const { where, args } = buildFineWhere(filters);
  return db
    .prepare(`${FINE_DETAIL_SELECT} ${where} ORDER BY f.created_at DESC, f.id DESC LIMIT ? OFFSET ?`)
    .all(...args, limit, offset) as FineDetailRow[];
}

/** 罚款条数（当前筛选全量）。 */
export function countFines(db: Database, filters: FineListFilters): number {
  const { where, args } = buildFineWhere(filters);
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM fine f JOIN reader r ON r.id = f.reader_id ${where}`)
    .get(...args) as { n: number };
  return row.n;
}

/** 罚款金额合计（分，当前筛选全量；不受分页影响）。 */
export function sumFines(db: Database, filters: FineListFilters): FineTotals {
  const { where, args } = buildFineWhere(filters);
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(f.amount_fen), 0) AS total_fen,
              COALESCE(SUM(CASE WHEN f.status = '待缴' THEN f.amount_fen ELSE 0 END), 0) AS unpaid_fen,
              COALESCE(SUM(CASE WHEN f.status = '已缴' THEN f.amount_fen ELSE 0 END), 0) AS paid_fen
         FROM fine f JOIN reader r ON r.id = f.reader_id ${where}`,
    )
    .get(...args) as { total_fen: number; unpaid_fen: number; paid_fen: number };
  return { totalFen: row.total_fen, unpaidFen: row.unpaid_fen, paidFen: row.paid_fen };
}

/* ------------------------------------------------------------------ *
 * 3. 罚款写入（核销）
 * ------------------------------------------------------------------ */

/**
 * 核销条件写：仅当 `status = '待缴'` 时置「已缴」并写 `paid_at` / `paid_by`。
 * 返回 `changes`（0 = 已缴 / 并发败者，调用方映射 `E_FINE_ALREADY_PAID`，DES-36 / DES-79）。
 */
export function markFinePaid(db: Database, params: { id: number; paidAt: string; paidBy: number }): number {
  const info = db
    .prepare("UPDATE fine SET status = '已缴', paid_at = ?, paid_by = ? WHERE id = ? AND status = '待缴'")
    .run(params.paidAt, params.paidBy, params.id);
  return info.changes;
}

/* ------------------------------------------------------------------ *
 * 4. 损坏 / 丢失 / 找回：副本、借阅、预约的专属条件写
 * ------------------------------------------------------------------ */

/**
 * 登记损坏：`damage_flag → '未处理'` 并关联借阅（可空）；副本状态不变。
 * 返回 `changes`（0 = 已处于「未处理」，调用方映射 `E_INVALID_STATE`）。
 */
export function markCopyDamaged(db: Database, params: { copyId: number; loanId: number | null }): number {
  const info = db
    .prepare("UPDATE copy SET damage_flag = '未处理', damage_loan_id = ? WHERE id = ? AND damage_flag <> '未处理'")
    .run(params.loanId, params.copyId);
  return info.changes;
}

/**
 * 损坏标记置已处理：仅当 `damage_flag = '未处理'` 时改为「已处理」（`damage_loan_id` 保留用于留痕）。
 * 返回 `changes`（0 = 当前并非「未处理」，调用方映射 `E_INVALID_STATE`）。
 */
export function markCopyDamageResolved(db: Database, copyId: number): number {
  const info = db
    .prepare("UPDATE copy SET damage_flag = '已处理' WHERE id = ? AND damage_flag = '未处理'")
    .run(copyId);
  return info.changes;
}

/**
 * 登记丢失：副本状态 →「丢失」（任一非「丢失」状态可迁移；重复登记返回 0）。
 * 返回 `changes`（0 = 已是「丢失」，调用方映射 `E_INVALID_STATE`）。
 */
export function markCopyLost(db: Database, copyId: number): number {
  const info = db.prepare("UPDATE copy SET status = '丢失' WHERE id = ? AND status <> '丢失'").run(copyId);
  return info.changes;
}

/**
 * 找回：仅当 `status = '丢失'` 时恢复为「在馆」。
 * 返回 `changes`（0 = 当前并非「丢失」，调用方映射 `E_INVALID_STATE`）。
 */
export function markCopyFound(db: Database, copyId: number): number {
  const info = db.prepare("UPDATE copy SET status = '在馆' WHERE id = ? AND status = '丢失'").run(copyId);
  return info.changes;
}

/**
 * 丢失结案条件写：仅当 `close_type = '在借'` 时置「丢失结案」，`closed_at` 落结案日、
 * `overdue_days_closed` 落结案时逾期天数（`return_date` 保持 NULL）。
 * 返回 `changes`（0 = 已被并发结案，调用方按 `E_INVALID_STATE` 处理）。
 */
export function closeLoanAsLost(
  db: Database,
  params: { loanId: number; closedAt: string; overdueDays: number },
): number {
  const info = db
    .prepare(
      `UPDATE loan
          SET close_type = '丢失结案', closed_at = ?, overdue_days_closed = ?
        WHERE id = ? AND close_type = '在借'`,
    )
    .run(params.closedAt, params.overdueDays, params.loanId);
  return info.changes;
}

/** 按锁定副本取「已到书待取」预约（同一副本至多一条，部分唯一索引 `ux_reservation_locked_copy_ready` 兜底）。 */
export function findReadyReservationByLockedCopy(
  db: Database,
  copyId: number,
): LockedReadyReservationRow | undefined {
  return db
    .prepare(
      `SELECT id, biblio_id, reader_id, status, ready_date, hold_deadline, locked_copy_id
         FROM reservation
        WHERE locked_copy_id = ? AND status = '已到书待取'
        ORDER BY id ASC
        LIMIT 1`,
    )
    .get(copyId) as LockedReadyReservationRow | undefined;
}

/**
 * 可顶替分支（DES-36 / DES-77 分支 A）：**只替换** `locked_copy_id`，
 * 预约保持「已到书待取」，`ready_date` / `hold_deadline` 不变。
 * 返回 `changes`（0 = 预约状态或锁定副本已被并发改变，调用方按 `E_INVALID_STATE` 处理）。
 */
export function replaceReservationLockedCopy(
  db: Database,
  params: { reservationId: number; fromCopyId: number; toCopyId: number },
): number {
  const info = db
    .prepare(
      `UPDATE reservation
          SET locked_copy_id = ?
        WHERE id = ? AND status = '已到书待取' AND locked_copy_id = ?`,
    )
    .run(params.toCopyId, params.reservationId, params.fromCopyId);
  return info.changes;
}

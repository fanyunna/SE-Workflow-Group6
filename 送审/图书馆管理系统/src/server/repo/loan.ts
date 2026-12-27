/**
 * 借阅模块数据访问层（DES-11 L5、DES-34、DES-43、DES-62、DES-82；REQ-15～REQ-19）。
 *
 * 约定：
 * - 全部 SQL 使用 prepared statement + 占位符，不拼接用户输入（列表筛选的 LIKE 模式亦以参数传入，DES-82）；
 * - 写函数返回 `changes`（受影响行数），由 L3 service 判定并发竞争并按既有原因码映射（DES-79）；
 * - 本文件不做业务判断、不抛业务原因码（原因码选择在 `services/loan.ts`）；
 * - 口径（DES-34、DES-62）：
 *   · 未结借阅 = `loan.close_type = '在借'`；同一副本同一时刻至多一条（部分唯一索引 `ux_loan_open_copy`）；
 *   · 逾期（在借）= `today > due_date`（应还日当天不算逾期）；已结案取落库的 `overdue_days_closed`；
 *   · 列表排序固定 `loan_date DESC, id DESC`（REQ-18）；
 *   · 罚款与借阅一对一（`UNIQUE(loan_id)`），列表 / 详情以 LEFT JOIN 带出金额与状态。
 */

import type { Database } from '../db/connection';
import type { CopyDamageFlag, CopyStatus, FineStatus, LoanCloseType, ReaderType } from '../domain/states';

/* ------------------------------------------------------------------ *
 * 行类型
 * ------------------------------------------------------------------ */

/** `loan` 行。 */
export interface LoanRow {
  id: number;
  biblio_id: number;
  copy_id: number;
  reader_id: number;
  loan_date: string;
  due_date: string;
  return_date: string | null;
  close_type: LoanCloseType;
  closed_at: string | null;
  snap_loan_days: number;
  snap_max_renew: number;
  snap_renew_days: number;
  remaining_renew: number;
  renewed_count: number;
  overdue_days_closed: number | null;
  created_at: string;
}

/** 借阅记录视图行：`loan` + 书目书名 + 副本 + 读者 + 罚款（可空）。 */
export interface LoanDetailRow extends LoanRow {
  title: string;
  copy_code: string;
  copy_location: string;
  copy_status: CopyStatus;
  copy_damage_flag: CopyDamageFlag;
  reader_name: string;
  card_no_norm: string;
  card_no_display: string;
  reader_type: ReaderType;
  fine_id: number | null;
  fine_overdue_days: number | null;
  fine_snap_unit_fen: number | null;
  fine_amount_fen: number | null;
  fine_status: FineStatus | null;
  fine_created_at: string | null;
  fine_paid_at: string | null;
}

export interface InsertLoanParams {
  biblioId: number;
  copyId: number;
  readerId: number;
  loanDate: string;
  dueDate: string;
  snapLoanDays: number;
  snapMaxRenew: number;
  snapRenewDays: number;
  remainingRenew: number;
  renewedCount: number;
  createdAt: string;
}

export interface InsertFineParams {
  loanId: number;
  readerId: number;
  overdueDays: number;
  snapUnitFen: number;
  amountFen: number;
  createdAt: string;
}

/** 借阅记录列表筛选（由 service 校验并归一后传入；LIKE 模式已转义并包裹 `%…%`）。 */
export interface LoanListFilters {
  /** 读者本人范围（读者端固定传本读者 id；管理员端不传） */
  readerId?: number;
  /** 证件号模糊（匹配 `reader.card_no_norm`，已归一为大写） */
  cardNoPattern?: string;
  /** 姓名模糊（匹配 `reader.name`） */
  namePattern?: string;
  /** 副本编号模糊（匹配 `copy.copy_code`） */
  copyCodePattern?: string;
  /** 书名关键字模糊（匹配 `biblio.title`） */
  titlePattern?: string;
  /** 状态筛选：在借 / 已归还 / 丢失结案 / 逾期（逾期 = 在借且 due_date < refDate） */
  status?: LoanListStatus;
  /** 借出日起（含） */
  loanDateFrom?: string;
  /** 借出日止（含） */
  loanDateTo?: string;
  /** 当天日期（`today()`），用于「逾期」状态筛选 */
  refDate: string;
}

/** 借阅记录列表的状态筛选值域（REQ-18：在借 / 已归还 / 逾期；另支持丢失结案以覆盖全部 close_type）。 */
export type LoanListStatus = '在借' | '已归还' | '丢失结案' | '逾期';

/* ------------------------------------------------------------------ *
 * 1. 单条读取
 * ------------------------------------------------------------------ */

const LOAN_COLUMNS = `l.id, l.biblio_id, l.copy_id, l.reader_id, l.loan_date, l.due_date, l.return_date,
       l.close_type, l.closed_at, l.snap_loan_days, l.snap_max_renew, l.snap_renew_days,
       l.remaining_renew, l.renewed_count, l.overdue_days_closed, l.created_at`;

const LOAN_DETAIL_SELECT = `SELECT ${LOAN_COLUMNS},
       b.title AS title,
       c.copy_code AS copy_code,
       c.location AS copy_location,
       c.status AS copy_status,
       c.damage_flag AS copy_damage_flag,
       r.name AS reader_name,
       r.card_no_norm AS card_no_norm,
       r.card_no_display AS card_no_display,
       r.reader_type AS reader_type,
       f.id AS fine_id,
       f.overdue_days AS fine_overdue_days,
       f.snap_unit_fen AS fine_snap_unit_fen,
       f.amount_fen AS fine_amount_fen,
       f.status AS fine_status,
       f.created_at AS fine_created_at,
       f.paid_at AS fine_paid_at
  FROM loan l
  JOIN biblio b ON b.id = l.biblio_id
  JOIN copy c ON c.id = l.copy_id
  JOIN reader r ON r.id = l.reader_id
  LEFT JOIN fine f ON f.loan_id = l.id`;

/** 按编号读取借阅行；不存在返回 `undefined`。 */
export function findLoanById(db: Database, id: number): LoanRow | undefined {
  return db.prepare(`SELECT ${LOAN_COLUMNS} FROM loan l WHERE l.id = ?`).get(id) as LoanRow | undefined;
}

/** 按副本读取其未结借阅（`close_type = '在借'`）；无则 `undefined`。 */
export function findOpenLoanByCopyId(db: Database, copyId: number): LoanRow | undefined {
  return db
    .prepare(`SELECT ${LOAN_COLUMNS} FROM loan l WHERE l.copy_id = ? AND l.close_type = '在借'`)
    .get(copyId) as LoanRow | undefined;
}

/** 按编号读取借阅详情（含书名、副本、读者与罚款）；不存在返回 `undefined`。 */
export function findLoanDetailById(db: Database, id: number): LoanDetailRow | undefined {
  return db.prepare(`${LOAN_DETAIL_SELECT} WHERE l.id = ?`).get(id) as LoanDetailRow | undefined;
}

/* ------------------------------------------------------------------ *
 * 2. 写入（借出 / 还书结案 / 续借 / 罚款生成）
 * ------------------------------------------------------------------ */

/**
 * 写入借阅行（含快照），返回新编号。
 * 与 `copy` 状态变更（`markCopyBorrowed` / `markCopyStatus`）同事务，见 `services/loan.ts` 的 `createLoanInTx`。
 */
export function insertLoan(db: Database, params: InsertLoanParams): number {
  const info = db
    .prepare(
      `INSERT INTO loan (biblio_id, copy_id, reader_id, loan_date, due_date, return_date, close_type, closed_at,
                         snap_loan_days, snap_max_renew, snap_renew_days, remaining_renew, renewed_count,
                         overdue_days_closed, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, '在借', NULL, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .run(
      params.biblioId,
      params.copyId,
      params.readerId,
      params.loanDate,
      params.dueDate,
      params.snapLoanDays,
      params.snapMaxRenew,
      params.snapRenewDays,
      params.remainingRenew,
      params.renewedCount,
      params.createdAt,
    );
  return Number(info.lastInsertRowid);
}

/**
 * 还书结案条件写：仅当 `close_type = '在借'` 时置「已归还」并写归还日 / 结案日 / 结案时逾期天数。
 * 返回 `changes`（0 = 已被并发结案或记录已终态，调用方映射 `E_INVALID_STATE`，DES-79）。
 */
export function closeLoanAsReturned(
  db: Database,
  params: { id: number; returnDate: string; overdueDays: number },
): number {
  const info = db
    .prepare(
      `UPDATE loan
          SET close_type = '已归还', return_date = ?, closed_at = ?, overdue_days_closed = ?
        WHERE id = ? AND close_type = '在借'`,
    )
    .run(params.returnDate, params.returnDate, params.overdueDays, params.id);
  return info.changes;
}

/**
 * 续借条件写：仅当 `close_type = '在借'` 且 `remaining_renew > 0` 时把应还日顺延 `snap_renew_days`
 * 并扣减剩余次数 / 累加续借次数。返回 `changes`（0 = 已结案或次数用尽 / 并发竞争败者 → `E_RENEW_LIMIT`）。
 */
export function renewOpenLoan(db: Database, params: { id: number; newDueDate: string }): number {
  const info = db
    .prepare(
      `UPDATE loan
          SET due_date = ?, remaining_renew = remaining_renew - 1, renewed_count = renewed_count + 1
        WHERE id = ? AND close_type = '在借' AND remaining_renew > 0`,
    )
    .run(params.newDueDate, params.id);
  return info.changes;
}

/** 写入结案罚款行（`status = '待缴'`，`UNIQUE(loan_id)` 保证一条借阅至多一条），返回新编号。 */
export function insertFine(db: Database, params: InsertFineParams): number {
  const info = db
    .prepare(
      `INSERT INTO fine (loan_id, reader_id, overdue_days, snap_unit_fen, amount_fen, status, created_at, paid_at, paid_by)
       VALUES (?, ?, ?, ?, ?, '待缴', ?, NULL, NULL)`,
    )
    .run(
      params.loanId,
      params.readerId,
      params.overdueDays,
      params.snapUnitFen,
      params.amountFen,
      params.createdAt,
    );
  return Number(info.lastInsertRowid);
}

/* ------------------------------------------------------------------ *
 * 3. 借阅记录列表（筛选 + 排序 + 分页）
 * ------------------------------------------------------------------ */

function buildWhere(filters: LoanListFilters): { where: string; args: unknown[] } {
  const clauses: string[] = [];
  const args: unknown[] = [];

  if (filters.readerId !== undefined) {
    clauses.push('l.reader_id = ?');
    args.push(filters.readerId);
  }
  if (filters.cardNoPattern !== undefined) {
    clauses.push("r.card_no_norm LIKE ? ESCAPE '\\'");
    args.push(filters.cardNoPattern);
  }
  if (filters.namePattern !== undefined) {
    clauses.push("r.name LIKE ? ESCAPE '\\'");
    args.push(filters.namePattern);
  }
  if (filters.copyCodePattern !== undefined) {
    clauses.push("c.copy_code LIKE ? ESCAPE '\\'");
    args.push(filters.copyCodePattern);
  }
  if (filters.titlePattern !== undefined) {
    clauses.push("b.title LIKE ? ESCAPE '\\'");
    args.push(filters.titlePattern);
  }
  if (filters.status === '在借') {
    clauses.push("l.close_type = '在借'");
  } else if (filters.status === '已归还') {
    clauses.push("l.close_type = '已归还'");
  } else if (filters.status === '丢失结案') {
    clauses.push("l.close_type = '丢失结案'");
  } else if (filters.status === '逾期') {
    // REQ-18 / REQ-19：逾期 = 在借且当天 > 应还日；不依赖罚款记录是否存在（DEC-01）
    clauses.push("l.close_type = '在借' AND l.due_date < ?");
    args.push(filters.refDate);
  }
  if (filters.loanDateFrom !== undefined) {
    clauses.push('l.loan_date >= ?');
    args.push(filters.loanDateFrom);
  }
  if (filters.loanDateTo !== undefined) {
    clauses.push('l.loan_date <= ?');
    args.push(filters.loanDateTo);
  }

  return { where: clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`, args };
}

/**
 * 借阅记录列表：`loan_date DESC, id DESC`，分页取 `rows` 并另行计数 `total`（REQ-18）。
 */
export function listLoans(
  db: Database,
  filters: LoanListFilters,
  limit: number,
  offset: number,
): { rows: LoanDetailRow[]; total: number } {
  const { where, args } = buildWhere(filters);
  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS n
         FROM loan l
         JOIN biblio b ON b.id = l.biblio_id
         JOIN copy c ON c.id = l.copy_id
         JOIN reader r ON r.id = l.reader_id${where}`,
    )
    .get(...args) as { n: number } | undefined;
  const rows = db
    .prepare(`${LOAN_DETAIL_SELECT}${where} ORDER BY l.loan_date DESC, l.id DESC LIMIT ? OFFSET ?`)
    .all(...args, limit, offset) as LoanDetailRow[];
  return { rows, total: Number(countRow?.n ?? 0) };
}

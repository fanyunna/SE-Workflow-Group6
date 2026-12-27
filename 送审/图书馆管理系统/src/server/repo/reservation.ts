/**
 * 预约模块数据访问层（DES-11 L5、DES-35、DES-44、DES-62、DES-74～DES-76、DES-82；
 * REQ-20～REQ-23、REQ-26、REQ-28、DEC-06、DEC-09、DEC-11）。
 *
 * 约定：
 * - 全部 SQL 使用 prepared statement + 占位符，不拼接用户输入（列表筛选的 LIKE 模式亦以参数传入，DES-82）；
 * - 写函数返回 `changes`（受影响行数），由 L3 service 判定并发竞争并按既有原因码映射（DES-79）；
 * - 本文件不做业务判断、不抛业务原因码（原因码选择在 `services/reservation.ts`）。
 *
 * 口径：
 * - 有效预约 = `status IN ('排队中','已到书待取')`；同一读者同一书目至多一条（部分唯一索引
 *   `ux_reservation_active_reader_biblio` 兜底）；
 * - 队列次序（DES-35）= 同一书目下 `status = '排队中'` 按 `(created_at ASC, id ASC)` 升序；
 *   位次 = 排在该预约身前的「排队中」条数 + 1（队首位次 1）；
 * - 一个「预约保留」副本至多锁一条「已到书待取」（部分唯一索引 `ux_reservation_locked_copy_ready` 兜底）；
 * - 终态原因只在 `已失效 / 已取消` 填写（`已完成` 与在途状态为空，DEC-11）；
 * - 保留期（DES-76）：`今天 > hold_deadline` 即过期，截止日当天仍可取书（比较由 service 用 `domain/rules.ts` 完成）。
 */

import type { Database } from '../db/connection';
import type {
  CopyStatus,
  ReaderStatus,
  ReaderType,
  ReservationStatus,
  TerminalReason,
} from '../domain/states';

/* ------------------------------------------------------------------ *
 * 行类型
 * ------------------------------------------------------------------ */

/** `reservation` 行（列与 schema.sql 逐项对应）。 */
export interface ReservationRow {
  id: number;
  biblio_id: number;
  reader_id: number;
  status: ReservationStatus;
  created_at: string;
  snap_hold_days: number;
  ready_date: string | null;
  hold_deadline: string | null;
  locked_copy_id: number | null;
  terminal_reason: TerminalReason | null;
  terminal_at: string | null;
}

/** 预约视图行：`reservation` + 书目书名 + 读者 + 锁定副本（可空）+ 队首位次。 */
export interface ReservationDetailRow extends ReservationRow {
  title: string;
  reader_name: string;
  card_no_norm: string;
  reader_type: ReaderType;
  reader_status: ReaderStatus;
  locked_copy_code: string | null;
  locked_copy_location: string | null;
  locked_copy_status: CopyStatus | null;
  /** 排在该预约身前的「排队中」条数（0 = 队首；仅 `status = '排队中'` 有意义） */
  queued_ahead: number;
}

export interface InsertReservationParams {
  biblioId: number;
  readerId: number;
  snapHoldDays: number;
  createdAt: string;
}

/** 「到书锁定」条件写参数：排队中 → 已到书待取。 */
export interface MarkReservationReadyParams {
  id: number;
  copyId: number;
  readyDate: string;
  holdDeadline: string;
}

/** 终态迁移条件写参数（已取消 / 已失效）。 */
export interface MarkReservationTerminalParams {
  id: number;
  fromStatus: '排队中' | '已到书待取';
  toStatus: '已取消' | '已失效';
  terminalReason: TerminalReason;
  terminalAt: string;
}

/** 站内通知类型（值域与 `notification.type` 的 CHECK 一致；只允许三类）。 */
export type NotificationType = '预约到书' | '到书副本变更' | '预约失效';

export interface InsertNotificationParams {
  readerId: number;
  biblioId: number | null;
  reservationId: number | null;
  type: NotificationType;
  title: string;
  body: string;
  createdAt: string;
}

/** 预约列表筛选（由 service 校验并归一后传入；LIKE 模式已转义并包裹 `%…%`）。 */
export interface ReservationListFilters {
  /** 读者本人范围（读者端固定传本读者 id；管理员端不传） */
  readerId?: number;
  /** 书目编号（精确） */
  biblioId?: number;
  /** 状态（精确，五值之一） */
  status?: ReservationStatus;
  /** 证件号模糊（匹配 `reader.card_no_norm`，已归一为大写） */
  cardNoPattern?: string;
  /** 姓名模糊（匹配 `reader.name`） */
  namePattern?: string;
  /** 书名模糊（匹配 `biblio.title`） */
  titlePattern?: string;
}

/* ------------------------------------------------------------------ *
 * 1. 单条读取
 * ------------------------------------------------------------------ */

const RESERVATION_COLUMNS = `r.id,
       r.biblio_id,
       r.reader_id,
       r.status,
       r.created_at,
       r.snap_hold_days,
       r.ready_date,
       r.hold_deadline,
       r.locked_copy_id,
       r.terminal_reason,
       r.terminal_at`;

/**
 * 预约视图查询（列表 / 详情共用）：
 * `reservation` + `biblio` + `reader` + LEFT JOIN `copy`（锁定副本可空）+ 队首位次子查询。
 *
 * `queued_ahead`：统计同一书目下仍「排队中」、次序在 `(created_at, id)` 之前的条数
 * （`ix_reservation_biblio_status_queue` 覆盖该次序，DES-35）。
 */
const RESERVATION_DETAIL_SELECT = `
  SELECT ${RESERVATION_COLUMNS},
         b.title AS title,
         rd.name AS reader_name,
         rd.card_no_norm AS card_no_norm,
         rd.reader_type AS reader_type,
         rd.status AS reader_status,
         c.copy_code AS locked_copy_code,
         c.location AS locked_copy_location,
         c.status AS locked_copy_status,
         (SELECT COUNT(*)
            FROM reservation q
           WHERE q.biblio_id = r.biblio_id
             AND q.status = '排队中'
             AND (q.created_at < r.created_at OR (q.created_at = r.created_at AND q.id < r.id))
         ) AS queued_ahead
    FROM reservation r
    JOIN biblio b ON b.id = r.biblio_id
    JOIN reader rd ON rd.id = r.reader_id
    LEFT JOIN copy c ON c.id = r.locked_copy_id`;

/** 按编号取预约行（不存在返回 undefined）。 */
export function findReservationById(db: Database, id: number): ReservationRow | undefined {
  return db.prepare('SELECT * FROM reservation WHERE id = ?').get(id) as ReservationRow | undefined;
}

/** 按编号取预约视图行（带书名 / 读者 / 锁定副本 / 队列位次）。 */
export function findReservationDetailById(db: Database, id: number): ReservationDetailRow | undefined {
  return db.prepare(`${RESERVATION_DETAIL_SELECT} WHERE r.id = ?`).get(id) as ReservationDetailRow | undefined;
}

/**
 * 该读者在该书目上的有效预约（`排队中` 或 `已到书待取`）；无则 undefined。
 * 口径即 `ux_reservation_active_reader_biblio` 唯一索引的覆盖范围（重复预约判定用）。
 */
export function findActiveReservationByReaderBiblio(
  db: Database,
  readerId: number,
  biblioId: number,
): ReservationRow | undefined {
  return db
    .prepare(
      `SELECT * FROM reservation
        WHERE reader_id = ? AND biblio_id = ? AND status IN ('排队中', '已到书待取')
                ORDER BY id ASC
        LIMIT 1`,
    )
    .get(readerId, biblioId) as ReservationRow | undefined;
}

/**
 * 该读者在该书目上的最近一条预约（任意状态，`id DESC`）；无则 undefined。
 * 用途：取书按 `copyCode + cardNo` 定位预约时区分「从未预约」（`E_NOT_FOUND`）与
 * 「预约已终态」（`E_INVALID_STATE / RESERVATION_NOT_ACTIVE`）。不做业务判断。
 */
export function findLatestReservationByReaderBiblio(
  db: Database,
  readerId: number,
  biblioId: number,
): ReservationRow | undefined {
  return db
    .prepare(
      `SELECT * FROM reservation
        WHERE reader_id = ? AND biblio_id = ?
        ORDER BY id DESC
        LIMIT 1`,
    )
    .get(readerId, biblioId) as ReservationRow | undefined;
}

/** 该读者在该书目上是否有未还借阅（`loan.close_type = '在借'`；下单校验⑥用）。 */
export function hasOpenLoanForReaderBiblio(db: Database, readerId: number, biblioId: number): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS found FROM loan
        WHERE reader_id = ? AND biblio_id = ? AND close_type = '在借'
        LIMIT 1`,
    )
    .get(readerId, biblioId) as { found: number } | undefined;
  return row !== undefined;
}

/* ------------------------------------------------------------------ *
 * 2. 队列（DES-35：同一书目下 `排队中` 按 created_at ASC, id ASC）
 * ------------------------------------------------------------------ */

/** 队首预约：该书目下 `排队中` 中 `(created_at, id)` 最小的一条；无则 undefined。 */
export function findNextQueuedReservation(db: Database, biblioId: number): ReservationRow | undefined {
  return db
    .prepare(
      `SELECT * FROM reservation
        WHERE biblio_id = ? AND status = '排队中'
        ORDER BY created_at ASC, id ASC
        LIMIT 1`,
    )
    .get(biblioId) as ReservationRow | undefined;
}

/** 某预约身前的「排队中」条数（0 = 队首）。 */
export function countQueuedAhead(
  db: Database,
  row: Pick<ReservationRow, 'biblio_id' | 'created_at' | 'id'>,
): number {
  const counted = db
    .prepare(
      `SELECT COUNT(*) AS n FROM reservation
        WHERE biblio_id = ? AND status = '排队中'
          AND (created_at < ? OR (created_at = ? AND id < ?))`,
    )
    .get(row.biblio_id, row.created_at, row.created_at, row.id) as { n: number } | undefined;
  return Number(counted?.n ?? 0);
}

/**
 * 已过保留截止日的「已到书待取」预约（`hold_deadline < refDate`，截止日当天不算过期，DES-76）；
 * 供到期失效清扫使用，按 id 升序处理。
 */
export function listOverdueReadyReservations(db: Database, refDate: string): ReservationRow[] {
  return db
    .prepare(
      `SELECT * FROM reservation
        WHERE status = '已到书待取' AND hold_deadline IS NOT NULL AND hold_deadline < ?
        ORDER BY id ASC`,
    )
    .all(refDate) as ReservationRow[];
}

/* ------------------------------------------------------------------ *
 * 3. 写入（条件写；返回 changes，由 service 判定并发竞争）
 * ------------------------------------------------------------------ */

/**
 * 下单写入：状态固定「排队中」，`snap_hold_days` 为下单时规则参数快照（DC-01/NFR-15）。
 * 返回新预约编号；并发重复预约由 `ux_reservation_active_reader_biblio` 抛出唯一约束错误，
 * 由 service 捕获映射为 `E_RESERVATION_DUPLICATE`。
 */
export function insertReservation(db: Database, params: InsertReservationParams): number {
  const info = db
    .prepare(
      `INSERT INTO reservation (biblio_id, reader_id, status, created_at, snap_hold_days)
       VALUES (?, ?, '排队中', ?, ?)`,
    )
    .run(params.biblioId, params.readerId, params.createdAt, params.snapHoldDays);
  return Number(info.lastInsertRowid);
}

/**
 * 到书锁定条件写（排队中 → 已到书待取）：写 `ready_date` / `hold_deadline` / `locked_copy_id`。
 * 返回 changes（0 = 该预约已不处于「排队中」，并发失败由调用方按 `E_INVALID_STATE` 处理，DES-79）。
 */
export function markReservationReady(db: Database, params: MarkReservationReadyParams): number {
  const info = db
    .prepare(
      `UPDATE reservation
          SET status = '已到书待取', ready_date = ?, hold_deadline = ?, locked_copy_id = ?
        WHERE id = ? AND status = '排队中'`,
    )
    .run(params.readyDate, params.holdDeadline, params.copyId, params.id);
  return Number(info.changes);
}

/**
 * 取书完成条件写（已到书待取 → 已完成）：`terminal_reason` / `terminal_at` 保持为空（DEC-11）。
 * 同时校验 `locked_copy_id` 匹配。返回 changes（0 = 状态或锁定副本已被并发改变）。
 */
export function markReservationCompleted(db: Database, id: number, lockedCopyId: number): number {
  const info = db
    .prepare(
      `UPDATE reservation
          SET status = '已完成'
        WHERE id = ? AND status = '已到书待取' AND locked_copy_id = ?`,
    )
    .run(id, lockedCopyId);
  return Number(info.changes);
}

/**
 * 终态条件写（已取消 / 已失效）：写 `status` + `terminal_reason` + `terminal_at`。
 * 返回 changes（0 = 状态已被并发处置）。
 */
export function markReservationTerminal(db: Database, params: MarkReservationTerminalParams): number {
  const info = db
    .prepare(
      `UPDATE reservation
          SET status = ?, terminal_reason = ?, terminal_at = ?
        WHERE id = ? AND status = ?`,
    )
    .run(params.toStatus, params.terminalReason, params.terminalAt, params.id, params.fromStatus);
  return Number(info.changes);
}

/* ------------------------------------------------------------------ *
 * 4. 预约列表（筛选 + 排序 + 分页）
 * ------------------------------------------------------------------ */

function buildWhere(filters: ReservationListFilters): { where: string; args: unknown[] } {
  const clauses: string[] = [];
  const args: unknown[] = [];

  if (filters.readerId !== undefined) {
    clauses.push('r.reader_id = ?');
    args.push(filters.readerId);
  }
  if (filters.biblioId !== undefined) {
    clauses.push('r.biblio_id = ?');
    args.push(filters.biblioId);
  }
  if (filters.status !== undefined) {
    clauses.push('r.status = ?');
    args.push(filters.status);
  }
  if (filters.cardNoPattern !== undefined) {
    clauses.push("rd.card_no_norm LIKE ? ESCAPE '\\'");
    args.push(filters.cardNoPattern);
  }
  if (filters.namePattern !== undefined) {
    clauses.push("rd.name LIKE ? ESCAPE '\\'");
    args.push(filters.namePattern);
  }
  if (filters.titlePattern !== undefined) {
    clauses.push("b.title LIKE ? ESCAPE '\\'");
    args.push(filters.titlePattern);
  }

  return { where: clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`, args };
}

/**
 * 预约列表：固定排序 `r.created_at DESC, r.id DESC`（新下单在前），分页取 `rows` 并另行计数 `total`。
 */
export function listReservations(
  db: Database,
  filters: ReservationListFilters,
  limit: number,
  offset: number,
): { rows: ReservationDetailRow[]; total: number } {
  const { where, args } = buildWhere(filters);
  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS n
         FROM reservation r
         JOIN biblio b ON b.id = r.biblio_id
         JOIN reader rd ON rd.id = r.reader_id${where}`,
    )
    .get(...args) as { n: number } | undefined;
  const rows = db
    .prepare(`${RESERVATION_DETAIL_SELECT}${where} ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?`)
    .all(...args, limit, offset) as ReservationDetailRow[];
  return { rows, total: Number(countRow?.n ?? 0) };
}

/* ------------------------------------------------------------------ *
 * 5. 站内通知（本模块只写「预约到书」与「预约失效」两类；「到书副本变更」属 T-08）
 * ------------------------------------------------------------------ */

/** 写入一条站内通知（`type` 只允许 预约到书 / 到书副本变更 / 预约失效）；返回新通知编号。 */
export function insertNotification(db: Database, params: InsertNotificationParams): number {
  const info = db
    .prepare(
      `INSERT INTO notification (reader_id, type, title, body, reservation_id, biblio_id, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    )
    .run(
      params.readerId,
      params.type,
      params.title,
      params.body,
      params.reservationId,
      params.biblioId,
      params.createdAt,
    );
  return Number(info.lastInsertRowid);
}

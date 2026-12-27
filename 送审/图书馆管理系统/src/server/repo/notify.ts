/**
 * 站内通知数据访问层（DES-37、DES-45、DES-47；REQ-28，L2 repo 层）。
 *
 * 约定：
 * - 纯 SQL 读写，不做业务判定、不抛业务原因码；
 * - 通知类型仅三类：`预约到书` | `到书副本变更` | `预约失效`（与 `notification.type` 的 CHECK 一致）；
 * - 明确不设 `UNIQUE(type, reservation_id)`：同一预约可先收到「预约到书」再收到「到书副本变更」；
 * - 读者仅能见本人通知（`reader_id` 条件由 service 传入，DES-81）。
 */

import type { Database } from '../db/connection';
import type { NotificationType } from './reservation';

export type { NotificationType };

/* ------------------------------------------------------------------ *
 * 1. 行类型与入参
 * ------------------------------------------------------------------ */

/** `notification` 行（列与 schema.sql 逐项对应；`is_read` 为 0 / 1 整数）。 */
export interface NotificationRow {
  id: number;
  reader_id: number;
  type: NotificationType;
  title: string;
  body: string;
  reservation_id: number | null;
  biblio_id: number | null;
  is_read: number;
  created_at: string;
}

/** 写通知入参（与 `repo/reservation.ts` 的 `InsertNotificationParams` 同形，便于 T-07 / T-08 互为替换）。 */
export interface InsertNotificationParams {
  readerId: number;
  biblioId: number | null;
  reservationId: number | null;
  type: NotificationType;
  title: string;
  body: string;
  createdAt: string;
}

/** 通知列表筛选（由 service 校验后传入）。 */
export interface NotificationListFilters {
  /** 仅本人通知（必填，读者 id 取自会话） */
  readerId: number;
  /** 仅未读（`is_read = 0`） */
  unreadOnly?: boolean;
  /** 指定已读 / 未读状态（`is_read = 1 / 0`） */
  isRead?: boolean;
}

/* ------------------------------------------------------------------ *
 * 2. 写入
 * ------------------------------------------------------------------ */

const NOTIFICATION_COLUMNS = 'id, reader_id, type, title, body, reservation_id, biblio_id, is_read, created_at';

/**
 * 写一条站内通知（**在调用方事务内**执行，与业务动作同事务，DES-47 / NFR-04）。返回通知编号。
 */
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

/* ------------------------------------------------------------------ *
 * 3. 读取（读者仅本人）
 * ------------------------------------------------------------------ */

/** 按编号取通知行。 */
export function findNotificationById(db: Database, id: number): NotificationRow | undefined {
  return db.prepare(`SELECT ${NOTIFICATION_COLUMNS} FROM notification WHERE id = ?`).get(id) as
    | NotificationRow
    | undefined;
}

function buildNotificationWhere(filters: NotificationListFilters): { where: string; args: unknown[] } {
  const clauses: string[] = ['reader_id = ?'];
  const args: unknown[] = [filters.readerId];
  if (filters.unreadOnly === true) {
    clauses.push('is_read = 0');
  } else if (filters.isRead !== undefined) {
    clauses.push('is_read = ?');
    args.push(filters.isRead ? 1 : 0);
  }
  return { where: `WHERE ${clauses.join(' AND ')}`, args };
}

/** 通知列表（倒序 `created_at DESC, id DESC`，分页）。 */
export function listNotifications(
  db: Database,
  filters: NotificationListFilters,
  limit: number,
  offset: number,
): NotificationRow[] {
  const { where, args } = buildNotificationWhere(filters);
  return db
    .prepare(`SELECT ${NOTIFICATION_COLUMNS} FROM notification ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...args, limit, offset) as NotificationRow[];
}

/** 通知条数（当前筛选全量）。 */
export function countNotifications(db: Database, filters: NotificationListFilters): number {
  const { where, args } = buildNotificationWhere(filters);
  const row = db.prepare(`SELECT COUNT(*) AS n FROM notification ${where}`).get(...args) as { n: number };
  return row.n;
}

/** 某人未读通知数（口径与 `repo/auth.ts` 的 `countUnreadNotifications` 一致：`reader_id = ? AND is_read = 0`）。 */
export function countUnreadNotificationsByReader(db: Database, readerId: number): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM notification WHERE reader_id = ? AND is_read = 0')
    .get(readerId) as { n: number };
  return row.n;
}

/* ------------------------------------------------------------------ *
 * 4. 已读标记（条件写，幂等）
 * ------------------------------------------------------------------ */

/**
 * 单条标为已读：条件写 `is_read = 0 → 1`，且限定本人（`reader_id`）。
 * 返回 `changes`（0 = 已读 / 并发已读，调用方按幂等处理）。
 */
export function markNotificationRead(db: Database, params: { id: number; readerId: number }): number {
  const info = db
    .prepare('UPDATE notification SET is_read = 1 WHERE id = ? AND reader_id = ? AND is_read = 0')
    .run(params.id, params.readerId);
  return info.changes;
}

/** 全部标为已读：仅本人未读行。返回 `changes`（本次实际标为已读的条数）。 */
export function markAllNotificationsRead(db: Database, readerId: number): number {
  const info = db
    .prepare('UPDATE notification SET is_read = 1 WHERE reader_id = ? AND is_read = 0')
    .run(readerId);
  return info.changes;
}

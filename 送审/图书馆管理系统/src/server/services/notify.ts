/**
 * 站内通知业务层（DES-37、DES-45、DES-47；REQ-28、NFR-04、NFR-13，L3 service 层）。
 *
 * 职责：
 * - 导出 `insertNotification(tx, params)`：**在调用方事务内**写一条通知（与业务动作同事务）；
 * - 导出「到书副本变更 / 锁定副本丢失失效」的通知文案模板（E2 / E3，DES-47），供 `services/fine.ts`
 *   的丢失登记复用（文案只由服务端生成，前端原样展示）；
 * - 读者通知三接口的业务实现：列表（未读筛选 + 分页，倒序 20 条/页）、标记单条已读、全部标为已读；
 * - 未读口径与 `/api/auth/me` 的 `unreadNotificationCount` 完全一致（`reader_id = ? AND is_read = 0`）。
 *
 * 约定：
 * - 读者仅能访问本人通知（`readerId` 由路由从会话主体取得并传入，DES-81）；非本人 → `E_FORBIDDEN`；
 * - 通知不存在 → `E_NOT_FOUND / 通知`；已读标记幂等（已读再标记返回 `changed: false`，仍 200）；
 * - 通知类型仅三类：`预约到书` | `到书副本变更` | `预约失效`；
 * - 时间戳一律取 `domain/clock.ts` 的 `now()`。
 */

import type { Database } from '../db/connection';
import { notFoundError, AppError, fieldValidationError } from '../errors';
import {
  countNotifications,
  countUnreadNotificationsByReader,
  findNotificationById,
  insertNotification as insertNotificationRow,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type InsertNotificationParams,
  type NotificationListFilters,
    type NotificationRow,
  type NotificationType,
} from '../repo/notify';

/** 重导出通知类型联合（`预约到书` | `到书副本变更` | `预约失效`），供 `services/fine.ts` 等复用。 */
export type { NotificationType };

/* ------------------------------------------------------------------ *
 * 1. 常量与类型
 * ------------------------------------------------------------------ */

/** 通知类型取值域（仅三类，与 `notification.type` 的 CHECK 一致）。 */
export const NOTIFICATION_TYPES: readonly NotificationType[] = Object.freeze([
  '预约到书',
  '到书副本变更',
  '预约失效',
]);

/** 通知类型常量（写入处使用，避免散落字面量）。 */
export const NOTIFICATION_TYPE = Object.freeze({
  READY: '预约到书' as NotificationType,
  COPY_CHANGED: '到书副本变更' as NotificationType,
  EXPIRED: '预约失效' as NotificationType,
});

/** 通知列表默认每页条数（倒序 20 条/页，DES-37）。 */
export const NOTIFY_PAGE_SIZE_DEFAULT = 20;
/** 通知列表每页条数上限。 */
export const NOTIFY_PAGE_SIZE_MAX = 100;

/** 通知视图（读者端行结构：`id/type/title/body/isRead/createdAt/biblioId/reservationId`）。 */
export interface NotificationView {
  id: number;
  type: NotificationType;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
  biblioId: number | null;
  reservationId: number | null;
}

/** 分页信息（成功响应包络的 `pagination`）。 */
export interface NotifyPagination {
  total: number;
  page: number;
  pageSize: number;
}

/** 读者通知列表查询（原始 query value，由本模块校验）。 */
export interface NotificationListQuery {
  /** 仅未读（`true` / `false`；兼容 `1` / `0`） */
  unreadOnly?: unknown;
  /** 已读状态筛选（`true` = 已读、`false` = 未读） */
  isRead?: unknown;
  page?: unknown;
  pageSize?: unknown;
}

/** 读者通知列表结果。 */
export interface NotificationListResult {
  items: NotificationView[];
  pagination: NotifyPagination;
  /** 未读总数（与 `/api/auth/me` 的 `unreadNotificationCount` 同口径；供 R-5 角标刷新） */
  unreadCount: number;
}

/** 标记单条已读结果（幂等：已读再标记 `changed = false`）。 */
export interface MarkNotificationReadResult {
  id: number;
  isRead: true;
  /** 本次是否实际发生「未读 → 已读」的状态变化 */
  changed: boolean;
}

/** 全部标为已读结果。 */
export interface MarkAllNotificationsReadResult {
  /** 本次实际标为已读的条数 */
  updatedCount: number;
  /** 操作后的未读总数（恒为 0） */
  unreadCount: number;
}

/* ------------------------------------------------------------------ *
 * 2. 写入（供其他业务模块在自身事务内调用）
 * ------------------------------------------------------------------ */

/**
 * 写一条站内通知（**在调用方事务内**，DES-47 / NFR-04）。
 * `tx` 必须是调用方已开启的事务连接；本函数不自行 BEGIN / COMMIT。
 */
export function insertNotification(tx: Database, params: InsertNotificationParams): number {
  if (!NOTIFICATION_TYPES.includes(params.type)) {
    throw new Error(`非法通知类型：${String(params.type)}（仅允许 预约到书 / 到书副本变更 / 预约失效）`);
  }
  return insertNotificationRow(tx, params);
}

/* ------------------------------------------------------------------ *
 * 3. 通知文案模板（E2 到书副本变更 / E3 预约失效-锁定副本丢失；与 E1 预约到书模板风格一致）
 * ------------------------------------------------------------------ */

/**
 * E2「到书副本变更」通知文案（DES-47）：原锁定副本丢失且可顶替改挂时使用；
 * 保留截止日不变（仅替换锁定副本）。
 */
export function copyChangedNotificationText(
  title: string,
  reservationId: number,
  newCopyCode: string,
  newCopyLocation: string,
  holdDeadline: string | null,
): { title: string; body: string } {
  const deadline = holdDeadline === null ? '' : `，保留截止日仍为 ${holdDeadline}`;
  return {
    title: `《${title}》到书副本变更`,
    body: `您预约的《${title}》（预约编号 #${reservationId}）原锁定副本已丢失，已为您改挂副本 ${newCopyCode}（馆藏位置：${newCopyLocation}）${deadline}，请按时到馆办理取书。`,
  };
}

/**
 * E3「预约失效」通知文案（锁定副本丢失且无可顶替副本，DES-36 分支 B / DEC-07）。
 */
export function lostExpiredNotificationText(
  title: string,
  reservationId: number,
): { title: string; body: string } {
  return {
    title: `《${title}》预约失效`,
    body: `您预约的《${title}》（预约编号 #${reservationId}）的锁定副本已丢失，且该书目暂无可借副本可顶替，预约已失效，如需请重新预约。`,
  };
}

/* ------------------------------------------------------------------ *
 * 4. 内部校验工具
 * ------------------------------------------------------------------ */

function parseBooleanFilter(field: string, raw: unknown): boolean | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    if (raw === 1) return true;
    if (raw === 0) return false;
  }
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase();
    if (text === 'true' || text === '1') return true;
    if (text === 'false' || text === '0') return false;
  }
  throw fieldValidationError(field, '须为布尔值（true / false）');
}

function parseIntegerParam(field: string, raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN;
  if (!Number.isInteger(value)) {
    throw fieldValidationError(field, '须为正整数');
  }
  return value;
}

function parsePagination(query: NotificationListQuery): { page: number; pageSize: number } {
  const page = parseIntegerParam('page', query.page, 1);
  if (page < 1) throw fieldValidationError('page', '须为正整数');
  const pageSize = parseIntegerParam('pageSize', query.pageSize, NOTIFY_PAGE_SIZE_DEFAULT);
  if (pageSize < 1 || pageSize > NOTIFY_PAGE_SIZE_MAX) {
    throw fieldValidationError('pageSize', `须为 1–${NOTIFY_PAGE_SIZE_MAX} 的整数`);
  }
  return { page, pageSize };
}

/** 解析路径编号：正整数（数字或数字字符串）；非法 → `E_NOT_FOUND / {对象名称}`。 */
function parseNotificationId(raw: unknown): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw.trim())) return Number(raw.trim());
  throw notFoundError('通知');
}

function toView(row: NotificationRow): NotificationView {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    isRead: row.is_read === 1,
    createdAt: row.created_at,
    biblioId: row.biblio_id,
    reservationId: row.reservation_id,
  };
}

/* ------------------------------------------------------------------ *
 * 5. 读者通知三接口的业务实现
 * ------------------------------------------------------------------ */

/**
 * 读者通知列表（仅本人，倒序分页）。
 * - `unreadOnly=true` → 仅未读（优先于 `isRead`）；否则 `isRead` 指定已读 / 未读；
 * - `page` 默认 1；`pageSize` 默认 20、上限 100；非法 → 400 `E_VALIDATION`（`field` 定位）。
 */
export function listMyNotifications(
  db: Database,
  readerId: number,
  query: NotificationListQuery = {},
): NotificationListResult {
  const unreadOnly = parseBooleanFilter('unreadOnly', query.unreadOnly);
  const isRead = parseBooleanFilter('isRead', query.isRead);
  const { page, pageSize } = parsePagination(query);

  const filters: NotificationListFilters = { readerId };
  if (unreadOnly === true) {
    filters.unreadOnly = true;
  } else if (isRead !== undefined) {
    filters.isRead = isRead;
  }

  const total = countNotifications(db, filters);
  const offset = (page - 1) * pageSize;
  const rows = total === 0 || offset >= total ? [] : listNotifications(db, filters, pageSize, offset);

  return {
    items: rows.map(toView),
    pagination: { total, page, pageSize },
    unreadCount: countUnreadNotificationsByReader(db, readerId),
  };
}

/**
 * 标记单条通知已读（仅本人；幂等）。
 * 通知不存在 → `E_NOT_FOUND / 通知`；非本人 → `E_FORBIDDEN`（统一文案，不泄露归属，DES-81）。
 */
export function markMyNotificationRead(
  db: Database,
  readerId: number,
  idRaw: unknown,
): MarkNotificationReadResult {
  const id = parseNotificationId(idRaw);
  const row = findNotificationById(db, id);
  if (row === undefined) throw notFoundError('通知');
  if (row.reader_id !== readerId) throw new AppError('E_FORBIDDEN');
  const changes = markNotificationRead(db, { id, readerId });
  return { id, isRead: true, changed: changes === 1 };
}

/** 全部标为已读（仅本人未读行；幂等）。 */
export function markAllMyNotificationsRead(
  db: Database,
  readerId: number,
): MarkAllNotificationsReadResult {
  const updatedCount = markAllNotificationsRead(db, readerId);
  return { updatedCount, unreadCount: countUnreadNotificationsByReader(db, readerId) };
}

/** 未读总数（与 `/api/auth/me` 的 `unreadNotificationCount` 同口径）。 */
export function countMyUnreadNotifications(db: Database, readerId: number): number {
  return countUnreadNotificationsByReader(db, readerId);
}

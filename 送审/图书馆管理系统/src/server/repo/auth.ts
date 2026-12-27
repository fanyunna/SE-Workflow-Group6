/**
 * 认证与账号模块的数据访问层（DES-11 L5、DES-31、DES-78、DES-80、REQ-01～REQ-06、REQ-11、REQ-12）。
 *
 * 约定：
 * - 全部 SQL 使用 `better-sqlite3` prepared statement + 占位符，不拼接用户输入（DES-82）；
 * - 写函数返回 `changes`（受影响行数），由 L3 service 判定并发竞争（DES-13）；
 * - 本文件不做业务判断、不抛业务原因码（原因码选择在 `services/auth.ts`）；
 * - 会话凭据版本比对用「一次联表查询」完成（DES-80）：`findSessionWithAccount` 同时取回
 *   `session.cred_version` 与账号当前 `cred_version`，由 guard 比对（每次请求回库，不缓存）。
 */

import type { Database } from '../db/connection';

export type SubjectType = 'admin' | 'reader';
export type ReaderType = '学生' | '教师' | '其他读者';
export type ReaderStatus = '正常' | '停用';

/** `admin_account` 行（全库有且仅有 1 条，由初始化写入）。 */
export interface AdminRow {
  id: number;
  username: string;
  password_hash: string;
  cred_version: number;
  must_change_pwd: number;
  failed_count: number;
  locked_until: string | null;
  last_login_at: string | null;
}

/** `reader` 行（含口令哈希与凭据字段，仅供 service / guard 内部使用，不得直接回响应）。 */
export interface ReaderRow {
  id: number;
  name: string;
  card_no_norm: string;
  card_no_display: string;
  reader_type: ReaderType;
  contact: string | null;
  status: ReaderStatus;
  password_hash: string;
  cred_version: number;
  must_change_pwd: number;
  failed_count: number;
  locked_until: string | null;
  created_at: string;
}

/** 读者列表 / 详情查询行（不含口令哈希，可直接映射为响应数据）。 */
export interface ReaderView {
  id: number;
  name: string;
  card_no_norm: string;
  card_no_display: string;
  reader_type: ReaderType;
  contact: string | null;
  status: ReaderStatus;
  must_change_pwd: number;
  failed_count: number;
  locked_until: string | null;
  created_at: string;
}

/** 会话 + 主体账号的单次联表查询结果（DES-80：凭据版本回库比对，不缓存）。 */
export interface SessionAccountRow {
  session_id: number;
  subject_type: SubjectType;
  subject_id: number;
  token_hash: string;
  session_cred_version: number;
  last_active_at: string;
  expires_at: string | null;
  admin_id: number | null;
  admin_username: string | null;
  admin_cred_version: number | null;
  admin_must_change_pwd: number | null;
  admin_locked_until: string | null;
  reader_id: number | null;
  reader_name: string | null;
  reader_card_no_norm: string | null;
  reader_card_no_display: string | null;
  reader_type: ReaderType | null;
  reader_status: ReaderStatus | null;
  reader_cred_version: number | null;
  reader_must_change_pwd: number | null;
  reader_locked_until: string | null;
}

/** 停用读者时需处置的预约行（REQ-12 规则①、DES-78）。 */
export interface DisposableReservationRow {
  id: number;
  biblio_id: number;
  locked_copy_id: number | null;
  ready_date: string | null;
  status: '排队中' | '已到书待取';
}

export interface ReaderListFilters {
  /** 证件号模糊匹配（已规范化，LIKE 关键字已转义） */
  cardNoPattern?: string;
  /** 姓名模糊匹配（LIKE 关键字已转义） */
  namePattern?: string;
  readerType?: ReaderType;
  status?: ReaderStatus;
}

export interface InsertReaderParams {
  name: string;
  cardNoNorm: string;
  cardNoDisplay: string;
  readerType: ReaderType;
  contact: string | null;
  passwordHash: string;
  createdAt: string;
}

export interface InsertSessionParams {
  subjectType: SubjectType;
  subjectId: number;
  tokenHash: string;
  credVersion: number;
  lastActiveAt: string;
  expiresAt: string;
}

// ---------------------------------------------------------------------------
// 管理员账号（admin_account）
// ---------------------------------------------------------------------------

const ADMIN_COLUMNS =
  'id, username, password_hash, cred_version, must_change_pwd, failed_count, locked_until, last_login_at';

/** 按用户名查管理员账号（登录入口）。 */
export function findAdminByUsername(db: Database, username: string): AdminRow | undefined {
  return db.prepare(`SELECT ${ADMIN_COLUMNS} FROM admin_account WHERE username = ?`).get(username) as
    | AdminRow
    | undefined;
}

/** 按主键查管理员账号。 */
export function findAdminById(db: Database, id: number): AdminRow | undefined {
  return db.prepare(`SELECT ${ADMIN_COLUMNS} FROM admin_account WHERE id = ?`).get(id) as AdminRow | undefined;
}

/** 记录一次登录失败（写 `failed_count` 与 `locked_until`；`locked_until` 为 null 表示不锁）。 */
export function setAdminLoginFailure(
  db: Database,
  id: number,
  failedCount: number,
  lockedUntil: string | null,
): number {
  const info = db
    .prepare('UPDATE admin_account SET failed_count = ?, locked_until = ? WHERE id = ?')
    .run(failedCount, lockedUntil, id);
  return Number(info.changes);
}

/** 登录成功：失败计数清零、解除锁定、记录最后登录时刻（REQ-03 规则③）。 */
export function markAdminLoginSuccess(db: Database, id: number, lastLoginAt: string): number {
  const info = db
    .prepare('UPDATE admin_account SET failed_count = 0, locked_until = NULL, last_login_at = ? WHERE id = ?')
    .run(lastLoginAt, id);
  return Number(info.changes);
}

/**
 * 本人改密（REQ-01 规则⑤、DES-78）：口令哈希、`must_change_pwd=0`、`cred_version` 同步 +1。
 * 条件写 `WHERE id = ? AND cred_version = ?`：版本不一致（并发改密 / 口令被重置）时 `changes === 0`。
 */
export function updateAdminPassword(
  db: Database,
  id: number,
  expectedCredVersion: number,
  passwordHash: string,
  newCredVersion: number,
): number {
  const info = db
    .prepare(
      `UPDATE admin_account
          SET password_hash = ?, must_change_pwd = 0, cred_version = ?
        WHERE id = ? AND cred_version = ?`,
    )
    .run(passwordHash, newCredVersion, id, expectedCredVersion);
  return Number(info.changes);
}

// ---------------------------------------------------------------------------
// 读者（reader）
// ---------------------------------------------------------------------------

const READER_COLUMNS =
  'id, name, card_no_norm, card_no_display, reader_type, contact, status, password_hash, cred_version, must_change_pwd, failed_count, locked_until, created_at';

const READER_VIEW_COLUMNS =
  'id, name, card_no_norm, card_no_display, reader_type, contact, status, must_change_pwd, failed_count, locked_until, created_at';

/** 按登录名（规范化证件号）查读者。 */
export function findReaderByCardNo(db: Database, cardNoNorm: string): ReaderRow | undefined {
  return db.prepare(`SELECT ${READER_COLUMNS} FROM reader WHERE card_no_norm = ?`).get(cardNoNorm) as
    | ReaderRow
    | undefined;
}

/** 按主键查读者（含口令哈希，仅供 service / guard 内部使用）。 */
export function findReaderById(db: Database, id: number): ReaderRow | undefined {
  return db.prepare(`SELECT ${READER_COLUMNS} FROM reader WHERE id = ?`).get(id) as ReaderRow | undefined;
}

/** 按主键查读者详情（不含口令哈希）。 */
export function findReaderViewById(db: Database, id: number): ReaderView | undefined {
  return db.prepare(`SELECT ${READER_VIEW_COLUMNS} FROM reader WHERE id = ?`).get(id) as ReaderView | undefined;
}

/** 新建读者（REQ-11）：`status='正常'`、`cred_version=0`、`must_change_pwd=1`、`failed_count=0`。 */
export function insertReader(db: Database, params: InsertReaderParams): number {
  const info = db
    .prepare(
      `INSERT INTO reader
         (name, card_no_norm, card_no_display, reader_type, contact, status,
          password_hash, cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, ?, ?, '正常', ?, 0, 1, 0, NULL, ?)`,
    )
    .run(
      params.name,
      params.cardNoNorm,
      params.cardNoDisplay,
      params.readerType,
      params.contact,
      params.passwordHash,
      params.createdAt,
    );
  return Number(info.lastInsertRowid);
}

/** 编辑读者档案（REQ-11：姓名 / 读者类型 / 联系方式；证件号不可改）。 */
export function updateReaderProfile(
  db: Database,
  id: number,
  params: { name: string; readerType: ReaderType; contact: string | null },
): number {
  const info = db
    .prepare('UPDATE reader SET name = ?, reader_type = ?, contact = ? WHERE id = ?')
    .run(params.name, params.readerType, params.contact, id);
  return Number(info.changes);
}

/** 账号启停的条件写（REQ-12）：`WHERE id = ? AND status = ?`，`changes === 0` 表示状态已变更。 */
export function setReaderStatus(
  db: Database,
  id: number,
  fromStatus: ReaderStatus,
  toStatus: ReaderStatus,
): number {
  const info = db.prepare('UPDATE reader SET status = ? WHERE id = ? AND status = ?').run(toStatus, id, fromStatus);
  return Number(info.changes);
}

/** 记录一次读者登录失败。 */
export function setReaderLoginFailure(
  db: Database,
  id: number,
  failedCount: number,
  lockedUntil: string | null,
): number {
  const info = db
    .prepare('UPDATE reader SET failed_count = ?, locked_until = ? WHERE id = ?')
    .run(failedCount, lockedUntil, id);
  return Number(info.changes);
}

/** 读者登录成功：失败计数清零、解除锁定（REQ-03 规则③；reader 表无 last_login_at 列）。 */
export function markReaderLoginSuccess(db: Database, id: number): number {
  const info = db.prepare('UPDATE reader SET failed_count = 0, locked_until = NULL WHERE id = ?').run(id);
  return Number(info.changes);
}

/**
 * 本人改密（读者版，REQ-05 规则⑤、DES-78）：`password_hash`、`must_change_pwd=0`、`cred_version` +1。
 * 条件写 `WHERE id = ? AND cred_version = ?`。
 */
export function updateReaderOwnPassword(
  db: Database,
  id: number,
  expectedCredVersion: number,
  passwordHash: string,
  newCredVersion: number,
): number {
  const info = db
    .prepare(
      `UPDATE reader
          SET password_hash = ?, must_change_pwd = 0, cred_version = ?
        WHERE id = ? AND cred_version = ?`,
    )
    .run(passwordHash, newCredVersion, id, expectedCredVersion);
  return Number(info.changes);
}

/**
 * 管理员重置读者口令（REQ-11 规则②、DES-78）：口令哈希、`must_change_pwd=1`、
 * 失败计数清零、解锁、`cred_version` +1（条件写版本）。
 */
export function resetReaderPassword(
  db: Database,
  id: number,
  expectedCredVersion: number,
  passwordHash: string,
  newCredVersion: number,
): number {
  const info = db
    .prepare(
      `UPDATE reader
          SET password_hash = ?, must_change_pwd = 1, failed_count = 0, locked_until = NULL, cred_version = ?
        WHERE id = ? AND cred_version = ?`,
    )
    .run(passwordHash, newCredVersion, id, expectedCredVersion);
  return Number(info.changes);
}

function buildReaderWhere(filters: ReaderListFilters): { clause: string; params: Array<string | number> } {
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  if (filters.cardNoPattern !== undefined) {
    conditions.push("card_no_norm LIKE ? ESCAPE '\\'");
    params.push(filters.cardNoPattern);
  }
  if (filters.namePattern !== undefined) {
    conditions.push("name LIKE ? ESCAPE '\\'");
    params.push(filters.namePattern);
  }
  if (filters.readerType !== undefined) {
    conditions.push('reader_type = ?');
    params.push(filters.readerType);
  }
  if (filters.status !== undefined) {
    conditions.push('status = ?');
    params.push(filters.status);
  }
  const clause = conditions.length === 0 ? '' : ` WHERE ${conditions.join(' AND ')}`;
  return { clause, params };
}

/** 读者列表计数（NFR-13 分页元信息）。 */
export function countReaders(db: Database, filters: ReaderListFilters): number {
  const { clause, params } = buildReaderWhere(filters);
  const row = db.prepare(`SELECT COUNT(*) AS n FROM reader${clause}`).get(...params) as { n: number } | undefined;
  return row?.n ?? 0;
}

/** 读者列表（排序未明确时按 `id ASC`，NFR-13）。 */
export function listReaders(
  db: Database,
  filters: ReaderListFilters,
  page: { limit: number; offset: number },
): ReaderView[] {
  const { clause, params } = buildReaderWhere(filters);
  return db
    .prepare(`SELECT ${READER_VIEW_COLUMNS} FROM reader${clause} ORDER BY id ASC LIMIT ? OFFSET ?`)
    .all(...params, page.limit, page.offset) as ReaderView[];
}

// ---------------------------------------------------------------------------
// 会话（session）
// ---------------------------------------------------------------------------

/** 签发会话（登录 / 凭据版本 +1 后重新签发）。 */
export function insertSession(db: Database, params: InsertSessionParams): number {
  const info = db
    .prepare(
      `INSERT INTO session (subject_type, subject_id, token_hash, cred_version, last_active_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.subjectType,
      params.subjectId,
      params.tokenHash,
      params.credVersion,
      params.lastActiveAt,
      params.expiresAt,
    );
  return Number(info.lastInsertRowid);
}

/**
 * 按令牌哈希取会话 + 主体账号（一次联表查询，DES-80 凭据版本回库比对用）。
 * 主体不存在（账号被删）时对应列为 null；`token_hash` 有唯一约束 `uq_session_token_hash`，至多 1 行。
 */
export function findSessionWithAccount(db: Database, tokenHash: string): SessionAccountRow | undefined {
  const row = db
    .prepare(
      `SELECT s.id AS session_id,
              s.subject_type AS subject_type,
              s.subject_id AS subject_id,
              s.token_hash AS token_hash,
              s.cred_version AS session_cred_version,
              s.last_active_at AS last_active_at,
              s.expires_at AS expires_at,
              a.id AS admin_id,
              a.username AS admin_username,
              a.cred_version AS admin_cred_version,
              a.must_change_pwd AS admin_must_change_pwd,
              a.locked_until AS admin_locked_until,
              r.id AS reader_id,
              r.name AS reader_name,
              r.card_no_norm AS reader_card_no_norm,
              r.card_no_display AS reader_card_no_display,
              r.reader_type AS reader_type,
              r.status AS reader_status,
              r.cred_version AS reader_cred_version,
              r.must_change_pwd AS reader_must_change_pwd,
              r.locked_until AS reader_locked_until
         FROM session s
         LEFT JOIN admin_account a ON s.subject_type = 'admin' AND a.id = s.subject_id
         LEFT JOIN reader r ON s.subject_type = 'reader' AND r.id = s.subject_id
        WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as SessionAccountRow | undefined;
  return row;
}

/** 滑动有效期顺延：每次有效请求刷新 `last_active_at` 与 `expires_at`（REQ-04 规则①）。 */
export function touchSession(db: Database, sessionId: number, lastActiveAt: string, expiresAt: string): number {
  const info = db
    .prepare('UPDATE session SET last_active_at = ?, expires_at = ? WHERE id = ?')
    .run(lastActiveAt, expiresAt, sessionId);
  return Number(info.changes);
}

/**
 * 同步当前会话的凭据版本快照（本人改密后当前会话继续有效，REQ-01 规则⑤、DES-78），
 * 同时顺延滑动有效期。
 */
export function syncSessionCredVersion(
  db: Database,
  sessionId: number,
  credVersion: number,
  lastActiveAt: string,
  expiresAt: string,
): number {
  const info = db
    .prepare('UPDATE session SET cred_version = ?, last_active_at = ?, expires_at = ? WHERE id = ?')
    .run(credVersion, lastActiveAt, expiresAt, sessionId);
  return Number(info.changes);
}

/** 退出登录：作废当前会话（REQ-04 规则④）。 */
export function deleteSessionById(db: Database, sessionId: number): number {
  const info = db.prepare('DELETE FROM session WHERE id = ?').run(sessionId);
  return Number(info.changes);
}

/** 作废某主体全部会话（停用读者 / 管理员重置读者口令，REQ-04 规则③）。 */
export function deleteSessionsBySubject(db: Database, subjectType: SubjectType, subjectId: number): number {
  const info = db.prepare('DELETE FROM session WHERE subject_type = ? AND subject_id = ?').run(subjectType, subjectId);
  return Number(info.changes);
}

// ---------------------------------------------------------------------------
// 通知未读数与停用读者时的预约处置（REQ-12、DES-78）
// ---------------------------------------------------------------------------

/** 读者未读通知数（`/api/auth/me`；只读聚合，通知的写入归 notify 模块）。 */
export function countUnreadNotifications(db: Database, readerId: number): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM notification WHERE reader_id = ? AND is_read = 0')
    .get(readerId) as { n: number } | undefined;
  return row?.n ?? 0;
}

/** 停用读者时需处置的「已到书待取」预约（按其锁定副本顺延，REQ-12 规则①）。 */
export function listReadyReservationsByReader(db: Database, readerId: number): DisposableReservationRow[] {
  return db
    .prepare(
      `SELECT id, biblio_id, locked_copy_id, ready_date, status
         FROM reservation
        WHERE reader_id = ? AND status = '已到书待取'
        ORDER BY id ASC`,
    )
    .all(readerId) as DisposableReservationRow[];
}

/** 条件取消单条预约（`WHERE id = ? AND status = ?`；`changes === 0` 视为竞争失败）。 */
export function cancelReservation(
  db: Database,
  id: number,
  fromStatus: '排队中' | '已到书待取',
  terminalReason: string,
  terminalAt: string,
): number {
  const info = db
    .prepare(
      `UPDATE reservation
          SET status = '已取消', terminal_reason = ?, terminal_at = ?
        WHERE id = ? AND status = ?`,
    )
    .run(terminalReason, terminalAt, id, fromStatus);
  return Number(info.changes);
}

/** 批量取消某读者「排队中」的预约（REQ-12 规则①：其余「排队中」预约置为已取消）。 */
export function cancelQueuedReservationsByReader(
  db: Database,
  readerId: number,
  terminalReason: string,
  terminalAt: string,
): number {
  const info = db
    .prepare(
      `UPDATE reservation
          SET status = '已取消', terminal_reason = ?, terminal_at = ?
        WHERE reader_id = ? AND status = '排队中'`,
    )
    .run(terminalReason, terminalAt, readerId);
  return Number(info.changes);
}

/** 该书目是否还有「排队中」预约（释放副本的降级判定用：有排队则不抢占队首的顺延权）。 */
export function hasQueuedReservation(db: Database, biblioId: number): boolean {
  const row = db
    .prepare("SELECT 1 AS found FROM reservation WHERE biblio_id = ? AND status = '排队中' LIMIT 1")
    .get(biblioId) as { found: number } | undefined;
  return row !== undefined;
}

/** 把解除锁定的副本放回「在馆」（条件写：仅当当前状态为「预约保留」）。 */
export function setCopyInLibrary(db: Database, copyId: number): number {
  const info = db.prepare("UPDATE copy SET status = '在馆' WHERE id = ? AND status = '预约保留'").run(copyId);
  return Number(info.changes);
}

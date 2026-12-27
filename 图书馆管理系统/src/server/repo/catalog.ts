/**
 * 馆藏与检索模块数据访问层（DES-11 L5、DES-33、DES-42、DES-62、DES-82；REQ-07～REQ-10）。
 *
 * 约定：
 * - 全部 SQL 使用 prepared statement + 占位符，不拼接用户输入（关键字模式亦以参数传入，DES-82）；
 * - 写函数返回 `changes`（受影响行数），由 L3 service 判定并发竞争并按既有原因码映射（DES-79）；
 * - 本文件不做业务判断、不抛业务原因码（原因码选择在 `services/catalog.ts`）；
 * - 口径（DES-33）：
 *   · 展示口径「是否在馆」= 存在 ≥1 个 `copy.status = '在馆'` 的副本（`in_library_count`）；
 *   · 校验口径「可借副本」= `copy.status = '在馆' AND copy.damage_flag <> '未处理'`（`available_copy_count`）；
 *   · 检索一律排除 `biblio.status = '已注销'`，排序 `title ASC, id ASC`（`ix_biblio_status_title_id`）。
 *
 * 供下游复用（T-05 借出 / T-07 预约）：
 * - `countAvailableCopiesByBiblio` / `countInLibraryCopiesByBiblio` / `listAvailableCopiesByBiblio`；
 * - `markCopyBorrowed`（在馆且未处理损坏 → 借出的条件写抢占）/ `markCopyStatus`（带 from 条件的迁移写）；
 * - `countOpenLoansByCopy` / `countActiveReservationsByCopy` / `countActiveReservationsByBiblio`（下架前校验）。
 */

import type { Database } from '../db/connection';
import type { BiblioStatus, CopyDamageFlag, CopyStatus } from '../domain/states';

/* ------------------------------------------------------------------ *
 * 行类型
 * ------------------------------------------------------------------ */

/** `category` 行。 */
export interface CategoryRow {
  id: number;
  name: string;
  enabled: number;
}

/** 分类 + 引用计数（列表 / 编辑返回值）。 */
export interface CategoryWithCountsRow extends CategoryRow {
  /** 引用该分类的书目总数（含已注销） */
  biblio_count: number;
  /** 引用该分类且状态「正常」的书目数（停用提示口径） */
  active_biblio_count: number;
}

/** `biblio` 行。 */
export interface BiblioRow {
  id: number;
  title: string;
  isbn: string | null;
  author: string | null;
  publisher: string | null;
  pub_year: number | null;
  category_id: number;
  summary: string | null;
  status: BiblioStatus;
  created_at: string;
}

/** 检索 / 详情查询行：书目 + 分类名 + 三个统计列。 */
export interface BiblioSearchRow extends BiblioRow {
  category_name: string;
  /** 展示口径：`status = '在馆'` 的副本数（含损坏未处理） */
  in_library_count: number;
  /** 校验口径：可借副本数（在馆且 damage_flag <> '未处理'） */
  available_copy_count: number;
  /** 该书目全部副本数（含下架 / 丢失等） */
  total_copy_count: number;
}

/** `copy` 行。 */
export interface CopyRow {
  id: number;
  copy_code: string;
  biblio_id: number;
  location: string;
  status: CopyStatus;
  damage_flag: CopyDamageFlag;
  damage_loan_id: number | null;
  created_at: string;
}

/** 检索过滤条件（由 service 校验并归一后传入）。 */
export interface BiblioSearchFilters {
  /** 分类编号（可空） */
  categoryId?: number;
  /** 已转义并小写的 LIKE 模式（`%...%`），匹配书名 / 作者 / ISBN（不区分大小写） */
  keywordPattern?: string;
  /** 仅有可借副本 */
  onlyAvailable?: boolean;
}

export interface InsertBiblioParams {
  title: string;
  isbn: string | null;
  author: string | null;
  publisher: string | null;
  pubYear: number | null;
  categoryId: number;
  summary: string | null;
  createdAt: string;
}

export interface UpdateBiblioParams {
  title: string;
  isbn: string | null;
  author: string | null;
  publisher: string | null;
  pubYear: number | null;
  categoryId: number;
  summary: string | null;
}

export interface InsertCopyParams {
  copyCode: string;
  biblioId: number;
  location: string;
  createdAt: string;
}

/* ------------------------------------------------------------------ *
 * 1. 分类字典（`category`）
 * ------------------------------------------------------------------ */

const CATEGORY_COLUMNS = 'c.id AS id, c.name AS name, c.enabled AS enabled';

const CATEGORY_WITH_COUNTS_SELECT = `
  SELECT ${CATEGORY_COLUMNS},
         (SELECT COUNT(*) FROM biblio b WHERE b.category_id = c.id) AS biblio_count,
         (SELECT COUNT(*) FROM biblio b WHERE b.category_id = c.id AND b.status = '正常') AS active_biblio_count
    FROM category c
`;

/** 按编号取分类。 */
export function findCategoryById(db: Database, id: number): CategoryRow | undefined {
  return db.prepare(`SELECT ${CATEGORY_COLUMNS} FROM category c WHERE c.id = ?`).get(id) as CategoryRow | undefined;
}

/** 按名称取分类（名称唯一，`uq_category_name`）。 */
export function findCategoryByName(db: Database, name: string): CategoryRow | undefined {
  return db.prepare(`SELECT ${CATEGORY_COLUMNS} FROM category c WHERE c.name = ?`).get(name) as
    | CategoryRow
    | undefined;
}

/** 分类列表（按编号升序）。 */
export function listCategoryRows(db: Database): CategoryRow[] {
  return db.prepare(`SELECT ${CATEGORY_COLUMNS} FROM category c ORDER BY c.id ASC`).all() as CategoryRow[];
}

/** 分类列表 + 引用计数（按编号升序）。 */
export function listCategoryRowsWithCounts(db: Database): CategoryWithCountsRow[] {
  return db.prepare(`${CATEGORY_WITH_COUNTS_SELECT} ORDER BY c.id ASC`).all() as CategoryWithCountsRow[];
}

/** 单个分类 + 引用计数。 */
export function findCategoryWithCountsById(db: Database, id: number): CategoryWithCountsRow | undefined {
  return db.prepare(`${CATEGORY_WITH_COUNTS_SELECT} WHERE c.id = ?`).get(id) as CategoryWithCountsRow | undefined;
}

/** 新建分类（默认启用）。返回新编号。 */
export function insertCategory(db: Database, name: string): number {
  const info = db.prepare('INSERT INTO category (name, enabled) VALUES (?, 1)').run(name);
  return Number(info.lastInsertRowid);
}

/** 改名 / 启停（仅写传入的列）。返回 changes。 */
export function updateCategoryRow(db: Database, id: number, patch: { name?: string; enabled?: number }): number {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.name !== undefined) {
    sets.push('name = ?');
    params.push(patch.name);
  }
  if (patch.enabled !== undefined) {
    sets.push('enabled = ?');
    params.push(patch.enabled);
  }
  if (sets.length === 0) return 0;
  params.push(id);
  const info = db.prepare(`UPDATE category SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return info.changes;
}

/* ------------------------------------------------------------------ *
 * 2. 书目（`biblio`）
 * ------------------------------------------------------------------ */

const BIBLIO_COLUMNS =
  'b.id AS id, b.title AS title, b.isbn AS isbn, b.author AS author, b.publisher AS publisher, ' +
  'b.pub_year AS pub_year, b.category_id AS category_id, b.summary AS summary, b.status AS status, ' +
  'b.created_at AS created_at';

const BIBLIO_SEARCH_SELECT = `
  SELECT ${BIBLIO_COLUMNS},
         c.name AS category_name,
         (SELECT COUNT(*) FROM copy cp WHERE cp.biblio_id = b.id AND cp.status = '在馆') AS in_library_count,
         (SELECT COUNT(*) FROM copy cp WHERE cp.biblio_id = b.id AND cp.status = '在馆' AND cp.damage_flag <> '未处理') AS available_copy_count,
         (SELECT COUNT(*) FROM copy cp WHERE cp.biblio_id = b.id) AS total_copy_count
    FROM biblio b
    JOIN category c ON c.id = b.category_id
`;

/** 按编号取书目（不过滤状态：已注销书目管理员仍可查看与恢复）。 */
export function findBiblioById(db: Database, id: number): BiblioRow | undefined {
  return db.prepare(`SELECT ${BIBLIO_COLUMNS} FROM biblio b WHERE b.id = ?`).get(id) as BiblioRow | undefined;
}

/** 按编号取书目 + 分类名 + 统计列（详情口径）。 */
export function findBiblioWithCountsById(db: Database, id: number): BiblioSearchRow | undefined {
  return db.prepare(`${BIBLIO_SEARCH_SELECT} WHERE b.id = ?`).get(id) as BiblioSearchRow | undefined;
}

/**
 * 构造检索 WHERE 子句（全部占位符参数化）。
 * - 一律排除 `status = '已注销'`（REQ-07：注销后不出检索结果）；
 * - 关键字：书名 / 作者 / ISBN，`lower(...) LIKE ? ESCAPE '\'`（不区分大小写，`%` `_` `\` 已转义）；
 * - 在馆状态筛选：存在 ≥1 个可借副本（在馆且损坏未处理之外）。
 */
function buildBiblioSearchWhere(filters: BiblioSearchFilters): { clause: string; params: unknown[] } {
  const conditions: string[] = ["b.status <> '已注销'"];
  const params: unknown[] = [];
  if (filters.categoryId !== undefined) {
    conditions.push('b.category_id = ?');
    params.push(filters.categoryId);
  }
  if (filters.keywordPattern !== undefined) {
    conditions.push(
      "(lower(b.title) LIKE ? ESCAPE '\\' OR lower(COALESCE(b.author, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE(b.isbn, '')) LIKE ? ESCAPE '\\')",
    );
    params.push(filters.keywordPattern, filters.keywordPattern, filters.keywordPattern);
  }
  if (filters.onlyAvailable === true) {
    conditions.push(
      "EXISTS (SELECT 1 FROM copy cp WHERE cp.biblio_id = b.id AND cp.status = '在馆' AND cp.damage_flag <> '未处理')",
    );
  }
  return { clause: `WHERE ${conditions.join(' AND ')}`, params };
}

/** 检索：返回当前页数据行与总数（排序 `title ASC, id ASC`）。 */
export function searchBiblios(
  db: Database,
  filters: BiblioSearchFilters,
  limit: number,
  offset: number,
): { rows: BiblioSearchRow[]; total: number } {
  const { clause, params } = buildBiblioSearchWhere(filters);
  const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM biblio b ${clause}`).get(...params) as { n: number };
  const rows = db
    .prepare(`${BIBLIO_SEARCH_SELECT} ${clause} ORDER BY b.title ASC, b.id ASC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as BiblioSearchRow[];
  return { rows, total: totalRow.n };
}

/** 新建书目（状态固定「正常」，`created_at` 由调用方按 `domain/clock` 给出）。返回新编号。 */
export function insertBiblio(db: Database, params: InsertBiblioParams): number {
  const info = db
    .prepare(
      `INSERT INTO biblio (title, isbn, author, publisher, pub_year, category_id, summary, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '正常', ?)`,
    )
    .run(
      params.title,
      params.isbn,
      params.author,
      params.publisher,
      params.pubYear,
      params.categoryId,
      params.summary,
      params.createdAt,
    );
  return Number(info.lastInsertRowid);
}

/** 整字段更新书目（`status` 不在编辑范围）。返回 changes。 */
export function updateBiblioRow(db: Database, id: number, params: UpdateBiblioParams): number {
  const info = db
    .prepare(
      `UPDATE biblio
          SET title = ?, isbn = ?, author = ?, publisher = ?, pub_year = ?, category_id = ?, summary = ?
        WHERE id = ?`,
    )
    .run(
      params.title,
      params.isbn,
      params.author,
      params.publisher,
      params.pubYear,
      params.categoryId,
      params.summary,
      id,
    );
  return info.changes;
}

/** 书目状态条件写（`正常 ↔ 已注销`）。返回 changes（并发败者为 0）。 */
export function updateBiblioStatus(db: Database, id: number, from: BiblioStatus, to: BiblioStatus): number {
  const info = db.prepare('UPDATE biblio SET status = ? WHERE id = ? AND status = ?').run(to, id, from);
  return info.changes;
}

/* ------------------------------------------------------------------ *
 * 3. 副本（`copy`）
 * ------------------------------------------------------------------ */

const COPY_COLUMNS =
  'id, copy_code, biblio_id, location, status, damage_flag, damage_loan_id, created_at';

/** 按编号取副本。 */
export function findCopyById(db: Database, id: number): CopyRow | undefined {
  return db.prepare(`SELECT ${COPY_COLUMNS} FROM copy WHERE id = ?`).get(id) as CopyRow | undefined;
}

/** 按副本编号取副本（`copy_code` 全局唯一，`uq_copy_code`）。 */
export function findCopyByCode(db: Database, copyCode: string): CopyRow | undefined {
  return db.prepare(`SELECT ${COPY_COLUMNS} FROM copy WHERE copy_code = ?`).get(copyCode) as CopyRow | undefined;
}

/** 某书目的全部副本（按 `copy_code ASC, id ASC`）。 */
export function listCopiesByBiblio(db: Database, biblioId: number): CopyRow[] {
  return db
    .prepare(`SELECT ${COPY_COLUMNS} FROM copy WHERE biblio_id = ? ORDER BY copy_code ASC, id ASC`)
    .all(biblioId) as CopyRow[];
}

/** 某书目的可借副本（校验口径：`status='在馆' AND damage_flag <> '未处理'`，按 `copy_code ASC, id ASC`）。 */
export function listAvailableCopiesByBiblio(db: Database, biblioId: number): CopyRow[] {
  return db
    .prepare(
      `SELECT ${COPY_COLUMNS} FROM copy
        WHERE biblio_id = ? AND status = '在馆' AND damage_flag <> '未处理'
        ORDER BY copy_code ASC, id ASC`,
    )
    .all(biblioId) as CopyRow[];
}

/** 某书目可借副本数（校验口径；供借出前校验 / 预约「尚有可借副本」判定复用）。 */
export function countAvailableCopiesByBiblio(db: Database, biblioId: number): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM copy WHERE biblio_id = ? AND status = '在馆' AND damage_flag <> '未处理'")
    .get(biblioId) as { n: number };
  return row.n;
}

/** 某书目在馆副本数（展示口径：`status='在馆'`，含损坏未处理）。 */
export function countInLibraryCopiesByBiblio(db: Database, biblioId: number): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM copy WHERE biblio_id = ? AND status = '在馆'").get(biblioId) as {
    n: number;
  };
  return row.n;
}

/** 登记副本（状态固定「在馆」、损坏标记「无」）。返回新编号。 */
export function insertCopy(db: Database, params: InsertCopyParams): number {
  const info = db
    .prepare(
      `INSERT INTO copy (copy_code, biblio_id, location, status, damage_flag, created_at)
       VALUES (?, ?, ?, '在馆', '无', ?)`,
    )
    .run(params.copyCode, params.biblioId, params.location, params.createdAt);
  return Number(info.lastInsertRowid);
}

/** 修改馆藏位置。返回 changes。 */
export function updateCopyLocation(db: Database, id: number, location: string): number {
  const info = db.prepare('UPDATE copy SET location = ? WHERE id = ?').run(location, id);
  return info.changes;
}

/**
 * 借出抢占条件写：仅当副本 `status='在馆' AND damage_flag <> '未处理'` 时置「借出」。
 * 返回 changes（0 = 已被占用 / 已下架 / 已丢失 / 损坏未处理，调用方映射 `E_COPY_NOT_AVAILABLE`）。
 * 供 T-05 借出（DES-34 步 5）与 T-07 取书复用。
 */
export function markCopyBorrowed(db: Database, copyId: number): number {
  const info = db
    .prepare("UPDATE copy SET status = '借出' WHERE id = ? AND status = '在馆' AND damage_flag <> '未处理'")
    .run(copyId);
  return info.changes;
}

/**
 * 状态迁移条件写：仅当当前状态为 `fromStatus` 时改为 `toStatus`。
 * 返回 changes（0 = 状态已被其他动作改变，调用方按 `E_INVALID_STATE` 处理，DES-79）。
 */
export function markCopyStatus(db: Database, copyId: number, toStatus: CopyStatus, fromStatus: CopyStatus): number {
  const info = db.prepare('UPDATE copy SET status = ? WHERE id = ? AND status = ?').run(toStatus, copyId, fromStatus);
  return info.changes;
}

/* ------------------------------------------------------------------ *
 * 4. 跨模块只读校验（下架前：无未结借阅、无有效预约）
 * ------------------------------------------------------------------ */

/** 某副本的未结借阅数（`loan.close_type = '在借'`）。 */
export function countOpenLoansByCopy(db: Database, copyId: number): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM loan WHERE copy_id = ? AND close_type = '在借'").get(copyId) as {
    n: number;
  };
  return row.n;
}

/** 锁定在某副本上的有效预约数（`status IN ('排队中','已到书待取')`）。 */
export function countActiveReservationsByCopy(db: Database, copyId: number): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM reservation WHERE locked_copy_id = ? AND status IN ('排队中', '已到书待取')")
    .get(copyId) as { n: number };
  return row.n;
}

/** 某书目的有效预约数（`status IN ('排队中','已到书待取')`）。 */
export function countActiveReservationsByBiblio(db: Database, biblioId: number): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM reservation WHERE biblio_id = ? AND status IN ('排队中', '已到书待取')")
    .get(biblioId) as { n: number };
  return row.n;
}

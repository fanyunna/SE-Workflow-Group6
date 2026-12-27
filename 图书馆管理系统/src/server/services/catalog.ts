/**
 * 馆藏与检索模块业务服务（DES-11 L3、DES-33、DES-42、DES-62、DES-79、DES-82；REQ-07～REQ-10）。
 *
 * 覆盖条款：REQ-06（匿名可访问 /api/books*）、REQ-07（书目登记与维护）、REQ-08（馆藏副本登记与状态管理）、
 * REQ-09（分类字典维护）、REQ-10（图书检索与详情）、NFR-06、NFR-13、NFR-15、DEC-06、DEC-09。
 *
 * 口径要点：
 * - 「是否在馆」（展示口径）= 存在 ≥1 个 `copy.status='在馆'` 的副本（含损坏未处理）；
 * - 「可借副本」（校验口径）= `copy.status='在馆' AND copy.damage_flag <> '未处理'`；
 * - 检索一律排除 `status='已注销'` 的书目，排序 `title ASC, id ASC`，默认每页 20、上限 100；
 * - 书目：ISBN 不唯一、不校验位；不支持物理删除；仅当全部副本均为「下架」时可注销；
 * - 副本状态迁移严格按 DES-33 状态机；表外迁移一律 `E_INVALID_STATE`（表 A-3「非法状态迁移」分支）；
 *   管理员不得直接把「预约保留」副本改为「在馆」或「下架」（REQ-08 规则④，须先在预约管理取消/释放）；
 * - 「下架」仅当该副本无未结借阅、且该书目无有效预约（排队中 / 已到书待取）；
 * - 分类：一级字典、名称唯一（重名 → `E_VALIDATION` 的 `CATEGORY_NAME_DUPLICATE` 分支）；
 *   停用后不可分配给新书目，既有归属保留并可被检索命中；
 * - 计算字段（状态 / 快照值等）一律服务端决定：请求体中出现的 `status` / `createdAt` / 借阅快照字段
 *   一律忽略（NFR-15）；`damage_flag` 不属于本模块写入范围（损坏登记走 T-08）。
 *
 * 事务边界（DES-13）：写动作在本层 `withImmediateTransaction`（`BEGIN IMMEDIATE`）内完成；
 * 若调用方已在事务中（如 T-05/T-07 在外层事务内复用本模块函数），直接复用外层事务，不嵌套 BEGIN。
 *
 * 供下游复用（T-05 借出 / T-07 预约 / T-08 损坏丢失 / T-09 报表）：
 * - 可借副本统计：`countAvailableCopiesOfBiblio`、`countInLibraryCopiesOfBiblio`、`hasAvailableCopyOfBiblio`、
 *   `listAvailableCopiesOfBiblio`、`getBiblioCopyStats`；
 * - 分类校验：`assertCategoryAssignable`；
 * - 副本条件写（repo/catalog.ts）：`markCopyBorrowed`、`markCopyStatus`。
 */

import { isUniqueConstraintError, withImmediateTransaction, type Database } from '../db/connection';
import { now } from '../domain/clock';
import {
    COPY_STATUSES,
  operationNameFor,
  transitionError,
  type BiblioStatus,
  type CopyDamageFlag,
  type CopyStatus,
} from '../domain/states';
import { AppError, fieldValidationError, notFoundError } from '../errors';
import * as repo from '../repo/catalog';
import type { BiblioRow, BiblioSearchRow, CategoryWithCountsRow, CopyRow } from '../repo/catalog';

// ---------------------------------------------------------------------------
// 常量与输入口径
// ---------------------------------------------------------------------------

/** 列表默认每页条数 / 上限（DES-40、NFR-13）。 */
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/** 输入长度上限（与 schema 的 TEXT 列及前端表单对齐）。 */
export const BIBLIO_TITLE_MAX_LENGTH = 200;
export const BIBLIO_ISBN_MAX_LENGTH = 32;
export const BIBLIO_AUTHOR_MAX_LENGTH = 100;
export const BIBLIO_PUBLISHER_MAX_LENGTH = 100;
export const BIBLIO_SUMMARY_MAX_LENGTH = 2000;
export const COPY_CODE_MAX_LENGTH = 64;
export const COPY_LOCATION_MAX_LENGTH = 100;
export const CATEGORY_NAME_MAX_LENGTH = 30;
export const KEYWORD_MAX_LENGTH = 100;

/** 出版年合法区间（与 `schema.sql` 的 `chk_biblio_pub_year` 一致）。 */
export const PUB_YEAR_MIN = 1000;
export const PUB_YEAR_MAX = 9999;

/** 管理员经 `/api/admin/copies/:id/status` 允许直接设定的目标状态（下架 / 上架 / 找回）。 */
export const ADMIN_COPY_STATUS_TARGETS: readonly CopyStatus[] = Object.freeze(['在馆', '下架']);

/** 「分类不存在」的 `{对象名称}`：表 A-3 的 E_NOT_FOUND 值域未列分类，此处按语义取「分类」。 */
const CATEGORY_OBJECT_NAME = '分类';

// ---------------------------------------------------------------------------
// 输出类型（camelCase，与前端 client.ts 的 BookItem / BookDetail / BookCopyItem 对齐）
// ---------------------------------------------------------------------------

/** 分类项。 */
export interface CategoryItem {
  id: number;
  name: string;
  enabled: boolean;
  /** 引用该分类的书目总数（含已注销） */
  biblioCount: number;
  /** 引用该分类且状态「正常」的书目数（停用前提示口径：只提示、不阻止） */
  activeBiblioCount: number;
}

/** 检索列表项。 */
export interface BookListItem {
  id: number;
  title: string;
  isbn: string | null;
  author: string | null;
  publisher: string | null;
  pubYear: number | null;
  categoryId: number;
  categoryName: string;
  /** 展示口径：是否存在 ≥1 个 `status='在馆'` 的副本（含损坏未处理） */
  inLibrary: boolean;
  /** 展示口径的在馆副本数（`status='在馆'`，含损坏未处理） */
  inLibraryCopyCount: number;
  /** 校验口径：可借副本数（在馆且 damage_flag <> '未处理'） */
  availableCopyCount: number;
  /** 该书目全部副本数 */
  totalCopyCount: number;
  status: BiblioStatus;
}

/** 副本项（不含任何读者信息）。 */
export interface BookCopyItem {
  id: number;
  biblioId: number;
  copyCode: string;
  location: string;
  status: CopyStatus;
  damageFlag: CopyDamageFlag;
  createdAt: string;
}

/** 书目详情（含副本清单）。 */
export interface BookDetail extends BookListItem {
  summary: string | null;
  createdAt: string;
  copies: BookCopyItem[];
}

/** 分页元信息（DES-40）。 */
export interface CatalogPagination {
  total: number;
  page: number;
  pageSize: number;
}

export interface BooksListResult {
  items: BookListItem[];
  pagination: CatalogPagination;
}

/** 书目写接口入参（请求体）：未识别字段一律忽略（NFR-15）。 */
export type BiblioInput = Record<string, unknown>;
/** 副本登记入参。 */
export type CopyInput = Record<string, unknown>;
/** 分类写接口入参。 */
export type CategoryInput = Record<string, unknown>;

/** 注销 / 恢复结果。 */
export interface BiblioStatusChangeResult {
  id: number;
  status: BiblioStatus;
  changed: boolean;
  totalCopyCount: number;
  /** 未下架副本数（注销成功时恒为 0；恢复时给出当前副本总数） */
  nonShelvedCopyCount: number;
}

/** 管理员设定副本状态结果。 */
export interface CopyStatusChangeResult extends BookCopyItem {
  fromStatus: CopyStatus;
  changed: boolean;
}

// ---------------------------------------------------------------------------
// 事务助手（复用外层事务，不嵌套 BEGIN，DES-13）
// ---------------------------------------------------------------------------

function runInTransaction<T>(db: Database, fn: () => T): T {
  if (db.inTransaction) return fn();
  return withImmediateTransaction(db, fn);
}

// ---------------------------------------------------------------------------
// 通用解析与校验
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {};
}

function hasKey(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** 兼容 camelCase / snake_case 别名：返回第一个存在的键对应的值（都不存在 → undefined）。 */
function pick(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (hasKey(record, key)) return record[key];
  }
  return undefined;
}

function hasAnyKey(record: Record<string, unknown>, ...keys: string[]): boolean {
  return keys.some((key) => hasKey(record, key));
}

/** 必填文本：去首尾空白后非空，可选长度上限。 */
function readRequiredText(value: unknown, label: string, field: string, maxLength: number): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw fieldValidationError(label, '不能为空', { field });
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw fieldValidationError(label, `长度不得超过 ${maxLength} 位`, { field });
  }
  return text;
}

/**
 * 可空文本：`undefined` / `null` / 空白串 → `null`；非字符串 → 校验错误；超长 → 校验错误。
 * 用于 isbn / author / publisher / summary。
 */
function readOptionalText(value: unknown, label: string, field: string, maxLength: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw fieldValidationError(label, '须为文本', { field });
  const text = value.trim();
  if (text.length === 0) return null;
  if (text.length > maxLength) throw fieldValidationError(label, `长度不得超过 ${maxLength} 位`, { field });
  return text;
}

/** 正整数解析（编号类）：接受 number / 数字串；不合法 → 校验错误。 */
function readPositiveInt(value: unknown, label: string, field: string): number {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^[1-9]\d*$/.test(text)) {
    throw fieldValidationError(label, '须为正整数编号', { field });
  }
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw fieldValidationError(label, '须为正整数编号', { field });
  }
  return parsed;
}

/** 分页参数（默认值 + 上限；不合法 → E_VALIDATION）。 */
function readPageNumber(value: unknown, fallback: number, label: string, field: string, max?: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^\d+$/.test(text)) throw fieldValidationError(label, '须为正整数', { field });
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw fieldValidationError(label, '须为正整数', { field });
  if (max !== undefined && parsed > max) throw fieldValidationError(label, `不得超过 ${max}`, { field });
  return parsed;
}

/** 布尔型查询参数解析：接受 boolean / 0|1 / 'true'|'false'|'1'|'0'|'yes'|'no'|'on'|'off'。 */
function readFlag(value: unknown, label: string, field: string, fallback: boolean): boolean {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    throw fieldValidationError(label, '须为 true 或 false', { field });
  }
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === '') return fallback;
    if (['true', '1', 'yes', 'on'].includes(text)) return true;
    if (['false', '0', 'no', 'off'].includes(text)) return false;
  }
  throw fieldValidationError(label, '须为 true 或 false', { field });
}

/** 出版年：`null` / 空白 → `null`；否则须为 1000–9999 的整数。 */
function readPubYear(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^\d+$/.test(text)) {
    throw fieldValidationError('出版年', `须为 ${PUB_YEAR_MIN}–${PUB_YEAR_MAX} 之间的整数年份`, { field: 'pubYear' });
  }
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < PUB_YEAR_MIN || parsed > PUB_YEAR_MAX) {
    throw fieldValidationError('出版年', `须为 ${PUB_YEAR_MIN}–${PUB_YEAR_MAX} 之间的整数年份`, { field: 'pubYear' });
  }
  return parsed;
}

/** LIKE 关键字转义：`\`、`%`、`_` 前加反斜杠（配合 `ESCAPE '\'`）。 */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** 路径参数 `:id` 解析：非正整数按「{对象名称}不存在」处理（404，DES-81）。 */
function parseObjectId(raw: unknown, objectName: '书目' | '副本'): number {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw : '';
  if (!/^[1-9]\d*$/.test(text)) throw notFoundError(objectName);
  const id = Number(text);
  if (!Number.isSafeInteger(id)) throw notFoundError(objectName);
  return id;
}

/** 「分类不存在」→ `E_NOT_FOUND`（表 A-3 单分支模板：`{对象名称}不存在，请核对后重试`）。 */
function categoryNotFound(): AppError {
  return new AppError('E_NOT_FOUND', 'DEFAULT', { 对象名称: CATEGORY_OBJECT_NAME });
}

// ---------------------------------------------------------------------------
// 行 → 视图映射
// ---------------------------------------------------------------------------

function toCategoryItem(row: CategoryWithCountsRow): CategoryItem {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled === 1,
    biblioCount: row.biblio_count,
    activeBiblioCount: row.active_biblio_count,
  };
}

function toBookListItem(row: BiblioSearchRow): BookListItem {
  return {
    id: row.id,
    title: row.title,
    isbn: row.isbn,
    author: row.author,
    publisher: row.publisher,
    pubYear: row.pub_year,
    categoryId: row.category_id,
    categoryName: row.category_name,
    inLibrary: row.in_library_count > 0,
    inLibraryCopyCount: row.in_library_count,
    availableCopyCount: row.available_copy_count,
    totalCopyCount: row.total_copy_count,
    status: row.status,
  };
}

function toCopyItem(row: CopyRow): BookCopyItem {
  return {
    id: row.id,
    biblioId: row.biblio_id,
    copyCode: row.copy_code,
    location: row.location,
    status: row.status,
    damageFlag: row.damage_flag,
    createdAt: row.created_at,
  };
}

// ---------------------------------------------------------------------------
// 1. 可借副本统计 / 分类校验（供 T-05 借出、T-07 预约、T-08 损坏丢失、T-09 报表复用）
// ---------------------------------------------------------------------------

/** 展示口径「是否在馆」：存在 ≥1 个 `status='在馆'` 的副本（含损坏未处理）。 */
export function countInLibraryCopiesOfBiblio(db: Database, biblioId: number): number {
  return repo.countInLibraryCopiesByBiblio(db, biblioId);
}

/** 校验口径「可借副本数」：`status='在馆' AND damage_flag <> '未处理'`（借出 / 预约判定唯一口径）。 */
export function countAvailableCopiesOfBiblio(db: Database, biblioId: number): number {
  return repo.countAvailableCopiesByBiblio(db, biblioId);
}

/** 该书目是否存在可借副本（预约下单规则④「该书目尚有可借副本」判定用）。 */
export function hasAvailableCopyOfBiblio(db: Database, biblioId: number): boolean {
  return repo.countAvailableCopiesByBiblio(db, biblioId) > 0;
}

/** 该书目的可借副本清单（按 `copy_code ASC, id ASC`；供借出副本选择 / 预约顶替副本选择复用）。 */
export function listAvailableCopiesOfBiblio(db: Database, biblioId: number): BookCopyItem[] {
  return repo.listAvailableCopiesByBiblio(db, biblioId).map(toCopyItem);
}

/** 书目副本统计三口径汇总（列表 / 详情 / 报表共用）。 */
export interface BiblioCopyStats {
  /** 展示口径：是否存在在馆副本 */
  inLibrary: boolean;
  /** 展示口径：在馆副本数（含损坏未处理） */
  inLibraryCopyCount: number;
  /** 校验口径：可借副本数（在馆且 damage_flag <> '未处理'） */
  availableCopyCount: number;
  /** 全部副本数 */
  totalCopyCount: number;
}

export function getBiblioCopyStats(db: Database, biblioId: number): BiblioCopyStats {
  const inLibraryCopyCount = repo.countInLibraryCopiesByBiblio(db, biblioId);
  const availableCopyCount = repo.countAvailableCopiesByBiblio(db, biblioId);
  const copies = repo.listCopiesByBiblio(db, biblioId);
  return {
    inLibrary: inLibraryCopyCount > 0,
    inLibraryCopyCount,
    availableCopyCount,
    totalCopyCount: copies.length,
  };
}

/**
 * 分类可分配校验（供新建 / 编辑书目复用）：
 * - 分类不存在 → `E_VALIDATION`（`categoryId`：所选分类不存在）；
 * - 分类已停用且不是「既有归属」（`currentCategoryId` 与所选不同）→ `E_VALIDATION`（不可分配给新书目）；
 * - 既有归属保留：编辑书目时保持原分类（即使该分类已停用）允许。
 */
export function assertCategoryAssignable(
  db: Database,
  categoryId: number,
  currentCategoryId?: number,
): CategoryWithCountsRow {
  const category = repo.findCategoryWithCountsById(db, categoryId);
  if (category === undefined) {
    throw fieldValidationError('分类', '所选分类不存在', { field: 'categoryId' });
  }
  if (category.enabled !== 1 && categoryId !== currentCategoryId) {
    throw fieldValidationError('分类', `所选分类「${category.name}」已停用，不可分配给新书目`, {
      field: 'categoryId',
    });
  }
  return category;
}

// ---------------------------------------------------------------------------
// 2. 公开检索与详情（GET /api/books、GET /api/books/:id；匿名/读者/管理员）
// ---------------------------------------------------------------------------

/**
 * 图书检索（DES-33、REQ-10）：
 * - 条件：分类（可空）、关键字（书名/作者/ISBN，LIKE 不区分大小写，`%` `_` `\` 转义）、
 *   在馆状态（`onlyAvailable` / `inLibrary`：仅有可借副本）；
 * - 一律排除 `status='已注销'`；排序 `title ASC, id ASC`；默认每页 20、上限 100；
 * - 每项返回 `inLibrary`（展示口径）与 `availableCopyCount / totalCopyCount`（可借副本口径）。
 */
export function listBooks(db: Database, query: unknown = {}): BooksListResult {
  const record = asRecord(query);
  const page = readPageNumber(record.page, 1, '页码', 'page');
  const pageSize = readPageNumber(record.pageSize, DEFAULT_PAGE_SIZE, '每页条数', 'pageSize', MAX_PAGE_SIZE);

  const rawCategoryId = record.categoryId;
  let categoryId: number | undefined;
  if (rawCategoryId !== undefined && rawCategoryId !== null && rawCategoryId !== '') {
    categoryId = readPositiveInt(rawCategoryId, '分类', 'categoryId');
  }

  const rawKeyword = record.keyword;
  let keywordPattern: string | undefined;
  if (rawKeyword !== undefined && rawKeyword !== null) {
    if (typeof rawKeyword !== 'string' && typeof rawKeyword !== 'number') {
      throw fieldValidationError('关键字', '须为文本', { field: 'keyword' });
    }
    const text = String(rawKeyword).trim();
    if (text.length > KEYWORD_MAX_LENGTH) {
      throw fieldValidationError('关键字', `长度不得超过 ${KEYWORD_MAX_LENGTH} 位`, { field: 'keyword' });
    }
    if (text.length > 0) keywordPattern = `%${escapeLike(text.toLowerCase())}%`;
  }

  // 在馆状态筛选：主参数 onlyAvailable，兼容别名 inLibrary（两者含义相同）
  const rawFlag = hasKey(record, 'onlyAvailable') ? record.onlyAvailable : record.inLibrary;
  const onlyAvailable = readFlag(rawFlag, '在馆状态', 'onlyAvailable', false);

  const offset = (page - 1) * pageSize;
  const { rows, total } = repo.searchBiblios(db, { categoryId, keywordPattern, onlyAvailable }, pageSize, offset);
  return {
    items: rows.map(toBookListItem),
    pagination: { total, page, pageSize },
  };
}

/**
 * 图书详情（DES-33、REQ-10）：返回书目信息与副本清单（副本编号、馆藏位置、状态、损坏标记），
 * 不返回任何读者信息（含借阅人 / 预约人 / damage_loan_id）。已注销书目仍可取（管理员查看与恢复用）。
 */
export function getBookDetail(db: Database, rawId: unknown): BookDetail {
  const id = parseObjectId(rawId, '书目');
  const row = repo.findBiblioWithCountsById(db, id);
  if (row === undefined) throw notFoundError('书目');
  const copies = repo.listCopiesByBiblio(db, id).map(toCopyItem);
  return {
    ...toBookListItem(row),
    summary: row.summary,
    createdAt: row.created_at,
    copies,
  };
}

// ---------------------------------------------------------------------------
// 3. 书目维护（管理端）
// ---------------------------------------------------------------------------

/** 新建书目入参解析（请求中的 `status` / `id` / `createdAt` 等一律忽略）。 */
function readCreateBiblio(record: Record<string, unknown>): repo.InsertBiblioParams {
  const title = readRequiredText(pick(record, 'title'), '书名', 'title', BIBLIO_TITLE_MAX_LENGTH);
  const isbn = readOptionalText(pick(record, 'isbn'), 'ISBN', 'isbn', BIBLIO_ISBN_MAX_LENGTH);
  const author = readOptionalText(pick(record, 'author'), '作者', 'author', BIBLIO_AUTHOR_MAX_LENGTH);
  const publisher = readOptionalText(pick(record, 'publisher'), '出版社', 'publisher', BIBLIO_PUBLISHER_MAX_LENGTH);
  const pubYear = readPubYear(pick(record, 'pubYear', 'pub_year'));
  const rawCategoryId = pick(record, 'categoryId', 'category_id');
  const categoryId = readPositiveInt(rawCategoryId, '分类', 'categoryId');
  const summary = readOptionalText(pick(record, 'summary'), '简介', 'summary', BIBLIO_SUMMARY_MAX_LENGTH);
  return { title, isbn, author, publisher, pubYear, categoryId, summary, createdAt: now() };
}

/**
 * 新建书目（POST /api/admin/biblio）：201。
 * - 书名必填；ISBN / 作者 / 出版社 / 出版年 / 简介可空；分类必填且须存在并启用；
 * - ISBN 不唯一、不校验位（REQ-07）；状态固定「正常」；单条录入（不做批量导入）。
 */
export function createBiblio(db: Database, input: unknown): BookDetail {
  const record = asRecord(input);
  return runInTransaction(db, () => {
    const params = readCreateBiblio(record);
    assertCategoryAssignable(db, params.categoryId);
    const id = repo.insertBiblio(db, params);
    return getBookDetail(db, id);
  });
}

/**
 * 编辑书目（PATCH /api/admin/biblio/:id）：200。
 * - 部分更新语义：仅更新请求体中出现的字段（可按 camelCase 或 snake_case 提供）；
 * - 可空字段传 `null` / `''` 表示清空；
 * - 分类：改为其他分类时须为「存在且启用」，保持原分类（即使已停用）允许（REQ-09 既有归属保留）；
 * - `status` 不在编辑范围（注销 / 恢复走独立接口），请求中出现即忽略。
 */
export function updateBiblio(db: Database, rawId: unknown, input: unknown): BookDetail {
  const id = parseObjectId(rawId, '书目');
  const record = asRecord(input);
  return runInTransaction(db, () => {
    const current: BiblioRow | undefined = repo.findBiblioById(db, id);
    if (current === undefined) throw notFoundError('书目');

    let title = current.title;
    if (hasKey(record, 'title')) {
      title = readRequiredText(record.title, '书名', 'title', BIBLIO_TITLE_MAX_LENGTH);
    }

    let isbn = current.isbn;
    if (hasKey(record, 'isbn')) {
      isbn = readOptionalText(record.isbn, 'ISBN', 'isbn', BIBLIO_ISBN_MAX_LENGTH);
    }

    let author = current.author;
    if (hasKey(record, 'author')) {
      author = readOptionalText(record.author, '作者', 'author', BIBLIO_AUTHOR_MAX_LENGTH);
    }

    let publisher = current.publisher;
    if (hasKey(record, 'publisher')) {
      publisher = readOptionalText(record.publisher, '出版社', 'publisher', BIBLIO_PUBLISHER_MAX_LENGTH);
    }

    let pubYear = current.pub_year;
    if (hasAnyKey(record, 'pubYear', 'pub_year')) {
      pubYear = readPubYear(pick(record, 'pubYear', 'pub_year'));
    }

    let summary = current.summary;
    if (hasKey(record, 'summary')) {
      summary = readOptionalText(record.summary, '简介', 'summary', BIBLIO_SUMMARY_MAX_LENGTH);
    }

    let categoryId = current.category_id;
    if (hasAnyKey(record, 'categoryId', 'category_id')) {
      categoryId = readPositiveInt(pick(record, 'categoryId', 'category_id'), '分类', 'categoryId');
      assertCategoryAssignable(db, categoryId, current.category_id);
    }

    const changes = repo.updateBiblioRow(db, id, { title, isbn, author, publisher, pubYear, categoryId, summary });
    if (changes !== 1) {
      throw new Error(`书目更新影响行数异常：id=${id}，changes=${changes}`);
    }
    return getBookDetail(db, id);
  });
}

/** 注销 / 恢复的非法状态迁移错误（`E_INVALID_STATE` 的 `ILLEGAL_TRANSITION` 分支，对象名称「书目」）。 */
function biblioTransitionError(fromStatus: BiblioStatus, operationName: string, details: Record<string, unknown>): AppError {
  return new AppError(
    'E_INVALID_STATE',
    'ILLEGAL_TRANSITION',
    { 对象名称: '书目', 当前状态: fromStatus, 操作名称: operationName },
    { details: { kind: 'biblio', from: fromStatus, ...details } },
  );
}

/**
 * 注销书目（POST /api/admin/biblio/:id/deregister）：200。
 * - 仅当该书目**全部副本均为「下架」**（无副本视为满足）时可标记「已注销」；存在未下架副本 → `E_INVALID_STATE`；
 * - 幂等：已注销时重复调用返回 `changed: false`；
 * - 注销后不出检索结果（`GET /api/books` 排除），详情与恢复仍可用。
 */
export function deregisterBiblio(db: Database, rawId: unknown): BiblioStatusChangeResult {
  const id = parseObjectId(rawId, '书目');
  return runInTransaction(db, () => {
    const biblio = repo.findBiblioById(db, id);
    if (biblio === undefined) throw notFoundError('书目');
    const copies = repo.listCopiesByBiblio(db, id);
    const nonShelved = copies.filter((copy) => copy.status !== '下架');
    if (biblio.status === '已注销') {
      return { id, status: '已注销', changed: false, totalCopyCount: copies.length, nonShelvedCopyCount: nonShelved.length };
    }
    if (nonShelved.length > 0) {
      throw biblioTransitionError('正常', '注销（尚有未下架的副本，须全部副本下架后才能注销）', {
        to: '已注销',
        reason: 'COPIES_NOT_ALL_SHELVED',
        totalCopyCount: copies.length,
        nonShelvedCopyCount: nonShelved.length,
        nonShelvedCopyCodes: nonShelved.map((copy) => copy.copy_code),
      });
    }
    const changes = repo.updateBiblioStatus(db, id, '正常', '已注销');
    if (changes !== 1) {
      throw biblioTransitionError('正常', '注销', { to: '已注销', reason: 'CONCURRENT_CONFLICT' });
    }
    return { id, status: '已注销', changed: true, totalCopyCount: copies.length, nonShelvedCopyCount: 0 };
  });
}

/**
 * 恢复注销（POST /api/admin/biblio/:id/restore）：200。
 * - 「已注销」→「正常」；幂等：已正常时重复调用返回 `changed: false`。
 */
export function restoreBiblio(db: Database, rawId: unknown): BiblioStatusChangeResult {
  const id = parseObjectId(rawId, '书目');
  return runInTransaction(db, () => {
    const biblio = repo.findBiblioById(db, id);
    if (biblio === undefined) throw notFoundError('书目');
    const copies = repo.listCopiesByBiblio(db, id);
    const nonShelvedCount = copies.filter((copy) => copy.status !== '下架').length;
    if (biblio.status === '正常') {
      return { id, status: '正常', changed: false, totalCopyCount: copies.length, nonShelvedCopyCount: nonShelvedCount };
    }
    const changes = repo.updateBiblioStatus(db, id, '已注销', '正常');
    if (changes !== 1) {
      throw biblioTransitionError('已注销', '恢复注销', { to: '正常', reason: 'CONCURRENT_CONFLICT' });
    }
    return { id, status: '正常', changed: true, totalCopyCount: copies.length, nonShelvedCopyCount: nonShelvedCount };
  });
}

// ---------------------------------------------------------------------------
// 4. 副本登记与维护（管理端）
// ---------------------------------------------------------------------------

/**
 * 登记副本（POST /api/admin/biblio/:id/copies）：201。
 * - 副本编号全局唯一（`uq_copy_code`）：重复 → `E_DUPLICATE_COPY`（含并发唯一约束兜底）；
 * - 馆藏位置必填；新副本状态恒「在馆」、损坏标记恒「无」；
 * - 已注销书目不可再登记副本（`E_INVALID_STATE`）。
 */
export function addCopy(db: Database, rawBiblioId: unknown, input: unknown): BookCopyItem {
  const biblioId = parseObjectId(rawBiblioId, '书目');
  const record = asRecord(input);
  return runInTransaction(db, () => {
    const biblio = repo.findBiblioById(db, biblioId);
    if (biblio === undefined) throw notFoundError('书目');
    if (biblio.status === '已注销') {
      throw biblioTransitionError('已注销', '登记副本（已注销书目不可再登记副本）', {
        to: '正常',
        reason: 'BIBLIO_DEREGISTERED',
      });
    }

    const copyCode = readRequiredText(pick(record, 'copyCode', 'copy_code'), '副本编号', 'copyCode', COPY_CODE_MAX_LENGTH);
    const location = readRequiredText(
      pick(record, 'location', 'copyLocation'),
      '馆藏位置',
      'location',
      COPY_LOCATION_MAX_LENGTH,
    );

    if (repo.findCopyByCode(db, copyCode) !== undefined) {
      throw new AppError('E_DUPLICATE_COPY', 'DEFAULT', {}, { field: 'copyCode' });
    }

    let copyId: number;
    try {
      copyId = repo.insertCopy(db, { copyCode, biblioId, location, createdAt: now() });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        // 并发唯一约束兜底：uq_copy_code / copy.copy_code
        throw new AppError('E_DUPLICATE_COPY', 'DEFAULT', {}, { field: 'copyCode' });
      }
      throw error;
    }
    const row = repo.findCopyById(db, copyId);
    if (row === undefined) throw new Error(`副本登记后无法回读：id=${copyId}`);
    return toCopyItem(row);
  });
}

/**
 * 修改馆藏位置（PATCH /api/admin/copies/:id）：200。
 * 仅改位置，不改状态 / 损坏标记（不改变可借口径）。
 */
export function updateCopyLocation(db: Database, rawCopyId: unknown, input: unknown): BookCopyItem {
  const copyId = parseObjectId(rawCopyId, '副本');
  const record = asRecord(input);
  return runInTransaction(db, () => {
    const copy = repo.findCopyById(db, copyId);
    if (copy === undefined) throw notFoundError('副本');
    const location = readRequiredText(
      pick(record, 'location', 'copyLocation'),
      '馆藏位置',
      'location',
      COPY_LOCATION_MAX_LENGTH,
    );
    const changes = repo.updateCopyLocation(db, copyId, location);
    if (changes !== 1) throw new Error(`馆藏位置更新影响行数异常：id=${copyId}，changes=${changes}`);
    const row = repo.findCopyById(db, copyId);
    if (row === undefined) throw new Error(`馆藏位置更新后无法回读：id=${copyId}`);
    return toCopyItem(row);
  });
}

/** 副本状态迁移的非法迁移错误（表 A-3 `E_INVALID_STATE` 的 `ILLEGAL_TRANSITION` 分支，对象名称「副本」）。 */
function copyTransitionError(
  from: CopyStatus,
  to: CopyStatus,
  operationName: string,
  reason: string,
  extra: Record<string, unknown> = {},
): AppError {
  return new AppError(
    'E_INVALID_STATE',
    'ILLEGAL_TRANSITION',
    { 对象名称: '副本', 当前状态: from, 操作名称: operationName },
    { details: { kind: 'copy', from, to, reason, ...extra } },
  );
}

/** 管理员在馆藏管理页的「操作名称」（表 A-3 `{操作名称}` 取值，措辞与 REQ-08 对齐）。 */
function adminStatusOperationName(from: CopyStatus, to: CopyStatus): string {
  if (to === '下架') {
    if (from === '预约保留') return '下架（须先在预约管理页取消或释放该预约）';
    return operationNameFor('copy', from, to) ?? '下架';
  }
  if (to === '在馆') {
    if (from === '下架') return operationNameFor('copy', from, to) ?? '恢复上架';
    if (from === '丢失') return operationNameFor('copy', from, to) ?? '找回';
    if (from === '预约保留') return '直接改为「在馆」（须先在预约管理页取消或释放该预约）';
    return '改为「在馆」';
  }
  return `改为「${to}」`;
}

/**
 * 管理员设定副本状态（POST /api/admin/copies/:id/status）：200。
 *
 * 允许的入口动作（DES-42、REQ-08）：
 * - 上架 / 恢复上架：下架 → 在馆；
 * - 找回：丢失 → 在馆；
 * - 下架：在馆 → 下架（仅当该副本无未结借阅、且该书目无有效预约）。
 *
 * 拒绝口径（一律 `E_INVALID_STATE`，`ILLEGAL_TRANSITION` 分支）：
 * - 目标不在 {在馆, 下架}：不得经本接口改为「借出」「预约保留」「丢失」（借出走借出接口，丢失走丢失登记）；
 * - 「预约保留」副本不得直接改为「在馆」或「下架」（须先在预约管理页取消 / 释放，REQ-08 规则④）；
 * - 表外迁移（如 在馆→在馆、借出→下架、下架→下架、丢失→下架 等）；
 * - 下架时存在未结借阅 / 有效预约；
 * - 条件写 `changes !== 1`（并发败者，DES-79）。
 */
export function changeCopyStatusByAdmin(db: Database, rawCopyId: unknown, input: unknown): CopyStatusChangeResult {
  const copyId = parseObjectId(rawCopyId, '副本');
  const record = asRecord(input);
  const rawTarget = pick(record, 'status', 'toStatus', 'targetStatus');
  const targetText = typeof rawTarget === 'string' ? rawTarget.trim() : '';
  if (!(COPY_STATUSES as readonly string[]).includes(targetText)) {
    throw fieldValidationError('副本状态', '须为「在馆」或「下架」之一', { field: 'status' });
  }
  const to = targetText as CopyStatus;

  return runInTransaction(db, () => {
    const copy = repo.findCopyById(db, copyId);
    if (copy === undefined) throw notFoundError('副本');
    const from = copy.status;

    // 1) 目标不在管理员可设置范围：借出 / 预约保留 / 丢失
    if (!ADMIN_COPY_STATUS_TARGETS.includes(to)) {
      const operationName =
        to === '丢失'
          ? '通过馆藏管理登记丢失（登记丢失请使用丢失登记功能）'
          : `通过馆藏管理直接改为「${to}」`;
      throw copyTransitionError(from, to, operationName, 'ADMIN_ACTION_NOT_ALLOWED');
    }

        // 2) 「预约保留」副本不得经馆藏管理直接改为「在馆」或「下架」：
    //    静态状态机允许 预约保留→在馆（取消/释放预约时使用），故此处先按 REQ-08 规则④拦下。
    if (from === '预约保留') {
      throw copyTransitionError(from, to, adminStatusOperationName(from, to), 'RESERVATION_LOCKED');
    }

    // 3) 静态状态机校验（表外迁移 → E_INVALID_STATE）
    const transitionErr = transitionError('copy', from, to, {
      operationName: adminStatusOperationName(from, to),
      details: { reason: 'ILLEGAL_TRANSITION' },
    });
    if (transitionErr !== null) throw transitionErr;

        // 4) 下架前置：仅当无未结借阅、无有效预约
    if (to === '下架') {
      const openLoans = repo.countOpenLoansByCopy(db, copyId);
      if (openLoans > 0) {
        throw copyTransitionError(from, to, '下架（该副本存在未结借阅）', 'OPEN_LOAN_EXISTS', {
          openLoanCount: openLoans,
        });
      }
      const lockedReservations = repo.countActiveReservationsByCopy(db, copyId);
      const biblioReservations = repo.countActiveReservationsByBiblio(db, copy.biblio_id);
      if (lockedReservations > 0 || biblioReservations > 0) {
        throw copyTransitionError(from, to, '下架（该书目存在有效预约）', 'ACTIVE_RESERVATION_EXISTS', {
          activeReservationCount: Math.max(lockedReservations, biblioReservations),
        });
      }
    }

        // 5) 条件写（changes !== 1 → 并发败者，映射既有码 E_INVALID_STATE）
    const changes = repo.markCopyStatus(db, copyId, to, from);
    if (changes !== 1) {
      throw copyTransitionError(from, to, adminStatusOperationName(from, to), 'CONCURRENT_CONFLICT');
    }

    const row = repo.findCopyById(db, copyId);
    if (row === undefined) throw new Error(`副本状态更新后无法回读：id=${copyId}`);
    return { ...toCopyItem(row), fromStatus: from, changed: true };
  });
}

// ---------------------------------------------------------------------------
// 5. 分类字典维护（管理端）
// ---------------------------------------------------------------------------

/** 分类列表（按编号升序；含引用计数，供停用前提示「仍被 N 个书目引用」）。 */
export function listCategories(db: Database): CategoryItem[] {
  return repo.listCategoryRowsWithCounts(db).map(toCategoryItem);
}

/** 分类重名错误（`E_VALIDATION` 的 `CATEGORY_NAME_DUPLICATE` 分支，表 A-3 原文）。 */
function categoryDuplicateError(name: string): AppError {
  return new AppError('E_VALIDATION', 'CATEGORY_NAME_DUPLICATE', { 分类名: name }, { field: 'name' });
}

/**
 * 新建分类（POST /api/admin/categories）：201。
 * 名称必填（去首尾空白后非空、≤30 位）；名称唯一，重名 → `E_VALIDATION`（分类重名分支）。
 */
export function createCategory(db: Database, input: unknown): CategoryItem {
  const record = asRecord(input);
  return runInTransaction(db, () => {
    const name = readRequiredText(pick(record, 'name'), '分类名称', 'name', CATEGORY_NAME_MAX_LENGTH);
    if (repo.findCategoryByName(db, name) !== undefined) throw categoryDuplicateError(name);
    let id: number;
    try {
      id = repo.insertCategory(db, name);
    } catch (error) {
      if (isUniqueConstraintError(error)) throw categoryDuplicateError(name);
      throw error;
    }
    const row = repo.findCategoryWithCountsById(db, id);
    if (row === undefined) throw new Error(`分类新建后无法回读：id=${id}`);
    return toCategoryItem(row);
  });
}

/**
 * 改名 / 启停分类（PATCH /api/admin/categories，body 携带 `id`；或 PATCH /api/admin/categories/:id）：200。
 * - `name`：非空、≤30 位、唯一（与其他分类重名 → `E_VALIDATION` 分类重名分支）；
 * - `enabled`：`true` 启用 / `false` 停用；停用仍被书目引用时**只提示、不阻止**（返回值含 `activeBiblioCount`）；
 * - 未提供 `name` 或 `enabled` → `E_VALIDATION`（`name` 字段）；
 * - 分类不存在 → `E_NOT_FOUND`。
 */
export function updateCategory(db: Database, input: unknown): CategoryItem {
  const record = asRecord(input);
  const id = readPositiveInt(pick(record, 'id', 'categoryId', 'category_id'), '分类编号', 'id');
  const hasName = hasKey(record, 'name');
  const hasEnabled = hasAnyKey(record, 'enabled', 'isEnabled');
  if (!hasName && !hasEnabled) {
    throw fieldValidationError('分类', '未提供可修改的内容（name 或 enabled）', { field: 'name' });
  }

  let nextName: string | undefined;
  if (hasName) {
    nextName = readRequiredText(record.name, '分类名称', 'name', CATEGORY_NAME_MAX_LENGTH);
  }
  let nextEnabled: number | undefined;
  if (hasEnabled) {
    const enabledFlag = readFlag(pick(record, 'enabled', 'isEnabled'), '启停状态', 'enabled', true);
    nextEnabled = enabledFlag ? 1 : 0;
  }

  return runInTransaction(db, () => {
    const current = repo.findCategoryById(db, id);
    if (current === undefined) throw categoryNotFound();

    if (nextName !== undefined && nextName !== current.name) {
      const existing = repo.findCategoryByName(db, nextName);
      if (existing !== undefined && existing.id !== id) throw categoryDuplicateError(nextName);
    }

    const patch: { name?: string; enabled?: number } = {};
    if (nextName !== undefined && nextName !== current.name) patch.name = nextName;
    if (nextEnabled !== undefined && nextEnabled !== current.enabled) patch.enabled = nextEnabled;
    // 名称与启停均与现状一致：视为幂等成功（不写库）
    if (patch.name !== undefined || patch.enabled !== undefined) {
      try {
        repo.updateCategoryRow(db, id, patch);
      } catch (error) {
        if (isUniqueConstraintError(error)) throw categoryDuplicateError(nextName ?? current.name);
        throw error;
      }
    }

    const row = repo.findCategoryWithCountsById(db, id);
    if (row === undefined) throw categoryNotFound();
    return toCategoryItem(row);
  });
}

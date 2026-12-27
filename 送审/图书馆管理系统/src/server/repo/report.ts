/**
 * 统计报表数据访问层（DES-37、DES-46、DES-62、DES-82；REQ-29、REQ-30、REQ-31）。
 *
 * 约定：
 * - 只做纯 SQL 取数：不拼用户输入、不接收时间区间（报表口径固定，不提供时间筛选参数）；
 * - 每张报表 / 每个分布均由**单条聚合 SQL** 完成聚合与排序（Top N 在 SQL 内 `ORDER BY … LIMIT ?`，不在内存排序）；
 * - 本文件不做业务校验、不抛业务原因码、不做格式化（占比字符串、脱敏、名次编号在 `services/report.ts`）；
 * - 并列排序规则在 SQL 内固定：
 *   · 书目借阅量排行：借出次数降序 → 书名升序 → 书目编号升序；
 *   · 分类借阅量排行：借出次数降序 → 分类名升序 → 分类编号升序；
 *   · 读者活跃度排行：借阅次数降序 → 规范化证件号升序 → 读者编号升序。
 *
 * 取数口径（与 `services/report.ts` 头注释一致）：
 * - 借出次数 = `loan` 表全量历史记录数（含「在借」「已归还」「丢失结案」，不含任何过滤）；
 * - 书目总数 = `biblio.status = '正常'` 的条数（**排除已注销**）；
 * - 副本总数 = `copy` 表全部行数（不排除任何状态，也不按书目状态过滤）；
 * - 在馆副本数 = `copy.status = '在馆'`；可借副本数 = `copy.status = '在馆' AND copy.damage_flag <> '未处理'`
 *   （与 `repo/catalog.ts` 的 `available_copy_count` 校验口径一致）；
 * - 分类分布 = 全部「未停用（`category.enabled = 1`）且有正常书目」的分类，其书目数与副本数均
 *   按 `biblio.status = '正常'` 口径（与书目总数口径一致，已注销书目及其副本不计）；
 * - 读者活跃度：全部读者（含已停用，不按 `reader.status` 过滤），仅列有借阅记录的读者；
 *   当前在借数 = 该读者 `loan.close_type = '在借'` 的笔数。
 */

import type { Database } from '../db/connection';
import type { CopyStatus, ReaderType } from '../domain/states';

/* ------------------------------------------------------------------ *
 * 行类型（snake_case，直接对应 SELECT 列别名）
 * ------------------------------------------------------------------ */

/** 书目借阅量排行行。 */
export interface BookLoanRankRow {
  biblio_id: number;
  title: string;
  /** 该书目全部副本数（馆藏总副本数，不按状态过滤） */
  total_copy_count: number;
  /** 全量历史借出次数（含在借 / 已归还 / 丢失结案） */
  loan_count: number;
}

/** 分类借阅量排行行。 */
export interface CategoryLoanRankRow {
  category_id: number;
  category_name: string;
  /** 该分类下全部书目的全量历史借出次数 */
  loan_count: number;
}

/** 馆藏概况聚合行（单条 SQL 的四个标量）。 */
export interface CollectionSummaryRow {
  biblio_total: number;
  copy_total: number;
  in_library_copy_count: number;
  available_copy_count: number;
}

/** 副本状态分布行（只含存在的状态；补全五种状态在 service 层做）。 */
export interface CopyStatusCountRow {
  status: CopyStatus;
  count: number;
}

/** 分类分布行。 */
export interface CategoryDistributionRow {
  category_name: string;
  biblio_count: number;
  copy_count: number;
}

/** 读者活跃度排行行。 */
export interface ReaderActivityRow {
  reader_id: number;
  name: string;
  reader_type: ReaderType;
  /** 规范化证件号（脱敏前；脱敏输出在 service 层） */
  card_no_norm: string;
  /** 累计借阅次数（全量历史借阅记录数） */
  loan_count: number;
  /** 当前在借数（`close_type = '在借'`） */
  current_loan_count: number;
}

/* ------------------------------------------------------------------ *
 * 表一：借阅量排行（书目 / 分类）
 * ------------------------------------------------------------------ */

/** 书目借阅量 Top N（单条聚合 SQL；只列有借阅记录的书目，并列按书名、书目编号升序）。 */
export function listBookLoanRankRows(db: Database, limit: number): BookLoanRankRow[] {
  return db
    .prepare(
      `SELECT b.id AS biblio_id,
              b.title AS title,
              (SELECT COUNT(*) FROM copy cp WHERE cp.biblio_id = b.id) AS total_copy_count,
              COUNT(l.id) AS loan_count
         FROM biblio b
         JOIN loan l ON l.biblio_id = b.id
        GROUP BY b.id, b.title
        ORDER BY loan_count DESC, b.title ASC, b.id ASC
        LIMIT ?`,
    )
    .all(limit) as BookLoanRankRow[];
}

/** 分类借阅量 Top N（单条聚合 SQL；只列有借阅记录的分类，并列按分类名、分类编号升序）。 */
export function listCategoryLoanRankRows(db: Database, limit: number): CategoryLoanRankRow[] {
  return db
    .prepare(
      `SELECT c.id AS category_id,
              c.name AS category_name,
              COUNT(l.id) AS loan_count
         FROM category c
         JOIN biblio b ON b.category_id = c.id
         JOIN loan l ON l.biblio_id = b.id
        GROUP BY c.id, c.name
        ORDER BY loan_count DESC, c.name ASC, c.id ASC
        LIMIT ?`,
    )
    .all(limit) as CategoryLoanRankRow[];
}

/* ------------------------------------------------------------------ *
 * 表二：馆藏概况与分类分布
 * ------------------------------------------------------------------ */

/**
 * 馆藏概况四项计数（单条 SQL 的四个标量子查询）：
 * 书目总数（排除已注销）/ 副本总数 / 在馆副本数 / 可借副本数（在馆且未处理损坏）。
 */
export function getCollectionSummaryRow(db: Database): CollectionSummaryRow {
  return db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM biblio WHERE status = '正常') AS biblio_total,
              (SELECT COUNT(*) FROM copy) AS copy_total,
              (SELECT COUNT(*) FROM copy WHERE status = '在馆') AS in_library_copy_count,
              (SELECT COUNT(*) FROM copy WHERE status = '在馆' AND damage_flag <> '未处理') AS available_copy_count`,
    )
    .get() as CollectionSummaryRow;
}

/** 副本状态分布（单条聚合 SQL；只返回有副本的状态行，五种状态的补零在 service 层做）。 */
export function listCopyStatusCountRows(db: Database): CopyStatusCountRow[] {
  return db
    .prepare(`SELECT status AS status, COUNT(*) AS count FROM copy GROUP BY status`)
    .all() as CopyStatusCountRow[];
}

/**
 * 分类分布（单条聚合 SQL）：全部「未停用且有正常书目」的分类，按书目数降序 → 分类名升序 → 分类编号升序。
 * 书目数只计 `biblio.status = '正常'`（与书目总数口径一致）；副本数为这些正常书目的副本数合计。
 */
export function listCategoryDistributionRows(db: Database): CategoryDistributionRow[] {
  return db
    .prepare(
      `SELECT c.name AS category_name,
              COUNT(DISTINCT b.id) AS biblio_count,
              COUNT(cp.id) AS copy_count
         FROM category c
         JOIN biblio b ON b.category_id = c.id AND b.status = '正常'
         LEFT JOIN copy cp ON cp.biblio_id = b.id
        WHERE c.enabled = 1
        GROUP BY c.id, c.name
        ORDER BY biblio_count DESC, c.name ASC, c.id ASC`,
    )
    .all() as CategoryDistributionRow[];
}

/* ------------------------------------------------------------------ *
 * 表三：读者活跃度 Top N
 * ------------------------------------------------------------------ */

/**
 * 读者活跃度 Top N（单条聚合 SQL）：按累计借阅次数降序 → 规范化证件号升序 → 读者编号升序。
 * 含已停用读者（不按 `reader.status` 过滤）；只列有借阅记录的读者。
 */
export function listReaderActivityRows(db: Database, limit: number): ReaderActivityRow[] {
  return db
    .prepare(
      `SELECT r.id AS reader_id,
              r.name AS name,
              r.reader_type AS reader_type,
              r.card_no_norm AS card_no_norm,
              COUNT(l.id) AS loan_count,
              SUM(CASE WHEN l.close_type = '在借' THEN 1 ELSE 0 END) AS current_loan_count
         FROM reader r
         JOIN loan l ON l.reader_id = r.id
        GROUP BY r.id, r.name, r.reader_type, r.card_no_norm
        ORDER BY loan_count DESC, r.card_no_norm ASC, r.id ASC
        LIMIT ?`,
    )
    .all(limit) as ReaderActivityRow[];
}

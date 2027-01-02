/**
 * 统计报表业务层（DES-37、DES-46、DES-62、DES-85；REQ-29、REQ-30、REQ-31、NFR-03、NFR-13、DEC-08、DEC-11）。
 *
 * 三条只读用例（路由见 `routes/admin/reports.ts`，均挂 `requireAdmin`）：
 * - GET `/api/admin/reports/loan-rank`      → `getLoanRankReport(db)`：书目 / 分类借阅量 Top 10；
 * - GET `/api/admin/reports/collection`     → `getCollectionReport(db)`：馆藏概况 + 副本状态分布 + 分类分布；
 * - GET `/api/admin/reports/reader-activity`→ `getReaderActivityReport(db)`：读者活跃度 Top 10（脱敏证件号）。
 *
 * 固定口径（DES-37）：
 * - 不提供时间区间、不分页、不提供导出参数；固定 Top 10（`RANK_LIMIT = 10`）；
 * - 借阅量 = `loan` 表全量历史借出次数（含「在借」「已归还」「丢失结案」），并列按名称再按编号；
 * - `biblioTotal` = `biblio.status = '正常'` 的书目数（**排除已注销**）；
 * - `copyTotal` = `copy` 表全部副本数；`inLibraryCopyCount` = `status = '在馆'`；
 *   `availableCopyCount` = `status = '在馆' AND damage_flag <> '未处理'`（与 catalog 校验口径一致）；
 * - `statusDistribution` 恒为五行、顺序固定 `COPY_STATUSES`（在馆 / 借出 / 预约保留 / 下架 / 丢失），
 *   无副本的状态 `count = 0`、`ratio = "0.0%"`；`ratio` 为一位小数百分数字符串（如 `"22.2%"`），
 *   分母为 `copyTotal`（无副本时恒 `"0.0%"`）；
 * - `categoryDistribution` 列出全部「未停用且有正常书目」的分类（无则空数组），书目数与副本数均按
 *   「正常书目」口径（与 `biblioTotal` 一致）；
 * - `readerActivity`：借阅次数降序 Top 10，含已停用读者，并列按规范化证件号升序；只列有借阅记录的读者；
 *   无数据返回 `{ items: [] }`，不报错；**不返回**读者数、人均借出次数、按读者类型汇总区；
 * - 空态一律返回空数组 / 0 / `"0.0%"` 的结构，不返回错误（REQ-29、REQ-30、REQ-31）。
 *
 * 脱敏：`cardNoMasked` 恒为 `****` + 后 4 位（DEC-08、DEC-11），复用全站唯一实现
 * `services/auth.ts` 的 `maskCardNo`（本文件同时再导出，供日志脱敏等复用，不另写第二份实现）。
 *
 * 分层：L3 只做「行 → 视图」的装配（名次编号、状态补零、占比格式化、脱敏），
 * 聚合与排序全部在 `repo/report.ts` 的单条 SQL 内完成。
 */

import type { Database } from '../db/connection';
import { COPY_STATUSES, type CopyStatus, type ReaderType } from '../domain/states';
import { maskCardNo } from './auth';
import {
  getCollectionSummaryRow,
  listBookLoanRankRows,
  listCategoryDistributionRows,
  listCategoryLoanRankRows,
  listCopyStatusCountRows,
  listReaderActivityRows,
  type CategoryDistributionRow,
  type CategoryLoanRankRow,
  type CollectionSummaryRow,
  type CopyStatusCountRow,
  type ReaderActivityRow,
  type BookLoanRankRow,
} from '../repo/report';

/** 固定 Top N（不提供时间区间、分页或条数参数；DES-37）。 */
export const RANK_LIMIT = 10;

/** 脱敏函数（全站唯一实现见 `services/auth.ts`；此处再导出，格式恒为 `****` + 后 4 位）。 */
export { maskCardNo };

/* ------------------------------------------------------------------ *
 * 返回类型（字段名与已落地 A-9 页面锁定，camelCase）
 * ------------------------------------------------------------------ */

/** 书目借阅量排行行。 */
export interface BookLoanRankItem {
  /** 名次，从 1 连续编号（按 SQL 排序结果顺序） */
  rank: number;
  title: string;
  /** 馆藏总副本数（该书目全部副本） */
  totalCopyCount: number;
  /** 全量历史借出次数 */
  loanCount: number;
}

/** 分类借阅量排行行。 */
export interface CategoryLoanRankItem {
  rank: number;
  categoryName: string;
  loanCount: number;
}

/** GET `/api/admin/reports/loan-rank` 的 `data`。 */
export interface LoanRankReport {
  books: BookLoanRankItem[];
  categories: CategoryLoanRankItem[];
}

/** 副本状态分布行。 */
export interface CopyStatusDistributionItem {
  status: CopyStatus;
  count: number;
  /** 一位小数百分数字符串，如 `"22.2%"`；无副本时为 `"0.0%"` */
  ratio: string;
}

/** 分类分布行。 */
export interface CategoryDistributionItem {
  categoryName: string;
  biblioCount: number;
  copyCount: number;
}

/** GET `/api/admin/reports/collection` 的 `data`。 */
export interface CollectionReport {
  biblioTotal: number;
  copyTotal: number;
  inLibraryCopyCount: number;
  availableCopyCount: number;
  /** 恒为五行，顺序固定：在馆 / 借出 / 预约保留 / 下架 / 丢失 */
  statusDistribution: CopyStatusDistributionItem[];
  categoryDistribution: CategoryDistributionItem[];
}

/** 读者活跃度排行行。 */
export interface ReaderActivityItem {
  rank: number;
  name: string;
  readerType: ReaderType;
  /** 脱敏证件号，恒为 `****` + 后 4 位 */
  cardNoMasked: string;
  /** 累计借阅次数 */
  loanCount: number;
  /** 当前在借数（未结借阅笔数） */
  currentLoanCount: number;
}

/** GET `/api/admin/reports/reader-activity` 的 `data`（仅 `items`，不含读者数 / 人均 / 类型汇总）。 */
export interface ReaderActivityReport {
  items: ReaderActivityItem[];
}

/* ------------------------------------------------------------------ *
 * 装配辅助
 * ------------------------------------------------------------------ */

function toCount(value: unknown): number {
  return Number(value ?? 0);
}

/**
 * 占比格式化为一位小数百分数字符串。
 * 分母为 0 时恒返回 `"0.0%"`；否则 `count * 100 / total` 四舍五入到一位小数后加 `%`（如 `"22.2%"`）。
 */
export function formatRatio(count: number, total: number): string {
  if (total <= 0) return '0.0%';
  return `${((count * 100) / total).toFixed(1)}%`;
}

function toBookRankItem(row: BookLoanRankRow, index: number): BookLoanRankItem {
  return {
    rank: index + 1,
    title: row.title,
    totalCopyCount: toCount(row.total_copy_count),
    loanCount: toCount(row.loan_count),
  };
}

function toCategoryRankItem(row: CategoryLoanRankRow, index: number): CategoryLoanRankItem {
  return {
    rank: index + 1,
    categoryName: row.category_name,
    loanCount: toCount(row.loan_count),
  };
}

/* ------------------------------------------------------------------ *
 * 表一：借阅量排行
 * ------------------------------------------------------------------ */

/**
 * 借阅量排行报表（书目 Top 10 + 分类 Top 10）。
 * 无借阅记录时返回 `{ books: [], categories: [] }`（空态，不报错）。
 */
export function getLoanRankReport(db: Database): LoanRankReport {
  const bookRows = listBookLoanRankRows(db, RANK_LIMIT);
  const categoryRows = listCategoryLoanRankRows(db, RANK_LIMIT);
  return {
    books: bookRows.map(toBookRankItem),
    categories: categoryRows.map(toCategoryRankItem),
  };
}

/* ------------------------------------------------------------------ *
 * 表二：馆藏概况与分类分布
 * ------------------------------------------------------------------ */

function toStatusDistribution(
  rows: readonly CopyStatusCountRow[],
  copyTotal: number,
): CopyStatusDistributionItem[] {
  const countByStatus = new Map<string, number>();
  for (const row of rows) countByStatus.set(row.status, toCount(row.count));
  // 恒为五行、顺序固定 COPY_STATUSES；无副本的状态补 0 与 "0.0%"
  return COPY_STATUSES.map((status) => {
    const count = countByStatus.get(status) ?? 0;
    return { status, count, ratio: formatRatio(count, copyTotal) };
  });
}

function toCategoryDistributionItem(row: CategoryDistributionRow): CategoryDistributionItem {
  return {
    categoryName: row.category_name,
    biblioCount: toCount(row.biblio_count),
    copyCount: toCount(row.copy_count),
  };
}

/**
 * 馆藏概况与分类分布报表。
 * 空库时返回：四项计数 0、五种状态均 0 / `"0.0%"`、分类分布空数组（空态，不报错）。
 */
export function getCollectionReport(db: Database): CollectionReport {
  const summary: CollectionSummaryRow = getCollectionSummaryRow(db);
  const copyTotal = toCount(summary.copy_total);
  return {
    biblioTotal: toCount(summary.biblio_total),
    copyTotal,
    inLibraryCopyCount: toCount(summary.in_library_copy_count),
    availableCopyCount: toCount(summary.available_copy_count),
    statusDistribution: toStatusDistribution(listCopyStatusCountRows(db), copyTotal),
    categoryDistribution: listCategoryDistributionRows(db).map(toCategoryDistributionItem),
  };
}

/* ------------------------------------------------------------------ *
 * 表三：读者活跃度 Top 10
 * ------------------------------------------------------------------ */

function toReaderActivityItem(row: ReaderActivityRow, index: number): ReaderActivityItem {
  return {
    rank: index + 1,
    name: row.name,
    readerType: row.reader_type,
    // DEC-08：恒为 **** + 后 4 位（证件号恰为 4 位时输出 ****1234）
    cardNoMasked: maskCardNo(row.card_no_norm),
    loanCount: toCount(row.loan_count),
    currentLoanCount: toCount(row.current_loan_count),
  };
}

/**
 * 读者活跃度 Top 10（脱敏证件号；含已停用读者；并列按规范化证件号升序）。
 * 无借阅记录时返回 `{ items: [] }`（空态，不报错）。
 */
export function getReaderActivityReport(db: Database): ReaderActivityReport {
  const rows = listReaderActivityRows(db, RANK_LIMIT);
  return { items: rows.map(toReaderActivityItem) };
}

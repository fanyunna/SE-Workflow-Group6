/**
 * 读者端页面共用工具（T-13，写入范围 src/web/pages/reader）。
 *
 * 复用 adminShared 的展示层工具（同一套口径），并补充读者端值域常量与哈希构造；
 * 只做展示层转换与读取，不做任何业务判定（是否放行、错误文案一律取服务端返回值）。
 * 注意：本文件不是页面模块（文件名不以 R1..R6 开头、且为 .ts），不会被 router.tsx 的 glob 接入路由。
 */
import { asRecord, numberOf } from '../admin/adminShared';

export {
  asRecord,
  fieldError,
  freezeReasonsFrom,
  numberOf,
  queryBool,
  queryPositiveInt,
  queryText,
  recordsOf,
  statusToneClass,
  summaryEntries,
  textOf,
  type ServerRecord,
  type SummaryItem,
} from '../admin/adminShared';

/** 我的借阅状态筛选值域（与后端 LOAN_LIST_STATUSES 逐字一致；是否接受由服务端判定）。 */
export const READER_LOAN_STATUSES = ['在借', '已归还', '丢失结案', '逾期'] as const;

/** 我的预约状态筛选值域（与后端 RESERVATION_LIST_STATUSES 逐字一致；是否接受由服务端判定）。 */
export const READER_RESERVATION_STATUSES = ['排队中', '已到书待取', '已完成', '已取消', '已失效'] as const;

/** 站内通知类型（与后端 notification.type 的三类 CHECK 一致）。 */
export const NOTIFICATION_TYPES = ['预约到书', '到书副本变更', '预约失效'] as const;

/** 从任意值按别名取数字（取不到返回 null），供页面把服务端数值字段转文本。 */
export function numberOrSelf(record: unknown, keys: string[]): number | null {
  return numberOf(asRecord(record), keys);
}

/** 构造带 query 的哈希：空值（undefined / null / 空串）不拼入。 */
export function hashWith(
  path: string,
  params: Record<string, string | number | boolean | null | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.append(key, String(value));
  }
  const text = search.toString();
  return `#${path}${text === '' ? '' : `?${text}`}`;
}

/** 文本去空白；空串返回 undefined（用于可选查询参数）。 */
export function optionalText(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

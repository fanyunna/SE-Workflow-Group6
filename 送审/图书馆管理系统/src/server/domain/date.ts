/**
 * 自然日 +N 日期算术（DES-64、NFR-14、DES-97）。
 *
 * 约定：
 * - 输入/输出一律为 `YYYY-MM-DD` 日期字符串（服务端本地日历日，由 `clock.today()` 取得）。
 * - 全部按**自然日**推进（+N 口径：起始日计第 0 天、到期日当天 24:00 前有效），不作月/30 天折算；
 *   内部以 UTC 毫秒做整数天加减，避免夏令时/时区导致的跨日偏差。
 * - 业务公式：`due = addDays(loan_date, loan_days)`、`newDue = addDays(due, renew_days)`、
 *   `hold_deadline = addDays(ready_date, hold_days)`、`overdue = overdueDays(due_date, refDate)`（= max(0, ref − due)）。
 */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface DateParts {
  year: number;
  month: number;
  day: number;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/** 判断字符串是否为日历合法的 `YYYY-MM-DD` 日期。 */
export function isDateString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

/** 解析 `YYYY-MM-DD`；非法格式或非法日历日抛 RangeError。 */
export function parseDateParts(date: string): DateParts {
  const match = DATE_RE.exec(date);
  if (!match) throw new RangeError(`不是合法的日期字符串（应为 YYYY-MM-DD）：${String(date)}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isDateString(date)) throw new RangeError(`非法日历日：${date}`);
  return { year, month, day };
}

/** 日期字符串 → 自 1970-01-01 起的自然日序号（UTC 天，仅供本模块内部与测试使用）。 */
export function toEpochDay(date: string): number {
  const { year, month, day } = parseDateParts(date);
  return Math.round(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

/** 自 1970-01-01 起的自然日序号 → 日期字符串。 */
export function fromEpochDay(epochDay: number): string {
  if (!Number.isFinite(epochDay)) throw new RangeError(`非法的自然日序号：${String(epochDay)}`);
  const d = new Date(Math.trunc(epochDay) * MS_PER_DAY);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
}

/**
 * 自然日 +N：`addDays('2026-01-01', 30) === '2026-01-31'`。
 * `days` 可为负数（用于减天）；非整数按截断取整。
 */
export function addDays(date: string, days: number): string {
  if (!Number.isFinite(days)) throw new RangeError(`非法的天数：${String(days)}`);
  return fromEpochDay(toEpochDay(date) + Math.trunc(days));
}

/**
 * 自然日差：`diffDays(a, b) = a − b`（`a` 晚于 `b` 为正、早于为负）。
 * 示例：`diffDays('2026-02-01', '2026-01-31') === 1`；`diffDays('2026-03-02', '2026-01-31') === 30`。
 */
export function diffDays(a: string, b: string): number {
  return toEpochDay(a) - toEpochDay(b);
}

/**
  * 逾期天数：`overdueDays(dueDate, refDate) = max(0, refDate − dueDate)`（DES-64、DES-97）。
 * 应还日当天为 0，次日为 1；`refDate` 在借取 `clock.today()`，结案取结案日。
 */
export function overdueDays(dueDate: string, refDate: string): number {
  return Math.max(0, diffDays(refDate, dueDate));
}

/** 日期比较：返回 -1 / 0 / 1（`YYYY-MM-DD` 字典序即时间序）。 */
export function compareDates(a: string, b: string): number {
  const left = toEpochDay(a);
  const right = toEpochDay(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** `date <= limit`（含等号），用于 `today() <= hold_deadline` 判定。 */
export function isOnOrBefore(date: string, limit: string): boolean {
  return compareDates(date, limit) <= 0;
}

/** `date > limit`（严格大于），用于 `today() > due_date`（逾期）与 `today() > hold_deadline`（保留期已过）判定。 */
export function isAfter(date: string, limit: string): boolean {
  return compareDates(date, limit) > 0;
}

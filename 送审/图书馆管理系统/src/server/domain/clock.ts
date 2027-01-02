/**
 * 系统唯一时间来源（DES-64、NFR-19）。
 *
 * 约定：
 * - 业务层不得直接调用 `new Date()` / `Date.now()` 取时间，一律经由本模块：
 *   - `now()`   —— 当前时刻，ISO 8601 UTC 字符串（如 `2026-03-10T01:02:03.456Z`），用于 `*_at`、`locked_until`、`expires_at` 等时间戳列；
 *   - `today()` —— 服务端本地时区的日历日 `YYYY-MM-DD`，用于借出日、应还日、归还日、到书日、保留截止日等日期列与「当天日期」判定。
 * - 验收/测试可注入固定时钟：设置环境变量 `LIB_FIXED_NOW`（每次调用实时读取，可在测试内动态设置），
 *   支持 `YYYY-MM-DD`、`YYYY-MM-DDTHH:mm:ss`、带时区偏移或 `Z` 的 ISO 8601 字符串。
 *   仅给日期时，`today()` 直接返回该日期；`now()` 取该本地日历日 00:00:00。
 * - 时区口径：`today()` 取 `process.env.TZ` / 操作系统本地时区；生产部署前设置 `TZ`（见 config.ts / index.ts）。
 */

export const FIXED_NOW_ENV = 'LIB_FIXED_NOW';

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_PARTS_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function readFixedNow(): string | null {
  const raw = process.env[FIXED_NOW_ENV];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

/** 测试/验收注入固定时刻；传 null/undefined/'' 取消注入（等价于清除 `LIB_FIXED_NOW`）。 */
export function setFixedNow(value: string | null | undefined): void {
  if (value === null || value === undefined || value.trim() === '') {
    delete process.env[FIXED_NOW_ENV];
    return;
  }
  process.env[FIXED_NOW_ENV] = value.trim();
}

/** 读取当前注入的固定时刻；未注入时返回 null。 */
export function getFixedNow(): string | null {
  return readFixedNow();
}

/** 当前时刻对应的 Date（已应用 `LIB_FIXED_NOW` 注入）。 */
export function nowDate(): Date {
  const fixed = readFixedNow();
  if (fixed === null) return new Date();
  const dateOnly = DATE_ONLY_RE.exec(fixed);
  if (dateOnly) {
    // 仅给日期时按本地日历日 00:00:00 处理，避免 `new Date('YYYY-MM-DD')` 按 UTC 解析导致本地日历日偏移
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 0, 0, 0, 0);
  }
  const parsed = new Date(fixed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`环境变量 ${FIXED_NOW_ENV} 不是合法时间：${fixed}`);
  }
  return parsed;
}

/** 当前时刻：ISO 8601 UTC 字符串（时间戳列统一格式）。 */
export function now(): string {
  return nowDate().toISOString();
}

/** 服务端本地时区的「当天日期」：`YYYY-MM-DD`（日期列统一格式）。 */
export function today(): string {
  const fixed = readFixedNow();
  if (fixed !== null) {
    const dateOnly = DATE_ONLY_RE.exec(fixed);
    if (dateOnly) return fixed;
  }
  return formatLocalDate(nowDate());
}

/** 把 Date 格式化为本地日历日 `YYYY-MM-DD`（仅供 clock / 测试使用）。 */
export function formatLocalDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 当前时刻 + N 分钟（ISO 8601 UTC），用于登录锁定 15 分钟、会话过期等时间戳计算。 */
export function nowPlusMinutes(minutes: number): string {
  return new Date(nowDate().getTime() + Math.trunc(minutes) * 60_000).toISOString();
}

/** 当前时刻 + N 秒（ISO 8601 UTC）。 */
export function nowPlusSeconds(seconds: number): string {
  return new Date(nowDate().getTime() + Math.trunc(seconds) * 1000).toISOString();
}

/** 判断字符串是否为合法 `YYYY-MM-DD` 日期（格式 + 日历合法性），供 date.ts / 校验复用。 */
export function isValidDateString(value: string): boolean {
  const match = DATE_PARTS_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

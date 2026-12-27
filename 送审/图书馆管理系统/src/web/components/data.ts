/**
 * 数据读取小工具：服务端返回的实体字段以 camelCase 为准，但不同任务交付时间不同，
 * 页面用这些函数做「容错读取 + 占位展示」（— 表示服务端未返回该字段），
 * 只做展示格式化，不做业务判定（业务判定一律以服务端为准）。
 */
export type Loose = Record<string, unknown>;

export function isRecord(value: unknown): value is Loose {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function asRecord(value: unknown): Loose {
  return isRecord(value) ? value : {};
}

export function fieldRaw(source: unknown, key: string): unknown {
  return isRecord(source) ? source[key] : undefined;
}

/** 文本字段：字符串原样（去首尾空白），数字转字符串，布尔 →「是 / 否」，空值 → fallback（默认「—」）。 */
export function fieldText(source: unknown, key: string, fallback = '—'): string {
  const value = fieldRaw(source, key);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? fallback : trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? '是' : '否';
  return fallback;
}

/** 数值字段：数字原样，数字字符串可转，其余 → fallback（默认 0）。 */
export function fieldNumber(source: unknown, key: string, fallback = 0): number {
  const value = fieldRaw(source, key);
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/** 布尔字段：true / 1 / '1' / 'true' 视为 true，其余按 fallback。 */
export function fieldBool(source: unknown, key: string, fallback = false): boolean {
  const value = fieldRaw(source, key);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === '1') return true;
    if (text === 'false' || text === '0') return false;
  }
  return fallback;
}

/** 数组字段：不是数组时返回空数组。 */
export function fieldArray<T = unknown>(source: unknown, key: string): T[] {
  const value = fieldRaw(source, key);
  return Array.isArray(value) ? (value as T[]) : [];
}

/** 依次尝试多个字段名，返回第一个非空文本（后端字段名变动时的兜底）。 */
export function pickFirstText(source: unknown, keys: string[], fallback = '—'): string {
  for (const key of keys) {
    const text = fieldText(source, key, '');
    if (text !== '') return text;
  }
  return fallback;
}

/** 时间戳展示：ISO 8601 → 本地 `YYYY-MM-DD HH:mm`；无法解析时原样返回。 */
export function formatDateTime(value: unknown, fallback = '—'): string {
  if (typeof value !== 'string' || value.trim() === '') return fallback;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 日期展示：`YYYY-MM-DD` 原样返回（服务端本地日历日），空值 → fallback。 */
export function formatDate(value: unknown, fallback = '—'): string {
  if (typeof value !== 'string' || value.trim() === '') return fallback;
  return value.trim();
}

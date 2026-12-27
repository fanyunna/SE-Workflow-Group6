/**
 * 规则参数边界、快照取值与可借副本口径（REQ-13、REQ-15、REQ-17、REQ-20、REQ-22、REQ-26、REQ-27；DES-32、DES-64、DES-97）。
 *
 * 纯函数模块：不查库、不取时间（日期运算调用 `domain/date.ts`，时间由调用方传入）。
 * 边界与 `schema.sql` 的 CHECK 约束**逐项一致**（测试校验）：
 * - `loan_limit` 1–100 册；`loan_days` 1–365 天；`max_renew` 0–10 次；
 *   `renew_days` 1–365 天；`reserve_limit` 0–20 册；`hold_days` 1–30 天；
 * - 全局 `fine_unit_fen`（逾期日罚款单价）1–1000 分/册/天，初始 10。
 * 越界或非整数一律拒绝 → `AppError('E_PARAM_RANGE', 'DEFAULT', { 参数名称, 约束 }, { field })`。
 *
 * 口径提示（NFR-15、DES-32）：`reader_type` 与六项参数组成带版本规则快照——借阅写入 `snap_loan_days /
 * snap_max_renew / snap_renew_days / remaining_renew`，预约写入 `snap_hold_days`，罚款写入 `snap_unit_fen`；
 * 快照列一经写入不再随规则参数修改而变化。本模块的 `loanSnapshot` / `reservationSnapshot` /
 * `computeDueDate` / `computeRenewedDueDate` / `computeHoldDeadline` 即这些取值的唯一实现。
 */

import { AppError } from '../errors';
import { addDays, isAfter, overdueDays as overdueDaysBetween } from './date';
import type { CopyDamageFlag, CopyStatus, ReaderType } from './states';

/* ------------------------------------------------------------------ *
 * 1. 参数边界（与 schema.sql 的 CHECK 逐项一致）
 * ------------------------------------------------------------------ */

/** 六项读者类型规则参数名。 */
export const RULE_PARAM_FIELDS = ['loan_limit', 'loan_days', 'max_renew', 'renew_days', 'reserve_limit', 'hold_days'] as const;
export type RuleParamField = (typeof RULE_PARAM_FIELDS)[number];

/** 可校验的参数名（六项规则参数 + 全局日罚款单价）。 */
export type ParamField = RuleParamField | 'fine_unit_fen';

/** 参数取值（六项规则参数）。 */
export type RuleParamValues = Record<RuleParamField, number>;

/** 单个参数的边界定义。 */
export interface ParamBound {
  field: ParamField;
  /** 中文参数名（表 A-3 `{参数名称}`） */
  label: string;
  min: number;
  max: number;
  unit: string;
  /** 表 A-3 `{约束}` 文本，如 `整数 1–100 册` */
  constraint: string;
}

function bound(field: ParamField, label: string, min: number, max: number, unit: string): ParamBound {
  return Object.freeze({ field, label, min, max, unit, constraint: `整数 ${min}–${max} ${unit}` });
}

/** 全部参数的边界表（键 = 参数名）。 */
export const PARAM_BOUNDS: Readonly<Record<ParamField, ParamBound>> = Object.freeze({
  loan_limit: bound('loan_limit', '借阅上限', 1, 100, '册'),
  loan_days: bound('loan_days', '借期天数', 1, 365, '天'),
  max_renew: bound('max_renew', '续借次数上限', 0, 10, '次'),
  renew_days: bound('renew_days', '每次续借天数', 1, 365, '天'),
  reserve_limit: bound('reserve_limit', '预约上限', 0, 20, '册'),
  hold_days: bound('hold_days', '到书保留天数', 1, 30, '天'),
  fine_unit_fen: bound('fine_unit_fen', '逾期日罚款单价', 1, 1000, '分/册/天'),
});

/** 乱序数组（六项规则参数的固定展示 / 校验顺序）。 */
export const PARAM_BOUND_LIST: readonly ParamBound[] = Object.freeze(RULE_PARAM_FIELDS.map((f) => PARAM_BOUNDS[f]));

/** 取某参数的边界定义；未知参数名返回 `undefined`。 */
export function findParamBound(field: string): ParamBound | undefined {
  return (PARAM_BOUNDS as Record<string, ParamBound | undefined>)[field];
}

/** 单项参数的校验结果。 */
export type ParamCheck =
  | { ok: true; field: ParamField; value: number }
  | { ok: false; field: ParamField; error: AppError };

/**
 * 校验单个参数取值：必须是整数且落在 `[min, max]` 内（不接受字符串、小数（含 `1.0` 以外的浮点）、NaN、Infinity）。
 * 失败返回 `AppError('E_PARAM_RANGE', 'DEFAULT', { 参数名称, 约束 }, { field })`。
 */
export function checkParamValue(field: ParamField, value: unknown): ParamCheck {
  const b = PARAM_BOUNDS[field];
  if (!b) {
    throw new Error(`未知参数名：${String(field)}`);
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < b.min || value > b.max) {
    return {
      ok: false,
      field,
      error: new AppError('E_PARAM_RANGE', 'DEFAULT', { 参数名称: b.label, 约束: b.constraint }, { field }),
    };
  }
  return { ok: true, field, value };
}

/** 校验单个参数，非法直接抛 `AppError('E_PARAM_RANGE', …)`；合法返回数值。 */
export function assertParamValue(field: ParamField, value: unknown): number {
  const result = checkParamValue(field, value);
  if (!result.ok) throw result.error;
  return result.value;
}

/** 批量校验结果（`errors` 按字段顺序，全部字段级定位）。 */
export type ParamBatchCheck =
  | { ok: true; value: RuleParamValues }
  | { ok: false; errors: AppError[]; fields: RuleParamField[] };

/** 校验整组六项规则参数（表单保存用；逐字段定位，返回全部错误）。 */
export function validateRuleParamInput(input: Partial<Record<RuleParamField, unknown>>): ParamBatchCheck {
  const errors: AppError[] = [];
  const fields: RuleParamField[] = [];
  const value = {} as RuleParamValues;
  for (const field of RULE_PARAM_FIELDS) {
    const result = checkParamValue(field, input[field]);
    if (!result.ok) {
      errors.push(result.error);
      fields.push(field);
    } else {
      value[field] = result.value;
    }
  }
  if (errors.length > 0) return { ok: false, errors, fields };
  return { ok: true, value };
}

/** 校验并转换整组六项规则参数；有非法值则抛首个 `AppError`。 */
export function assertRuleParamInput(input: Partial<Record<RuleParamField, unknown>>): RuleParamValues {
  const result = validateRuleParamInput(input);
  if (!result.ok) throw result.errors[0];
  return result.value;
}

/** 校验全局逾期日罚款单价（分/册/天，1–1000 整数）。 */
export function checkFineUnitFen(value: unknown): ParamCheck {
  return checkParamValue('fine_unit_fen', value);
}

/** 校验全局逾期日罚款单价，非法抛 `AppError`，合法返回数值。 */
export function assertFineUnitFen(value: unknown): number {
  return assertParamValue('fine_unit_fen', value);
}

/* ------------------------------------------------------------------ *
 * 2. 初始化默认值（与 seed.ts 的初始写入一致；REQ-13）
 * ------------------------------------------------------------------ */

/** 三类读者默认规则参数（学生 10/30/1/30/3/3；教师 20/60/2/30/5/5；其他读者 5/15/1/15/2/3）。 */
export const DEFAULT_RULE_PARAMS: Readonly<Record<ReaderType, Readonly<RuleParamValues>>> = Object.freeze({
  学生: Object.freeze({ loan_limit: 10, loan_days: 30, max_renew: 1, renew_days: 30, reserve_limit: 3, hold_days: 3 }),
  教师: Object.freeze({ loan_limit: 20, loan_days: 60, max_renew: 2, renew_days: 30, reserve_limit: 5, hold_days: 5 }),
  其他读者: Object.freeze({ loan_limit: 5, loan_days: 15, max_renew: 1, renew_days: 15, reserve_limit: 2, hold_days: 3 }),
});

/** 默认逾期日罚款单价（分/册/天）：10 分 = 0.10 元。 */
export const DEFAULT_FINE_UNIT_FEN = 10;

/* ------------------------------------------------------------------ *
 * 3. 快照取值与日期运算
 * ------------------------------------------------------------------ */

/** 借阅快照：借出瞬间把规则参数固化到借阅记录（`loan.snap_*` / `remaining_renew`）。 */
export interface LoanSnapshot {
  snap_loan_days: number;
  snap_max_renew: number;
  snap_renew_days: number;
  remaining_renew: number;
  renewed_count: number;
}

/** 由当前规则参数生成借阅快照（新借阅：`remaining_renew = snap_max_renew`、`renewed_count = 0`）。 */
export function loanSnapshot(
  param: Pick<RuleParamValues, 'loan_days' | 'max_renew' | 'renew_days'>,
): LoanSnapshot {
  return {
    snap_loan_days: param.loan_days,
    snap_max_renew: param.max_renew,
    snap_renew_days: param.renew_days,
    remaining_renew: param.max_renew,
    renewed_count: 0,
  };
}

/** 应还日 = 借出日 + 快照借期天数（自然日，DES-64）。 */
export function computeDueDate(loanDate: string, snapLoanDays: number): string {
  return addDays(loanDate, snapLoanDays);
}

/** 续借后新应还日 = 当前应还日 + 快照每次续借天数（在**当前应还日**上加，不是在借出日上加）。 */
export function computeRenewedDueDate(dueDate: string, snapRenewDays: number): string {
  return addDays(dueDate, snapRenewDays);
}

/** 预约快照：预约创建瞬间固化到 `reservation.snap_hold_days`。 */
export interface ReservationSnapshot {
  snap_hold_days: number;
}

/** 由当前规则参数生成预约快照。 */
export function reservationSnapshot(param: Pick<RuleParamValues, 'hold_days'>): ReservationSnapshot {
  return { snap_hold_days: param.hold_days };
}

/** 保留截止日 = 到书日 + 快照保留天数（自然日）；`today() <= hold_deadline` 有效，`today() > hold_deadline` 视为到期未取。 */
export function computeHoldDeadline(readyDate: string, snapHoldDays: number): string {
  return addDays(readyDate, snapHoldDays);
}

/** 逾期天数 = `max(0, refDate − dueDate)`（应还日当天为 0，次日起算 1）。 */
export function computeOverdueDays(dueDate: string, refDate: string): number {
  return overdueDaysBetween(dueDate, refDate);
}

/** 罚款金额（分）= 逾期天数 × 单价（分/册/天）；逾期 0 天 → 0 分（不产生罚款）。 */
export function computeFineFen(overdueDays: number, unitFen: number): number {
  if (!Number.isInteger(overdueDays) || overdueDays < 0) {
    throw new RangeError(`逾期天数必须是非负整数，收到：${String(overdueDays)}`);
  }
  if (!Number.isInteger(unitFen) || unitFen < 1) {
    throw new RangeError(`罚款单价必须是正整数（分），收到：${String(unitFen)}`);
  }
  return overdueDays * unitFen;
}

/** 分 → 元文本（两位小数）：`30 → '0.30'`、`1234 → '12.34'`。 */
export function formatYuan(fen: number): string {
  return (Math.trunc(fen) / 100).toFixed(2);
}

/* ------------------------------------------------------------------ *
 * 4. 可借副本口径与预约资格判定
 * ------------------------------------------------------------------ */

/** 判定可借 / 可预约所需的副本字段。 */
export interface CopyShape {
  status: CopyStatus;
  damage_flag: CopyDamageFlag;
}

/**
 * 可借副本口径（REQ-15、REQ-20 规则④、REQ-11 检索「可借数量」）：
 * `status === '在馆'` **且** `damage_flag !== '未处理'`。
 * 说明：损坏未处理的副本即使状态仍为「在馆」（如归还时登记损坏但落入在馆）也不计入可借；
 * 已处理（`已处理`）或无损（`无`）不妨碍借出。
 */
export function isAvailableCopy(copy: CopyShape): boolean {
  return copy.status === '在馆' && copy.damage_flag !== '未处理';
}

/** 统计可借副本数（口径同 `isAvailableCopy`）。 */
export function countAvailableCopies(copies: readonly CopyShape[]): number {
  let count = 0;
  for (const copy of copies) {
    if (isAvailableCopy(copy)) count += 1;
  }
  return count;
}

/** 是否存在可借副本（预约下单校验④：存在则不允预约 → `E_RESERVATION_NOT_ALLOWED/AVAILABLE_COPY_EXISTS`）。 */
export function hasAvailableCopy(copies: readonly CopyShape[]): boolean {
  return countAvailableCopies(copies) > 0;
}

/** 损坏未处理的副本数（读者侧冻结判定 `unhandledDamageCount` 的取数口径）。 */
export function countUnhandledDamageCopies(copies: readonly CopyShape[]): number {
  let count = 0;
  for (const copy of copies) {
    if (copy.damage_flag === '未处理') count += 1;
  }
  return count;
}

/** 预约上限判定：`activeReservationCount >= reserveLimit` 即达到上限（`reserve_limit` 可为 0）。 */
export function isReservationLimitReached(activeReservationCount: number, reserveLimit: number): boolean {
  return activeReservationCount >= reserveLimit;
}

/** 借阅上限判定：`openLoanCount >= loanLimit` 即达到上限。 */
export function isLoanLimitReached(openLoanCount: number, loanLimit: number): boolean {
  return openLoanCount >= loanLimit;
}

/** 续借次数判定：`remainingRenew <= 0` 即用尽（`max_renew` 可为 0，表示不可续借）。 */
export function isRenewQuotaExhausted(remainingRenew: number): boolean {
  return remainingRenew <= 0;
}

/** 是否处于逾期：`today() > due_date`（应还日当天不算逾期）。 */
export function isLoanOverdue(dueDate: string, refDate: string): boolean {
  return isAfter(refDate, dueDate);
}

/** 保留期是否已过：`today() > hold_deadline`（截止日当天仍有效）。 */
export function isHoldExpired(holdDeadline: string, refDate: string): boolean {
  return isAfter(refDate, holdDeadline);
}

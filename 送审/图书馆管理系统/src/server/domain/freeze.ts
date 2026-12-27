/**
 * 冻结三条件（REQ-15 规则⑤、REQ-17、REQ-26；DEC-04；表 A-3）。
 *
 * 冻结判定是纯函数：入参是调用方查好的事实计数 / 金额（分），本模块不查库、不取时间。
 * 三条件按**固定顺序** 逾期 → 欠费 → 损坏 取**首个**原因码（表 A-3 / DES-34 校验顺序）：
 * 1. 存在逾期未还 → `E_FROZEN_OVERDUE`
 * 2. 存在未核销罚款（`待缴` 金额合计 > 0）→ `E_FROZEN_FINE`（`{金额}` = 元，两位小数）
 * 3. 存在损坏未处理 → `E_FROZEN_DAMAGE`
 * 多条同时命中时对外只报首个码，并在 `details.freezeReasons` 附全部命中码（便于排查与前端提示）。
 *
 * 冻结拦截范围（REQ-15/REQ-17/REQ-20/REQ-22）：借出、续借、预约下单 → 拦截；
 * **预约取书不查冻结**（DES-34 取书校验顺序明确不含冻结），因此取书流程不得调用 `assertNotFrozen`。
 */

import { AppError } from '../errors';
import type { ReasonCode } from '../messages';

/** 冻结原因码（表 A-1 的三个冻结码，固定顺序 逾期 → 欠费 → 损坏）。 */
export const FREEZE_CODES = ['E_FROZEN_OVERDUE', 'E_FROZEN_FINE', 'E_FROZEN_DAMAGE'] as const;
export type FreezeCode = (typeof FREEZE_CODES)[number];

/** 冻结原因码的固定求值顺序：逾期 → 欠费 → 损坏。 */
export const FREEZE_ORDER: readonly FreezeCode[] = Object.freeze([...FREEZE_CODES]);

/** 冻结判定所需事实（由调用方按当前 `today()` 与库内数据查出）。 */
export interface FreezeFacts {
  /** 当前未结（`在借`）且已逾期（`today() > due_date`）的借阅笔数 */
  overdueLoanCount: number;
  /** 未核销（`待缴`）罚款金额合计，单位：分 */
  unpaidFineFen: number;
  /** 损坏标记为 `未处理` 的副本数（该读者经手的借阅 / 归还损坏未处理） */
  unhandledDamageCount: number;
}

/** 冻结判定结果。 */
export interface FreezeEvaluation {
  /** 是否被冻结（任一条件命中） */
  frozen: boolean;
  /** 首个命中的原因码（按 逾期 → 欠费 → 损坏 顺序）；未冻结为 null */
  first: FreezeCode | null;
  /** 全部命中原因码（按固定顺序）；未冻结为空数组 */
  all: readonly FreezeCode[];
}

function assertNonNegativeCount(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} 必须是非负数字，收到：${String(value)}`);
  }
}

/** 规范化事实：缺失字段按 0 处理（便于 service 只查需要的项），并校验非负。 */
export function normalizeFreezeFacts(facts: Partial<FreezeFacts>): FreezeFacts {
  const overdueLoanCount = Math.trunc(facts.overdueLoanCount ?? 0);
  const unpaidFineFen = Math.trunc(facts.unpaidFineFen ?? 0);
  const unhandledDamageCount = Math.trunc(facts.unhandledDamageCount ?? 0);
  assertNonNegativeCount('overdueLoanCount', overdueLoanCount);
  assertNonNegativeCount('unpaidFineFen', unpaidFineFen);
  assertNonNegativeCount('unhandledDamageCount', unhandledDamageCount);
  return { overdueLoanCount, unpaidFineFen, unhandledDamageCount };
}

/** 判定冻结：返回全部命中原因码（按 逾期 → 欠费 → 损坏）与首个命中码。 */
export function evaluateFreeze(facts: Partial<FreezeFacts>): FreezeEvaluation {
  const { overdueLoanCount, unpaidFineFen, unhandledDamageCount } = normalizeFreezeFacts(facts);
  const all: FreezeCode[] = [];
  if (overdueLoanCount > 0) all.push('E_FROZEN_OVERDUE');
  if (unpaidFineFen > 0) all.push('E_FROZEN_FINE');
  if (unhandledDamageCount > 0) all.push('E_FROZEN_DAMAGE');
  return { frozen: all.length > 0, first: all[0] ?? null, all: Object.freeze(all) };
}

/** 首个命中的冻结原因码（未冻结返回 null）。 */
export function firstFreezeCode(facts: Partial<FreezeFacts>): FreezeCode | null {
  return evaluateFreeze(facts).first;
}

/** 分 → 元文本（两位小数）：`30 → '0.30'`、`100 → '1.00'`。 */
export function formatFineYuan(fen: number): string {
  const safe = Number.isFinite(fen) ? Math.trunc(fen) : 0;
  return (safe / 100).toFixed(2);
}

/**
 * 冻结拦截 → `AppError`；未冻结返回 `null`。
 * - 原因码 = 首个命中码（逾期 → 欠费 → 损坏）；
 * - `details.freezeReasons` = 全部命中码；
 * - `E_FROZEN_FINE` 的模板参数 `{金额}` = 未核销罚款合计（元，两位小数）。
 */
export function freezeError(facts: Partial<FreezeFacts>): AppError | null {
  const normalized = normalizeFreezeFacts(facts);
  const evaluation = evaluateFreeze(normalized);
  if (!evaluation.frozen || evaluation.first === null) return null;
  return new AppError(evaluation.first, 'DEFAULT', { 金额: formatFineYuan(normalized.unpaidFineFen) }, {
    details: { freezeReasons: [...evaluation.all] },
  });
}

/** 冻结拦截直接抛 `AppError`（借出 / 续借 / 预约下单前调用；取书不得调用）。 */
export function assertNotFrozen(facts: Partial<FreezeFacts>): void {
  const error = freezeError(facts);
  if (error) throw error;
}

/** 冻结码是否属于三冻结码（供测试与序列化校验）。 */
export function isFreezeCode(value: unknown): value is FreezeCode {
  return typeof value === 'string' && (FREEZE_CODES as readonly string[]).includes(value);
}

/** 冻结码对应的原因码集合（便于断言 `AppError.code` 属于冻结码）。 */
export const FREEZE_CODE_SET: ReadonlySet<ReasonCode> = new Set<ReasonCode>(FREEZE_CODES);

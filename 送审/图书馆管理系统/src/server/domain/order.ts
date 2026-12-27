/**
 * 固定校验顺序（DES-34、DES-35、DES-36；上游 7.3 示例 1–7）。
 *
 * 借出 / 续借 / 预约下单 / 取书四类动作的校验**必须按固定顺序短路**：任一环节失败即返回该环节的原因码，
 * 不再执行后续校验（校验顺序决定同时命中多个问题时对外报告哪一个码，也是服务层事务内写序的依据）。
 *
 * 顺序总览（与 DES-34/35/36 一致）：
 * - 借出（5 步）：读者存在 → 账号正常 → 冻结（逾期→欠费→损坏，取首个）→ 借阅上限 → 副本可借（含被他人预约保留）
 * - 续借（7 步）：借阅存在 → 归属 → 未结清 → 账号正常 → 冻结 → 书目无有效预约 → 续借次数未用尽
 * - 预约下单（6 步）：账号正常 → 冻结 → 预约上限 → 无可借副本 → 未重复预约 → 未在借该书
  * - 取书（7 步）：读者存在 → 账号正常 → 预约存在 → 预约已到书待取 → 未过保留期 → 取书副本 = 锁定副本
 *   → 借阅上限；**取书不查冻结**（DES-34 取书校验顺序不含冻结）
 *
 * 本模块只声明顺序与失败码，具体求值由 service 提供（在事务内读取当前数据并构造 `AppError`）。
 */

import type { AppError } from '../errors';
import type { ReasonCode } from '../messages';
import { FREEZE_CODES } from './freeze';

/** 校验环节定义：`step` 为步骤标识，`failureCodes` 为该环节可能报告的原因码（按可能性列出）。 */
export interface CheckStep<Step extends string = string> {
  readonly step: Step;
  readonly label: string;
  readonly failureCodes: readonly ReasonCode[];
}

/* ------------------------------------------------------------------ *
 * 1. 借出（DES-34）
 * ------------------------------------------------------------------ */

export const LOAN_CHECK_ORDER = [
  'READER_EXISTS',
  'READER_ACTIVE',
  'FREEZE',
  'LOAN_LIMIT',
  'COPY_AVAILABLE',
] as const;
export type LoanCheckStep = (typeof LOAN_CHECK_ORDER)[number];

export const LOAN_CHECK_STEPS: readonly CheckStep<LoanCheckStep>[] = Object.freeze([
  {
    step: 'READER_EXISTS',
    label: '读者存在（按 card_no_norm 规范化查询）',
    failureCodes: ['E_NOT_FOUND'] as const,
  },
  {
    step: 'READER_ACTIVE',
    label: '读者账号正常（非停用）',
    failureCodes: ['E_ACCOUNT_DISABLED'] as const,
  },
  {
    step: 'FREEZE',
    label: '冻结校验（逾期→欠费→损坏，取首个命中码）',
    failureCodes: FREEZE_CODES,
  },
  {
    step: 'LOAN_LIMIT',
    label: '借阅上限（在借数 < loan_limit）',
    failureCodes: ['E_LOAN_LIMIT'] as const,
  },
  {
    step: 'COPY_AVAILABLE',
    label: '副本可借（在馆且损坏非未处理；被他人预约保留单独提示）',
    failureCodes: ['E_COPY_NOT_AVAILABLE'] as const,
  },
]);

/* ------------------------------------------------------------------ *
 * 2. 续借（DES-34）
 * ------------------------------------------------------------------ */

export const RENEW_CHECK_ORDER = [
  'LOAN_EXISTS',
  'LOAN_OWNER',
  'LOAN_OPEN',
  'READER_ACTIVE',
  'FREEZE',
  'NO_ACTIVE_RESERVATION',
  'RENEW_QUOTA',
] as const;
export type RenewCheckStep = (typeof RENEW_CHECK_ORDER)[number];

export const RENEW_CHECK_STEPS: readonly CheckStep<RenewCheckStep>[] = Object.freeze([
  { step: 'LOAN_EXISTS', label: '借阅记录存在', failureCodes: ['E_NOT_FOUND'] as const },
  { step: 'LOAN_OWNER', label: '借阅记录归属当前读者', failureCodes: ['E_FORBIDDEN'] as const },
  { step: 'LOAN_OPEN', label: '借阅记录未结清（close_type = 在借）', failureCodes: ['E_INVALID_STATE'] as const },
  { step: 'READER_ACTIVE', label: '读者账号正常（非停用）', failureCodes: ['E_ACCOUNT_DISABLED'] as const },
  {
    step: 'FREEZE',
    label: '冻结校验（逾期→欠费→损坏，取首个命中码）',
    failureCodes: FREEZE_CODES,
  },
  {
    step: 'NO_ACTIVE_RESERVATION',
    label: '书目无有效预约（排队中 / 已到书待取）',
    failureCodes: ['E_RENEW_RESERVED'] as const,
  },
  {
    step: 'RENEW_QUOTA',
    label: '剩余续借次数 > 0',
    failureCodes: ['E_RENEW_LIMIT'] as const,
  },
]);

/* ------------------------------------------------------------------ *
 * 3. 预约下单（DES-35）
 * ------------------------------------------------------------------ */

export const RESERVATION_CHECK_ORDER = [
  'READER_ACTIVE',
  'FREEZE',
  'RESERVATION_LIMIT',
  'NO_AVAILABLE_COPY',
  'NOT_DUPLICATE',
  'NOT_BORROWED',
] as const;
export type ReservationCheckStep = (typeof RESERVATION_CHECK_ORDER)[number];

export const RESERVATION_CHECK_STEPS: readonly CheckStep<ReservationCheckStep>[] = Object.freeze([
  { step: 'READER_ACTIVE', label: '读者账号正常（非停用）', failureCodes: ['E_ACCOUNT_DISABLED'] as const },
  {
    step: 'FREEZE',
    label: '冻结校验（逾期→欠费→损坏，取首个命中码）',
    failureCodes: FREEZE_CODES,
  },
  {
    step: 'RESERVATION_LIMIT',
    label: '预约上限（有效预约数 < reserve_limit）',
    failureCodes: ['E_RESERVATION_LIMIT'] as const,
  },
  {
    step: 'NO_AVAILABLE_COPY',
    label: '该书目无可借副本（可借数 = 0）',
    failureCodes: ['E_RESERVATION_NOT_ALLOWED'] as const,
  },
  {
    step: 'NOT_DUPLICATE',
    label: '未重复预约（同一读者同一书目无有效预约）',
    failureCodes: ['E_RESERVATION_DUPLICATE'] as const,
  },
  {
    step: 'NOT_BORROWED',
    label: '未在借该书（本人无该书未结借阅）',
    failureCodes: ['E_RESERVATION_NOT_ALLOWED'] as const,
  },
]);

/* ------------------------------------------------------------------ *
 * 4. 取书（DES-34 / DES-36）
 * ------------------------------------------------------------------ */

export const PICKUP_CHECK_ORDER = [
  'READER_EXISTS',
  'READER_ACTIVE',
  'RESERVATION_EXISTS',
  'RESERVATION_READY',
  'HOLD_NOT_EXPIRED',
  'COPY_IS_LOCKED',
  'LOAN_LIMIT',
] as const;
export type PickupCheckStep = (typeof PICKUP_CHECK_ORDER)[number];

export const PICKUP_CHECK_STEPS: readonly CheckStep<PickupCheckStep>[] = Object.freeze([
  { step: 'READER_EXISTS', label: '读者存在', failureCodes: ['E_NOT_FOUND'] as const },
  { step: 'READER_ACTIVE', label: '读者账号正常（非停用）', failureCodes: ['E_ACCOUNT_DISABLED'] as const },
  { step: 'RESERVATION_EXISTS', label: '预约存在', failureCodes: ['E_NOT_FOUND'] as const },
  {
    step: 'RESERVATION_READY',
    label: '预约已到书待取（排队中 → E_HOLD_NOT_READY；终态 → E_INVALID_STATE）',
    failureCodes: ['E_HOLD_NOT_READY', 'E_INVALID_STATE'] as const,
  },
  {
    step: 'HOLD_NOT_EXPIRED',
    label: '未过保留期（today() <= hold_deadline）',
    failureCodes: ['E_HOLD_EXPIRED'] as const,
  },
  {
    step: 'COPY_IS_LOCKED',
    label: '取书副本 = 该预约的锁定副本',
    failureCodes: ['E_INVALID_STATE'] as const,
  },
  { step: 'LOAN_LIMIT', label: '借阅上限（在借数 < loan_limit）', failureCodes: ['E_LOAN_LIMIT'] as const },
]);

/* ------------------------------------------------------------------ *
 * 5. 顺序与失败码索引
 * ------------------------------------------------------------------ */

/** 四类动作 → 校验顺序（步骤标识列表，唯一顺序来源）。 */
export const CHECK_ORDERS = Object.freeze({
  loan: LOAN_CHECK_ORDER,
  renew: RENEW_CHECK_ORDER,
  reservation: RESERVATION_CHECK_ORDER,
  pickup: PICKUP_CHECK_ORDER,
});

/** 四类动作。 */
export type CheckAction = keyof typeof CHECK_ORDERS;

/** 四类动作 → 校验环节完整定义。 */
export const CHECK_STEPS_BY_ACTION: Readonly<Record<CheckAction, readonly CheckStep[]>> = Object.freeze({
  loan: LOAN_CHECK_STEPS,
  renew: RENEW_CHECK_STEPS,
  reservation: RESERVATION_CHECK_STEPS,
  pickup: PICKUP_CHECK_STEPS,
});

/**
 * 哪些动作**不查冻结**：取书（DES-34 取书校验顺序不含冻结；冻结只拦借出 / 续借 / 预约下单）。
 * 服务层在取书流程中不得因冻结拒绝取书。
 */
export const ACTIONS_WITHOUT_FREEZE_CHECK: readonly CheckAction[] = Object.freeze(['pickup'] as const);

/** 该动作的校验顺序中是否包含冻结环节。 */
export function checksFreeze(action: CheckAction): boolean {
  return !ACTIONS_WITHOUT_FREEZE_CHECK.includes(action);
}

/** 取某动作的校验顺序（步骤标识列表）。 */
export function checkOrderOf(action: CheckAction): readonly string[] {
  return CHECK_ORDERS[action];
}

/** 取某动作的校验环节完整定义。 */
export function checkStepsOf(action: CheckAction): readonly CheckStep[] {
  return CHECK_STEPS_BY_ACTION[action];
}

/** 取某动作中某环节的定义（找不到返回 `undefined`）。 */
export function findCheckStep(action: CheckAction, step: string): CheckStep | undefined {
  return CHECK_STEPS_BY_ACTION[action].find((item) => item.step === step);
}

/**
 * 某动作的全部可能失败码（按环节顺序、去重）——用于验收「该动作可能报告的原因码范围」。
 */
export function possibleFailureCodes(action: CheckAction): readonly ReasonCode[] {
  const codes: ReasonCode[] = [];
  for (const item of CHECK_STEPS_BY_ACTION[action]) {
    for (const code of item.failureCodes) {
      if (!codes.includes(code)) codes.push(code);
    }
  }
  return codes;
}

/* ------------------------------------------------------------------ *
 * 6. 顺序执行器（短路求值）
 * ------------------------------------------------------------------ */

/** 单个环节的求值器：通过返回 `null`；失败返回对应 `AppError`。 */
export type StepEvaluator = () => AppError | null;

/** 按步骤定义生成「步骤标识 → 求值器」的完整映射（类型强制每步都要有求值器）。 */
export type EvaluatorMap<Step extends string> = Record<Step, StepEvaluator>;

/** 顺序执行结果：首个失败环节与错误；全部通过为 `null`。 */
export interface OrderFailure<Step extends string> {
  step: Step;
  error: AppError;
}

/**
 * 按固定顺序短路执行校验：遇到首个返回非 `null` 错误的环节即停止并返回 `{ step, error }`。
 * 调用方必须按 `order` 常量给出的完整步骤提供求值器（缺步骤由类型阻止；运行时缺键则抛错）。
 *
 * @example
 * const failure = runOrderChecks(LOAN_CHECK_ORDER, {
 *   READER_EXISTS: () => (reader ? null : notFoundError('读者')),
 *   READER_ACTIVE: () => (reader.status === '正常' ? null : new AppError('E_ACCOUNT_DISABLED')),
 *   FREEZE: () => freezeError(readerFacts),
 *   LOAN_LIMIT: () => (isLoanLimitReached(openCount, param.loan_limit) ? new AppError('E_LOAN_LIMIT', 'DEFAULT', { 上限: param.loan_limit }) : null),
 *   COPY_AVAILABLE: () => copyAvailableError,
 * });
 * if (failure) throw failure.error;
 */
export function runOrderChecks<const Steps extends readonly string[]>(
  order: Steps,
  evaluators: EvaluatorMap<Steps[number]>,
): OrderFailure<Steps[number]> | null {
  for (const step of order) {
    const evaluate = (evaluators as Partial<EvaluatorMap<string>>)[step];
    if (typeof evaluate !== 'function') {
      throw new Error(`校验顺序执行缺少步骤求值器：${step}`);
    }
    const error = evaluate();
    if (error !== null && error !== undefined) {
      return { step: step as Steps[number], error };
    }
  }
  return null;
}

/** 借出校验顺序执行器（等价 `runOrderChecks(LOAN_CHECK_ORDER, …)`）。 */
export function runLoanChecks(evaluators: EvaluatorMap<LoanCheckStep>): OrderFailure<LoanCheckStep> | null {
  return runOrderChecks(LOAN_CHECK_ORDER, evaluators);
}

/** 续借校验顺序执行器。 */
export function runRenewChecks(evaluators: EvaluatorMap<RenewCheckStep>): OrderFailure<RenewCheckStep> | null {
  return runOrderChecks(RENEW_CHECK_ORDER, evaluators);
}

/** 预约下单校验顺序执行器。 */
export function runReservationChecks(
  evaluators: EvaluatorMap<ReservationCheckStep>,
): OrderFailure<ReservationCheckStep> | null {
  return runOrderChecks(RESERVATION_CHECK_ORDER, evaluators);
}

/** 取书校验顺序执行器。 */
export function runPickupChecks(evaluators: EvaluatorMap<PickupCheckStep>): OrderFailure<PickupCheckStep> | null {
  return runOrderChecks(PICKUP_CHECK_ORDER, evaluators);
}

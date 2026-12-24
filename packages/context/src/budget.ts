/**
 * 模型上下文窗口预算。
 *
 * 公式（docs/subsystems/runtime.md）：
 *   B = W − P − O − H
 *   W = window（模型上下文窗口）
 *   P = prefixTokens（固定前缀 + 当前必需材料，由调用方估算后传入；缺省 0）
 *   O = maxOutput（最大输出预留）
 *   H = safetyTokens（安全余量；缺省 max(2000, ceil(window × 5%))）
 *   triggerAt = floor(B × triggerRatio)（默认 0.80）
 *   retainTokens = floor(B × retainRatio)（默认 0.16）
 *
 * 文档示例：W=128000, P=12000, O=8000, H=8000 → B=100000，triggerAt=80000，retainTokens=16000。
 *
 * 若调用方把 P 直接计入 safetyTokens（即 P=0），公式退化为 B = W − O − H，同样兼容。
 * 当 B <= 0 时不做任何截断或压缩，返回 `fits:false`，由 server 提示用户调整模型或按章节拆分，
 * 不能强行删除用户裁决等必需材料。
 */

export interface BudgetInput {
  /** 模型上下文窗口（token）。 */
  window: number
  /** 最大输出预留（token）。 */
  maxOutput: number
  /** 触发整理的动态历史比例；默认 0.8。 */
  triggerRatio?: number
  /** 近期原文保留比例；默认 0.16。 */
  retainRatio?: number
  /** 安全余量；默认 max(2000, ceil(window * 0.05))。 */
  safetyTokens?: number
  /** 固定前缀 + 当前必需材料（P）的 token 估算，由调用方传入；缺省 0。 */
  prefixTokens?: number
  /** prefixTokens 的兼容别名；两者同时给出时取较大值。 */
  requiredTokens?: number
}

export interface BudgetResult {
  /** B = window − prefixTokens − maxOutput − safetyTokens。 */
  B: number
  /** floor(B × triggerRatio)，动态历史达到该值开始整理。 */
  triggerAt: number
  /** floor(B × retainRatio)，从尾向前保留的近期原文目标。 */
  retainTokens: number
  /** B > 0 才可发起模型请求；false 表示预算不足，server 应提示调整而非强行压缩。 */
  fits: boolean
  window: number
  prefixTokens: number
  maxOutput: number
  safetyTokens: number
  triggerRatio: number
  retainRatio: number
}

export const DEFAULT_TRIGGER_RATIO = 0.8
export const DEFAULT_RETAIN_RATIO = 0.16

function assertFiniteNumber(name: string, value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} 必须是有限数字`)
  }
}

/** 计算一次请求的上下文预算；B <= 0 时返回 fits:false（不抛错，由调用方提示用户）。 */
export function computeBudget(input: BudgetInput): BudgetResult {
  assertFiniteNumber('window', input.window)
  assertFiniteNumber('maxOutput', input.maxOutput)
  if (input.window <= 0) throw new RangeError('window 必须大于 0')
  if (input.maxOutput < 0) throw new RangeError('maxOutput 不能为负数')

  const triggerRatio = input.triggerRatio ?? DEFAULT_TRIGGER_RATIO
  const retainRatio = input.retainRatio ?? DEFAULT_RETAIN_RATIO
  assertFiniteNumber('triggerRatio', triggerRatio)
  assertFiniteNumber('retainRatio', retainRatio)
  if (triggerRatio <= 0 || triggerRatio > 1) throw new RangeError('triggerRatio 必须在 (0, 1] 内')
  if (retainRatio < 0 || retainRatio > 1) throw new RangeError('retainRatio 必须在 [0, 1] 内')

  const safetyDefault = Math.max(2000, Math.ceil(input.window * 0.05))
  const safetyTokens = input.safetyTokens ?? safetyDefault
  assertFiniteNumber('safetyTokens', safetyTokens)
  if (safetyTokens < 0) throw new RangeError('safetyTokens 不能为负数')

  const rawPrefix = Math.max(input.prefixTokens ?? 0, input.requiredTokens ?? 0)
  assertFiniteNumber('prefixTokens', rawPrefix)
  if (rawPrefix < 0) throw new RangeError('prefixTokens 不能为负数')

  const B = input.window - rawPrefix - input.maxOutput - safetyTokens
  const fits = B > 0
  return {
    B,
    triggerAt: fits ? Math.floor(B * triggerRatio) : 0,
    retainTokens: fits ? Math.floor(B * retainRatio) : 0,
    fits,
    window: input.window,
    prefixTokens: rawPrefix,
    maxOutput: input.maxOutput,
    safetyTokens,
    triggerRatio,
    retainRatio,
  }
}

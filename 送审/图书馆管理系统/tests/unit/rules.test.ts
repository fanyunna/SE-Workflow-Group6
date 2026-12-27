import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FINE_UNIT_FEN,
  DEFAULT_RULE_PARAMS,
  PARAM_BOUNDS,
  PARAM_BOUND_LIST,
  RULE_PARAM_FIELDS,
  assertFineUnitFen,
  assertParamValue,
  assertRuleParamInput,
  checkFineUnitFen,
  checkParamValue,
  computeDueDate,
  computeFineFen,
  computeHoldDeadline,
  computeOverdueDays,
  computeRenewedDueDate,
  countAvailableCopies,
  countUnhandledDamageCopies,
  findParamBound,
  formatYuan,
  hasAvailableCopy,
  isAvailableCopy,
  isHoldExpired,
  isLoanLimitReached,
  isLoanOverdue,
  isRenewQuotaExhausted,
  isReservationLimitReached,
  loanSnapshot,
  reservationSnapshot,
  validateRuleParamInput,
} from '../../src/server/domain/rules';
import { AppError } from '../../src/server/errors';

describe('参数边界（REQ-13；与 schema.sql CHECK 一致）', () => {
  it('六项规则参数与日罚款单价的边界值', () => {
    expect(PARAM_BOUNDS.loan_limit).toMatchObject({ min: 1, max: 100, unit: '册', label: '借阅上限' });
    expect(PARAM_BOUNDS.loan_days).toMatchObject({ min: 1, max: 365, unit: '天', label: '借期天数' });
    expect(PARAM_BOUNDS.max_renew).toMatchObject({ min: 0, max: 10, unit: '次', label: '续借次数上限' });
    expect(PARAM_BOUNDS.renew_days).toMatchObject({ min: 1, max: 365, unit: '天', label: '每次续借天数' });
    expect(PARAM_BOUNDS.reserve_limit).toMatchObject({ min: 0, max: 20, unit: '册', label: '预约上限' });
    expect(PARAM_BOUNDS.hold_days).toMatchObject({ min: 1, max: 30, unit: '天', label: '到书保留天数' });
    expect(PARAM_BOUNDS.fine_unit_fen).toMatchObject({ min: 1, max: 1000, label: '逾期日罚款单价' });
    expect(PARAM_BOUND_LIST.map((b) => b.field)).toEqual([...RULE_PARAM_FIELDS]);
    expect(findParamBound('loan_limit')?.max).toBe(100);
    expect(findParamBound('not_a_field')).toBeUndefined();
  });

  it('边界内整数全部通过；越界与非法数一律拒绝为 E_PARAM_RANGE（400，字段级）', () => {
    for (const b of PARAM_BOUND_LIST) {
      expect(checkParamValue(b.field, b.min).ok, `${b.field} 下限`).toBe(true);
      expect(checkParamValue(b.field, b.max).ok, `${b.field} 上限`).toBe(true);
      expect(checkParamValue(b.field, b.min - 1).ok, `${b.field} 低于下限`).toBe(false);
      expect(checkParamValue(b.field, b.max + 1).ok, `${b.field} 高于上限`).toBe(false);
      for (const bad of [1.5, 0.1, Number.NaN, Infinity, '5', null, undefined, true]) {
        const result = checkParamValue(b.field, bad);
        expect(result.ok, `${b.field} 非法值 ${String(bad)}`).toBe(false);
      }
    }
  });

  it('拒绝时给出表 A-3 口径的参数名、约束与 field', () => {
    const result = checkParamValue('loan_limit', 101);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('unreachable');
    expect(result.error).toBeInstanceOf(AppError);
    expect(result.error.code).toBe('E_PARAM_RANGE');
    expect(result.error.httpStatus).toBe(400);
    expect(result.error.field).toBe('loan_limit');
    expect(result.error.message).toBe('借阅上限超出允许范围（整数 1–100 册），请修改后重新保存');
    expect(result.error.toBody().details).toBeUndefined();

    const holdDays = checkParamValue('hold_days', 31);
    expect(holdDays.ok).toBe(false);
    if (holdDays.ok) throw new Error('unreachable');
    expect(holdDays.error.message).toBe('到书保留天数超出允许范围（整数 1–30 天），请修改后重新保存');

    const maxRenew = checkParamValue('max_renew', -1);
    expect(maxRenew.ok).toBe(false);
    if (maxRenew.ok) throw new Error('unreachable');
    expect(maxRenew.error.message).toBe('续借次数上限超出允许范围（整数 0–10 次），请修改后重新保存');
  });

  it('允许 0 的参数：max_renew / reserve_limit 取 0 合法', () => {
    expect(checkParamValue('max_renew', 0).ok).toBe(true);
    expect(checkParamValue('reserve_limit', 0).ok).toBe(true);
    expect(checkParamValue('loan_limit', 0).ok).toBe(false);
    expect(checkParamValue('hold_days', 0).ok).toBe(false);
  });

  it('assertParamValue 合法返回值、非法抛 AppError', () => {
    expect(assertParamValue('loan_days', 30)).toBe(30);
    expect(() => assertParamValue('loan_days', 366)).toThrowError(AppError);
    try {
      assertParamValue('loan_days', 366);
    } catch (error) {
      expect((error as AppError).code).toBe('E_PARAM_RANGE');
      expect((error as AppError).field).toBe('loan_days');
    }
  });

  it('批量校验：逐字段定位并返回全部错误', () => {
    const ok = validateRuleParamInput({ loan_limit: 10, loan_days: 30, max_renew: 1, renew_days: 30, reserve_limit: 3, hold_days: 3 });
    expect(ok.ok).toBe(true);
    if (!ok.ok) throw new Error('unreachable');
    expect(ok.value).toEqual({ loan_limit: 10, loan_days: 30, max_renew: 1, renew_days: 30, reserve_limit: 3, hold_days: 3 });

    const bad = validateRuleParamInput({ loan_limit: 0, loan_days: 30, max_renew: 11, renew_days: 30, reserve_limit: 3, hold_days: 3.5 });
    expect(bad.ok).toBe(false);
    if (bad.ok) throw new Error('unreachable');
    expect(bad.fields).toEqual(['loan_limit', 'max_renew', 'hold_days']);
    expect(bad.errors.map((e) => e.field)).toEqual(['loan_limit', 'max_renew', 'hold_days']);
    expect(bad.errors.every((e) => e.code === 'E_PARAM_RANGE')).toBe(true);

    expect(() => assertRuleParamInput({ loan_limit: 10 })).toThrowError(AppError);
  });

  it('全局日罚款单价：1–1000 分，初始 10', () => {
    expect(DEFAULT_FINE_UNIT_FEN).toBe(10);
    expect(checkFineUnitFen(1).ok).toBe(true);
    expect(checkFineUnitFen(1000).ok).toBe(true);
    expect(checkFineUnitFen(0).ok).toBe(false);
    expect(checkFineUnitFen(1001).ok).toBe(false);
    expect(assertFineUnitFen(10)).toBe(10);
    const bad = checkFineUnitFen(0);
    if (bad.ok) throw new Error('unreachable');
    expect(bad.error.message).toBe('逾期日罚款单价超出允许范围（整数 1–1000 分/册/天），请修改后重新保存');
    expect(bad.error.field).toBe('fine_unit_fen');
  });
});

describe('初始化默认规则参数（REQ-13）', () => {
  it('学生 10/30/1/30/3/3；教师 20/60/2/30/5/5；其他读者 5/15/1/15/2/3', () => {
    expect(DEFAULT_RULE_PARAMS.学生).toEqual({ loan_limit: 10, loan_days: 30, max_renew: 1, renew_days: 30, reserve_limit: 3, hold_days: 3 });
    expect(DEFAULT_RULE_PARAMS.教师).toEqual({ loan_limit: 20, loan_days: 60, max_renew: 2, renew_days: 30, reserve_limit: 5, hold_days: 5 });
    expect(DEFAULT_RULE_PARAMS.其他读者).toEqual({ loan_limit: 5, loan_days: 15, max_renew: 1, renew_days: 15, reserve_limit: 2, hold_days: 3 });
    for (const type of ['学生', '教师', '其他读者'] as const) {
      expect(validateRuleParamInput(DEFAULT_RULE_PARAMS[type]).ok, type).toBe(true);
    }
  });
});

describe('快照取值与日期运算（NFR-15、DES-64）', () => {
  it('借阅快照：remaining_renew = max_renew、renewed_count = 0', () => {
    const snap = loanSnapshot({ loan_days: 30, max_renew: 1, renew_days: 30 });
    expect(snap).toEqual({ snap_loan_days: 30, snap_max_renew: 1, snap_renew_days: 30, remaining_renew: 1, renewed_count: 0 });
    expect(loanSnapshot({ loan_days: 15, max_renew: 0, renew_days: 15 }).remaining_renew).toBe(0);
  });

  it('应还日 / 续借应还日 / 保留截止日按快照天数推进', () => {
    expect(computeDueDate('2026-01-01', 30)).toBe('2026-01-31');
    expect(computeDueDate('2026-02-20', 15)).toBe('2026-03-07');
    expect(computeRenewedDueDate('2026-01-31', 30)).toBe('2026-03-02');
    expect(computeRenewedDueDate('2026-03-02', 30)).toBe('2026-04-01');
    expect(reservationSnapshot({ hold_days: 3 })).toEqual({ snap_hold_days: 3 });
    expect(computeHoldDeadline('2026-03-10', 3)).toBe('2026-03-13');
    expect(computeHoldDeadline('2026-12-20', 15)).toBe('2027-01-04');
  });

  it('逾期天数与罚款金额（分）', () => {
    expect(computeOverdueDays('2026-01-31', '2026-01-31')).toBe(0);
    expect(computeOverdueDays('2026-01-31', '2026-02-01')).toBe(1);
    expect(computeOverdueDays('2026-01-31', '2026-03-02')).toBe(30);
    expect(computeFineFen(0, 10)).toBe(0);
    expect(computeFineFen(3, 10)).toBe(30);
    expect(computeFineFen(30, 10)).toBe(300);
    expect(computeFineFen(1, 1)).toBe(1);
    expect(() => computeFineFen(-1, 10)).toThrow(RangeError);
    expect(() => computeFineFen(1.5, 10)).toThrow(RangeError);
    expect(() => computeFineFen(3, 0)).toThrow(RangeError);
  });

  it('formatYuan：分 → 元两位小数', () => {
    expect(formatYuan(0)).toBe('0.00');
    expect(formatYuan(1)).toBe('0.01');
    expect(formatYuan(30)).toBe('0.30');
    expect(formatYuan(300)).toBe('3.00');
    expect(formatYuan(1234)).toBe('12.34');
  });
});

describe('可借副本口径与上限判定（REQ-15、REQ-20、REQ-22、REQ-27）', () => {
  it('可借 = 在馆 且 损坏标记非「未处理」', () => {
    expect(isAvailableCopy({ status: '在馆', damage_flag: '无' })).toBe(true);
    expect(isAvailableCopy({ status: '在馆', damage_flag: '已处理' })).toBe(true);
    expect(isAvailableCopy({ status: '在馆', damage_flag: '未处理' })).toBe(false);
    for (const status of ['借出', '预约保留', '下架', '丢失'] as const) {
      expect(isAvailableCopy({ status, damage_flag: '无' }), status).toBe(false);
    }
  });

  it('可借数量与是否存在可借副本', () => {
    const copies = [
      { status: '在馆', damage_flag: '无' },
      { status: '在馆', damage_flag: '未处理' },
      { status: '借出', damage_flag: '无' },
      { status: '在馆', damage_flag: '已处理' },
    ] as const;
    expect(countAvailableCopies(copies)).toBe(2);
    expect(hasAvailableCopy(copies)).toBe(true);
    expect(countAvailableCopies([])).toBe(0);
    expect(hasAvailableCopy([{ status: '借出', damage_flag: '无' }])).toBe(false);
    expect(countUnhandledDamageCopies(copies)).toBe(1);
  });

  it('借阅上限 / 预约上限 / 续借次数的边界比较（>= 触发上限，<= 0 视为用尽）', () => {
    expect(isLoanLimitReached(9, 10)).toBe(false);
    expect(isLoanLimitReached(10, 10)).toBe(true);
    expect(isLoanLimitReached(10, 20)).toBe(false);

    expect(isReservationLimitReached(2, 3)).toBe(false);
    expect(isReservationLimitReached(3, 3)).toBe(true);
    expect(isReservationLimitReached(0, 0)).toBe(true); // reserve_limit = 0：任何预约都被上限拦截

    expect(isRenewQuotaExhausted(1)).toBe(false);
    expect(isRenewQuotaExhausted(0)).toBe(true); // max_renew = 0：不可续借
    expect(isRenewQuotaExhausted(-1)).toBe(true);
  });

  it('逾期与保留期到期边界（当天不算逾期 / 当天仍可领取）', () => {
    expect(isLoanOverdue('2026-01-31', '2026-01-31')).toBe(false);
    expect(isLoanOverdue('2026-01-31', '2026-02-01')).toBe(true);

    expect(isHoldExpired('2026-03-13', '2026-03-13')).toBe(false);
    expect(isHoldExpired('2026-03-13', '2026-03-14')).toBe(true);
  });
});

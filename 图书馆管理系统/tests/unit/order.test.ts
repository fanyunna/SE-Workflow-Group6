import { describe, expect, it, vi } from 'vitest';
import {
  ACTIONS_WITHOUT_FREEZE_CHECK,
  CHECK_ORDERS,
  CHECK_STEPS_BY_ACTION,
  LOAN_CHECK_ORDER,
  LOAN_CHECK_STEPS,
  PICKUP_CHECK_ORDER,
  RENEW_CHECK_ORDER,
  RESERVATION_CHECK_ORDER,
  checkOrderOf,
  checkStepsOf,
  checksFreeze,
  findCheckStep,
  possibleFailureCodes,
  runLoanChecks,
  runOrderChecks,
  runPickupChecks,
  runRenewChecks,
  runReservationChecks,
  type EvaluatorMap,
} from '../../src/server/domain/order';
import { AppError } from '../../src/server/errors';
import { freezeError } from '../../src/server/domain/freeze';
import { computeFineFen, formatYuan, isRenewQuotaExhausted } from '../../src/server/domain/rules';

/** 构造一次性的「全部通过」求值器表（各测试按需覆盖其中若干步骤）。 */
function passAll<Steps extends readonly string[]>(order: Steps): EvaluatorMap<Steps[number]> {
  const evaluators: Record<string, () => AppError | null> = {};
  for (const step of order) evaluators[step] = () => null;
  return evaluators as EvaluatorMap<Steps[number]>;
}

const noop = () => null;

describe('固定校验顺序声明（DES-34、DES-35、DES-36）', () => {
  it('借出 5 步：读者存在 → 账号正常 → 冻结 → 借阅上限 → 副本可借', () => {
    expect([...LOAN_CHECK_ORDER]).toEqual(['READER_EXISTS', 'READER_ACTIVE', 'FREEZE', 'LOAN_LIMIT', 'COPY_AVAILABLE']);
    expect(LOAN_CHECK_STEPS.map((s) => s.step)).toEqual([...LOAN_CHECK_ORDER]);
    expect(findCheckStep('loan', 'FREEZE')?.failureCodes).toEqual(['E_FROZEN_OVERDUE', 'E_FROZEN_FINE', 'E_FROZEN_DAMAGE']);
    expect(findCheckStep('loan', 'COPY_AVAILABLE')?.failureCodes).toEqual(['E_COPY_NOT_AVAILABLE']);
  });

  it('续借 7 步：借阅存在 → 归属 → 未结清 → 账号正常 → 冻结 → 无有效预约 → 续借次数', () => {
    expect([...RENEW_CHECK_ORDER]).toEqual([
      'LOAN_EXISTS',
      'LOAN_OWNER',
      'LOAN_OPEN',
      'READER_ACTIVE',
      'FREEZE',
      'NO_ACTIVE_RESERVATION',
      'RENEW_QUOTA',
    ]);
  });

  it('预约下单 6 步：账号正常 → 冻结 → 预约上限 → 无可借副本 → 未重复预约 → 未在借该书', () => {
    expect([...RESERVATION_CHECK_ORDER]).toEqual([
      'READER_ACTIVE',
      'FREEZE',
      'RESERVATION_LIMIT',
      'NO_AVAILABLE_COPY',
      'NOT_DUPLICATE',
      'NOT_BORROWED',
    ]);
  });

  it('取书 7 步且不含冻结：读者存在 → 账号正常 → 预约存在 → 已到书待取 → 未过保留期 → 副本为锁定副本 → 借阅上限', () => {
    expect([...PICKUP_CHECK_ORDER]).toEqual([
      'READER_EXISTS',
      'READER_ACTIVE',
      'RESERVATION_EXISTS',
      'RESERVATION_READY',
      'HOLD_NOT_EXPIRED',
      'COPY_IS_LOCKED',
      'LOAN_LIMIT',
    ]);
    expect(PICKUP_CHECK_ORDER as readonly string[]).not.toContain('FREEZE');
    expect(checksFreeze('pickup')).toBe(false);
    expect(checksFreeze('loan')).toBe(true);
    expect(checksFreeze('renew')).toBe(true);
    expect(checksFreeze('reservation')).toBe(true);
    expect([...ACTIONS_WITHOUT_FREEZE_CHECK]).toEqual(['pickup']);
    for (const action of ['loan', 'renew', 'reservation'] as const) {
      expect(checkOrderOf(action)).toContain('FREEZE');
    }
  });

  it('四类动作的失败码集合（用于验收码范围）', () => {
    expect(possibleFailureCodes('loan')).toEqual([
      'E_NOT_FOUND',
      'E_ACCOUNT_DISABLED',
      'E_FROZEN_OVERDUE',
      'E_FROZEN_FINE',
      'E_FROZEN_DAMAGE',
      'E_LOAN_LIMIT',
      'E_COPY_NOT_AVAILABLE',
    ]);
    expect(possibleFailureCodes('renew')).toEqual([
      'E_NOT_FOUND',
      'E_FORBIDDEN',
      'E_INVALID_STATE',
      'E_ACCOUNT_DISABLED',
      'E_FROZEN_OVERDUE',
      'E_FROZEN_FINE',
      'E_FROZEN_DAMAGE',
      'E_RENEW_RESERVED',
      'E_RENEW_LIMIT',
    ]);
    expect(possibleFailureCodes('reservation')).toEqual([
      'E_ACCOUNT_DISABLED',
      'E_FROZEN_OVERDUE',
      'E_FROZEN_FINE',
      'E_FROZEN_DAMAGE',
      'E_RESERVATION_LIMIT',
      'E_RESERVATION_NOT_ALLOWED',
      'E_RESERVATION_DUPLICATE',
    ]);
    expect(possibleFailureCodes('pickup')).toEqual([
      'E_NOT_FOUND',
      'E_ACCOUNT_DISABLED',
      'E_HOLD_NOT_READY',
      'E_INVALID_STATE',
      'E_HOLD_EXPIRED',
      'E_LOAN_LIMIT',
    ]);
    expect(Object.keys(CHECK_STEPS_BY_ACTION).sort()).toEqual(['loan', 'pickup', 'renew', 'reservation']);
    expect(Object.keys(CHECK_ORDERS).sort()).toEqual(['loan', 'pickup', 'renew', 'reservation']);
    expect(checkStepsOf('pickup').map((s) => s.step)).toEqual([...PICKUP_CHECK_ORDER]);
  });
});

describe('顺序执行器：短路与顺序（上游 7.3 示例口径）', () => {
  it('全部通过返回 null；步骤按声明顺序求值', () => {
    const calls: string[] = [];
    const evaluators = passAll(LOAN_CHECK_ORDER);
    const wrapped = Object.fromEntries(
      Object.entries(evaluators).map(([step, fn]) => [
        step,
        () => {
          calls.push(step);
          return fn();
        },
      ]),
    ) as EvaluatorMap<(typeof LOAN_CHECK_ORDER)[number]>;

    expect(runLoanChecks(wrapped)).toBeNull();
    expect(calls).toEqual([...LOAN_CHECK_ORDER]);
    expect(runOrderChecks(LOAN_CHECK_ORDER, evaluators)).toBeNull();
  });

  it('首个失败即短路，后续环节不再求值', () => {
    const later = vi.fn(() => new AppError('E_COPY_NOT_AVAILABLE', 'RESERVED_BY_OTHER'));
    const failure = runLoanChecks({
      READER_EXISTS: noop,
      READER_ACTIVE: noop,
      FREEZE: () => new AppError('E_FROZEN_OVERDUE'),
      LOAN_LIMIT: () => new AppError('E_LOAN_LIMIT', 'DEFAULT', { 上限: 10 }),
      COPY_AVAILABLE: later,
    });
    expect(failure?.step).toBe('FREEZE');
    expect(failure?.error.code).toBe('E_FROZEN_OVERDUE');
    expect(later).not.toHaveBeenCalled();
  });

  it('缺少步骤求值器属于编程错误（抛错而非跳过）', () => {
    const partial = { READER_EXISTS: noop } as unknown as EvaluatorMap<(typeof LOAN_CHECK_ORDER)[number]>;
    expect(() => runLoanChecks(partial)).toThrow(/缺少步骤求值器/);
  });

  it('示例 1｜借出：停用账号且同时逾期、超上限、副本不可借 → 首报 E_ACCOUNT_DISABLED', () => {
    const failure = runLoanChecks({
      READER_EXISTS: noop,
      READER_ACTIVE: () => new AppError('E_ACCOUNT_DISABLED'),
      FREEZE: () => new AppError('E_FROZEN_OVERDUE'),
      LOAN_LIMIT: () => new AppError('E_LOAN_LIMIT', 'DEFAULT', { 上限: 10 }),
      COPY_AVAILABLE: () => new AppError('E_COPY_NOT_AVAILABLE', 'UNAVAILABLE', { 原因: '已借出' }),
    });
    expect(failure?.step).toBe('READER_ACTIVE');
    expect(failure?.error.code).toBe('E_ACCOUNT_DISABLED');
    expect(failure?.error.httpStatus).toBe(403);
    expect(failure?.error.message).toBe('账号已停用，请联系图书馆管理员');
  });

  it('示例 2｜借出：同时逾期 + 欠费 + 损坏未处理 → 冻结按 逾期→欠费→损坏 取首个码并附全部原因', () => {
    const facts = { overdueLoanCount: 1, unpaidFineFen: 30, unhandledDamageCount: 2 };
    expect(freezeError(facts)?.code).toBe('E_FROZEN_OVERDUE');
    expect(freezeError(facts)?.details).toEqual({
      freezeReasons: ['E_FROZEN_OVERDUE', 'E_FROZEN_FINE', 'E_FROZEN_DAMAGE'],
    });

    const failure = runLoanChecks({
      READER_EXISTS: noop,
      READER_ACTIVE: noop,
      FREEZE: () => freezeError(facts),
      LOAN_LIMIT: () => new AppError('E_LOAN_LIMIT', 'DEFAULT', { 上限: 10 }),
      COPY_AVAILABLE: () => new AppError('E_COPY_NOT_AVAILABLE', 'RESERVED_BY_OTHER'),
    });
    expect(failure?.step).toBe('FREEZE');
    expect(failure?.error.code).toBe('E_FROZEN_OVERDUE');
    expect(failure?.error.message).toBe('您有逾期未还图书，暂不能借出、续借或预约，请先归还后再试');
    expect(failure?.error.httpStatus).toBe(409);
  });

  it('示例 3｜借出：仅欠费（无逾期）→ E_FROZEN_FINE，金额按元两位小数渲染', () => {
    const fineFacts = { overdueLoanCount: 0, unpaidFineFen: computeFineFen(3, 10), unhandledDamageCount: 1 };
    const failure = runLoanChecks({
      READER_EXISTS: noop,
      READER_ACTIVE: noop,
      FREEZE: () => freezeError(fineFacts),
      LOAN_LIMIT: () => new AppError('E_LOAN_LIMIT', 'DEFAULT', { 上限: 10 }),
      COPY_AVAILABLE: noop,
    });
    expect(failure?.error.code).toBe('E_FROZEN_FINE');
    expect(failure?.error.message).toBe('您有未核销罚款 0.30 元，暂不能借出、续借或预约，请到馆办理缴费');
    expect(failure?.error.details).toEqual({ freezeReasons: ['E_FROZEN_FINE', 'E_FROZEN_DAMAGE'] });
    expect(formatYuan(30)).toBe('0.30');

    const damageOnly = freezeError({ unhandledDamageCount: 1 });
    expect(damageOnly?.code).toBe('E_FROZEN_DAMAGE');
    expect(damageOnly?.message).toBe('您有损坏未处理的图书，暂不能借出、续借或预约，请联系图书馆管理员');
    expect(freezeError({ overdueLoanCount: 0, unpaidFineFen: 0, unhandledDamageCount: 0 })).toBeNull();
  });

  it('示例 4｜借出：无冻结但已达上限且目标副本被他人预约保留 → 先报 E_LOAN_LIMIT；若未达上限则报 RESERVED_BY_OTHER', () => {
    const limit = runLoanChecks({
      READER_EXISTS: noop,
      READER_ACTIVE: noop,
      FREEZE: () => freezeError({}),
      LOAN_LIMIT: () => new AppError('E_LOAN_LIMIT', 'DEFAULT', { 上限: 10 }),
      COPY_AVAILABLE: () => new AppError('E_COPY_NOT_AVAILABLE', 'RESERVED_BY_OTHER'),
    });
    expect(limit?.step).toBe('LOAN_LIMIT');
    expect(limit?.error.code).toBe('E_LOAN_LIMIT');
    expect(limit?.error.message).toBe('已达借阅上限 10 册，请先归还部分图书后再借');

    const reserved = runLoanChecks({
      READER_EXISTS: noop,
      READER_ACTIVE: noop,
      FREEZE: () => freezeError({}),
      LOAN_LIMIT: noop,
      COPY_AVAILABLE: () => new AppError('E_COPY_NOT_AVAILABLE', 'RESERVED_BY_OTHER'),
    });
    expect(reserved?.step).toBe('COPY_AVAILABLE');
    expect(reserved?.error.code).toBe('E_COPY_NOT_AVAILABLE');
    expect(reserved?.error.message).toBe('该副本已被他人预约保留，请刷新后重试');
  });

  it('示例 5｜续借：有有效预约且次数用尽 → 先报 E_RENEW_RESERVED；无预约则报 E_RENEW_LIMIT；未结清先于冻结', () => {
    const base = passAll(RENEW_CHECK_ORDER);

    const reserved = runRenewChecks({
      ...base,
      NO_ACTIVE_RESERVATION: () => new AppError('E_RENEW_RESERVED'),
      RENEW_QUOTA: () => new AppError('E_RENEW_LIMIT', 'DEFAULT', { 次数: 1 }),
    });
    expect(reserved?.step).toBe('NO_ACTIVE_RESERVATION');
    expect(reserved?.error.code).toBe('E_RENEW_RESERVED');
    expect(reserved?.error.message).toBe('该书目已有预约排队，暂不能续借，请按期归还');

    const exhausted = runRenewChecks({
      ...base,
      RENEW_QUOTA: () => (isRenewQuotaExhausted(0) ? new AppError('E_RENEW_LIMIT', 'DEFAULT', { 次数: 1 }) : null),
    });
    expect(exhausted?.step).toBe('RENEW_QUOTA');
    expect(exhausted?.error.code).toBe('E_RENEW_LIMIT');
    expect(exhausted?.error.message).toBe('续借次数已用尽（共可续借 1 次），请到馆归还');

    const closedLoan = runRenewChecks({
      ...base,
      LOAN_OPEN: () => new AppError('E_INVALID_STATE', 'ILLEGAL_TRANSITION', { 对象名称: '借阅记录', 当前状态: '已归还', 操作名称: '续借' }),
      FREEZE: () => new AppError('E_FROZEN_OVERDUE'),
    });
    expect(closedLoan?.step).toBe('LOAN_OPEN');
    expect(closedLoan?.error.code).toBe('E_INVALID_STATE');
    expect(closedLoan?.error.message).toBe('借阅记录当前状态为「已归还」，不允许续借');

    const forbidden = runRenewChecks({ ...base, LOAN_OWNER: () => new AppError('E_FORBIDDEN') });
    expect(forbidden?.step).toBe('LOAN_OWNER');
    expect(forbidden?.error.code).toBe('E_FORBIDDEN');
    expect(forbidden?.error.httpStatus).toBe(403);

    expect(runRenewChecks(base)).toBeNull();
  });

  it('示例 6｜预约下单：已达预约上限 / 尚有可借副本 / 重复预约 / 已在借 的先后与文案', () => {
    const base = passAll(RESERVATION_CHECK_ORDER);

    const limited = runReservationChecks({
      ...base,
      RESERVATION_LIMIT: () => new AppError('E_RESERVATION_LIMIT', 'DEFAULT', { 上限: 3 }),
      NO_AVAILABLE_COPY: () => new AppError('E_RESERVATION_NOT_ALLOWED', 'AVAILABLE_COPY_EXISTS'),
      NOT_DUPLICATE: () => new AppError('E_RESERVATION_DUPLICATE'),
      NOT_BORROWED: () => new AppError('E_RESERVATION_NOT_ALLOWED', 'ALREADY_BORROWED'),
    });
    expect(limited?.step).toBe('RESERVATION_LIMIT');
    expect(limited?.error.code).toBe('E_RESERVATION_LIMIT');
    expect(limited?.error.message).toBe('已达预约上限 3 册，请先取消部分预约后再试');

    const available = runReservationChecks({
      ...base,
      NO_AVAILABLE_COPY: () => new AppError('E_RESERVATION_NOT_ALLOWED', 'AVAILABLE_COPY_EXISTS'),
      NOT_DUPLICATE: () => new AppError('E_RESERVATION_DUPLICATE'),
    });
    expect(available?.step).toBe('NO_AVAILABLE_COPY');
    expect(available?.error.code).toBe('E_RESERVATION_NOT_ALLOWED');
    expect(available?.error.message).toBe('该书目尚有可借副本，请直接到馆借阅');

    const duplicate = runReservationChecks({
      ...base,
      NOT_DUPLICATE: () => new AppError('E_RESERVATION_DUPLICATE'),
      NOT_BORROWED: () => new AppError('E_RESERVATION_NOT_ALLOWED', 'ALREADY_BORROWED'),
    });
    expect(duplicate?.step).toBe('NOT_DUPLICATE');
    expect(duplicate?.error.message).toBe('您已预约该书目，请勿重复预约');

    const borrowed = runReservationChecks({
      ...base,
      NOT_BORROWED: () => new AppError('E_RESERVATION_NOT_ALLOWED', 'ALREADY_BORROWED'),
    });
    expect(borrowed?.step).toBe('NOT_BORROWED');
    expect(borrowed?.error.message).toBe('您已借阅该书目，无需预约');

    const frozen = runReservationChecks({ ...base, FREEZE: () => new AppError('E_FROZEN_FINE', 'DEFAULT', { 金额: '0.30' }) });
    expect(frozen?.step).toBe('FREEZE');
    expect(frozen?.error.message).toBe('您有未核销罚款 0.30 元，暂不能借出、续借或预约，请到馆办理缴费');

    expect(runReservationChecks(base)).toBeNull();
  });

  it('示例 7｜取书：不查冻结；已过保留期 → E_HOLD_EXPIRED（含截止日）；副本非锁定副本 → PICKUP_COPY_MISMATCH', () => {
    const base = passAll(PICKUP_CHECK_ORDER);

    // 读者有逾期欠费也照常取书：取书顺序里没有 FREEZE 步骤
    expect(runPickupChecks(base)).toBeNull();

    const expired = runPickupChecks({
      ...base,
      HOLD_NOT_EXPIRED: () => new AppError('E_HOLD_EXPIRED', 'DEFAULT', { 保留截止日: '2026-03-13' }),
      COPY_IS_LOCKED: () =>
        new AppError('E_INVALID_STATE', 'PICKUP_COPY_MISMATCH', { 副本编号: 'C-0002', 锁定副本编号: 'C-0001' }),
    });
    expect(expired?.step).toBe('HOLD_NOT_EXPIRED');
    expect(expired?.error.code).toBe('E_HOLD_EXPIRED');
    expect(expired?.error.message).toBe('该预约保留期已过（截止 2026-03-13），请重新预约');

    const mismatch = runPickupChecks({
      ...base,
      COPY_IS_LOCKED: () =>
        new AppError('E_INVALID_STATE', 'PICKUP_COPY_MISMATCH', { 副本编号: 'C-0002', 锁定副本编号: 'C-0001' }),
      LOAN_LIMIT: () => new AppError('E_LOAN_LIMIT', 'DEFAULT', { 上限: 10 }),
    });
    expect(mismatch?.step).toBe('COPY_IS_LOCKED');
    expect(mismatch?.error.code).toBe('E_INVALID_STATE');
    expect(mismatch?.error.message).toBe('副本 C-0002 不是该预约的锁定副本（锁定副本为 C-0001），请核对后重新取书');

    const notReady = runPickupChecks({
      ...base,
      RESERVATION_READY: () => new AppError('E_HOLD_NOT_READY'),
    });
    expect(notReady?.step).toBe('RESERVATION_READY');
    expect(notReady?.error.message).toBe('该预约尚未到书，请等待到书通知后再取');

    const canceled = runPickupChecks({
      ...base,
      RESERVATION_READY: () => new AppError('E_INVALID_STATE', 'RESERVATION_NOT_ACTIVE', { 当前状态: '已取消', 操作名称: '取书' }),
    });
    expect(canceled?.step).toBe('RESERVATION_READY');
    expect(canceled?.error.message).toBe('该预约当前状态为「已取消」，无法取书');

    const limited = runPickupChecks({
      ...base,
      LOAN_LIMIT: () => new AppError('E_LOAN_LIMIT', 'DEFAULT', { 上限: 20 }),
    });
    expect(limited?.step).toBe('LOAN_LIMIT');
    expect(limited?.error.message).toBe('已达借阅上限 20 册，请先归还部分图书后再借');
  });
});

import { describe, expect, it } from 'vitest';
import {
  ACTIVE_RESERVATION_STATUSES,
  BIBLIO_STATUSES,
  COPY_DAMAGE_FLAGS,
  COPY_STATUSES,
  COPY_TRANSITIONS,
  FINE_STATUSES,
  FINE_TRANSITIONS,
  LOAN_CLOSE_TYPES,
  LOAN_TRANSITIONS,
  OBJECT_NAME_BY_KIND,
  OPERATION_NAMES,
  READER_STATUSES,
  READER_TRANSITIONS,
  READER_TYPES,
  RESERVATION_STATUSES,
  RESERVATION_TRANSITIONS,
  STATUSES_BY_KIND,
  TERMINAL_REASONS,
  TERMINAL_REASONS_BY_STATUS,
  TERMINAL_RESERVATION_STATUSES,
  TRANSITIONS_BY_KIND,
  assertTransition,
  canTransition,
  isActiveReservationStatus,
  isTerminalReservationStatus,
  isTerminalStatus,
  isValidTerminalReason,
  nextStatusesOf,
  operationNameFor,
  reservationNotActiveError,
  terminalReasonsFor,
  transitionError,
} from '../../src/server/domain/states';
import { AppError } from '../../src/server/errors';

describe('状态与值域（与 schema.sql CHECK 逐字一致）', () => {
  it('枚举取值域', () => {
    expect([...READER_TYPES]).toEqual(['学生', '教师', '其他读者']);
    expect([...READER_STATUSES]).toEqual(['正常', '停用']);
    expect([...BIBLIO_STATUSES]).toEqual(['正常', '已注销']);
    expect([...COPY_STATUSES]).toEqual(['在馆', '借出', '预约保留', '下架', '丢失']);
    expect([...COPY_DAMAGE_FLAGS]).toEqual(['无', '未处理', '已处理']);
    expect([...LOAN_CLOSE_TYPES]).toEqual(['在借', '已归还', '丢失结案']);
    expect([...RESERVATION_STATUSES]).toEqual(['排队中', '已到书待取', '已完成', '已取消', '已失效']);
    expect([...FINE_STATUSES]).toEqual(['待缴', '已缴']);
    expect([...TERMINAL_REASONS]).toEqual(['到期未取', '锁定副本丢失', '读者主动取消', '管理员取消', '读者账号停用']);
    expect([...ACTIVE_RESERVATION_STATUSES]).toEqual(['排队中', '已到书待取']);
    expect([...TERMINAL_RESERVATION_STATUSES]).toEqual(['已完成', '已取消', '已失效']);
  });
});

describe('状态迁移表（上游 7.2）', () => {
  it('副本迁移表逐项', () => {
    expect(COPY_TRANSITIONS.在馆).toEqual(['借出', '预约保留', '下架', '丢失']);
    expect(COPY_TRANSITIONS.借出).toEqual(['在馆', '预约保留', '丢失']);
    expect(COPY_TRANSITIONS.预约保留).toEqual(['借出', '在馆', '丢失']);
    expect(COPY_TRANSITIONS.下架).toEqual(['在馆']);
    expect(COPY_TRANSITIONS.丢失).toEqual(['在馆']);
  });

  it('借阅 / 预约 / 罚款 / 读者迁移表逐项', () => {
    expect(LOAN_TRANSITIONS.在借).toEqual(['已归还', '丢失结案']);
    expect(LOAN_TRANSITIONS.已归还).toEqual([]);
    expect(LOAN_TRANSITIONS.丢失结案).toEqual([]);

    expect(RESERVATION_TRANSITIONS.排队中).toEqual(['已到书待取', '已取消']);
    expect(RESERVATION_TRANSITIONS.已到书待取).toEqual(['已完成', '已取消', '已失效']);
    expect(RESERVATION_TRANSITIONS.已完成).toEqual([]);
    expect(RESERVATION_TRANSITIONS.已取消).toEqual([]);
    expect(RESERVATION_TRANSITIONS.已失效).toEqual([]);

    expect(FINE_TRANSITIONS.待缴).toEqual(['已缴']);
    expect(FINE_TRANSITIONS.已缴).toEqual([]);

    expect(READER_TRANSITIONS.正常).toEqual(['停用']);
    expect(READER_TRANSITIONS.停用).toEqual(['正常']);
  });

  it('状态机的状态值域与迁移表键一致（每个状态都有行）', () => {
    for (const kind of ['copy', 'loan', 'reservation', 'fine', 'reader'] as const) {
      expect(Object.keys(TRANSITIONS_BY_KIND[kind]).sort(), kind).toEqual([...STATUSES_BY_KIND[kind]].sort());
      for (const target of Object.values(TRANSITIONS_BY_KIND[kind]).flat()) {
        expect(STATUSES_BY_KIND[kind], `${kind} → ${target}`).toContain(target);
      }
    }
  });

  it('canTransition：表内为真、表外与同状态为假', () => {
    expect(canTransition('copy', '在馆', '借出')).toBe(true);
    expect(canTransition('copy', '在馆', '预约保留')).toBe(true);
    expect(canTransition('copy', '借出', '预约保留')).toBe(true);
    expect(canTransition('copy', '预约保留', '借出')).toBe(true);
    expect(canTransition('copy', '丢失', '在馆')).toBe(true);
    expect(canTransition('copy', '下架', '预约保留')).toBe(false);
    expect(canTransition('copy', '下架', '丢失')).toBe(false);
    expect(canTransition('copy', '丢失', '预约保留')).toBe(false);
    expect(canTransition('copy', '丢失', '下架')).toBe(false);
    expect(canTransition('copy', '在馆', '在馆')).toBe(false);
    expect(canTransition('copy', '在馆', '不存在')).toBe(false);

    expect(canTransition('loan', '在借', '已归还')).toBe(true);
    expect(canTransition('loan', '在借', '丢失结案')).toBe(true);
    expect(canTransition('loan', '已归还', '在借')).toBe(false);
    expect(canTransition('loan', '已归还', '丢失结案')).toBe(false);
    expect(canTransition('loan', '丢失结案', '已归还')).toBe(false);

    expect(canTransition('reservation', '排队中', '已到书待取')).toBe(true);
    expect(canTransition('reservation', '排队中', '已完成')).toBe(false);
    expect(canTransition('reservation', '排队中', '已失效')).toBe(false);
    expect(canTransition('reservation', '已到书待取', '已完成')).toBe(true);
    expect(canTransition('reservation', '已到书待取', '已取消')).toBe(true);
    expect(canTransition('reservation', '已到书待取', '已失效')).toBe(true);
    expect(canTransition('reservation', '已到书待取', '排队中')).toBe(false);
    expect(canTransition('reservation', '已完成', '已取消')).toBe(false);

    expect(canTransition('fine', '待缴', '已缴')).toBe(true);
    expect(canTransition('fine', '已缴', '待缴')).toBe(false);

    expect(canTransition('reader', '正常', '停用')).toBe(true);
    expect(canTransition('reader', '停用', '正常')).toBe(true);
  });

  it('终态判定与可迁移目标', () => {
    expect(isTerminalStatus('loan', '在借')).toBe(false);
    expect(isTerminalStatus('loan', '已归还')).toBe(true);
    expect(isTerminalStatus('loan', '丢失结案')).toBe(true);
    expect(isTerminalStatus('reservation', '排队中')).toBe(false);
    expect(isTerminalStatus('reservation', '已到书待取')).toBe(false);
    expect(isTerminalStatus('reservation', '已完成')).toBe(true);
    expect(isTerminalStatus('reservation', '已取消')).toBe(true);
    expect(isTerminalStatus('reservation', '已失效')).toBe(true);
    expect(isTerminalStatus('copy', '丢失')).toBe(false);
    expect(isTerminalStatus('fine', '已缴')).toBe(true);
    expect(isTerminalStatus('reader', '正常')).toBe(false);
    expect(isTerminalStatus('copy', '不存在')).toBe(false);

    expect(nextStatusesOf('copy', '丢失')).toEqual(['在馆']);
    expect(nextStatusesOf('copy', '不存在')).toEqual([]);
  });

  it('有效 / 终态预约状态判定', () => {
    expect(isActiveReservationStatus('排队中')).toBe(true);
    expect(isActiveReservationStatus('已到书待取')).toBe(true);
    expect(isActiveReservationStatus('已完成')).toBe(false);
    expect(isActiveReservationStatus('已取消')).toBe(false);
    expect(isActiveReservationStatus('已失效')).toBe(false);

    expect(isTerminalReservationStatus('已完成')).toBe(true);
    expect(isTerminalReservationStatus('已取消')).toBe(true);
    expect(isTerminalReservationStatus('已失效')).toBe(true);
    expect(isTerminalReservationStatus('排队中')).toBe(false);
    expect(isTerminalReservationStatus('已到书待取')).toBe(false);
  });
});

describe('终态原因值域（Q-45、DEC-11）', () => {
  it('已失效 ∈ {到期未取, 锁定副本丢失}；已取消 ∈ {读者主动取消, 管理员取消, 读者账号停用}', () => {
    expect(TERMINAL_REASONS_BY_STATUS.已失效).toEqual(['到期未取', '锁定副本丢失']);
    expect(TERMINAL_REASONS_BY_STATUS.已取消).toEqual(['读者主动取消', '管理员取消', '读者账号停用']);
    expect(TERMINAL_REASONS_BY_STATUS.已完成).toEqual([]);
    expect(TERMINAL_REASONS_BY_STATUS.排队中).toEqual([]);
    expect(TERMINAL_REASONS_BY_STATUS.已到书待取).toEqual([]);
    expect(terminalReasonsFor('已失效')).toEqual(['到期未取', '锁定副本丢失']);
    expect(terminalReasonsFor('已完成')).toEqual([]);
  });

  it('isValidTerminalReason 覆盖全部组合', () => {
    expect(isValidTerminalReason('已失效', '到期未取')).toBe(true);
    expect(isValidTerminalReason('已失效', '锁定副本丢失')).toBe(true);
    expect(isValidTerminalReason('已失效', '读者主动取消')).toBe(false);
    expect(isValidTerminalReason('已失效', '管理员取消')).toBe(false);
    expect(isValidTerminalReason('已失效', '读者账号停用')).toBe(false);
    expect(isValidTerminalReason('已失效', null)).toBe(false);
    expect(isValidTerminalReason('已失效', '')).toBe(false);

    expect(isValidTerminalReason('已取消', '读者主动取消')).toBe(true);
    expect(isValidTerminalReason('已取消', '管理员取消')).toBe(true);
    expect(isValidTerminalReason('已取消', '读者账号停用')).toBe(true);
    expect(isValidTerminalReason('已取消', '到期未取')).toBe(false);
    expect(isValidTerminalReason('已取消', '锁定副本丢失')).toBe(false);
    expect(isValidTerminalReason('已取消', null)).toBe(false);

    for (const status of ['已完成', '排队中', '已到书待取'] as const) {
      expect(isValidTerminalReason(status, null), status).toBe(true);
      expect(isValidTerminalReason(status, undefined), status).toBe(true);
      expect(isValidTerminalReason(status, ''), status).toBe(true);
      expect(isValidTerminalReason(status, '到期未取'), status).toBe(false);
      expect(isValidTerminalReason(status, '读者主动取消'), status).toBe(false);
    }
  });
});

describe('非法迁移文案与错误构造（表 A-3 ILLEGAL_TRANSITION / RESERVATION_NOT_ACTIVE）', () => {
  it('合法迁移返回 null；非法迁移给出 E_INVALID_STATE 与对象名、当前状态、操作名', () => {
    expect(transitionError('copy', '在馆', '借出')).toBeNull();

            const error = transitionError('copy', '丢失', '借出', { operationName: OPERATION_NAMES.BORROW });
    expect(error).toBeInstanceOf(AppError);
    expect(error?.code).toBe('E_INVALID_STATE');
    expect(error?.branch).toBe('ILLEGAL_TRANSITION');
    expect(error?.httpStatus).toBe(409);
    expect(error?.message).toBe('副本当前状态为「丢失」，不允许借出');
    expect(error?.details).toMatchObject({ kind: 'copy', from: '丢失', to: '借出' });

    // 表外迁移查不到默认操作名 → 回退「操作」（服务层应显式传 operationName）
    expect(transitionError('copy', '丢失', '借出')?.message).toBe('副本当前状态为「丢失」，不允许操作');
    expect(transitionError('loan', '已归还', '已归还', { operationName: OPERATION_NAMES.RENEW })?.message).toBe(
      '借阅记录当前状态为「已归还」，不允许续借',
    );
    expect(
      transitionError('reservation', '已完成', '已到书待取', { operationName: OPERATION_NAMES.LOCK_COPY })?.message,
    ).toBe('预约当前状态为「已完成」，不允许到书锁定');
    expect(transitionError('fine', '已缴', '待缴', { operationName: OPERATION_NAMES.PAY_FINE })?.message).toBe(
      '罚款记录当前状态为「已缴」，不允许核销',
    );
        // 读者账号仅 正常↔停用 两条迁移；同状态（正常→正常）不属迁移
    expect(transitionError('reader', '正常', '正常', { operationName: OPERATION_NAMES.DISABLE_READER })?.message).toBe(
      '读者账号当前状态为「正常」，不允许停用',
    );
    expect(transitionError('reader', '停用', '正常')).toBeNull();
  });

  it('操作名可显式覆盖，对象名可按 kind 缺省', () => {
    expect(OBJECT_NAME_BY_KIND.copy).toBe('副本');
    expect(OBJECT_NAME_BY_KIND.loan).toBe('借阅记录');
    expect(OBJECT_NAME_BY_KIND.reservation).toBe('预约');
    expect(OBJECT_NAME_BY_KIND.fine).toBe('罚款记录');
    expect(OBJECT_NAME_BY_KIND.reader).toBe('读者账号');

    const error = transitionError('copy', '下架', '丢失', { operationName: '登记丢失' });
    expect(error?.message).toBe('副本当前状态为「下架」，不允许登记丢失');

    const unknownOp = transitionError('reservation', '已失效', '已完成');
    expect(unknownOp?.message).toBe('预约当前状态为「已失效」，不允许操作');

    expect(operationNameFor('copy', '在馆', '借出')).toBe(OPERATION_NAMES.BORROW);
    expect(operationNameFor('copy', '借出', '预约保留')).toBe(OPERATION_NAMES.LOCK_COPY);
    expect(operationNameFor('reservation', '已到书待取', '已失效')).toBe(OPERATION_NAMES.EXPIRE_RESERVATION);
    expect(operationNameFor('copy', '下架', '丢失')).toBeUndefined();
  });

  it('assertTransition：合法不抛、非法抛 AppError', () => {
    expect(() => assertTransition('copy', '在馆', '借出')).not.toThrow();
    expect(() => assertTransition('copy', '丢失', '预约保留')).toThrowError(AppError);
    try {
      assertTransition('reservation', '已取消', '已完成', { operationName: '取书', details: { reservationId: 7 } });
    } catch (error) {
      const appError = error as AppError;
      expect(appError.message).toBe('预约当前状态为「已取消」，不允许取书');
      expect(appError.details).toMatchObject({ reservationId: 7 });
    }
  });

  it('预约非活动状态（终态）的取消/取书 → RESERVATION_NOT_ACTIVE 分支；在途状态返回 null', () => {
    expect(reservationNotActiveError('排队中', '取书')).toBeNull();
    expect(reservationNotActiveError('已到书待取', '取书')).toBeNull();

    const canceled = reservationNotActiveError('已取消', '取书');
    expect(canceled?.code).toBe('E_INVALID_STATE');
    expect(canceled?.branch).toBe('RESERVATION_NOT_ACTIVE');
    expect(canceled?.message).toBe('该预约当前状态为「已取消」，无法取书');

    const completed = reservationNotActiveError('已完成', '取消预约', { reservationId: 3 });
    expect(completed?.message).toBe('该预约当前状态为「已完成」，无法取消预约');
    expect(completed?.details).toEqual({ reservationId: 3 });

    expect(reservationNotActiveError('已失效', '取书')?.message).toBe('该预约当前状态为「已失效」，无法取书');
  });
});

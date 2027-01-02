import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BRANCH,
  MESSAGE_TEMPLATES,
  REASON_CODES,
  TEMPLATE_KEYS,
  TEMPLATE_PLACEHOLDERS,
  hasBranch,
  isReasonCode,
  placeholdersOf,
  render,
  templateOf,
} from '../../src/server/messages';
import {
  AppError,
  HTTP_STATUS_BY_REASON,
  fieldValidationError,
  httpStatusForReason,
  isAppError,
  notFoundError,
} from '../../src/server/errors';

/** 上游表 A-1 的 25 个原因码（逐字抄录，作为独立对照）。 */
const TABLE_A1_CODES = [
  'E_VALIDATION',
  'E_PARAM_RANGE',
  'E_AUTH_FAILED',
  'E_ACCOUNT_LOCKED',
  'E_ACCOUNT_DISABLED',
  'E_SESSION_EXPIRED',
  'E_MUST_CHANGE_PWD',
  'E_FORBIDDEN',
  'E_NOT_FOUND',
  'E_DUPLICATE_CARD',
  'E_DUPLICATE_COPY',
  'E_INVALID_STATE',
  'E_FROZEN_OVERDUE',
  'E_FROZEN_FINE',
  'E_FROZEN_DAMAGE',
  'E_LOAN_LIMIT',
  'E_COPY_NOT_AVAILABLE',
  'E_RENEW_LIMIT',
  'E_RENEW_RESERVED',
  'E_RESERVATION_NOT_ALLOWED',
  'E_RESERVATION_LIMIT',
  'E_RESERVATION_DUPLICATE',
  'E_HOLD_EXPIRED',
  'E_HOLD_NOT_READY',
  'E_FINE_ALREADY_PAID',
] as const;

/** 上游表 A-3 的模板原文（逐条抄录，作为独立对照）。 */
const TABLE_A3_TEMPLATES: Readonly<Record<string, string>> = {
  'E_VALIDATION:FIELD_INVALID': '{字段名}填写有误：{违规项}，请修正后重新提交',
  'E_VALIDATION:CATEGORY_NAME_DUPLICATE': '分类名称「{分类名}」已存在，请改用其他名称',
  'E_VALIDATION:PASSWORD_POLICY':
    '新口令不合规：{违规项}（长度 ≥ 8 位、同时含字母与数字、不得与初始口令相同），请重新输入',
  'E_PARAM_RANGE:DEFAULT': '{参数名称}超出允许范围（{约束}），请修改后重新保存',
  'E_AUTH_FAILED:ADMIN_LOGIN': '用户名或口令错误，请重新输入',
  'E_AUTH_FAILED:READER_LOGIN': '证件号或口令错误，请重新输入',
  'E_ACCOUNT_LOCKED:DEFAULT': '账号已锁定，请 {剩余分钟} 分钟后重试',
  'E_ACCOUNT_DISABLED:DEFAULT': '账号已停用，请联系图书馆管理员',
  'E_MUST_CHANGE_PWD:DEFAULT': '请先修改初始口令后再继续使用',
  'E_SESSION_EXPIRED:DEFAULT': '登录已失效，请重新登录',
  'E_FORBIDDEN:DEFAULT': '无权访问该资源，如需帮助请联系图书馆管理员',
  'E_NOT_FOUND:DEFAULT': '{对象名称}不存在，请核对后重试',
  'E_DUPLICATE_CARD:DEFAULT': '证件号已存在，请核对是否重复开户',
  'E_DUPLICATE_COPY:DEFAULT': '副本编号已存在，请改用其他编号',
  'E_INVALID_STATE:NO_OPEN_LOAN': '副本 {副本编号} 没有在借记录，请核对后重试',
  'E_INVALID_STATE:ILLEGAL_TRANSITION': '{对象名称}当前状态为「{当前状态}」，不允许{操作名称}',
  'E_INVALID_STATE:RESERVATION_NOT_ACTIVE': '该预约当前状态为「{当前状态}」，无法{操作名称}',
  'E_INVALID_STATE:PICKUP_COPY_MISMATCH':
    '副本 {副本编号} 不是该预约的锁定副本（锁定副本为 {锁定副本编号}），请核对后重新取书',
  'E_FROZEN_OVERDUE:DEFAULT': '您有逾期未还图书，暂不能借出、续借或预约，请先归还后再试',
  'E_FROZEN_FINE:DEFAULT': '您有未核销罚款 {金额} 元，暂不能借出、续借或预约，请到馆办理缴费',
  'E_FROZEN_DAMAGE:DEFAULT': '您有损坏未处理的图书，暂不能借出、续借或预约，请联系图书馆管理员',
  'E_LOAN_LIMIT:DEFAULT': '已达借阅上限 {上限} 册，请先归还部分图书后再借',
  'E_COPY_NOT_AVAILABLE:RESERVED_BY_OTHER': '该副本已被他人预约保留，请刷新后重试',
  'E_COPY_NOT_AVAILABLE:UNAVAILABLE': '该副本当前不可借（{原因}），请刷新后重试',
  'E_RENEW_LIMIT:DEFAULT': '续借次数已用尽（共可续借 {次数} 次），请到馆归还',
  'E_RENEW_RESERVED:DEFAULT': '该书目已有预约排队，暂不能续借，请按期归还',
  'E_RESERVATION_NOT_ALLOWED:AVAILABLE_COPY_EXISTS': '该书目尚有可借副本，请直接到馆借阅',
  'E_RESERVATION_NOT_ALLOWED:ALREADY_BORROWED': '您已借阅该书目，无需预约',
  'E_RESERVATION_LIMIT:DEFAULT': '已达预约上限 {上限} 册，请先取消部分预约后再试',
  'E_RESERVATION_DUPLICATE:DEFAULT': '您已预约该书目，请勿重复预约',
  'E_HOLD_EXPIRED:DEFAULT': '该预约保留期已过（截止 {保留截止日}），请重新预约',
  'E_HOLD_NOT_READY:DEFAULT': '该预约尚未到书，请等待到书通知后再取',
  'E_FINE_ALREADY_PAID:DEFAULT': '该罚款已于 {核销时间} 核销，无需重复操作',
};

describe('原因码表（上游表 A-1）', () => {
  it('恰好 25 个原因码，与表 A-1 逐字一致、顺序一致', () => {
    expect(REASON_CODES.length).toBe(25);
    expect([...REASON_CODES]).toEqual([...TABLE_A1_CODES]);
    expect(new Set(REASON_CODES).size).toBe(25);
  });

  it('每个原因码都有模板，且不出现表外原因码', () => {
    expect(Object.keys(MESSAGE_TEMPLATES).sort()).toEqual([...TABLE_A1_CODES].sort());
    expect(isReasonCode('E_VALIDATION')).toBe(true);
    expect(isReasonCode('E_INTERNAL')).toBe(false);
    expect(isReasonCode('E_CUSTOM_NEW')).toBe(false);
    expect(isReasonCode(123)).toBe(false);
  });
});

describe('提示模板（上游表 A-3）', () => {
  it('模板与表 A-3 逐条同文（33 个分支全覆盖）', () => {
    expect(TEMPLATE_KEYS.length).toBe(Object.keys(TABLE_A3_TEMPLATES).length);
    for (const [key, expected] of Object.entries(TABLE_A3_TEMPLATES)) {
      const [code, branch] = key.split(':');
      expect(templateOf(code as never, branch)).toBe(expected);
      expect(hasBranch(code as never, branch)).toBe(true);
    }
  });

  it('多分支原因码的分支齐备', () => {
    expect(Object.keys(MESSAGE_TEMPLATES.E_COPY_NOT_AVAILABLE).sort()).toEqual(['RESERVED_BY_OTHER', 'UNAVAILABLE']);
    expect(Object.keys(MESSAGE_TEMPLATES.E_INVALID_STATE).sort()).toEqual([
      'ILLEGAL_TRANSITION',
      'NO_OPEN_LOAN',
      'PICKUP_COPY_MISMATCH',
      'RESERVATION_NOT_ACTIVE',
    ]);
    expect(Object.keys(MESSAGE_TEMPLATES.E_RESERVATION_NOT_ALLOWED).sort()).toEqual([
      'ALREADY_BORROWED',
      'AVAILABLE_COPY_EXISTS',
    ]);
    expect(Object.keys(MESSAGE_TEMPLATES.E_AUTH_FAILED).sort()).toEqual(['ADMIN_LOGIN', 'READER_LOGIN']);
    expect(Object.keys(MESSAGE_TEMPLATES.E_VALIDATION).sort()).toEqual([
      'CATEGORY_NAME_DUPLICATE',
      'FIELD_INVALID',
      'PASSWORD_POLICY',
    ]);
  });

  it('单分支原因码可省略分支（默认 DEFAULT），多分支必须显式指定', () => {
    expect(templateOf('E_FORBIDDEN')).toBe(TABLE_A3_TEMPLATES['E_FORBIDDEN:DEFAULT']);
    expect(templateOf('E_FORBIDDEN', DEFAULT_BRANCH)).toBe(TABLE_A3_TEMPLATES['E_FORBIDDEN:DEFAULT']);
    expect(() => templateOf('E_COPY_NOT_AVAILABLE')).toThrow();
    expect(() => templateOf('E_INVALID_STATE')).toThrow();
    expect(() => templateOf('E_VALIDATION')).toThrow();
  });

  it('模板占位符名一律属于表 A-3 的占位符集合', () => {
    const allowed = new Set(TEMPLATE_PLACEHOLDERS);
    for (const key of TEMPLATE_KEYS) {
      const [code, branch] = key.split(':');
      for (const name of placeholdersOf(templateOf(code as never, branch))) {
        expect(allowed.has(name), `${key} 使用了表外占位符 {${name}}`).toBe(true);
      }
    }
  });

  it('未知码 / 未知分支 / 缺参渲染抛错', () => {
    expect(() => templateOf('E_XXX' as never)).toThrow();
    expect(() => templateOf('E_FORBIDDEN', 'NOPE')).toThrow();
    expect(() => render('E_FROZEN_FINE', 'DEFAULT', {})).toThrow();
    expect(() => render('E_LOAN_LIMIT', 'DEFAULT', { 上限: undefined as never })).toThrow();
  });
});

describe('文案渲染（表 A-3 渲染规则）', () => {
  it('表 A-3 渲染示例逐条同文', () => {
    expect(render('E_FORBIDDEN')).toBe('无权访问该资源，如需帮助请联系图书馆管理员');
    expect(render('E_NOT_FOUND', 'DEFAULT', { 对象名称: '读者' })).toBe('读者不存在，请核对后重试');
    expect(render('E_COPY_NOT_AVAILABLE', 'RESERVED_BY_OTHER')).toBe('该副本已被他人预约保留，请刷新后重试');
    expect(render('E_COPY_NOT_AVAILABLE', 'UNAVAILABLE', { 原因: '已借出' })).toBe(
      '该副本当前不可借（已借出），请刷新后重试',
    );
    expect(render('E_FROZEN_FINE', 'DEFAULT', { 金额: '0.30' })).toBe(
      '您有未核销罚款 0.30 元，暂不能借出、续借或预约，请到馆办理缴费',
    );
    expect(render('E_LOAN_LIMIT', 'DEFAULT', { 上限: 10 })).toBe('已达借阅上限 10 册，请先归还部分图书后再借');
    expect(render('E_RENEW_LIMIT', 'DEFAULT', { 次数: 1 })).toBe('续借次数已用尽（共可续借 1 次），请到馆归还');
    expect(render('E_RENEW_RESERVED')).toBe('该书目已有预约排队，暂不能续借，请按期归还');
    expect(render('E_RESERVATION_LIMIT', 'DEFAULT', { 上限: 3 })).toBe('已达预约上限 3 册，请先取消部分预约后再试');
    expect(render('E_RESERVATION_DUPLICATE')).toBe('您已预约该书目，请勿重复预约');
    expect(render('E_RESERVATION_NOT_ALLOWED', 'AVAILABLE_COPY_EXISTS')).toBe('该书目尚有可借副本，请直接到馆借阅');
    expect(render('E_RESERVATION_NOT_ALLOWED', 'ALREADY_BORROWED')).toBe('您已借阅该书目，无需预约');
    expect(render('E_HOLD_EXPIRED', 'DEFAULT', { 保留截止日: '2026-03-13' })).toBe(
      '该预约保留期已过（截止 2026-03-13），请重新预约',
    );
    expect(render('E_HOLD_NOT_READY')).toBe('该预约尚未到书，请等待到书通知后再取');
    expect(render('E_FINE_ALREADY_PAID', 'DEFAULT', { 核销时间: '2026-03-10 09:30' })).toBe(
      '该罚款已于 2026-03-10 09:30 核销，无需重复操作',
    );
    expect(render('E_ACCOUNT_LOCKED', 'DEFAULT', { 剩余分钟: 12 })).toBe('账号已锁定，请 12 分钟后重试');
    expect(render('E_ACCOUNT_DISABLED')).toBe('账号已停用，请联系图书馆管理员');
    expect(render('E_MUST_CHANGE_PWD')).toBe('请先修改初始口令后再继续使用');
    expect(render('E_SESSION_EXPIRED')).toBe('登录已失效，请重新登录');
    expect(render('E_DUPLICATE_CARD')).toBe('证件号已存在，请核对是否重复开户');
    expect(render('E_DUPLICATE_COPY')).toBe('副本编号已存在，请改用其他编号');
  });

  it('校验类与状态类分支渲染同文', () => {
    expect(render('E_VALIDATION', 'FIELD_INVALID', { 字段名: '证件号', 违规项: '长度须为 4–32 位' })).toBe(
      '证件号填写有误：长度须为 4–32 位，请修正后重新提交',
    );
    expect(render('E_VALIDATION', 'CATEGORY_NAME_DUPLICATE', { 分类名: '文学' })).toBe(
      '分类名称「文学」已存在，请改用其他名称',
    );
    expect(render('E_VALIDATION', 'PASSWORD_POLICY', { 违规项: '长度不足 8 位' })).toBe(
      '新口令不合规：长度不足 8 位（长度 ≥ 8 位、同时含字母与数字、不得与初始口令相同），请重新输入',
    );
    expect(render('E_PARAM_RANGE', 'DEFAULT', { 参数名称: '借阅上限', 约束: '整数 1–100 册' })).toBe(
      '借阅上限超出允许范围（整数 1–100 册），请修改后重新保存',
    );
    expect(render('E_AUTH_FAILED', 'ADMIN_LOGIN')).toBe('用户名或口令错误，请重新输入');
    expect(render('E_AUTH_FAILED', 'READER_LOGIN')).toBe('证件号或口令错误，请重新输入');
    expect(render('E_INVALID_STATE', 'NO_OPEN_LOAN', { 副本编号: 'C-0001' })).toBe(
      '副本 C-0001 没有在借记录，请核对后重试',
    );
    expect(render('E_INVALID_STATE', 'ILLEGAL_TRANSITION', { 对象名称: '副本', 当前状态: '丢失', 操作名称: '借出' })).toBe(
      '副本当前状态为「丢失」，不允许借出',
    );
    expect(render('E_INVALID_STATE', 'RESERVATION_NOT_ACTIVE', { 当前状态: '已取消', 操作名称: '取书' })).toBe(
      '该预约当前状态为「已取消」，无法取书',
    );
    expect(render('E_INVALID_STATE', 'PICKUP_COPY_MISMATCH', { 副本编号: 'C-0002', 锁定副本编号: 'C-0001' })).toBe(
      '副本 C-0002 不是该预约的锁定副本（锁定副本为 C-0001），请核对后重新取书',
    );
    expect(render('E_FROZEN_OVERDUE')).toBe('您有逾期未还图书，暂不能借出、续借或预约，请先归还后再试');
    expect(render('E_FROZEN_DAMAGE')).toBe('您有损坏未处理的图书，暂不能借出、续借或预约，请联系图书馆管理员');
  });
});

describe('AppError 与 HTTP 映射', () => {
  it('HTTP 映射：401/403/404/400/409 固定', () => {
    expect(HTTP_STATUS_BY_REASON.E_SESSION_EXPIRED).toBe(401);
    expect(HTTP_STATUS_BY_REASON.E_AUTH_FAILED).toBe(401);
    expect(HTTP_STATUS_BY_REASON.E_FORBIDDEN).toBe(403);
    expect(HTTP_STATUS_BY_REASON.E_ACCOUNT_LOCKED).toBe(403);
    expect(HTTP_STATUS_BY_REASON.E_ACCOUNT_DISABLED).toBe(403);
    expect(HTTP_STATUS_BY_REASON.E_MUST_CHANGE_PWD).toBe(403);
    expect(HTTP_STATUS_BY_REASON.E_NOT_FOUND).toBe(404);
    expect(HTTP_STATUS_BY_REASON.E_VALIDATION).toBe(400);
    expect(HTTP_STATUS_BY_REASON.E_PARAM_RANGE).toBe(400);
    expect(Object.keys(HTTP_STATUS_BY_REASON).length).toBe(25);
    for (const code of REASON_CODES) {
      const status = httpStatusForReason(code);
      expect([400, 401, 403, 404, 409]).toContain(status);
      if (!['E_SESSION_EXPIRED', 'E_AUTH_FAILED', 'E_FORBIDDEN', 'E_ACCOUNT_LOCKED', 'E_ACCOUNT_DISABLED', 'E_MUST_CHANGE_PWD', 'E_NOT_FOUND', 'E_VALIDATION', 'E_PARAM_RANGE'].includes(code)) {
        expect(status, code).toBe(409);
      }
    }
  });

  it('AppError 构造时按模板渲染 message，并携带 code/branch/params/httpStatus', () => {
    const error = new AppError('E_LOAN_LIMIT', 'DEFAULT', { 上限: 10 });
    expect(error).toBeInstanceOf(Error);
    expect(isAppError(error)).toBe(true);
    expect(error.code).toBe('E_LOAN_LIMIT');
    expect(error.branch).toBe('DEFAULT');
    expect(error.message).toBe('已达借阅上限 10 册，请先归还部分图书后再借');
    expect(error.httpStatus).toBe(409);
    expect(error.params).toEqual({ 上限: 10 });
    expect(error.toBody()).toEqual({ code: 'E_LOAN_LIMIT', message: '已达借阅上限 10 册，请先归还部分图书后再借' });
  });

  it('field 与 details 写入响应体（无值时省略）', () => {
    const error = new AppError('E_PARAM_RANGE', 'DEFAULT', { 参数名称: '借阅上限', 约束: '整数 1–100 册' }, {
      field: 'loan_limit',
      details: { min: 1, max: 100 },
    });
    expect(error.httpStatus).toBe(400);
    expect(error.field).toBe('loan_limit');
    expect(error.toBody()).toEqual({
      code: 'E_PARAM_RANGE',
      message: '借阅上限超出允许范围（整数 1–100 册），请修改后重新保存',
      field: 'loan_limit',
      details: { min: 1, max: 100 },
    });
    const plain = new AppError('E_FORBIDDEN');
    expect('field' in plain.toBody()).toBe(false);
    expect('details' in plain.toBody()).toBe(false);
  });

  it('工厂函数：notFoundError / fieldValidationError', () => {
    const notFound = notFoundError('预约');
    expect(notFound.code).toBe('E_NOT_FOUND');
    expect(notFound.httpStatus).toBe(404);
    expect(notFound.message).toBe('预约不存在，请核对后重试');

    const invalid = fieldValidationError('分类名称', '不能为空');
    expect(invalid.code).toBe('E_VALIDATION');
    expect(invalid.httpStatus).toBe(400);
    expect(invalid.field).toBe('分类名称');
    expect(invalid.message).toBe('分类名称填写有误：不能为空，请修正后重新提交');
  });

  it('非法分支 / 缺参构造直接抛错（不产生半成品文案）', () => {
    expect(() => new AppError('E_INVALID_STATE')).toThrow();
    expect(() => new AppError('E_FROZEN_FINE')).toThrow();
    expect(() => new AppError('E_LOAN_LIMIT', 'DEFAULT', {})).toThrow();
  });
});

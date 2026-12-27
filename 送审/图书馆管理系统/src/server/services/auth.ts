/**
 * 认证与账号模块业务服务（DES-11 L3、DES-31、DES-41、DES-78、DES-80、DES-81）。
 *
 * 覆盖条款：REQ-01～REQ-06、REQ-11、REQ-12、REQ-33、NFR-07、AC-02～AC-08、DEC-03、DEC-05、DEC-09。
 *
 * 事务边界（DES-13）：本文件是唯一允许 `BEGIN IMMEDIATE` 的层；写动作全部在 `withImmediateTransaction`
 * 内完成，失败整体回滚。**注意**：失败原因码的写入副作用（如第 5 次失败写锁定）必须在事务提交后再抛出，
 * 因此本文件采用 `TxOutcome`（`{ ok: false, error }`）在事务内返回错误、提交后统一 `throw`。
 *
 * 失败锁定口径（REQ-03、DES-80）：
 * - 按账号计数，阈值 5 次 / 锁定 15 分钟（自第 5 次失败时刻起）；
 * - 第 1～4 次与第 5 次失败均返回 `E_AUTH_FAILED`（第 5 次同一事务内写入 `locked_until`）；
 * - 锁定期内即使口令正确也返回 `E_ACCOUNT_LOCKED`（403），**不累加**失败计数，不影响已登录会话；
 * - 锁定到期后自动解锁并清零计数；成功登录清零计数；
 * - 账号不存在与口令错误**同码同文案**（管理员「用户名或口令错误，请重新输入」、读者「证件号或口令错误，请重新输入」）；
 * - 改密页的新口令不合规（`E_VALIDATION`）**不计入**登录失败次数（REQ-03 规则⑤）。
 *
 * 口令安全（DES-80、NFR-07）：`scrypt` 加盐哈希（`db/seed.ts` 的 `hashPassword` / `verifyPassword`，
 * 校验用 `timingSafeEqual`）；任何返回值、响应、异常文案都不含明文口令与会话令牌。
 */

import { isUniqueConstraintError, withImmediateTransaction, type Database } from '../db/connection';
import { checkPasswordPolicy, hashPassword, verifyPassword } from '../db/seed';
import { now, nowPlusMinutes, today } from '../domain/clock';
import { AppError, fieldValidationError, notFoundError } from '../errors';
import {
  SESSION_TTL_MINUTES,
  generateSessionToken,
  hashSessionToken,
  type AuthContext,
  type SubjectType,
} from '../guards/session';
import * as repo from '../repo/auth';
import type { ReaderListFilters, ReaderStatus, ReaderType, ReaderView } from '../repo/auth';

// ---------------------------------------------------------------------------
// 常量与输入口径
// ---------------------------------------------------------------------------

/** 证件号规范化后长度下界（REQ-11：4–32 位）。 */
export const CARD_NO_MIN_LENGTH = 4;
/** 证件号规范化后长度上界。 */
export const CARD_NO_MAX_LENGTH = 32;
/** 连续登录失败锁定阈值（REQ-03 规则①）。 */
export const MAX_FAILED_ATTEMPTS = 5;
/** 锁定时长（分钟，REQ-03 规则①）。 */
export const LOCK_MINUTES = 15;
/** 读者姓名最大长度。 */
export const READER_NAME_MAX_LENGTH = 50;
/** 联系方式最大长度。 */
export const READER_CONTACT_MAX_LENGTH = 100;
/** 管理员用户名最大长度。 */
export const USERNAME_MAX_LENGTH = 64;
/** 列表默认每页条数 / 上限（NFR-13）。 */
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
/** 停用读者时预约的取消原因（REQ-12 规则①、7.1 终态字段口径）。 */
export const READER_DISABLE_CANCEL_REASON = '读者账号停用';

/** 读者类型值域（落库口径为 `其他读者`；接口层兼容别名 `其他`）。 */
export const READER_TYPES: readonly ReaderType[] = Object.freeze(['学生', '教师', '其他读者']);
const READER_TYPE_ALIASES: Readonly<Record<string, ReaderType>> = Object.freeze({
  学生: '学生',
  教师: '教师',
  其他读者: '其他读者',
  其他: '其他读者',
});

/** 账号状态值域（REQ-12）。 */
export const READER_STATUSES: readonly ReaderStatus[] = Object.freeze(['正常', '停用']);

// ---------------------------------------------------------------------------
// 通用校验与转换
// ---------------------------------------------------------------------------

function toHalfWidth(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) as number;
    if (code === 0x3000) out += ' ';
    else if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0);
    else out += ch;
  }
  return out;
}

/**
 * 证件号规范化（REQ-05、REQ-11、schema 口径）：全角转半角 → 去首尾空白 → 半角大写。
 * 规范化结果即读者登录名（`reader.card_no_norm`），唯一且创建后不可改。
 */
export function normalizeCardNo(raw: string): string {
  return toHalfWidth(raw).trim().toUpperCase();
}

/** 脱敏证件号：`****` + 后 4 位（DEC-08、DES-22 C-7 全站唯一格式）。 */
export function maskCardNo(cardNoNorm: string): string {
  return `****${cardNoNorm.slice(-4)}`;
}

function requireText(value: unknown, label: string, field: string, maxLength?: number): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw fieldValidationError(label, '不能为空', { field });
  }
  const text = value.trim();
  if (maxLength !== undefined && text.length > maxLength) {
    throw fieldValidationError(label, `长度不得超过 ${maxLength} 位`, { field });
  }
  return text;
}

function optionalText(value: unknown, label: string, field: string, maxLength: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw fieldValidationError(label, '须为文本', { field });
  const text = value.trim();
  if (text.length === 0) return null;
  if (text.length > maxLength) throw fieldValidationError(label, `长度不得超过 ${maxLength} 位`, { field });
  return text;
}

/** 口令类输入：不 trim（口令可含首尾空格），只做非空字符串校验。 */
function requireSecret(value: unknown, label: string, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw fieldValidationError(label, '不能为空', { field });
  }
  return value;
}

/** 读取并规范化证件号；规范化后长度须在 4–32 位（REQ-11 失败反馈）。 */
function readCardNo(value: unknown): { norm: string; display: string } {
  const display = requireText(value, '证件号', 'cardNo');
  const norm = normalizeCardNo(display);
  if (norm.length < CARD_NO_MIN_LENGTH || norm.length > CARD_NO_MAX_LENGTH) {
    throw fieldValidationError(
      '证件号',
      `规范化后长度须为 ${CARD_NO_MIN_LENGTH}–${CARD_NO_MAX_LENGTH} 位（去首尾空白、统一半角与大写）`,
      { field: 'cardNo' },
    );
  }
  return { norm, display };
}

function readReaderType(value: unknown): ReaderType {
  const text = typeof value === 'string' ? value.trim() : '';
  const resolved = READER_TYPE_ALIASES[text];
  if (resolved === undefined) {
    throw fieldValidationError('读者类型', '须为「学生」「教师」「其他读者」之一', { field: 'readerType' });
  }
  return resolved;
}

function readReaderStatus(value: unknown): ReaderStatus {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text !== '正常' && text !== '停用') {
    throw fieldValidationError('账号状态', '须为「正常」或「停用」之一', { field: 'status' });
  }
  return text;
}

function parsePositiveInt(
  value: unknown,
  fallback: number,
  label: string,
  field: string,
  max?: number,
): number {
  if (value === undefined || value === null || value === '') return fallback;
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^\d+$/.test(text)) throw fieldValidationError(label, '须为正整数', { field });
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw fieldValidationError(label, '须为正整数', { field });
  if (max !== undefined && parsed > max) throw fieldValidationError(label, `不得超过 ${max}`, { field });
  return parsed;
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** 口令策略校验：长度 ≥ 8 且同时含字母与数字（DES-80、REQ-01 规则④）。 */
function assertPasswordPolicy(password: string, field: string): void {
  const violations = checkPasswordPolicy(password);
  if (violations.length > 0) {
    throw new AppError('E_VALIDATION', 'PASSWORD_POLICY', { 违规项: violations.join('、') }, { field });
  }
}

/** 「不得与当前口令相同」（DES-80 口令策略第 3 条）。 */
function samePasswordError(field: string): AppError {
  return new AppError('E_VALIDATION', 'PASSWORD_POLICY', { 违规项: '不得与当前口令相同' }, { field });
}

// ---------------------------------------------------------------------------
// 失败锁定判定（REQ-03、DES-80）
// ---------------------------------------------------------------------------

interface LockEvaluation {
  /** 仍在锁定期 → 剩余分钟（≥ 1）；未锁定或锁定已到期 → null */
  remainingMinutes: number | null;
  /** 本次校验前应采用的失败计数基数（锁定到期后按 0 重新计数，REQ-03 规则③） */
  failedCountBase: number;
}

function evaluateLock(lockedUntil: string | null, failedCount: number, nowMs: number): LockEvaluation {
  if (lockedUntil === null) return { remainingMinutes: null, failedCountBase: failedCount };
  const untilMs = Date.parse(lockedUntil);
  if (!Number.isFinite(untilMs) || nowMs >= untilMs) {
    // 锁定已到期：自动解锁并清零计数（REQ-03 规则③）
    return { remainingMinutes: null, failedCountBase: 0 };
  }
  const remaining = Math.max(1, Math.ceil((untilMs - nowMs) / 60_000));
  return { remainingMinutes: remaining, failedCountBase: failedCount };
}

/** 事务内返回、提交后抛出（保证失败计数 / 锁定写入不被回滚）。 */
type TxOutcome<T> = { ok: true; value: T } | { ok: false; error: AppError };

// ---------------------------------------------------------------------------
// 对外数据结构
// ---------------------------------------------------------------------------

/** 登录 / 当前主体信息（不含口令与令牌）。 */
export interface PublicSubject {
  subjectType: SubjectType;
  subjectId: number;
  username?: string;
  name?: string;
  cardNo?: string;
  readerType?: ReaderType;
  mustChangePassword: boolean;
}

export interface LoginResult {
  /** 会话令牌（仅用于写 Cookie，不进响应体、不写日志） */
  token: string;
  subject: PublicSubject;
}

export interface MeResult extends PublicSubject {
  status?: ReaderStatus;
  unreadNotificationCount: number;
}

/** 读者档案（响应数据，绝不包含口令哈希与凭据版本）。 */
export interface ReaderDetail {
  id: number;
  name: string;
  /** 证件号展示值（`card_no_display`，管理员录入时的原文去首尾空白） */
  cardNo: string;
  /** 规范化证件号（登录名，唯一且创建后不可改） */
  cardNoNorm: string;
  readerType: ReaderType;
  contact: string | null;
  status: ReaderStatus;
  mustChangePassword: boolean;
  failedCount: number;
  lockedUntil: string | null;
  /** 当前是否处于登录锁定期（按 clock 计算） */
  locked: boolean;
  createdAt: string;
}

export interface ReaderListResult {
  items: ReaderDetail[];
  pagination: { total: number; page: number; pageSize: number };
}

function toReaderDetail(row: ReaderView, nowMs: number): ReaderDetail {
  const untilMs = row.locked_until === null ? NaN : Date.parse(row.locked_until);
  return {
    id: row.id,
    name: row.name,
    cardNo: row.card_no_display,
    cardNoNorm: row.card_no_norm,
    readerType: row.reader_type,
    contact: row.contact,
    status: row.status,
    mustChangePassword: row.must_change_pwd === 1,
    failedCount: row.failed_count,
    lockedUntil: row.locked_until,
    locked: Number.isFinite(untilMs) && untilMs > nowMs,
    createdAt: row.created_at,
  };
}

function readReaderDetail(db: Database, id: number): ReaderDetail {
  const view = repo.findReaderViewById(db, id);
  if (view === undefined) throw notFoundError('读者');
  return toReaderDetail(view, Date.parse(now()));
}

// ---------------------------------------------------------------------------
// 登录（DES-31、DES-41、REQ-01、REQ-03、REQ-05）
// ---------------------------------------------------------------------------

export interface AdminLoginInput {
  username?: unknown;
  password?: unknown;
}

/**
 * 管理员登录（`POST /api/auth/admin/login`）。
 * 失败码：`E_VALIDATION`（输入为空）、`E_AUTH_FAILED`（管理员分支文案）、`E_ACCOUNT_LOCKED`。
 */
export function adminLogin(db: Database, input: AdminLoginInput): LoginResult {
  const username = requireText(input.username, '用户名', 'username', USERNAME_MAX_LENGTH);
  const password = requireSecret(input.password, '口令', 'password');

  const outcome = withImmediateTransaction(db, (): TxOutcome<LoginResult> => {
    const nowIso = now();
    const nowMs = Date.parse(nowIso);
    const admin = repo.findAdminByUsername(db, username);

    if (admin === undefined) {
      // 账号不存在与口令错误同码同文案（不泄露账号是否存在）
      return { ok: false, error: new AppError('E_AUTH_FAILED', 'ADMIN_LOGIN') };
    }

    const lock = evaluateLock(admin.locked_until, admin.failed_count, nowMs);
    if (lock.remainingMinutes !== null) {
      // 锁定期内即使口令正确也拒绝，且不累加失败计数（REQ-03 规则②）
      return {
        ok: false,
        error: new AppError('E_ACCOUNT_LOCKED', 'DEFAULT', { 剩余分钟: lock.remainingMinutes }),
      };
    }

    if (!verifyPassword(password, admin.password_hash)) {
      const nextCount = lock.failedCountBase + 1;
      if (nextCount >= MAX_FAILED_ATTEMPTS) {
        // 第 5 次失败：仍返回 E_AUTH_FAILED，同一事务写 15 分钟锁定
        repo.setAdminLoginFailure(db, admin.id, MAX_FAILED_ATTEMPTS, nowPlusMinutes(LOCK_MINUTES));
      } else {
        repo.setAdminLoginFailure(db, admin.id, nextCount, null);
      }
      return { ok: false, error: new AppError('E_AUTH_FAILED', 'ADMIN_LOGIN') };
    }

    // 凭证有效：清零失败计数与锁定、记录最后登录时刻
    repo.markAdminLoginSuccess(db, admin.id, nowIso);

    const token = generateSessionToken();
    repo.insertSession(db, {
      subjectType: 'admin',
      subjectId: admin.id,
      tokenHash: hashSessionToken(token),
      credVersion: admin.cred_version,
      lastActiveAt: nowIso,
      expiresAt: nowPlusMinutes(SESSION_TTL_MINUTES),
    });

    return {
      ok: true,
      value: {
        token,
        subject: {
          subjectType: 'admin',
          subjectId: admin.id,
          username: admin.username,
          mustChangePassword: admin.must_change_pwd === 1,
        },
      },
    };
  });

  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

export interface ReaderLoginInput {
  cardNo?: unknown;
  password?: unknown;
}

/**
 * 读者登录（`POST /api/auth/reader/login`）。
 * 失败码：`E_VALIDATION`（证件号 / 口令为空或证件号格式不合法）、`E_AUTH_FAILED`（读者分支文案）、
 * `E_ACCOUNT_LOCKED`、`E_ACCOUNT_DISABLED`。
 */
export function readerLogin(db: Database, input: ReaderLoginInput): LoginResult {
  const card = readCardNo(input.cardNo);
  const password = requireSecret(input.password, '口令', 'password');

  const outcome = withImmediateTransaction(db, (): TxOutcome<LoginResult> => {
    const nowIso = now();
    const nowMs = Date.parse(nowIso);
    const reader = repo.findReaderByCardNo(db, card.norm);

    if (reader === undefined) {
      // 证件号不存在与口令错误同码同文案（不泄露账号是否存在）
      return { ok: false, error: new AppError('E_AUTH_FAILED', 'READER_LOGIN') };
    }

    const lock = evaluateLock(reader.locked_until, reader.failed_count, nowMs);
    if (lock.remainingMinutes !== null) {
      return {
        ok: false,
        error: new AppError('E_ACCOUNT_LOCKED', 'DEFAULT', { 剩余分钟: lock.remainingMinutes }),
      };
    }

    if (!verifyPassword(password, reader.password_hash)) {
      const nextCount = lock.failedCountBase + 1;
      if (nextCount >= MAX_FAILED_ATTEMPTS) {
        repo.setReaderLoginFailure(db, reader.id, MAX_FAILED_ATTEMPTS, nowPlusMinutes(LOCK_MINUTES));
      } else {
        repo.setReaderLoginFailure(db, reader.id, nextCount, null);
      }
      return { ok: false, error: new AppError('E_AUTH_FAILED', 'READER_LOGIN') };
    }

    // 凭证有效：先清零失败计数与锁定
    repo.markReaderLoginSuccess(db, reader.id);

    // 账号停用：口令正确时明确告知（错误口令方仍只得到 E_AUTH_FAILED，不泄露账号存在）
    if (reader.status === '停用') {
      return { ok: false, error: new AppError('E_ACCOUNT_DISABLED', 'DEFAULT') };
    }

    const token = generateSessionToken();
    repo.insertSession(db, {
      subjectType: 'reader',
      subjectId: reader.id,
      tokenHash: hashSessionToken(token),
      credVersion: reader.cred_version,
      lastActiveAt: nowIso,
      expiresAt: nowPlusMinutes(SESSION_TTL_MINUTES),
    });

    return {
      ok: true,
      value: {
        token,
        subject: {
          subjectType: 'reader',
          subjectId: reader.id,
          name: reader.name,
          cardNo: reader.card_no_display,
          readerType: reader.reader_type,
          mustChangePassword: reader.must_change_pwd === 1,
        },
      },
    };
  });

  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

/** 退出登录：立即作废当前会话（REQ-04 规则④）。 */
export function logout(db: Database, sessionId: number): void {
  withImmediateTransaction(db, () => {
    repo.deleteSessionById(db, sessionId);
  });
}

/** 当前主体信息（`GET /api/auth/me`：主体信息 + 改密标记 + 未读通知数）。 */
export function getMe(db: Database, auth: AuthContext): MeResult {
  const subject = auth.subject;
  if (subject.type === 'admin') {
    return {
      subjectType: 'admin',
      subjectId: subject.id,
      username: subject.username,
      mustChangePassword: subject.mustChangePwd,
      unreadNotificationCount: 0,
    };
  }
  return {
    subjectType: 'reader',
    subjectId: subject.id,
    name: subject.name,
    cardNo: subject.cardNoDisplay,
    readerType: subject.readerType,
    status: subject.status,
    mustChangePassword: subject.mustChangePwd,
    unreadNotificationCount: repo.countUnreadNotifications(db, subject.id),
  };
}

// ---------------------------------------------------------------------------
// 本人改密（REQ-01 规则④⑤、REQ-05、DES-22 C-9、DES-78）
// ---------------------------------------------------------------------------

export interface ChangeOwnPasswordInput {
  newPassword?: unknown;
  confirmPassword?: unknown;
}

export interface ChangeOwnPasswordResult {
  subjectType: SubjectType;
  subjectId: number;
  mustChangePassword: false;
  credVersion: number;
}

/**
 * 本人改密（`POST /api/auth/password/change`，管理员与读者共用）：
 * - 输入**只有**新口令 + 确认口令，**不校验原口令**（请求体中的 `oldPassword` 等字段一律忽略）；
 * - 新口令不合规 → `E_VALIDATION`（`PASSWORD_POLICY` 分支），不计入登录失败次数（REQ-03 规则⑤）；
 * - 成功后同一事务内：`password_hash` 更新、`must_change_pwd=0`、`cred_version + 1`，
 *   并同步当前会话的凭据版本快照（当前会话继续有效，其余会话因版本不一致立即失效）。
 */
export function changeOwnPassword(
  db: Database,
  auth: AuthContext,
  input: ChangeOwnPasswordInput,
): ChangeOwnPasswordResult {
  const newPassword = requireSecret(input.newPassword, '新口令', 'newPassword');
  const confirmPassword = requireSecret(input.confirmPassword, '确认口令', 'confirmPassword');
  if (newPassword !== confirmPassword) {
    throw fieldValidationError('确认口令', '两次输入的新口令不一致', { field: 'confirmPassword' });
  }
  assertPasswordPolicy(newPassword, 'newPassword');

  const subject = auth.subject;
  const outcome = withImmediateTransaction(db, (): TxOutcome<number> => {
    const nowIso = now();
    const expiresAt = nowPlusMinutes(SESSION_TTL_MINUTES);

    if (subject.type === 'admin') {
      const admin = repo.findAdminById(db, subject.id);
      if (admin === undefined || admin.cred_version !== auth.credVersion) {
        // 会话快照与账号版本不一致（并发改密 / 口令被重置）→ 会话已失效
        return { ok: false, error: new AppError('E_SESSION_EXPIRED', 'DEFAULT') };
      }
      if (verifyPassword(newPassword, admin.password_hash)) {
        return { ok: false, error: samePasswordError('newPassword') };
      }
      const newVersion = admin.cred_version + 1;
      const changes = repo.updateAdminPassword(db, admin.id, admin.cred_version, hashPassword(newPassword), newVersion);
      if (changes !== 1) throw new Error('管理员口令更新失败（凭据版本并发冲突）');
      repo.syncSessionCredVersion(db, auth.sessionId, newVersion, nowIso, expiresAt);
      return { ok: true, value: newVersion };
    }

    const reader = repo.findReaderById(db, subject.id);
    if (reader === undefined || reader.cred_version !== auth.credVersion) {
      return { ok: false, error: new AppError('E_SESSION_EXPIRED', 'DEFAULT') };
    }
    if (verifyPassword(newPassword, reader.password_hash)) {
      return { ok: false, error: samePasswordError('newPassword') };
    }
    const newVersion = reader.cred_version + 1;
    const changes = repo.updateReaderOwnPassword(db, reader.id, reader.cred_version, hashPassword(newPassword), newVersion);
    if (changes !== 1) throw new Error('读者口令更新失败（凭据版本并发冲突）');
    repo.syncSessionCredVersion(db, auth.sessionId, newVersion, nowIso, expiresAt);
    return { ok: true, value: newVersion };
  });

  if (!outcome.ok) throw outcome.error;
  return {
    subjectType: subject.type,
    subjectId: subject.id,
    mustChangePassword: false,
    credVersion: outcome.value,
  };
}

// ---------------------------------------------------------------------------
// 读者账号管理（DES-41、REQ-11、REQ-12）
// ---------------------------------------------------------------------------

export interface CreateReaderInput {
  name?: unknown;
  cardNo?: unknown;
  readerType?: unknown;
  initialPassword?: unknown;
  contact?: unknown;
}

/** 读者开户（`POST /api/admin/readers`）：证件号规范化 4–32 位、唯一；初始口令须合策略。 */
export function createReader(db: Database, input: CreateReaderInput): ReaderDetail {
  const name = requireText(input.name, '姓名', 'name', READER_NAME_MAX_LENGTH);
  const card = readCardNo(input.cardNo);
  const readerType = readReaderType(input.readerType);
  const contact = optionalText(input.contact, '联系方式', 'contact', READER_CONTACT_MAX_LENGTH);
  const initialPassword = requireSecret(input.initialPassword, '初始口令', 'initialPassword');
  assertPasswordPolicy(initialPassword, 'initialPassword');

  const outcome = withImmediateTransaction(db, (): TxOutcome<number> => {
    if (repo.findReaderByCardNo(db, card.norm) !== undefined) {
      return { ok: false, error: new AppError('E_DUPLICATE_CARD', 'DEFAULT') };
    }
    try {
      const id = repo.insertReader(db, {
        name,
        cardNoNorm: card.norm,
        cardNoDisplay: card.display,
        readerType,
        contact,
        passwordHash: hashPassword(initialPassword),
        createdAt: now(),
      });
      return { ok: true, value: id };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        // 唯一约束兜底（DES-62 / DES-79）：证件号重复 → E_DUPLICATE_CARD
        return { ok: false, error: new AppError('E_DUPLICATE_CARD', 'DEFAULT') };
      }
      throw error;
    }
  });

  if (!outcome.ok) throw outcome.error;
  return readReaderDetail(db, outcome.value);
}

export interface ReaderListQuery {
  cardNo?: unknown;
  name?: unknown;
  readerType?: unknown;
  status?: unknown;
  page?: unknown;
  pageSize?: unknown;
}

/** 读者列表（`GET /api/admin/readers`）：证件号 / 姓名模糊、类型 / 状态筛选，默认每页 20 条（NFR-13）。 */
export function listReaders(db: Database, query: ReaderListQuery): ReaderListResult {
  const filters: ReaderListFilters = {};

  if (typeof query.cardNo === 'string' && query.cardNo.trim() !== '') {
    filters.cardNoPattern = `%${escapeLike(normalizeCardNo(query.cardNo))}%`;
  }
  if (typeof query.name === 'string' && query.name.trim() !== '') {
    filters.namePattern = `%${escapeLike(query.name.trim())}%`;
  }
  if (query.readerType !== undefined && query.readerType !== '') {
    filters.readerType = readReaderType(query.readerType);
  }
  if (query.status !== undefined && query.status !== '') {
    filters.status = readReaderStatus(query.status);
  }

  const page = parsePositiveInt(query.page, 1, '页码', 'page');
  const pageSize = parsePositiveInt(query.pageSize, DEFAULT_PAGE_SIZE, '每页条数', 'pageSize', MAX_PAGE_SIZE);

  const total = repo.countReaders(db, filters);
  const rows = repo.listReaders(db, filters, { limit: pageSize, offset: (page - 1) * pageSize });
  const nowMs = Date.parse(now());
  return {
    items: rows.map((row) => toReaderDetail(row, nowMs)),
    pagination: { total, page, pageSize },
  };
}

/** 读者详情（`GET /api/admin/readers/:id`）：不存在 → `E_NOT_FOUND`（读者）。 */
export function getReader(db: Database, id: number): ReaderDetail {
  return readReaderDetail(db, id);
}

export interface UpdateReaderInput {
  name?: unknown;
  /** 仅用于「试图修改证件号 → E_VALIDATION」判定；与当前规范化证件号相同则忽略 */
  cardNo?: unknown;
  readerType?: unknown;
  contact?: unknown;
}

/**
 * 编辑读者档案（`PATCH /api/admin/readers/:id`）：可改姓名 / 读者类型 / 联系方式；
 * 试图修改证件号 → `E_VALIDATION`（REQ-11 失败反馈）。
 */
export function updateReader(db: Database, id: number, input: UpdateReaderInput): ReaderDetail {
  const existing = repo.findReaderViewById(db, id);
  if (existing === undefined) throw notFoundError('读者');

  if (input.cardNo !== undefined) {
    const nextNorm = typeof input.cardNo === 'string' ? normalizeCardNo(input.cardNo) : null;
    if (nextNorm !== existing.card_no_norm) {
      throw fieldValidationError('证件号', '创建后不可修改', { field: 'cardNo' });
    }
  }

  const name =
    input.name === undefined ? existing.name : requireText(input.name, '姓名', 'name', READER_NAME_MAX_LENGTH);
  const readerType = input.readerType === undefined ? existing.reader_type : readReaderType(input.readerType);
  const contact =
    input.contact === undefined
      ? existing.contact
      : optionalText(input.contact, '联系方式', 'contact', READER_CONTACT_MAX_LENGTH);

  withImmediateTransaction(db, () => {
    repo.updateReaderProfile(db, id, { name, readerType, contact });
  });

  return readReaderDetail(db, id);
}

export interface ResetReaderPasswordInput {
  newPassword?: unknown;
  /** 兼容别名（开户字段名）；与 `newPassword` 同义 */
  initialPassword?: unknown;
}

export interface ResetReaderPasswordResult {
  id: number;
  cardNo: string;
  mustChangePassword: true;
  credVersion: number;
  /** 被立即作废的既有会话数 */
  sessionsRevoked: number;
}

/**
 * 管理员重置读者口令（`POST /api/admin/readers/:id/reset-password`，REQ-11 规则②、DES-78）：
 * 同一事务内：口令哈希更新、`must_change_pwd=1`、失败计数清零、解锁、`cred_version + 1`、
 * 删除该读者全部会话（既有会话立即作废）。响应不含明文口令。
 */
export function resetReaderPassword(
  db: Database,
  id: number,
  input: ResetReaderPasswordInput,
): ResetReaderPasswordResult {
  const raw = input.newPassword !== undefined ? input.newPassword : input.initialPassword;
  const newPassword = requireSecret(raw, '新口令', 'newPassword');
  assertPasswordPolicy(newPassword, 'newPassword');

  const outcome = withImmediateTransaction(db, (): TxOutcome<ResetReaderPasswordResult> => {
    const reader = repo.findReaderById(db, id);
    if (reader === undefined) return { ok: false, error: notFoundError('读者') };
    if (verifyPassword(newPassword, reader.password_hash)) {
      return { ok: false, error: samePasswordError('newPassword') };
    }
    const newVersion = reader.cred_version + 1;
    const changes = repo.resetReaderPassword(db, id, reader.cred_version, hashPassword(newPassword), newVersion);
    if (changes !== 1) throw new Error('读者口令重置失败（凭据版本并发冲突）');
    const sessionsRevoked = repo.deleteSessionsBySubject(db, 'reader', id);
    return {
      ok: true,
      value: {
        id,
        cardNo: reader.card_no_display,
        mustChangePassword: true,
        credVersion: newVersion,
        sessionsRevoked,
      },
    };
  });

  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

/**
 * 预约模块顺延函数签名（T-07 交付 `services/reservation.ts` 的 `advanceQueue`）：
 * `advanceQueue(tx, biblioId, releasedCopyId, readyDate)` —— 在同一事务内把释放副本顺延给队首
 * 「排队中」预约（锁定副本 + 写「预约到书」通知），无排队预约时把副本放回「在馆」。
 */
export type AdvanceQueueFn = (tx: Database, biblioId: number, releasedCopyId: number, readyDate: string) => void;

export interface DisableReaderHooks {
  /** T-07 交付后由路由层注入；未注入时走降级路径（见 `setReaderStatus`） */
  advanceQueue?: AdvanceQueueFn;
}

export interface SetReaderStatusInput {
  status?: unknown;
}

export interface SetReaderStatusResult {
  reader: ReaderDetail;
  /** 本次调用是否实际改变了状态（重复启停幂等返回 `false`） */
  changed: boolean;
  /** 被置为「已取消」（取消原因 = 读者账号停用）的预约数 */
  cancelledReservationCount: number;
  /** 解除锁定并需顺延的副本数（原「已到书待取」预约的 `locked_copy_id`） */
  releasedCopyCount: number;
  /** 是否已调用预约模块 `advanceQueue` 完成顺延（false 表示尚未接入或走了降级路径） */
  queueAdvanced: boolean;
}

/**
 * 读者账号启停（`POST /api/admin/readers/:id/status`，REQ-12、DES-78）。
 *
 * 停用在**同一事务**内完成：
 *   1. 账号状态 → 停用；
 *   2. 该读者既有会话立即作废（`DELETE FROM session`）；
 *   3. 其「已到书待取」预约 → 「已取消」（取消原因 = 读者账号停用），锁定的副本按队列顺延；
 *   4. 其余「排队中」预约 → 「已取消」（取消原因 = 读者账号停用）。
 * 事务内任一步失败整体回滚，不出现「已停用但预约未释放」的中间态（NFR-04）。
 *
 * 顺延的接入约定（T-07）：路由层注入 `hooks.advanceQueue` 即调用
 * `services/reservation.ts` 的 `advanceQueue(tx, biblioId, releasedCopyId, readyDate)`。
 * 未注入时（当前 T-07 未交付）走安全降级：该书目**无**「排队中」预约 → 把副本放回「在馆」；
 * **有**「排队中」预约 → 副本保持「预约保留」等待顺延（不抢占队首读者的顺延权），
 * 由 T-07 接入后补齐该单点调用。
 */
export function setReaderStatus(
  db: Database,
  id: number,
  input: SetReaderStatusInput,
  hooks: DisableReaderHooks = {},
): SetReaderStatusResult {
  const target = readReaderStatus(input.status);

  const outcome = withImmediateTransaction(db, (): TxOutcome<SetReaderStatusResult> => {
    const reader = repo.findReaderById(db, id);
    if (reader === undefined) return { ok: false, error: notFoundError('读者') };

    const nowMs = Date.parse(now());

    if (reader.status === target) {
      // 重复启停：幂等成功（不重复处置预约、不清空无关数据）
      const view = repo.findReaderViewById(db, id);
      if (view === undefined) return { ok: false, error: notFoundError('读者') };
      return {
        ok: true,
        value: {
          reader: toReaderDetail(view, nowMs),
          changed: false,
          cancelledReservationCount: 0,
          releasedCopyCount: 0,
          queueAdvanced: false,
        },
      };
    }

    const changes = repo.setReaderStatus(db, id, reader.status, target);
    if (changes !== 1) throw new Error('读者状态更新失败（并发冲突）');

    let cancelledReservationCount = 0;
    let releasedCopyCount = 0;
    let queueAdvanced = false;

    if (target === '停用') {
      // 2. 既有会话立即作废（REQ-04 规则③）
      repo.deleteSessionsBySubject(db, 'reader', id);

      // 3. 「已到书待取」预约置为已取消，并顺延其锁定副本
      const terminalAt = now();
      const readyDate = today();
      const readyRows = repo.listReadyReservationsByReader(db, id);
      for (const row of readyRows) {
        const affected = repo.cancelReservation(db, row.id, '已到书待取', READER_DISABLE_CANCEL_REASON, terminalAt);
        if (affected !== 1) continue; // 条件写未命中：该预约已被并发处置，不再处置其副本
        cancelledReservationCount += 1;
        if (row.locked_copy_id === null) continue;
        releasedCopyCount += 1;
        if (hooks.advanceQueue !== undefined) {
          hooks.advanceQueue(db, row.biblio_id, row.locked_copy_id, readyDate);
          queueAdvanced = true;
        } else if (!repo.hasQueuedReservation(db, row.biblio_id)) {
          // 降级路径：无排队预约 → 副本放回「在馆」；有排队预约 → 保持「预约保留」等待 T-07 顺延
          repo.setCopyInLibrary(db, row.locked_copy_id);
        }
      }

      // 4. 其余「排队中」预约批量置为已取消
      cancelledReservationCount += repo.cancelQueuedReservationsByReader(
        db,
        id,
        READER_DISABLE_CANCEL_REASON,
        terminalAt,
      );
    }

    const view = repo.findReaderViewById(db, id);
    if (view === undefined) throw new Error('读者状态更新后读取失败');
    return {
      ok: true,
      value: {
        reader: toReaderDetail(view, nowMs),
        changed: true,
        cancelledReservationCount,
        releasedCopyCount,
        queueAdvanced,
      },
    };
  });

  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

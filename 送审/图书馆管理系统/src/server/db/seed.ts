/**
 * 初始化数据（DES-63、REQ-32、DEC-03）。
 *
 * 初始化内容（仅初始数据，**不写**任何示例书目 / 副本 / 读者）：
 * - 1 条 `admin_account`：`username='admin'`、`cred_version=0`、`must_change_pwd=1`，
 *   口令为启动时随机生成的一次性口令（scrypt 加盐哈希入库，明文只经返回值交给 index.ts 打印一次，不落日志）；
 * - 3 条 `rule_param`：学生 10/30/1/30/3/3、教师 20/60/2/30/5/5、其他读者 5/15/1/15/2/3
 *   （借阅上限 / 借期天数 / 可续借次数 / 每次续借天数 / 预约上限 / 到书保留天数）；
 * - 1 条 `sys_config`：`id=1`、`fine_unit_fen=10`（分/册/天）；
 * - 6 条基础分类字典：文学、科技、历史、艺术、教育、其他。
 *
 * 原子性：`bootstrapDatabase` 在单个 `BEGIN IMMEDIATE` 事务内「执行 schema.sql + 写初始化数据」，
 * 任一步失败即 ROLLBACK，不留初始状态残留。
 *
 * 口令哈希口径（DES-10、DES-82）：Node 内置 `crypto.scrypt`，N=16384、r=8、p=1，16 字节随机盐，32 字节派生密钥；
 * 存储格式 `scrypt$16384$8$1$<saltHex>$<hashHex>`；校验用 `crypto.timingSafeEqual`。
 * 口令策略（DES-81）：长度 ≥ 8、同时含字母与数字（与改密校验一致）。
 */

import crypto from 'node:crypto';
import type { Database } from './connection';
import { applySchema, withImmediateTransaction } from './connection';

export const INITIAL_ADMIN_USERNAME = 'admin';
export const INITIAL_FINE_UNIT_FEN = 10;
export const PASSWORD_HASH_SCHEME = 'scrypt';
export const SCRYPT_N = 16384;
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
export const SCRYPT_KEY_LEN = 32;
export const SCRYPT_SALT_BYTES = 16;
export const SCRYPT_MAXMEM = 64 * 1024 * 1024;

/** 口令策略：长度 ≥ 8 且同时含字母与数字。 */
export const PASSWORD_MIN_LENGTH = 8;

export interface InitialRuleParam {
  reader_type: '学生' | '教师' | '其他读者';
  loan_limit: number;
  loan_days: number;
  max_renew: number;
  renew_days: number;
  reserve_limit: number;
  hold_days: number;
}

/** 三类读者默认规则参数（DES-63、DES-97，与上游附录 B 同值）。 */
export const INITIAL_RULE_PARAMS: readonly InitialRuleParam[] = Object.freeze([
  { reader_type: '学生', loan_limit: 10, loan_days: 30, max_renew: 1, renew_days: 30, reserve_limit: 3, hold_days: 3 },
  { reader_type: '教师', loan_limit: 20, loan_days: 60, max_renew: 2, renew_days: 30, reserve_limit: 5, hold_days: 5 },
  { reader_type: '其他读者', loan_limit: 5, loan_days: 15, max_renew: 1, renew_days: 15, reserve_limit: 2, hold_days: 3 },
]);

/** 预置基础分类字典（DES-63）。 */
export const INITIAL_CATEGORIES: readonly string[] = Object.freeze(['文学', '科技', '历史', '艺术', '教育', '其他']);

/** 判断是否满足口令策略（≥ 8 位且同时含字母与数字）；返回违规项列表（空数组表示合规）。 */
export function checkPasswordPolicy(password: string): string[] {
  const violations: string[] = [];
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) violations.push('长度不足 8 位');
  if (typeof password !== 'string' || !/[A-Za-z]/.test(password)) violations.push('未包含字母');
  if (typeof password !== 'string' || !/[0-9]/.test(password)) violations.push('未包含数字');
  return violations;
}

/** 计算口令哈希：`scrypt$16384$8$1$<saltHex>$<hashHex>`。 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES);
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `${PASSWORD_HASH_SCHEME}$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

/** 校验口令与存储哈希是否匹配（常量时间比较；格式非法返回 false）。 */
export function verifyPassword(password: string, stored: string): boolean {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== PASSWORD_HASH_SCHEME) return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4];
  const hashHex = parts[5];
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(hashHex)) return false;
  const expected = Buffer.from(hashHex, 'hex');
  if (expected.length === 0) return false;
  let actual: Buffer;
  try {
    actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length, {
      N: n,
      r,
      p,
      maxmem: SCRYPT_MAXMEM,
    });
  } catch {
    return false;
  }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';
const ALPHABET = UPPER + LOWER + DIGITS;

/**
 * 生成一次性初始口令：12 位，至少 1 个大写字母、1 个小写字母、1 个数字（满足口令策略），
 * 排除易混淆字符（0/O、1/l/I）。
 */
export function generateInitialPassword(length = 12): string {
  const size = Math.max(PASSWORD_MIN_LENGTH, Math.trunc(length));
  const chars: string[] = [
    UPPER[crypto.randomInt(UPPER.length)],
    LOWER[crypto.randomInt(LOWER.length)],
    DIGITS[crypto.randomInt(DIGITS.length)],
  ];
  while (chars.length < size) chars.push(ALPHABET[crypto.randomInt(ALPHABET.length)]);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export interface SeedOptions {
  /** 项目根目录（传递给 applySchema 定位 schema.sql） */
  projectRoot?: string;
  /** 指定初始口令（仅测试/脚本使用）；不传时随机生成一次性口令 */
  initialPassword?: string;
  /** 管理员用户名，默认 `admin`（DES-63 固定值，不建议改动） */
  adminUsername?: string;
}

export interface SeedResult {
  /** 本次是否执行了初始化写入（false = 库中已有管理员，视为已初始化，未写任何数据） */
  seeded: boolean;
  adminUsername: string;
  /** 仅 `seeded=true` 时返回的一次性初始口令明文；调用方只允许打印一次，禁止写日志或落库 */
  initialPassword: string | null;
  ruleParamCount: number;
  categoryCount: number;
  fineUnitFen: number | null;
}

/** 库是否为初始库：`admin_account` 无任何记录即视为初始库（DES-63）。 */
export function isInitialDatabase(db: Database): boolean {
  const row = db.prepare('SELECT COUNT(*) AS n FROM admin_account').get() as { n: number } | undefined;
  return (row?.n ?? 0) === 0;
}

/** 在**已开启的事务内**写初始化数据（调用方负责事务边界）。 */
function seedInTransaction(db: Database, options: SeedOptions): SeedResult {
  const adminUsername = options.adminUsername ?? INITIAL_ADMIN_USERNAME;
  const existing = db.prepare('SELECT COUNT(*) AS n FROM admin_account').get() as { n: number } | undefined;
  const ruleCount = db.prepare('SELECT COUNT(*) AS n FROM rule_param').get() as { n: number } | undefined;
  const sysRow = db.prepare('SELECT fine_unit_fen FROM sys_config WHERE id = 1').get() as
    | { fine_unit_fen: number }
    | undefined;
  if ((existing?.n ?? 0) > 0) {
    return {
      seeded: false,
      adminUsername,
      initialPassword: null,
      ruleParamCount: ruleCount?.n ?? 0,
      categoryCount: INITIAL_CATEGORIES.length,
      fineUnitFen: sysRow?.fine_unit_fen ?? null,
    };
  }

  const initialPassword = options.initialPassword ?? generateInitialPassword();
  const violations = checkPasswordPolicy(initialPassword);
  if (violations.length > 0) {
    throw new Error(`初始口令不符合口令策略：${violations.join('、')}`);
  }

  db.prepare(
    `INSERT INTO admin_account (username, password_hash, cred_version, must_change_pwd, failed_count, locked_until, last_login_at)
     VALUES (?, ?, 0, 1, 0, NULL, NULL)`,
  ).run(adminUsername, hashPassword(initialPassword));

  const insertRule = db.prepare(
    `INSERT OR IGNORE INTO rule_param (reader_type, loan_limit, loan_days, max_renew, renew_days, reserve_limit, hold_days)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const rule of INITIAL_RULE_PARAMS) {
    insertRule.run(
      rule.reader_type,
      rule.loan_limit,
      rule.loan_days,
      rule.max_renew,
      rule.renew_days,
      rule.reserve_limit,
      rule.hold_days,
    );
  }

  db.prepare('INSERT OR IGNORE INTO sys_config (id, fine_unit_fen) VALUES (1, ?)').run(INITIAL_FINE_UNIT_FEN);

  const insertCategory = db.prepare('INSERT OR IGNORE INTO category (name, enabled) VALUES (?, 1)');
  for (const name of INITIAL_CATEGORIES) insertCategory.run(name);

  const insertedRules = db.prepare('SELECT COUNT(*) AS n FROM rule_param').get() as { n: number };
  const insertedCategories = db.prepare('SELECT COUNT(*) AS n FROM category').get() as { n: number };
  const finalSys = db.prepare('SELECT fine_unit_fen FROM sys_config WHERE id = 1').get() as {
    fine_unit_fen: number;
  };

  return {
    seeded: true,
    adminUsername,
    initialPassword,
    ruleParamCount: insertedRules.n,
    categoryCount: insertedCategories.n,
    fineUnitFen: finalSys.fine_unit_fen,
  };
}

/**
 * 写初始化数据（独立事务）：要求 schema 已应用；库已有管理员时直接返回 `seeded:false`（幂等）。
 */
export function seedInitialData(db: Database, options: SeedOptions = {}): SeedResult {
  return withImmediateTransaction(db, () => seedInTransaction(db, options));
}

/**
 * 启动引导（DES-63）：**单个 `BEGIN IMMEDIATE` 事务**内「执行 schema.sql → 写初始化数据」，
 * 任一步失败整体回滚（不留半初始状态）。
 */
export function bootstrapDatabase(db: Database, options: SeedOptions = {}): SeedResult {
  return withImmediateTransaction(db, () => {
    applySchema(db, options.projectRoot);
    return seedInTransaction(db, options);
  });
}

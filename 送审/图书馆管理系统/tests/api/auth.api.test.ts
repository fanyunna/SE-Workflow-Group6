/**
 * T-03 验收测试：认证、会话、访问控制（五步守卫）与读者账号管理（REQ-01～REQ-06、REQ-11、REQ-12、REQ-33）。
 *
 * 说明：
 * - 直接装配 `buildApp`（错误兜底） + `registerAuthRoutes` + `registerReaderAdminRoutes`，
 *   不经 `routes/index.ts`（该文件由 T-10 覆盖为完整装配）；
 * - 另注册两条探针路由 `/api/reader/probe`（`requireReader`）用于验证读者端步 2/3 守卫
 *   （读者端业务接口由 T-05/T-07 等任务交付，本任务不涉及）；
 * - 数据库用内存库 + `bootstrapDatabase` 初始化；时间相关用例用 `setFixedNow` 注入时钟。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, type AppContext } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { closeDatabase, openDatabase, type Database } from '../../src/server/db/connection';
import { bootstrapDatabase, hashPassword, verifyPassword } from '../../src/server/db/seed';
import { setFixedNow } from '../../src/server/domain/clock';
import { SESSION_COOKIE_NAME } from '../../src/server/guards/session';
import { requireReader } from '../../src/server/guards/rbac';
import { registerReaderAdminRoutes, type ReaderAdminRoutesOptions } from '../../src/server/routes/admin/readers';
import { registerAuthRoutes } from '../../src/server/routes/auth';
import { runResetAdminPassword, type ResetScriptIO } from '../../src/server/scripts/reset-admin-password';

// >>> T03-SQLITE-FALLBACK-BEGIN
// 测试环境适配：better-sqlite3 原生绑定可用时（真实开发/CI 环境）直接用真实模块；
// 仅当它能被 import 但无法构造连接（如本机未执行 install 脚本的离线环境）时，
// 才回退到 node:sqlite 实现的最小 API。两种情况下本文件的断言完全一致；
// 生产代码不引用本适配，仅在本测试文件生效。
vi.mock('better-sqlite3', async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  // 原生绑定在「构造 Database」时才加载，故以一次 :memory: 探针判定是否可用
  for (const candidate of [real.default, real]) {
    if (typeof candidate !== 'function') continue;
    try {
      const probe = new (candidate as new (dbPath: string) => { close?: () => void })(':memory:');
      probe.close?.();
      return real;
    } catch {
      // 换一个导出形状再试；都不可用则落到下方 node:sqlite 回退
    }
  }

  const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  const sqlite = getBuiltin?.('node:sqlite') as { DatabaseSync: new (dbPath: string) => unknown } | undefined;
  if (sqlite === undefined) {
    throw new Error('better-sqlite3 原生绑定不可用，且当前 Node 无 node:sqlite（需 Node ≥ 22 或安装 better-sqlite3 原生模块后重跑）');
  }

  const mapError = (error: unknown): never => {
    const err = error as { message?: string; code?: string };
    const message = typeof err.message === 'string' ? err.message : String(error);
    if (message.startsWith('UNIQUE constraint failed')) err.code = 'SQLITE_CONSTRAINT_UNIQUE';
    else if (message.startsWith('CHECK constraint failed')) err.code = 'SQLITE_CONSTRAINT_CHECK';
    else if (message.startsWith('FOREIGN KEY constraint failed')) err.code = 'SQLITE_CONSTRAINT_FOREIGNKEY';
    else if (message.startsWith('NOT NULL constraint failed')) err.code = 'SQLITE_CONSTRAINT_NOTNULL';
    throw error;
  };
  type RawStmt = {
    get: (...params: unknown[]) => unknown;
    all: (...params: unknown[]) => unknown[];
    run: (...params: unknown[]) => { changes: number | bigint; lastInsertRowid: number | bigint };
  };
  class ShimStatement {
    private readonly stmt: RawStmt;
    constructor(stmt: RawStmt) {
      this.stmt = stmt;
    }
    get(...params: unknown[]): unknown {
      try {
        return this.stmt.get(...params);
      } catch (error) {
        return mapError(error);
      }
    }
    all(...params: unknown[]): unknown[] {
      try {
        return this.stmt.all(...params);
      } catch (error) {
        return mapError(error);
      }
    }
    run(...params: unknown[]): { changes: number; lastInsertRowid: number } {
      try {
        const info = this.stmt.run(...params);
        return { changes: Number(info.changes), lastInsertRowid: Number(info.lastInsertRowid) };
      } catch (error) {
        return mapError(error);
      }
    }
  }
  class ShimDatabase {
    private readonly db: {
      exec: (sql: string) => void;
      prepare: (sql: string) => RawStmt;
      close: () => void;
    };
    private isOpen = true;
    private inTx = false;
    constructor(dbPath: string) {
      this.db = new sqlite.DatabaseSync(dbPath) as unknown as ShimDatabase['db'];
    }
    get open(): boolean {
      return this.isOpen;
    }
    get inTransaction(): boolean {
      return this.inTx;
    }
    private track(sql: string): void {
      const head = (sql.trim().split(/\s+/)[0] ?? '').toUpperCase();
      if (head === 'BEGIN' || head === 'SAVEPOINT') this.inTx = true;
      else if (head === 'COMMIT' || head === 'ROLLBACK' || head === 'RELEASE') this.inTx = false;
    }
    pragma(sql: string): unknown[] {
      try {
        this.db.exec(`PRAGMA ${sql}`);
        return [];
      } catch (error) {
        return mapError(error);
      }
    }
    exec(sql: string): void {
      try {
        this.db.exec(sql);
        this.track(sql);
      } catch (error) {
        mapError(error);
      }
    }
    prepare(sql: string): ShimStatement {
      try {
        return new ShimStatement(this.db.prepare(sql));
      } catch (error) {
        return mapError(error);
      }
    }
    close(): void {
      this.isOpen = false;
      this.db.close();
    }
  }
    return { default: ShimDatabase };
});
// <<< T03-SQLITE-FALLBACK-END

const PROJECT_ROOT = process.cwd();
const ADMIN_USERNAME = 'admin';
const ADMIN_INITIAL = 'Admin12345';
const ADMIN_NEW = 'AdminNew1234';
const READER_PWD = 'Reader1234';
const READER_NEW_PWD = 'ReaderNew5678';
/** 直接写库的「历史会话」令牌明文（未经过登录接口，用于验证凭据版本不一致即失效）。 */
const STALE_TOKEN = 'stale-token-from-before-reset';

// ---------------------------------------------------------------------------
// 测试脚手架
// ---------------------------------------------------------------------------

interface TestEnv {
  app: FastifyInstance;
  db: Database;
  ctx: AppContext;
  close: () => void;
}

function createEnv(hooks?: ReaderAdminRoutesOptions['hooks']): TestEnv {
  const db = openDatabase(':memory:');
  bootstrapDatabase(db, { projectRoot: PROJECT_ROOT, initialPassword: ADMIN_INITIAL });
  const ctx: AppContext = { db, config: loadConfig({}, { projectRoot: PROJECT_ROOT }) };
  const app = buildApp(ctx);
  registerAuthRoutes(app, ctx);
  registerReaderAdminRoutes(app, ctx, { hooks });
  // 读者端探针路由（仅测试用）：验证 requireReader 的步 1/2/3
  app.get('/api/reader/probe', { preHandler: requireReader(ctx) }, async () => ({ data: { ok: true } }));
  return {
    app,
    db,
    ctx,
    close: () => {
      closeDatabase(db);
    },
  };
}

function setCookieList(res: { headers: Record<string, unknown> }): string[] {
  const raw = res.headers['set-cookie'];
  if (raw === undefined) return [];
  return Array.isArray(raw) ? raw.map(String) : [String(raw)];
}

/** 从响应取会话 Cookie 的 `lib_sid=...` 段（请求时放回 Cookie 头）。 */
function sessionCookie(res: { headers: Record<string, unknown> }): string {
  const candidate = setCookieList(res).find((item) => item.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (candidate === undefined) throw new Error('响应未设置会话 Cookie');
  return candidate.split(';')[0];
}

function tokenOf(res: { headers: Record<string, unknown> }): string {
  const pair = sessionCookie(res);
  return decodeURIComponent(pair.slice(SESSION_COOKIE_NAME.length + 1));
}

async function adminLogin(env: TestEnv, username: string = ADMIN_USERNAME, password: string = ADMIN_INITIAL) {
  return env.app.inject({ method: 'POST', url: '/api/auth/admin/login', payload: { username, password } });
}

/** 取一个「已改初始口令」的管理员会话 Cookie（先直接清 must_change_pwd 再登录，省去改密 scrypt 耗时）。 */
async function readyAdminCookie(env: TestEnv): Promise<string> {
  env.db.prepare('UPDATE admin_account SET must_change_pwd = 0').run();
  const res = await adminLogin(env, ADMIN_USERNAME, ADMIN_INITIAL);
  expect(res.statusCode).toBe(200);
  return sessionCookie(res);
}

async function readerLogin(env: TestEnv, cardNo: string, password: string) {
  return env.app.inject({ method: 'POST', url: '/api/auth/reader/login', payload: { cardNo, password } });
}

async function createReaderApi(env: TestEnv, cookie: string, overrides: Record<string, unknown> = {}) {
  const payload = {
    name: '张三',
    cardNo: 'S-2026-0001',
    readerType: '学生',
    initialPassword: READER_PWD,
    contact: '13800000000',
    ...overrides,
  };
  return env.app.inject({ method: 'POST', url: '/api/admin/readers', headers: { cookie }, payload });
}

/** 直接造一条「已改初始口令」的读者（避免本组用例反复走开户接口）。 */
function seedReaderRow(db: Database, overrides: Partial<{ name: string; cardNoNorm: string; readerType: string; status: string }> = {}): number {
    const nowIso = new Date().toISOString();
  const passwordHash = hashPassword(READER_PWD);
  const info = db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash, cred_version,
                           must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, 0, 1, 0, NULL, ?)`,
    )
    .run(
      overrides.name ?? '李四',
      overrides.cardNoNorm ?? 'T-2026-0002',
      overrides.cardNoNorm ?? 'T-2026-0002',
      overrides.readerType ?? '教师',
      overrides.status ?? '正常',
      passwordHash,
      nowIso,
    );
  return Number(info.lastInsertRowid);
}

function seedBiblioAndCopy(db: Database, copyStatus: string = '预约保留'): { biblioId: number; copyId: number } {
  const category = db.prepare('SELECT id FROM category ORDER BY id ASC LIMIT 1').get() as { id: number };
  const nowIso = '2026-03-10T00:00:00.000Z';
  const biblioInfo = db
    .prepare("INSERT INTO biblio (title, category_id, status, created_at) VALUES ('测试图书', ?, '正常', ?)")
    .run(category.id, nowIso);
  const biblioId = Number(biblioInfo.lastInsertRowid);
  const copyInfo = db
    .prepare("INSERT INTO copy (copy_code, biblio_id, location, status, damage_flag, created_at) VALUES (?, ?, 'A-01', ?, '无', ?)")
    .run(`C-${biblioId}-1`, biblioId, copyStatus, nowIso);
  return { biblioId, copyId: Number(copyInfo.lastInsertRowid) };
}

function insertReservation(
  db: Database,
  biblioId: number,
  readerId: number,
  status: '排队中' | '已到书待取',
  lockedCopyId: number | null,
): number {
  const isReady = status === '已到书待取';
  const info = db
    .prepare(
      `INSERT INTO reservation (biblio_id, reader_id, status, created_at, snap_hold_days, ready_date, hold_deadline, locked_copy_id)
       VALUES (?, ?, ?, '2026-03-10T00:00:00.000Z', 7, ?, ?, ?)`,
    )
    .run(biblioId, readerId, status, isReady ? '2026-03-10' : null, isReady ? '2026-03-13' : null, lockedCopyId);
  return Number(info.lastInsertRowid);
}

function captureIO(): { io: ResetScriptIO; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (line) => out.push(line), err: (line) => err.push(line) }, out, err };
}

// ---------------------------------------------------------------------------
// 1. 管理员登录、失败锁定与会话（REQ-01、REQ-03、REQ-04、DES-80）
// ---------------------------------------------------------------------------

describe('管理员登录与失败锁定', () => {
  let env: TestEnv;
  beforeEach(() => {
    env = createEnv();
  });
  afterEach(() => {
    env.close();
    setFixedNow(null);
  });

  it('登录成功：写 HttpOnly/SameSite=Lax Cookie，返回 mustChangePassword，库内只存 sha256(token)', async () => {
    const res = await adminLogin(env);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({ subjectType: 'admin', username: ADMIN_USERNAME, mustChangePassword: true });

    const cookie = setCookieList(res).find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`)) as string;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=28800');

    const token = tokenOf(res);
    expect(token.length).toBe(43); // 32 字节 base64url
    expect(JSON.stringify(body)).not.toContain(token);

    const rows = env.db.prepare('SELECT subject_type, subject_id, token_hash, cred_version FROM session').all() as Array<{
      subject_type: string;
      subject_id: number;
      token_hash: string;
      cred_version: number;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(crypto.createHash('sha256').update(token, 'utf8').digest('hex'));
    expect(rows[0].token_hash).not.toBe(token);
    expect(rows[0].cred_version).toBe(0);
  });

  it('用户名不存在与口令错误同码同文案（不泄露账号是否存在）', async () => {
    const wrongPwd = await adminLogin(env, ADMIN_USERNAME, 'WrongPass123');
    const noUser = await adminLogin(env, 'nobody', 'WrongPass123');
    expect(wrongPwd.statusCode).toBe(401);
    expect(noUser.statusCode).toBe(401);
    expect(wrongPwd.json()).toEqual(noUser.json());
    expect(wrongPwd.json()).toEqual({ code: 'E_AUTH_FAILED', message: '用户名或口令错误，请重新输入' });
  });

  it('第 1–4 次失败 E_AUTH_FAILED；第 5 次仍 E_AUTH_FAILED 且写 15 分钟锁定；锁定期正确口令也 E_ACCOUNT_LOCKED 且不累加计数', async () => {
    setFixedNow('2026-03-10T08:00:00Z');
    for (let i = 1; i <= 4; i += 1) {
      const res = await adminLogin(env, ADMIN_USERNAME, 'WrongPass123');
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('E_AUTH_FAILED');
      const row = env.db.prepare('SELECT failed_count, locked_until FROM admin_account').get() as {
        failed_count: number;
        locked_until: string | null;
      };
      expect(row.failed_count).toBe(i);
      expect(row.locked_until).toBeNull();
    }

    // 第 5 次失败：仍 E_AUTH_FAILED，同事务写入 locked_until = 08:15
    const fifth = await adminLogin(env, ADMIN_USERNAME, 'WrongPass123');
    expect(fifth.statusCode).toBe(401);
    expect(fifth.json().code).toBe('E_AUTH_FAILED');
    const locked = env.db.prepare('SELECT failed_count, locked_until FROM admin_account').get() as {
      failed_count: number;
      locked_until: string | null;
    };
    expect(locked.failed_count).toBe(5);
    expect(locked.locked_until).toBe('2026-03-10T08:15:00.000Z');

    // 锁定期内：正确口令仍被拒，且不累加失败计数
    setFixedNow('2026-03-10T08:01:00Z');
    const blocked = await adminLogin(env, ADMIN_USERNAME, ADMIN_INITIAL);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('E_ACCOUNT_LOCKED');
    expect(blocked.json().message).toContain('14');
    const after = env.db.prepare('SELECT failed_count, locked_until FROM admin_account').get() as {
      failed_count: number;
      locked_until: string | null;
    };
    expect(after.failed_count).toBe(5);
    expect(after.locked_until).toBe('2026-03-10T08:15:00.000Z');
    // 锁定期内没有签发任何会话
    expect((env.db.prepare('SELECT COUNT(*) AS n FROM session').get() as { n: number }).n).toBe(0);

    // 锁定到期：自动解锁并清零计数，正确口令登录成功
    setFixedNow('2026-03-10T08:16:00Z');
    const ok = await adminLogin(env, ADMIN_USERNAME, ADMIN_INITIAL);
    expect(ok.statusCode).toBe(200);
    const cleared = env.db.prepare('SELECT failed_count, locked_until FROM admin_account').get() as {
      failed_count: number;
      locked_until: string | null;
    };
    expect(cleared.failed_count).toBe(0);
    expect(cleared.locked_until).toBeNull();
  });

  it('第 5 次失败后 15 分钟整点仍锁定（边界：now < locked_until）', async () => {
    setFixedNow('2026-03-10T08:00:00Z');
    for (let i = 0; i < 5; i += 1) await adminLogin(env, ADMIN_USERNAME, 'WrongPass123');
    setFixedNow('2026-03-10T08:14:59Z');
    const still = await adminLogin(env, ADMIN_USERNAME, ADMIN_INITIAL);
    expect(still.statusCode).toBe(403);
    expect(still.json().code).toBe('E_ACCOUNT_LOCKED');
    expect(still.json().message).toContain('1');
    setFixedNow('2026-03-10T08:15:00Z');
    const unlocked = await adminLogin(env, ADMIN_USERNAME, ADMIN_INITIAL);
    expect(unlocked.statusCode).toBe(200);
  });

  it('成功登录后失败计数清零（未到第 5 次时）', async () => {
    for (let i = 0; i < 3; i += 1) await adminLogin(env, ADMIN_USERNAME, 'WrongPass123');
    expect((env.db.prepare('SELECT failed_count FROM admin_account').get() as { failed_count: number }).failed_count).toBe(3);
    const ok = await adminLogin(env, ADMIN_USERNAME, ADMIN_INITIAL);
    expect(ok.statusCode).toBe(200);
    expect((env.db.prepare('SELECT failed_count FROM admin_account').get() as { failed_count: number }).failed_count).toBe(0);
  });

  it('缺字段 → 400 E_VALIDATION（不进入口令校验）', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/auth/admin/login', payload: { username: 'admin' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('E_VALIDATION');
    expect(res.json().field).toBe('password');
  });
});

// ---------------------------------------------------------------------------
// 2. 未改初始口令门槛、本人改密、凭据版本（REQ-01 规则③④⑤、DES-78）
// ---------------------------------------------------------------------------

describe('未改初始口令门槛与本人改密', () => {
  let env: TestEnv;
  beforeEach(() => {
    env = createEnv();
  });
  afterEach(() => {
    env.close();
    setFixedNow(null);
  });

  it('初始口令状态：/api/auth/me 可访问（白名单），/api/admin/readers 返回 E_MUST_CHANGE_PWD', async () => {
    const login = await adminLogin(env);
    const cookie = sessionCookie(login);

    const me = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data).toMatchObject({
      subjectType: 'admin',
      username: ADMIN_USERNAME,
      mustChangePassword: true,
      unreadNotificationCount: 0,
    });

    const blocked = await env.app.inject({ method: 'GET', url: '/api/admin/readers', headers: { cookie } });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('E_MUST_CHANGE_PWD');
    expect(blocked.json().message).toBe('请先修改初始口令后再继续使用');
  });

  it('步 1 优先于步 3：无 Cookie / 无效 Cookie → 401 E_SESSION_EXPIRED（而非 403 E_MUST_CHANGE_PWD）', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/admin/readers' });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('E_SESSION_EXPIRED');

    const bad = await env.app.inject({
      method: 'GET',
      url: '/api/admin/readers',
      headers: { cookie: `${SESSION_COOKIE_NAME}=not-a-real-token` },
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().code).toBe('E_SESSION_EXPIRED');
  });

  it('改密成功：must_change_pwd→0、cred_version→1、当前会话继续有效、其它会话立即失效', async () => {
    const loginA = await adminLogin(env);
    const cookieA = sessionCookie(loginA);
    const loginB = await adminLogin(env);
    const cookieB = sessionCookie(loginB);

    const change = await env.app.inject({
      method: 'POST',
      url: '/api/auth/password/change',
      headers: { cookie: cookieA },
      payload: { newPassword: ADMIN_NEW, confirmPassword: ADMIN_NEW },
    });
    expect(change.statusCode).toBe(200);
    expect(change.json().data).toMatchObject({ subjectType: 'admin', mustChangePassword: false });

    const row = env.db
      .prepare('SELECT password_hash, must_change_pwd, cred_version FROM admin_account')
      .get() as { password_hash: string; must_change_pwd: number; cred_version: number };
    expect(row.must_change_pwd).toBe(0);
    expect(row.cred_version).toBe(1);
    expect(verifyPassword(ADMIN_NEW, row.password_hash)).toBe(true);
    expect(verifyPassword(ADMIN_INITIAL, row.password_hash)).toBe(false);

    // 当前会话：凭据版本快照同步为新值，继续有效且已可访问管理端接口
    const meA = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: cookieA } });
    expect(meA.statusCode).toBe(200);
    expect(meA.json().data.mustChangePassword).toBe(false);
    const list = await env.app.inject({ method: 'GET', url: '/api/admin/readers', headers: { cookie: cookieA } });
    expect(list.statusCode).toBe(200);

    // 其它会话：凭据版本不一致 → E_SESSION_EXPIRED
    const meB = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: cookieB } });
    expect(meB.statusCode).toBe(401);
    expect(meB.json().code).toBe('E_SESSION_EXPIRED');

    // 旧口令不能登录，新口令可登录且不再要求改密
    const oldLogin = await adminLogin(env, ADMIN_USERNAME, ADMIN_INITIAL);
    expect(oldLogin.statusCode).toBe(401);
    const newLogin = await adminLogin(env, ADMIN_USERNAME, ADMIN_NEW);
    expect(newLogin.statusCode).toBe(200);
    expect(newLogin.json().data.mustChangePassword).toBe(false);
  });

  it('改密输入不含「原口令」：请求体带 oldPassword 被忽略', async () => {
    const login = await adminLogin(env);
    const cookie = sessionCookie(login);
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/auth/password/change',
      headers: { cookie },
      payload: { oldPassword: 'totally-wrong', newPassword: ADMIN_NEW, confirmPassword: ADMIN_NEW },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.mustChangePassword).toBe(false);
  });

  it('改密不合规 → 400 E_VALIDATION，不改库、不计入登录失败次数', async () => {
    const login = await adminLogin(env);
    const cookie = sessionCookie(login);

    const cases: Array<{ payload: Record<string, unknown>; field: string }> = [
      { payload: { newPassword: 'Ab1', confirmPassword: 'Ab1' }, field: 'newPassword' }, // 长度不足
      { payload: { newPassword: 'abcdefgh', confirmPassword: 'abcdefgh' }, field: 'newPassword' }, // 无数字
      { payload: { newPassword: '12345678', confirmPassword: '12345678' }, field: 'newPassword' }, // 无字母
      { payload: { newPassword: ADMIN_NEW, confirmPassword: 'AdminNew12345' }, field: 'confirmPassword' }, // 两次不一致
      { payload: { newPassword: ADMIN_INITIAL, confirmPassword: ADMIN_INITIAL }, field: 'newPassword' }, // 与当前口令相同
      { payload: { newPassword: ADMIN_NEW }, field: 'confirmPassword' }, // 缺确认口令
    ];

    for (const testCase of cases) {
      const res = await env.app.inject({
        method: 'POST',
        url: '/api/auth/password/change',
        headers: { cookie },
        payload: testCase.payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('E_VALIDATION');
      expect(res.json().field).toBe(testCase.field);
    }

    const row = env.db.prepare('SELECT must_change_pwd, cred_version, failed_count FROM admin_account').get() as {
      must_change_pwd: number;
      cred_version: number;
      failed_count: number;
    };
    expect(row.must_change_pwd).toBe(1);
    expect(row.cred_version).toBe(0);
    expect(row.failed_count).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 3. 会话滑动 8 小时与退出登录（REQ-04、DES-80）
// ---------------------------------------------------------------------------

describe('会话滑动有效期与退出登录', () => {
  let env: TestEnv;
  beforeEach(() => {
    env = createEnv();
  });
  afterEach(() => {
    env.close();
    setFixedNow(null);
  });

  it('滑动 8 小时：每次有效请求顺延；超过 8 小时无操作即失效', async () => {
    setFixedNow('2026-03-10T08:00:00Z');
    const login = await adminLogin(env);
    const cookie = sessionCookie(login);

    setFixedNow('2026-03-10T15:59:00Z'); // 距上次活动 7h59m
    const first = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(first.statusCode).toBe(200);

    const touched = env.db.prepare('SELECT last_active_at, expires_at FROM session').get() as {
      last_active_at: string;
      expires_at: string;
    };
    expect(touched.last_active_at).toBe('2026-03-10T15:59:00.000Z');
    expect(touched.expires_at).toBe('2026-03-10T23:59:00.000Z');

    setFixedNow('2026-03-10T23:58:00Z'); // 距顺延后的 last_active 7h59m → 仍有效
    const second = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(second.statusCode).toBe(200);

    setFixedNow('2026-03-11T08:00:00Z'); // 距 23:58 已超 8h → 失效
    const expired = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(expired.statusCode).toBe(401);
    expect(expired.json().code).toBe('E_SESSION_EXPIRED');
  });

  it('退出登录：删除会话、清 Cookie，旧 Cookie 再用 → E_SESSION_EXPIRED', async () => {
    const login = await adminLogin(env);
    const cookie = sessionCookie(login);

    const out = await env.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect(out.statusCode).toBe(200);
    expect(out.json().data).toEqual({ loggedOut: true });
    const clear = setCookieList(out).find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`)) as string;
    expect(clear).toContain('Max-Age=0');
    expect((env.db.prepare('SELECT COUNT(*) AS n FROM session').get() as { n: number }).n).toBe(0);

    const again = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(again.statusCode).toBe(401);
    expect(again.json().code).toBe('E_SESSION_EXPIRED');
  });

  it('/api/auth/me 返回读者未读通知数', async () => {
    const readerId = seedReaderRow(env.db);
    const insert = env.db.prepare(
      'INSERT INTO notification (reader_id, type, title, body, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insert.run(readerId, '预约到书', '到书通知', '请取书', 0, '2026-03-10T00:00:00.000Z');
    insert.run(readerId, '预约到书', '到书通知', '请取书', 0, '2026-03-10T00:00:01.000Z');
    insert.run(readerId, '预约失效', '失效通知', '已失效', 1, '2026-03-10T00:00:02.000Z');

    const login = await readerLogin(env, 'T-2026-0002', READER_PWD);
    expect(login.statusCode).toBe(200);
    const me = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: sessionCookie(login) } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data).toMatchObject({
      subjectType: 'reader',
      name: '李四',
      cardNo: 'T-2026-0002',
      readerType: '教师',
      mustChangePassword: true,
      unreadNotificationCount: 2,
    });
  });
});

// ---------------------------------------------------------------------------
// 4. 读者登录、失败锁定与停用（REQ-05、REQ-03、REQ-12）
// ---------------------------------------------------------------------------

describe('读者登录与锁定', () => {
  let env: TestEnv;
  beforeEach(() => {
    env = createEnv();
  });
  afterEach(() => {
    env.close();
    setFixedNow(null);
  });

  it('读者登录：证件号规范化（全角/大小写/空白）后可登录，未改初始口令标记为 true', async () => {
    const cookie = await readyAdminCookie(env);
    const created = await createReaderApi(env, cookie, { cardNo: 'ｓ－２０２６－０００１' });
    expect(created.statusCode).toBe(201);
    expect(created.json().data.cardNoNorm).toBe('S-2026-0001');

    const login = await readerLogin(env, '  s-2026-0001  ', READER_PWD);
    expect(login.statusCode).toBe(200);
    expect(login.json().data).toMatchObject({
      subjectType: 'reader',
      name: '张三',
      readerType: '学生',
      mustChangePassword: true,
    });
    expect(setCookieList(login).join('; ')).toContain('HttpOnly');
  });

  it('证件号不存在与口令错误同码同文案（读者分支）', async () => {
    seedReaderRow(env.db);
    const wrongPwd = await readerLogin(env, 'T-2026-0002', 'WrongPass123');
    const noUser = await readerLogin(env, 'T-9999-9999', 'WrongPass123');
    expect(wrongPwd.statusCode).toBe(401);
    expect(noUser.statusCode).toBe(401);
    expect(wrongPwd.json()).toEqual(noUser.json());
    expect(wrongPwd.json()).toEqual({ code: 'E_AUTH_FAILED', message: '证件号或口令错误，请重新输入' });
  });

  it('读者连续 5 次失败 → 锁定 15 分钟；锁定期正确口令 → E_ACCOUNT_LOCKED；到期后可登录', async () => {
    seedReaderRow(env.db);
    setFixedNow('2026-03-10T09:00:00Z');
    for (let i = 0; i < 5; i += 1) {
      const res = await readerLogin(env, 'T-2026-0002', 'WrongPass123');
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('E_AUTH_FAILED');
    }
    const locked = env.db.prepare("SELECT failed_count, locked_until FROM reader WHERE card_no_norm = 'T-2026-0002'").get() as {
      failed_count: number;
      locked_until: string | null;
    };
    expect(locked.failed_count).toBe(5);
    expect(locked.locked_until).toBe('2026-03-10T09:15:00.000Z');

    setFixedNow('2026-03-10T09:05:00Z');
    const blocked = await readerLogin(env, 'T-2026-0002', READER_PWD);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('E_ACCOUNT_LOCKED');
    expect(blocked.json().message).toContain('10');

    setFixedNow('2026-03-10T09:15:01Z');
    const ok = await readerLogin(env, 'T-2026-0002', READER_PWD);
    expect(ok.statusCode).toBe(200);
    const cleared = env.db.prepare("SELECT failed_count, locked_until FROM reader WHERE card_no_norm = 'T-2026-0002'").get() as {
      failed_count: number;
      locked_until: string | null;
    };
    expect(cleared.failed_count).toBe(0);
    expect(cleared.locked_until).toBeNull();
  });

  it('停用读者：口令正确 → E_ACCOUNT_DISABLED；口令错误 → 仍为 E_AUTH_FAILED（不泄露账号存在）', async () => {
    seedReaderRow(env.db, { status: '停用' });
    const disabled = await readerLogin(env, 'T-2026-0002', READER_PWD);
    expect(disabled.statusCode).toBe(403);
    expect(disabled.json().code).toBe('E_ACCOUNT_DISABLED');

    const wrong = await readerLogin(env, 'T-2026-0002', 'WrongPass123');
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().code).toBe('E_AUTH_FAILED');
  });
});

// ---------------------------------------------------------------------------
// 5. 五步守卫顺序（DES-21、DES-81）
// ---------------------------------------------------------------------------

describe('访问控制五步守卫顺序', () => {
  let env: TestEnv;
  beforeEach(() => {
    env = createEnv();
  });
  afterEach(() => {
    env.close();
    setFixedNow(null);
  });

  it('读者会话访问管理端接口 → 403 E_FORBIDDEN（步 2 命名空间，先于步 3 未改密门槛）', async () => {
    const readerId = seedReaderRow(env.db);
    expect(readerId).toBeGreaterThan(0);
    const login = await readerLogin(env, 'T-2026-0002', READER_PWD);
    const cookie = sessionCookie(login);
    expect(login.json().data.mustChangePassword).toBe(true); // 未改初始口令

    const res = await env.app.inject({ method: 'GET', url: '/api/admin/readers', headers: { cookie } });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('E_FORBIDDEN');
    expect(res.json().code).not.toBe('E_MUST_CHANGE_PWD');
  });

  it('读者端接口：未改初始口令 → 403 E_MUST_CHANGE_PWD；改密后放行；管理员会话 → E_FORBIDDEN', async () => {
    seedReaderRow(env.db);
    const login = await readerLogin(env, 'T-2026-0002', READER_PWD);
    const cookie = sessionCookie(login);

    const blocked = await env.app.inject({ method: 'GET', url: '/api/reader/probe', headers: { cookie } });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('E_MUST_CHANGE_PWD');

    const change = await env.app.inject({
      method: 'POST',
      url: '/api/auth/password/change',
      headers: { cookie },
      payload: { newPassword: READER_NEW_PWD, confirmPassword: READER_NEW_PWD },
    });
    expect(change.statusCode).toBe(200);

    const allowed = await env.app.inject({ method: 'GET', url: '/api/reader/probe', headers: { cookie } });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toEqual({ data: { ok: true } });

    const adminCookie = await readyAdminCookie(env);
    const adminOnReader = await env.app.inject({ method: 'GET', url: '/api/reader/probe', headers: { cookie: adminCookie } });
    expect(adminOnReader.statusCode).toBe(403);
    expect(adminOnReader.json().code).toBe('E_FORBIDDEN');
  });

  it('步 1 优先于步 3：凭据版本不一致的旧会话（且 must_change_pwd=1）→ E_SESSION_EXPIRED', async () => {
    const readerId = seedReaderRow(env.db);
    const login = await readerLogin(env, 'T-2026-0002', READER_PWD);
    const cookie = sessionCookie(login);

    // 模拟「管理员重置口令」：cred_version +1 且 must_change_pwd=1
    env.db.prepare('UPDATE reader SET cred_version = cred_version + 1, must_change_pwd = 1 WHERE id = ?').run(readerId);

    const res = await env.app.inject({ method: 'GET', url: '/api/reader/probe', headers: { cookie } });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('E_SESSION_EXPIRED');

    const adminEndpoint = await env.app.inject({ method: 'GET', url: '/api/admin/readers', headers: { cookie } });
    expect(adminEndpoint.statusCode).toBe(401);
    expect(adminEndpoint.json().code).toBe('E_SESSION_EXPIRED');
  });

  it('读者改密后：凭据版本 +1 仅当前会话有效，其它会话失效', async () => {
    seedReaderRow(env.db);
    const loginA = await readerLogin(env, 'T-2026-0002', READER_PWD);
    const loginB = await readerLogin(env, 'T-2026-0002', READER_PWD);
    const cookieA = sessionCookie(loginA);
    const cookieB = sessionCookie(loginB);

    const change = await env.app.inject({
      method: 'POST',
      url: '/api/auth/password/change',
      headers: { cookie: cookieA },
      payload: { newPassword: READER_NEW_PWD, confirmPassword: READER_NEW_PWD },
    });
    expect(change.statusCode).toBe(200);

    const probeA = await env.app.inject({ method: 'GET', url: '/api/reader/probe', headers: { cookie: cookieA } });
    expect(probeA.statusCode).toBe(200);
    const probeB = await env.app.inject({ method: 'GET', url: '/api/reader/probe', headers: { cookie: cookieB } });
    expect(probeB.statusCode).toBe(401);
    expect(probeB.json().code).toBe('E_SESSION_EXPIRED');
  });
});

// ---------------------------------------------------------------------------
// 6. 读者账号管理（REQ-11、REQ-12、DES-41）
// ---------------------------------------------------------------------------

describe('读者账号管理：开户 / 列表 / 详情 / 编辑', () => {
  let env: TestEnv;
  let cookie: string;
  beforeEach(async () => {
    env = createEnv();
    cookie = await readyAdminCookie(env);
  });
  afterEach(() => {
    env.close();
    setFixedNow(null);
  });

  it('开户成功：201；证件号规范化；must_change_pwd=1 / cred_version=0；响应不含口令哈希', async () => {
    const res = await createReaderApi(env, cookie, { cardNo: '  s-2026-0001  ' });
    expect(res.statusCode).toBe(201);
    const data = res.json().data as Record<string, unknown>;
    expect(data).toMatchObject({
      name: '张三',
      cardNo: 's-2026-0001',
      cardNoNorm: 'S-2026-0001',
      readerType: '学生',
      contact: '13800000000',
      status: '正常',
      mustChangePassword: true,
      failedCount: 0,
      lockedUntil: null,
      locked: false,
    });
    expect(JSON.stringify(res.json())).not.toContain('password_hash');
    expect(JSON.stringify(res.json())).not.toContain('scrypt');
    expect(JSON.stringify(res.json())).not.toContain(READER_PWD);

    const row = env.db.prepare('SELECT * FROM reader WHERE id = ?').get(data.id as number) as {
      card_no_norm: string;
      card_no_display: string;
      must_change_pwd: number;
      cred_version: number;
      failed_count: number;
      locked_until: string | null;
      status: string;
    };
    expect(row.card_no_norm).toBe('S-2026-0001');
    expect(row.must_change_pwd).toBe(1);
    expect(row.cred_version).toBe(0);
    expect(row.failed_count).toBe(0);
    expect(row.locked_until).toBeNull();
    expect(row.status).toBe('正常');
  });

  it('开户：证件号重复（大小写/全角/空格规范化后相同）→ 409 E_DUPLICATE_CARD', async () => {
    expect((await createReaderApi(env, cookie)).statusCode).toBe(201);
    const dup = await createReaderApi(env, cookie, { cardNo: 'ｓ-2026-0001', name: '另一人' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('E_DUPLICATE_CARD');
        expect(dup.json().message).toBe('证件号已存在，请核对是否重复开户');
    expect((env.db.prepare('SELECT COUNT(*) AS n FROM reader').get() as { n: number }).n).toBe(1);
  });

  it('开户：证件号 4–32 位 / 初始口令策略 / 读者类型校验 → 400 E_VALIDATION', async () => {
    const shortCard = await createReaderApi(env, cookie, { cardNo: 'ab1' });
    expect(shortCard.statusCode).toBe(400);
    expect(shortCard.json().code).toBe('E_VALIDATION');
    expect(shortCard.json().field).toBe('cardNo');

    const longCard = await createReaderApi(env, cookie, { cardNo: 'A'.repeat(33) });
    expect(longCard.statusCode).toBe(400);
    expect(longCard.json().field).toBe('cardNo');

    const badPwd = await createReaderApi(env, cookie, { initialPassword: 'abc' });
    expect(badPwd.statusCode).toBe(400);
    expect(badPwd.json().code).toBe('E_VALIDATION');
    expect(badPwd.json().field).toBe('initialPassword');

    const badType = await createReaderApi(env, cookie, { readerType: '研究生' });
    expect(badType.statusCode).toBe(400);
    expect(badType.json().field).toBe('readerType');

    const noName = await createReaderApi(env, cookie, { name: '   ' });
    expect(noName.statusCode).toBe(400);
    expect(noName.json().field).toBe('name');

    expect((env.db.prepare('SELECT COUNT(*) AS n FROM reader').get() as { n: number }).n).toBe(0);
  });

  it('列表：分页元信息、证件号/姓名模糊、类型/状态筛选', async () => {
    await createReaderApi(env, cookie, { name: '张三', cardNo: 'S-2026-0001', readerType: '学生' });
    await createReaderApi(env, cookie, { name: '张小明', cardNo: 'S-2026-0002', readerType: '学生' });
    const third = await createReaderApi(env, cookie, { name: '王五', cardNo: 'T-2026-0003', readerType: '其他' });
    expect(third.json().data.readerType).toBe('其他读者'); // 别名归一为落库值
    env.db.prepare("UPDATE reader SET status = '停用' WHERE name = '王五'").run();

    const all = await env.app.inject({ method: 'GET', url: '/api/admin/readers', headers: { cookie } });
    expect(all.statusCode).toBe(200);
    expect(all.json().pagination).toEqual({ total: 3, page: 1, pageSize: 20 });
    expect((all.json().data as unknown[]).length).toBe(3);

    const page2 = await env.app.inject({ method: 'GET', url: '/api/admin/readers?page=2&pageSize=2', headers: { cookie } });
    expect(page2.json().pagination).toEqual({ total: 3, page: 2, pageSize: 2 });
    expect((page2.json().data as unknown[]).length).toBe(1);

    const byName = await env.app.inject({ method: 'GET', url: '/api/admin/readers?name=张', headers: { cookie } });
    expect(byName.json().pagination.total).toBe(2);

    const byCard = await env.app.inject({ method: 'GET', url: '/api/admin/readers?cardNo=s-2026-0002', headers: { cookie } });
    expect(byCard.json().pagination.total).toBe(1);
    expect(byCard.json().data[0].name).toBe('张小明');

    const byType = await env.app.inject({ method: 'GET', url: '/api/admin/readers?readerType=其他读者', headers: { cookie } });
    expect(byType.json().pagination.total).toBe(1);

    const byStatus = await env.app.inject({ method: 'GET', url: '/api/admin/readers?status=停用', headers: { cookie } });
    expect(byStatus.json().pagination.total).toBe(1);
    expect(byStatus.json().data[0].name).toBe('王五');

    const badPage = await env.app.inject({ method: 'GET', url: '/api/admin/readers?page=0', headers: { cookie } });
    expect(badPage.statusCode).toBe(400);
    expect(badPage.json().code).toBe('E_VALIDATION');

    const badPageSize = await env.app.inject({ method: 'GET', url: '/api/admin/readers?pageSize=101', headers: { cookie } });
    expect(badPageSize.statusCode).toBe(400);

    const badType = await env.app.inject({ method: 'GET', url: '/api/admin/readers?readerType=xx', headers: { cookie } });
    expect(badType.statusCode).toBe(400);
  });

  it('详情：命中 200；不存在 / 非数字 id → 404 E_NOT_FOUND', async () => {
    const created = await createReaderApi(env, cookie);
    const id = created.json().data.id as number;
    const detail = await env.app.inject({ method: 'GET', url: `/api/admin/readers/${id}`, headers: { cookie } });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.cardNoNorm).toBe('S-2026-0001');

    const missing = await env.app.inject({ method: 'GET', url: '/api/admin/readers/9999', headers: { cookie } });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('E_NOT_FOUND');

    const badId = await env.app.inject({ method: 'GET', url: '/api/admin/readers/abc', headers: { cookie } });
    expect(badId.statusCode).toBe(404);
    expect(badId.json().code).toBe('E_NOT_FOUND');
  });

  it('编辑：可改姓名/类型/联系方式；尝试改证件号 → 400 E_VALIDATION；同值证件号（规范化相同）可忽略', async () => {
    const created = await createReaderApi(env, cookie, { cardNo: 'S-2026-0001' });
    const id = created.json().data.id as number;

    const updated = await env.app.inject({
      method: 'PATCH',
      url: `/api/admin/readers/${id}`,
      headers: { cookie },
      payload: { name: '张三丰', readerType: '教师', contact: '  ' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data).toMatchObject({ name: '张三丰', readerType: '教师', contact: null, cardNoNorm: 'S-2026-0001' });

    const sameCard = await env.app.inject({
      method: 'PATCH',
      url: `/api/admin/readers/${id}`,
      headers: { cookie },
      payload: { cardNo: 's-2026-0001' },
    });
    expect(sameCard.statusCode).toBe(200);

    const changedCard = await env.app.inject({
      method: 'PATCH',
      url: `/api/admin/readers/${id}`,
      headers: { cookie },
      payload: { cardNo: 'S-2026-9999' },
    });
    expect(changedCard.statusCode).toBe(400);
    expect(changedCard.json().code).toBe('E_VALIDATION');
    expect(changedCard.json().field).toBe('cardNo');
    expect((env.db.prepare('SELECT card_no_norm FROM reader WHERE id = ?').get(id) as { card_no_norm: string }).card_no_norm).toBe(
      'S-2026-0001',
    );

    const missing = await env.app.inject({
      method: 'PATCH',
      url: '/api/admin/readers/9999',
      headers: { cookie },
      payload: { name: '不存在' },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('E_NOT_FOUND');
  });

    it('未改初始口令的管理员不能访问读者管理接口（步 3 门槛）', async () => {
    // 本组 beforeEach 的 readyAdminCookie 已把 must_change_pwd 清 0；这里恢复为「未改初始口令」再重新登录
    env.db.prepare('UPDATE admin_account SET must_change_pwd = 1').run();
    const login = await adminLogin(env);
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/admin/readers',
      headers: { cookie: sessionCookie(login) },
      payload: { name: '张三', cardNo: 'S-2026-0001', readerType: '学生', initialPassword: READER_PWD },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('E_MUST_CHANGE_PWD');
  });
});

describe('读者账号管理：重置口令与启停', () => {
  let env: TestEnv;
  let cookie: string;
  beforeEach(async () => {
    env = createEnv();
    cookie = await readyAdminCookie(env);
  });
  afterEach(() => {
    env.close();
    setFixedNow(null);
  });

  it('重置口令：清失败计数与锁定、作废全部会话、凭据版本 +1、置未改初始口令；旧口令不能登录', async () => {
    const created = await createReaderApi(env, cookie);
    const id = created.json().data.id as number;

    // 先制造 3 次失败 + 1 个有效读者会话（并改密使会话可用）
    const login1 = await readerLogin(env, 'S-2026-0001', READER_PWD);
    const cookie1 = sessionCookie(login1);
    const changed = await env.app.inject({
      method: 'POST',
      url: '/api/auth/password/change',
      headers: { cookie: cookie1 },
      payload: { newPassword: READER_NEW_PWD, confirmPassword: READER_NEW_PWD },
    });
    expect(changed.statusCode).toBe(200);
    for (let i = 0; i < 3; i += 1) await readerLogin(env, 'S-2026-0001', 'WrongPass123');

    const reset = await env.app.inject({
      method: 'POST',
      url: `/api/admin/readers/${id}/reset-password`,
      headers: { cookie },
      payload: { newPassword: 'Reset12345' },
    });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().data).toMatchObject({ id, cardNo: 'S-2026-0001', mustChangePassword: true, sessionsRevoked: 1 });
    expect(JSON.stringify(reset.json())).not.toContain('Reset12345');

    const row = env.db.prepare('SELECT * FROM reader WHERE id = ?').get(id) as {
      must_change_pwd: number;
      failed_count: number;
      locked_until: string | null;
      cred_version: number;
      password_hash: string;
    };
    expect(row.must_change_pwd).toBe(1);
    expect(row.failed_count).toBe(0);
    expect(row.locked_until).toBeNull();
    expect(row.cred_version).toBe(2); // 0 → 1（改密）→ 2（重置）
    expect(verifyPassword('Reset12345', row.password_hash)).toBe(true);
    expect((env.db.prepare("SELECT COUNT(*) AS n FROM session WHERE subject_type = 'reader'").get() as { n: number }).n).toBe(0);

    // 旧会话立即失效
    const stale = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: cookie1 } });
    expect(stale.statusCode).toBe(401);
    expect(stale.json().code).toBe('E_SESSION_EXPIRED');

    // 旧口令不能登录；重置后的口令可登录且要求改密
    expect((await readerLogin(env, 'S-2026-0001', READER_NEW_PWD)).statusCode).toBe(401);
    const relogin = await readerLogin(env, 'S-2026-0001', 'Reset12345');
    expect(relogin.statusCode).toBe(200);
    expect(relogin.json().data.mustChangePassword).toBe(true);
  });

  it('重置口令：新口令不合规或与当前口令相同 → 400 E_VALIDATION；读者不存在 → 404', async () => {
    const created = await createReaderApi(env, cookie);
    const id = created.json().data.id as number;

    const bad = await env.app.inject({
      method: 'POST',
      url: `/api/admin/readers/${id}/reset-password`,
      headers: { cookie },
      payload: { newPassword: 'short' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('E_VALIDATION');

    const same = await env.app.inject({
      method: 'POST',
      url: `/api/admin/readers/${id}/reset-password`,
      headers: { cookie },
      payload: { newPassword: READER_PWD },
    });
    expect(same.statusCode).toBe(400);
    expect(same.json().code).toBe('E_VALIDATION');
    expect((env.db.prepare('SELECT cred_version FROM reader WHERE id = ?').get(id) as { cred_version: number }).cred_version).toBe(0);

    const missing = await env.app.inject({
      method: 'POST',
      url: '/api/admin/readers/9999/reset-password',
      headers: { cookie },
      payload: { newPassword: 'Reset12345' },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('E_NOT_FOUND');
  });

  it('停用：同一事务作废会话；读者后续登录 → E_ACCOUNT_DISABLED；重复停用幂等；重新启用后可登录', async () => {
    const created = await createReaderApi(env, cookie);
    const id = created.json().data.id as number;
    const login = await readerLogin(env, 'S-2026-0001', READER_PWD);
    const readerCookie = sessionCookie(login);

    const disable = await env.app.inject({
      method: 'POST',
      url: `/api/admin/readers/${id}/status`,
      headers: { cookie },
      payload: { status: '停用' },
    });
    expect(disable.statusCode).toBe(200);
    expect(disable.json().data).toMatchObject({
      changed: true,
      cancelledReservationCount: 0,
      releasedCopyCount: 0,
      queueAdvanced: false,
    });
    expect(disable.json().data.reader.status).toBe('停用');

    // 既有会话立即失效
    const afterDisable = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: readerCookie } });
    expect(afterDisable.statusCode).toBe(401);
    expect(afterDisable.json().code).toBe('E_SESSION_EXPIRED');
    expect((env.db.prepare("SELECT COUNT(*) AS n FROM session WHERE subject_type = 'reader'").get() as { n: number }).n).toBe(0);

    // 再登录 → E_ACCOUNT_DISABLED
    const blocked = await readerLogin(env, 'S-2026-0001', READER_PWD);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('E_ACCOUNT_DISABLED');

    // 重复停用：幂等成功，不重复处置
    const again = await env.app.inject({
      method: 'POST',
      url: `/api/admin/readers/${id}/status`,
      headers: { cookie },
      payload: { status: '停用' },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().data.changed).toBe(false);

    // 重新启用后可登录
    const enable = await env.app.inject({
      method: 'POST',
      url: `/api/admin/readers/${id}/status`,
      headers: { cookie },
      payload: { status: '正常' },
    });
    expect(enable.statusCode).toBe(200);
    expect(enable.json().data.changed).toBe(true);
    const relogin = await readerLogin(env, 'S-2026-0001', READER_PWD);
    expect(relogin.statusCode).toBe(200);
  });

  it('停用释放预约：无后续排队 → 副本回「在馆」；预约置「已取消」且取消原因＝读者账号停用', async () => {
    const created = await createReaderApi(env, cookie);
    const readerId = created.json().data.id as number;
    const { biblioId, copyId } = seedBiblioAndCopy(env.db, '预约保留');
        const readyId = insertReservation(env.db, biblioId, readerId, '已到书待取', copyId);
    // 另一书目上的「排队中」预约（UNIQUE(reader_id, biblio_id) WHERE 活动状态：同一书目不能同时有两条活动预约）
    const otherBiblio = seedBiblioAndCopy(env.db, '在馆');
    const queuedId = insertReservation(env.db, otherBiblio.biblioId, readerId, '排队中', null);
    await readerLogin(env, 'S-2026-0001', READER_PWD);

    const res = await env.app.inject({
      method: 'POST',
      url: `/api/admin/readers/${readerId}/status`,
      headers: { cookie },
      payload: { status: '停用' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      changed: true,
      cancelledReservationCount: 2,
      releasedCopyCount: 1,
      queueAdvanced: false,
    });

    const copy = env.db.prepare('SELECT status FROM copy WHERE id = ?').get(copyId) as { status: string };
    expect(copy.status).toBe('在馆');
    for (const id of [readyId, queuedId]) {
      const row = env.db.prepare('SELECT status, terminal_reason, terminal_at FROM reservation WHERE id = ?').get(id) as {
        status: string;
        terminal_reason: string | null;
        terminal_at: string | null;
      };
      expect(row.status).toBe('已取消');
      expect(row.terminal_reason).toBe('读者账号停用');
      expect(row.terminal_at).not.toBeNull();
    }
    expect((env.db.prepare("SELECT COUNT(*) AS n FROM session WHERE subject_type = 'reader'").get() as { n: number }).n).toBe(0);
  });

  it('停用释放预约：有其它读者「排队中」→ 其预约不被取消，副本保持「预约保留」等待顺延（降级路径）', async () => {
    const created = await createReaderApi(env, cookie, { cardNo: 'S-2026-0001' });
    const readerId = created.json().data.id as number;
    const otherId = seedReaderRow(env.db, { name: '王五', cardNoNorm: 'T-2026-0002' });
    const { biblioId, copyId } = seedBiblioAndCopy(env.db, '预约保留');
    const readyId = insertReservation(env.db, biblioId, readerId, '已到书待取', copyId);
    const otherQueuedId = insertReservation(env.db, biblioId, otherId, '排队中', null);

    const res = await env.app.inject({
      method: 'POST',
      url: `/api/admin/readers/${readerId}/status`,
      headers: { cookie },
      payload: { status: '停用' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      cancelledReservationCount: 1,
      releasedCopyCount: 1,
      queueAdvanced: false,
    });

    const ready = env.db.prepare('SELECT status, terminal_reason FROM reservation WHERE id = ?').get(readyId) as {
      status: string;
      terminal_reason: string | null;
    };
    expect(ready.status).toBe('已取消');
    expect(ready.terminal_reason).toBe('读者账号停用');

    // 其它读者的排队预约保持原样（不能被误取消）
    const other = env.db.prepare('SELECT status FROM reservation WHERE id = ?').get(otherQueuedId) as { status: string };
    expect(other.status).toBe('排队中');

    // 降级路径：副本保持「预约保留」，等待 T-07 的 advanceQueue 顺延
    const copy = env.db.prepare('SELECT status FROM copy WHERE id = ?').get(copyId) as { status: string };
    expect(copy.status).toBe('预约保留');
  });

  it('注入 advanceQueue 钩子：停用时调用一次，参数为 (biblioId, copyId, today)，queueAdvanced=true', async () => {
    const calls: Array<{ biblioId: number; copyId: number; readyDate: string; inTx: boolean }> = [];
    env.close();
    env = createEnv({
      advanceQueue: (tx, biblioId, releasedCopyId, readyDate) => {
        calls.push({ biblioId, copyId: releasedCopyId, readyDate, inTx: tx.inTransaction });
      },
    });
    cookie = await readyAdminCookie(env);
    setFixedNow('2026-03-10T08:00:00Z');

    const created = await createReaderApi(env, cookie, { cardNo: 'S-2026-0001' });
    const readerId = created.json().data.id as number;
    const { biblioId, copyId } = seedBiblioAndCopy(env.db, '预约保留');
    insertReservation(env.db, biblioId, readerId, '已到书待取', copyId);

    const res = await env.app.inject({
      method: 'POST',
      url: `/api/admin/readers/${readerId}/status`,
      headers: { cookie },
      payload: { status: '停用' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.queueAdvanced).toBe(true);
    expect(calls).toEqual([{ biblioId, copyId, readyDate: '2026-03-10', inTx: true }]);
  });

  it('停用同事务原子性：顺延钩子抛错 → 整体回滚（状态、会话、预约、副本均不变）', async () => {
    env.close();
    env = createEnv({
      advanceQueue: () => {
        throw new Error('顺延失败（测试注入）');
      },
    });
    cookie = await readyAdminCookie(env);

    const created = await createReaderApi(env, cookie, { cardNo: 'S-2026-0001' });
    const readerId = created.json().data.id as number;
    const login = await readerLogin(env, 'S-2026-0001', READER_PWD);
    const readerCookie = sessionCookie(login);
    const { biblioId, copyId } = seedBiblioAndCopy(env.db, '预约保留');
    const readyId = insertReservation(env.db, biblioId, readerId, '已到书待取', copyId);

    const res = await env.app.inject({
      method: 'POST',
      url: `/api/admin/readers/${readerId}/status`,
      headers: { cookie },
      payload: { status: '停用' },
    });
    expect(res.statusCode).toBe(500);
    expect(res.json().code).toBe('E_INTERNAL');

    expect((env.db.prepare('SELECT status FROM reader WHERE id = ?').get(readerId) as { status: string }).status).toBe('正常');
    expect((env.db.prepare('SELECT status FROM reservation WHERE id = ?').get(readyId) as { status: string }).status).toBe('已到书待取');
    expect((env.db.prepare('SELECT status FROM copy WHERE id = ?').get(copyId) as { status: string }).status).toBe('预约保留');
    const stillLogged = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: readerCookie } });
    expect(stillLogged.statusCode).toBe(200);
  });

  it('状态值非法 / 读者不存在 → E_VALIDATION / E_NOT_FOUND', async () => {
    const created = await createReaderApi(env, cookie);
    const id = created.json().data.id as number;
    const bad = await env.app.inject({
      method: 'POST',
      url: `/api/admin/readers/${id}/status`,
      headers: { cookie },
      payload: { status: '冻结' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('E_VALIDATION');

    const missing = await env.app.inject({
      method: 'POST',
      url: '/api/admin/readers/9999/status',
      headers: { cookie },
      payload: { status: '停用' },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('E_NOT_FOUND');
  });
});

// ---------------------------------------------------------------------------
// 7. reset-admin-password 脚本（REQ-02、DES-84）
// ---------------------------------------------------------------------------

describe('reset-admin-password 命令行脚本', () => {
  let dir: string;
  let dbPath: string;
  let io: ReturnType<typeof captureIO>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-t03-'));
    dbPath = path.join(dir, 'library.db');
    const db = openDatabase(dbPath);
    bootstrapDatabase(db, { projectRoot: PROJECT_ROOT, initialPassword: ADMIN_INITIAL });
        // 造出「锁定 + 有会话」状态：脚本只清 5 个凭据字段，不得写 session
    db.prepare('UPDATE admin_account SET failed_count = 5, locked_until = ?, cred_version = 2').run('2099-01-01T00:00:00.000Z');
    // 会话令牌明文 STALE_TOKEN 只在测试内使用；库里只存 sha256（与 guard 口径一致），过期时间放在未来以单独验证「凭据版本不一致」
    db.prepare(
      `INSERT INTO session (subject_type, subject_id, token_hash, cred_version, last_active_at, expires_at)
       VALUES ('admin', 1, ?, 2, '2026-03-10T00:00:00.000Z', '2099-01-01T00:00:00.000Z')`,
    ).run(crypto.createHash('sha256').update(STALE_TOKEN, 'utf8').digest('hex'));
    closeDatabase(db);
    io = captureIO();
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    setFixedNow(null);
  });

  function envWithDb(): NodeJS.ProcessEnv {
    return { ...process.env, DB_PATH: dbPath };
  }

  it('成功：退出码 0；只更新 5 个凭据字段（cred_version+1、清零、解锁、must_change_pwd=1），不写 session', async () => {
    const code = await runResetAdminPassword(['--password', 'ResetAdmin123'], io.io, envWithDb());
    expect(code).toBe(0);
    expect(io.err).toEqual([]);
    expect(io.out.join('\n')).toContain('管理员口令已重置');
    expect(io.out.join('\n')).not.toContain('ResetAdmin123');

    const db = openDatabase(dbPath);
    try {
      const admin = db.prepare('SELECT * FROM admin_account WHERE username = ?').get(ADMIN_USERNAME) as {
        password_hash: string;
        cred_version: number;
        must_change_pwd: number;
        failed_count: number;
        locked_until: string | null;
        last_login_at: string | null;
      };
      expect(admin.cred_version).toBe(3);
      expect(admin.must_change_pwd).toBe(1);
      expect(admin.failed_count).toBe(0);
      expect(admin.locked_until).toBeNull();
      expect(admin.last_login_at).toBeNull(); // 白名单外字段不被触碰
      expect(verifyPassword('ResetAdmin123', admin.password_hash)).toBe(true);
      expect(verifyPassword(ADMIN_INITIAL, admin.password_hash)).toBe(false);

      // 不得写 session：原有 1 条保持不变
      const sessions = db.prepare('SELECT COUNT(*) AS n FROM session').get() as { n: number };
      expect(sessions.n).toBe(1);
      // 不得读写业务表：读者/借阅/预约/罚款/通知/书目/副本 仍为 0 行
      for (const table of ['reader', 'loan', 'reservation', 'fine', 'notification', 'biblio', 'copy']) {
        const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
        expect(row.n).toBe(0);
      }
    } finally {
      closeDatabase(db);
    }
  });

  it('支持 --password=<值> 形式', async () => {
    const code = await runResetAdminPassword(['--password=ResetAdmin123'], io.io, envWithDb());
    expect(code).toBe(0);
  });

  it('新口令不合规：退出码 2，不修改数据库', async () => {
    const before = (() => {
      const db = openDatabase(dbPath);
      try {
        return db.prepare('SELECT password_hash, cred_version, must_change_pwd, failed_count, locked_until FROM admin_account').get() as Record<string, unknown>;
      } finally {
        closeDatabase(db);
      }
    })();

    const code = await runResetAdminPassword(['--password', 'short1'], io.io, envWithDb());
    expect(code).toBe(2);
    expect(io.err.join('\n')).toContain('新口令不符合口令规则');

    const after = (() => {
      const db = openDatabase(dbPath);
      try {
        return db.prepare('SELECT password_hash, cred_version, must_change_pwd, failed_count, locked_until FROM admin_account').get() as Record<string, unknown>;
      } finally {
        closeDatabase(db);
      }
    })();
    expect(after).toEqual(before);
  });

  it('新口令与当前口令相同：退出码 2，不修改数据库', async () => {
    const code = await runResetAdminPassword(['--password', ADMIN_INITIAL], io.io, envWithDb());
    expect(code).toBe(2);
    expect(io.err.join('\n')).toContain('不得与当前口令相同');
  });

  it('参数缺失（非交互终端）：退出码 1，打印用法', async () => {
    const code = await runResetAdminPassword([], io.io, envWithDb());
    expect(code).toBe(1);
    expect(io.err.join('\n')).toContain('缺少参数');
    expect(io.err.join('\n')).toContain('用法');
  });

  it('未知参数 / 数据库不存在：退出码 1', async () => {
    const unknown = await runResetAdminPassword(['--pass', 'x'], io.io, envWithDb());
    expect(unknown).toBe(1);

    const missing = await runResetAdminPassword(['--password', 'ResetAdmin123'], io.io, {
      ...process.env,
      DB_PATH: path.join(dir, 'no-such.db'),
    });
    expect(missing).toBe(1);
    expect(io.err.join('\n')).toContain('数据库文件不存在');
  });

  it('重置后：未改初始口令门槛与新凭据生效（端到端：脚本 → 接口登录）', async () => {
    const code = await runResetAdminPassword(['--password', 'ResetAdmin123'], io.io, envWithDb());
    expect(code).toBe(0);

    // 用同一数据库文件起一个应用实例：旧口令不能登录，新口令登录后必须改密，且旧会话因版本不一致失效
    const db = openDatabase(dbPath);
    const ctx: AppContext = { db, config: loadConfig({}, { projectRoot: PROJECT_ROOT }) };
        const app = buildApp(ctx);
    registerAuthRoutes(app, ctx);
    registerReaderAdminRoutes(app, ctx);
    try {
      const oldLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/admin/login',
        payload: { username: ADMIN_USERNAME, password: ADMIN_INITIAL },
      });
      expect(oldLogin.statusCode).toBe(401);

      const newLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/admin/login',
        payload: { username: ADMIN_USERNAME, password: 'ResetAdmin123' },
      });
      expect(newLogin.statusCode).toBe(200);
      expect(newLogin.json().data.mustChangePassword).toBe(true);
      const cookie = sessionCookie(newLogin);
      const blocked = await app.inject({ method: 'GET', url: '/api/admin/readers', headers: { cookie } });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json().code).toBe('E_MUST_CHANGE_PWD');

            // 旧会话（cred_version=2 快照）在脚本把版本升到 3 后失效
      const stale = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { cookie: `${SESSION_COOKIE_NAME}=${STALE_TOKEN}` },
      });
      expect(stale.statusCode).toBe(401);
      expect(stale.json().code).toBe('E_SESSION_EXPIRED');
    } finally {
      closeDatabase(db);
    }
  });
});

/**
 * T-14 定时任务与会话凭据集成测试（DES-63、DES-76、DES-84、NFR-10、AC-29、AC-38）。
 *
 * 覆盖：
 * 1) `runExpirySweep` 重复扫描幂等（第二次 0 失效、0 通知、0 顺延）；
 * 2) `runExpirySweep` 缺省 refDate 经 `clock.today()`（LIB_FIXED_NOW）取当天，截止日当天不扫、次日扫；
 * 3) `startExpiryScheduler` 启动补扫、定时器句柄与 `stop()` 幂等；
 * 4) 命令行重置管理员口令后旧会话立即失效、新口令登录进入强制改密；
 * 5) 读者本人改密后当前会话继续有效，其他会话立即失效。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';

// >>> T03-SQLITE-FALLBACK-BEGIN
vi.mock('better-sqlite3', async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  for (const candidate of [real.default, real]) {
    if (typeof candidate !== 'function') continue;
    try {
      const probe = new (candidate as new (dbPath: string) => { close?: () => void })(':memory:');
      probe.close?.();
      return real;
    } catch { /* 回退到 node:sqlite */ }
  }
  const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  const sqlite = getBuiltin?.('node:sqlite') as { DatabaseSync: new (dbPath: string) => unknown } | undefined;
  if (sqlite === undefined) throw new Error('better-sqlite3 原生绑定不可用且无 node:sqlite');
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
    constructor(private readonly stmt: RawStmt) {}
    get(...params: unknown[]): unknown { try { return this.stmt.get(...params); } catch (e) { return mapError(e); } }
    all(...params: unknown[]): unknown[] { try { return this.stmt.all(...params); } catch (e) { return mapError(e); } }
    run(...params: unknown[]): { changes: number; lastInsertRowid: number } {
      try {
        const info = this.stmt.run(...params);
        return { changes: Number(info.changes), lastInsertRowid: Number(info.lastInsertRowid) };
      } catch (e) { return mapError(e); }
    }
  }
  class ShimDatabase {
    private readonly db: { exec: (sql: string) => void; prepare: (sql: string) => RawStmt; close: () => void };
    private isOpen = true;
    private inTx = false;
    constructor(dbPath: string) { this.db = new sqlite.DatabaseSync(dbPath) as unknown as ShimDatabase['db']; }
    get open(): boolean { return this.isOpen; }
    get inTransaction(): boolean { return this.inTx; }
    private track(sql: string): void {
      const head = (sql.trim().split(/\s+/)[0] ?? '').toUpperCase();
      if (head === 'BEGIN' || head === 'SAVEPOINT') this.inTx = true;
      else if (head === 'COMMIT' || head === 'ROLLBACK' || head === 'RELEASE') this.inTx = false;
    }
    pragma(sql: string): unknown[] { try { this.db.exec(`PRAGMA ${sql}`); return []; } catch (e) { return mapError(e); } }
    exec(sql: string): void { try { this.db.exec(sql); this.track(sql); } catch (e) { return mapError(e); } }
    prepare(sql: string): ShimStatement { try { return new ShimStatement(this.db.prepare(sql)); } catch (e) { return mapError(e); } }
    close(): void { this.isOpen = false; this.db.close(); }
  }
  return { default: ShimDatabase };
});
// <<< T03-SQLITE-FALLBACK-END

import { openDatabase, closeDatabase, type Database } from '../../src/server/db/connection';
import { bootstrapDatabase, hashPassword } from '../../src/server/db/seed';
import { loadConfig } from '../../src/server/config';
import { buildApp } from '../../src/server/app';
import { now, setFixedNow } from '../../src/server/domain/clock';
import { addDays } from '../../src/server/domain/date';
import { msUntilNextExpirySweep, runExpirySweep, startExpiryScheduler } from '../../src/server/db/cron';
import { runResetAdminPassword } from '../../src/server/scripts/reset-admin-password';
import { EXIT_OK } from '../../src/server/scripts/reset-admin-password';
import {
  SESSION_COOKIE_NAME,
  generateSessionToken,
  hashSessionToken,
} from '../../src/server/guards/session';

const ADMIN_PASSWORD = 'Admin@123456';
const NEW_ADMIN_PASSWORD = 'NewAdmin!2027';
const READER_PASSWORD = 'Reader@123456';
const NEW_READER_PASSWORD = 'NewReader!2027';
const FIXED_NOW = '2026-03-10';

interface TestEnv {
  app: FastifyInstance;
  db: Database;
  dbPath: string;
  dataDir: string;
}

const envs: TestEnv[] = [];

async function createEnv(): Promise<TestEnv> {
  const dataDir = mkdtempSync(join(tmpdir(), 'lib-t14-cron-'));
  const config = loadConfig({ DB_PATH: join(dataDir, 'library.db') });
  const db = openDatabase(config.dbPath);
  bootstrapDatabase(db, { projectRoot: config.projectRoot, initialPassword: ADMIN_PASSWORD });
  const app = buildApp({ config, db });
  const env: TestEnv = { app, db, dbPath: config.dbPath, dataDir };
  envs.push(env);
  return env;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

function request(
  env: TestEnv,
  method: Method,
  url: string,
  options: { cookie?: string; payload?: Record<string, unknown> } = {},
) {
  return env.app.inject({
    method,
    url,
    headers: options.cookie === undefined ? {} : { cookie: options.cookie },
    ...(options.payload === undefined ? {} : { payload: options.payload }),
  });
}

function cookieOf(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const list = raw === undefined ? [] : Array.isArray(raw) ? raw.map(String) : [String(raw)];
  const hit = list.find((item) => item.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (hit === undefined) throw new Error('响应未设置会话 Cookie');
  return hit.split(';')[0];
}

function syncSessions(db: Database): void {
  db.prepare('UPDATE session SET last_active_at = ?, expires_at = NULL').run(now());
}

async function readyAdminCookie(env: TestEnv): Promise<{ cookie: string; adminId: number }> {
  env.db.prepare('UPDATE admin_account SET must_change_pwd = 0, failed_count = 0, locked_until = NULL').run();
  const res = await request(env, 'POST', '/api/auth/admin/login', {
    payload: { username: 'admin', password: ADMIN_PASSWORD },
  });
  expect(res.statusCode, res.body).toBe(200);
  const admin = env.db.prepare('SELECT id FROM admin_account ORDER BY id LIMIT 1').get() as { id: number };
  return { cookie: cookieOf(res), adminId: admin.id };
}

async function createReader(
  env: TestEnv,
  cardNo: string,
  name: string,
  passwordHash: string,
): Promise<{ readerId: number; cardNo: string; login: () => Promise<string> }> {
  const info = env.db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, '学生', NULL, '正常', ?, 0, 0, 0, NULL, '2026-01-01T00:00:00')`,
    )
    .run(name, cardNo, cardNo, passwordHash);
  return {
    readerId: Number(info.lastInsertRowid),
    cardNo,
    login: async () => {
      const res = await request(env, 'POST', '/api/auth/reader/login', {
        payload: { cardNo, password: READER_PASSWORD },
      });
      expect(res.statusCode, res.body).toBe(200);
      return cookieOf(res);
    },
  };
}

function seedBiblio(db: Database, title: string): number {
  const info = db
    .prepare(
      `INSERT INTO biblio (title, category_id, status, created_at)
       VALUES (?, (SELECT id FROM category ORDER BY id LIMIT 1), '正常', '2026-01-01T00:00:00')`,
    )
    .run(title);
  return Number(info.lastInsertRowid);
}

function seedCopy(db: Database, biblioId: number, copyCode: string, status = '在馆'): number {
  const info = db
    .prepare(
      `INSERT INTO copy (copy_code, biblio_id, location, status, damage_flag, created_at)
       VALUES (?, ?, 'A-01', ?, '无', '2026-01-01T00:00:00')`,
    )
    .run(copyCode, biblioId, status);
  return Number(info.lastInsertRowid);
}

function seedReservation(
  db: Database,
  p: {
    readerId: number; biblioId: number;
    status: '排队中' | '已到书待取';
    readyDate?: string; holdDeadline?: string; lockedCopyId?: number; createdAt: string;
  },
): number {
  const info = db
    .prepare(
      `INSERT INTO reservation (reader_id, biblio_id, status, snap_hold_days, created_at, ready_date, hold_deadline, locked_copy_id)
       VALUES (?, ?, ?, 3, ?, ?, ?, ?)`,
    )
    .run(
      p.readerId,
      p.biblioId,
      p.status,
      p.createdAt,
      p.readyDate ?? null,
      p.holdDeadline ?? null,
      p.lockedCopyId ?? null,
    );
  return Number(info.lastInsertRowid);
}

const countRows = (db: Database, sql: string, ...params: unknown[]): number => {
  const row = db.prepare(sql).get(...params) as { n: number } | undefined;
  return Number(row?.n ?? 0);
};

describe('T-14 定时任务与会话凭据集成测试', () => {
  let env: TestEnv;
  let readerHash = '';

  beforeAll(async () => {
    readerHash = await hashPassword(READER_PASSWORD);
  });

  beforeEach(async () => {
    setFixedNow(FIXED_NOW);
    env = await createEnv();
  });

  afterEach(() => {
    void env.app.close();
    closeDatabase(env.db);
    rmSync(env.dataDir, { recursive: true, force: true });
    setFixedNow(null);
  });

  afterAll(() => {
    setFixedNow(null);
  });

  it('runExpirySweep 重复扫描幂等：仅首扫失效并顺延/回在馆，再扫 0 变更 0 通知', async () => {
    const rA = await createReader(env, 'CRN0001', '首扫失效甲', readerHash);
    const rB = await createReader(env, 'CRN0002', '首扫失效乙', readerHash);
    const rC = await createReader(env, 'CRN0003', '顺延队首', readerHash);
    const biblioA = seedBiblio(env.db, '顺延书目');
    const copyA = seedCopy(env.db, biblioA, 'CP-RN-A', '预约保留');
    const expiredA = seedReservation(env.db, {
      readerId: rA.readerId, biblioId: biblioA, status: '已到书待取',
      readyDate: '2026-03-01', holdDeadline: '2026-03-04', lockedCopyId: copyA, createdAt: '2026-03-01T00:00:00',
    });
    const queuedC = seedReservation(env.db, {
      readerId: rC.readerId, biblioId: biblioA, status: '排队中', createdAt: '2026-03-02T00:00:00',
    });

    const biblioB = seedBiblio(env.db, '无队列书目');
    const copyB = seedCopy(env.db, biblioB, 'CP-RN-B', '预约保留');
    const expiredB = seedReservation(env.db, {
      readerId: rB.readerId, biblioId: biblioB, status: '已到书待取',
      readyDate: '2026-03-01', holdDeadline: '2026-03-04', lockedCopyId: copyB, createdAt: '2026-03-01T00:00:00',
    });

    const first = runExpirySweep(env.db, '2026-03-10');
    expect(first).toMatchObject({ refDate: '2026-03-10', scanned: 2, expired: 2, skipped: 0, failed: 0, advanced: 1 });
    expect((env.db.prepare('SELECT status, terminal_reason FROM reservation WHERE id = ?').get(expiredA) as { status: string; terminal_reason: string }).terminal_reason).toBe('到期未取');
    expect((env.db.prepare('SELECT status, terminal_reason FROM reservation WHERE id = ?').get(expiredB) as { status: string; terminal_reason: string }).terminal_reason).toBe('到期未取');
    // A 副本顺延给队首 C，B 副本无队列回在馆
    expect(env.db.prepare('SELECT status, locked_copy_id, ready_date, hold_deadline FROM reservation WHERE id = ?').get(queuedC)).toMatchObject({
      status: '已到书待取', locked_copy_id: copyA, ready_date: '2026-03-10', hold_deadline: '2026-03-13',
    });
    expect((env.db.prepare('SELECT status FROM copy WHERE id = ?').get(copyA) as { status: string }).status).toBe('预约保留');
    expect((env.db.prepare('SELECT status FROM copy WHERE id = ?').get(copyB) as { status: string }).status).toBe('在馆');
    // 通知：2 条「预约失效」+ 1 条「预约到书」
    expect(countRows(env.db, "SELECT COUNT(*) AS n FROM notification WHERE type = '预约失效'")).toBe(2);
    expect(countRows(env.db, "SELECT COUNT(*) AS n FROM notification WHERE type = '预约到书'")).toBe(1);

    const second = runExpirySweep(env.db, '2026-03-10');
    expect(second).toMatchObject({ scanned: 0, expired: 0, skipped: 0, failed: 0, advanced: 0 });
    expect(countRows(env.db, 'SELECT COUNT(*) AS n FROM notification')).toBe(3);
    expect((env.db.prepare('SELECT status FROM reservation WHERE id = ?').get(queuedC) as { status: string }).status).toBe('已到书待取');
  });

  it('runExpirySweep 缺省 refDate 取 clock.today()：截止日当天不扫、次日扫', async () => {
    const r = await createReader(env, 'CRN0004', '日期边界读者', readerHash);
    const biblioId = seedBiblio(env.db, '日期边界书目');
    const copyId = seedCopy(env.db, biblioId, 'CP-RN-C', '预约保留');
    const resvId = seedReservation(env.db, {
      readerId: r.readerId, biblioId, status: '已到书待取',
      readyDate: '2026-03-10', holdDeadline: '2026-03-13', lockedCopyId: copyId, createdAt: '2026-03-10T00:00:00',
    });

    setFixedNow('2026-03-13');
    const onDeadline = runExpirySweep(env.db);
    expect(onDeadline).toMatchObject({ refDate: '2026-03-13', scanned: 0, expired: 0 });
    expect((env.db.prepare('SELECT status FROM reservation WHERE id = ?').get(resvId) as { status: string }).status).toBe('已到书待取');

    setFixedNow('2026-03-14');
    const nextDay = runExpirySweep(env.db);
    expect(nextDay).toMatchObject({ refDate: '2026-03-14', scanned: 1, expired: 1, advanced: 0 });
    expect((env.db.prepare('SELECT status FROM reservation WHERE id = ?').get(resvId) as { status: string }).status).toBe('已失效');
    expect((env.db.prepare('SELECT status FROM copy WHERE id = ?').get(copyId) as { status: string }).status).toBe('在馆');
  });

  it('startExpiryScheduler 启动补扫一次，句柄 nextRunAt 指向下一个 00:10 且 stop() 幂等', async () => {
    const r = await createReader(env, 'CRN0005', '启动补扫读者', readerHash);
    const biblioId = seedBiblio(env.db, '启动补扫书目');
    const copyId = seedCopy(env.db, biblioId, 'CP-RN-D', '预约保留');
    const resvId = seedReservation(env.db, {
      readerId: r.readerId, biblioId, status: '已到书待取',
      readyDate: '2026-03-01', holdDeadline: '2026-03-04', lockedCopyId: copyId, createdAt: '2026-03-01T00:00:00',
    });
    const logs: string[] = [];

    const handle = startExpiryScheduler(env.db, { runOnStart: true, log: (m) => logs.push(m) });
    expect(handle.running).toBe(true);
    expect(handle.nextRunAt()).not.toBeNull();
    expect(msUntilNextExpirySweep()).toBeGreaterThan(0);
    expect(logs.some((m) => m.includes('成功 1 条'))).toBe(true);
    expect((env.db.prepare('SELECT status, terminal_reason FROM reservation WHERE id = ?').get(resvId) as { status: string; terminal_reason: string }))
      .toMatchObject({ status: '已失效', terminal_reason: '到期未取' });
    expect(handle.runNow('2026-03-10')).toMatchObject({ scanned: 0, expired: 0 });
    handle.stop();
    handle.stop(); // 幂等
    expect(handle.running).toBe(false);
    expect(handle.nextRunAt()).toBeNull();
  });

  it('命令行重置管理员口令后旧会话立即失效，新口令登录进入强制改密', async () => {
    const { cookie: oldCookie } = await readyAdminCookie(env);
    const before = await request(env, 'GET', '/api/auth/me', { cookie: oldCookie });
    expect(before.statusCode).toBe(200);

    const exitCode = await runResetAdminPassword(
      ['--password', NEW_ADMIN_PASSWORD],
      { out: () => {}, err: () => {} },
      { DB_PATH: env.dbPath },
    );
    expect(exitCode).toBe(EXIT_OK);

    // 不写 session 表，旧 Cookie 因 cred_version 回库比对失败立即失效
    const stale = await request(env, 'GET', '/api/auth/me', { cookie: oldCookie });
    expect(stale.statusCode).toBe(401);
    expect(stale.json().code).toBe('E_SESSION_EXPIRED');

    const oldLogin = await request(env, 'POST', '/api/auth/admin/login', {
      payload: { username: 'admin', password: ADMIN_PASSWORD },
    });
    expect(oldLogin.statusCode).toBe(401);
    expect(oldLogin.json().code).toBe('E_AUTH_FAILED');

    const newLogin = await request(env, 'POST', '/api/auth/admin/login', {
      payload: { username: 'admin', password: NEW_ADMIN_PASSWORD },
    });
    expect(newLogin.statusCode, newLogin.body).toBe(200);
    expect(newLogin.json().data).toMatchObject({ subjectType: 'admin', mustChangePassword: true });
    const freshCookie = cookieOf(newLogin);
    const me = await request(env, 'GET', '/api/auth/me', { cookie: freshCookie });
    expect(me.statusCode).toBe(200);
    expect(me.json().data).toMatchObject({ mustChangePassword: true });
    // 未改初始口令门槛：管理端业务接口返回 E_MUST_CHANGE_PWD
    const blocked = await request(env, 'GET', '/api/admin/fines', { cookie: freshCookie });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('E_MUST_CHANGE_PWD');
  });

  it('读者本人改密后当前会话继续有效，其他会话立即失效', async () => {
    const reader = await createReader(env, 'CRN0006', '改密读者', readerHash);
    const cookieCurrent = await reader.login();
    const cookieOther = await reader.login();
    expect((await request(env, 'GET', '/api/auth/me', { cookie: cookieOther })).statusCode).toBe(200);

    const changed = await request(env, 'POST', '/api/auth/password/change', {
      cookie: cookieCurrent,
      payload: { newPassword: NEW_READER_PASSWORD, confirmPassword: NEW_READER_PASSWORD },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json().data).toMatchObject({ subjectType: 'reader', subjectId: reader.readerId, mustChangePassword: false });

    // 当前会话同步了新 cred_version → 仍有效
    expect((await request(env, 'GET', '/api/auth/me', { cookie: cookieCurrent })).statusCode).toBe(200);
    // 其他会话版本快照过期 → 立即失效
    const stale = await request(env, 'GET', '/api/auth/me', { cookie: cookieOther });
    expect(stale.statusCode).toBe(401);
    expect(stale.json().code).toBe('E_SESSION_EXPIRED');

    const oldPwd = await request(env, 'POST', '/api/auth/reader/login', {
      payload: { cardNo: reader.cardNo, password: READER_PASSWORD },
    });
    expect(oldPwd.statusCode).toBe(401);
    expect(oldPwd.json().code).toBe('E_AUTH_FAILED');
    const newPwd = await request(env, 'POST', '/api/auth/reader/login', {
      payload: { cardNo: reader.cardNo, password: NEW_READER_PASSWORD },
    });
    expect(newPwd.statusCode, newPwd.body).toBe(200);
  });
});

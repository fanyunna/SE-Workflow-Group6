/**
 * T-14 时钟注入集成测试（NFR-14、NFR-19、DES-64、AC-04/05/06）。
 *
 * 所有时间推进只经 `domain/clock.ts` 的 `setFixedNow`（即 LIB_FIXED_NOW 环境变量），
 * 不 mock Date、不绕过生产口径。覆盖：
 * 1) 第 5 次登录失败后的 15 分钟锁定与到点自动解锁（管理员 / 读者）；
 * 2) 预约保留截止日「当天可取 / 次日 E_HOLD_EXPIRED 同事务失效」边界；
 * 3) 跨日、跨年应还日（借出 + 续借自然日算术）。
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
import {
  FIXED_NOW_ENV,
  getFixedNow,
  now,
  nowPlusMinutes,
  setFixedNow,
  today,
} from '../../src/server/domain/clock';
import { addDays, compareDates } from '../../src/server/domain/date';
import {
  SESSION_COOKIE_NAME,
  generateSessionToken,
  hashSessionToken,
} from '../../src/server/guards/session';

const ADMIN_PASSWORD = 'Admin@123456';
const READER_PASSWORD = 'Reader@123456';

interface TestEnv {
  app: FastifyInstance;
  db: Database;
  dataDir: string;
}

const envs: TestEnv[] = [];

async function createEnv(): Promise<TestEnv> {
  const dataDir = mkdtempSync(join(tmpdir(), 'lib-t14-clock-'));
  const config = loadConfig({ DB_PATH: join(dataDir, 'library.db') });
  const db = openDatabase(config.dbPath);
  bootstrapDatabase(db, { projectRoot: config.projectRoot, initialPassword: ADMIN_PASSWORD });
  const app = buildApp({ config, db });
  const env: TestEnv = { app, db, dataDir };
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

/** 固定时间前推时同步会话滑动窗口，避免把业务日期推进误判为会话过期。 */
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

async function seedReaderWithSession(
  env: TestEnv,
  cardNo: string,
  name: string,
  passwordHash: string,
): Promise<{ readerId: number; cookie: string }> {
  const info = env.db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, '学生', NULL, '正常', ?, 0, 0, 0, NULL, '2026-01-01T00:00:00')`,
    )
    .run(name, cardNo, cardNo, passwordHash);
  const readerId = Number(info.lastInsertRowid);
  const token = generateSessionToken();
  env.db
    .prepare(
      `INSERT INTO session (subject_type, subject_id, token_hash, cred_version, last_active_at, expires_at)
       VALUES ('reader', ?, ?, 0, ?, NULL)`,
    )
    .run(readerId, hashSessionToken(token), now());
  return { readerId, cookie: `${SESSION_COOKIE_NAME}=${token}`, cardNo };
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

function seedReadyReservation(
  db: Database,
  p: { readerId: number; biblioId: number; copyId: number; readyDate: string; holdDays: number },
): number {
  const holdDeadline = addDays(p.readyDate, p.holdDays);
  const info = db
    .prepare(
      `INSERT INTO reservation (reader_id, biblio_id, status, snap_hold_days, created_at, ready_date, hold_deadline, locked_copy_id)
       VALUES (?, ?, '已到书待取', ?, '2026-03-09T00:00:00', ?, ?, ?)`,
    )
    .run(p.readerId, p.biblioId, p.holdDays, p.readyDate, holdDeadline, p.copyId);
  return Number(info.lastInsertRowid);
}

describe('T-14 时钟注入集成测试（LIB_FIXED_NOW / clock.ts）', () => {
  let env: TestEnv;
  let adminCookie: string;
  let readerHash = '';
  const START = '2026-03-10';

  beforeAll(async () => {
    readerHash = await hashPassword(READER_PASSWORD);
  });

  beforeEach(async () => {
    setFixedNow(START);
    env = await createEnv();
    adminCookie = (await readyAdminCookie(env)).cookie;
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

  it('时钟注入经 LIB_FIXED_NOW 生效：now()/today() 与注入值一致且可动态回拨', () => {
    expect(getFixedNow()).toBe(START);
    expect(today()).toBe(START);
    expect(now()).toBe(new Date('2026-03-10T00:00:00').toISOString());
    setFixedNow('2026-12-31');
    expect(getFixedNow()).toBe('2026-12-31');
    expect(today()).toBe('2026-12-31');
    expect(now()).toBe(new Date('2026-12-31T00:00:00').toISOString());
    expect(process.env[FIXED_NOW_ENV]).toBe('2026-12-31');
  });

  it('管理员连续 5 次登录失败 → 锁定 15 分钟；差 1 分钟仍锁定，到点自动解锁', async () => {
    const expectedUnlock = nowPlusMinutes(15);
    for (let i = 1; i <= 5; i += 1) {
      const res = await request(env, 'POST', '/api/auth/admin/login', {
        payload: { username: 'admin', password: 'WrongPass!2026' },
      });
      expect(res.statusCode, `第 ${i} 次`).toBe(401);
      expect(res.json()).toMatchObject({ code: 'E_AUTH_FAILED' });
    }
    const locked = env.db
      .prepare('SELECT failed_count, locked_until FROM admin_account WHERE username = ?')
      .get('admin') as { failed_count: number; locked_until: string | null };
    expect(locked.failed_count).toBe(5);
    expect(locked.locked_until).toBe(expectedUnlock);

    // 锁定第 14 分钟：即使口令正确也拒绝，且不增加失败计数
    setFixedNow(addDays(START, 0)); // 保持日期，下面用分钟偏移的 ISO 覆盖
    const at14 = new Date(Date.parse(now()) + 14 * 60_000).toISOString();
    setFixedNow(at14);
    const inLock = await request(env, 'POST', '/api/auth/admin/login', {
      payload: { username: 'admin', password: ADMIN_PASSWORD },
    });
    expect(inLock.statusCode).toBe(403);
    expect(inLock.json().code).toBe('E_ACCOUNT_LOCKED');
    expect((env.db.prepare('SELECT failed_count FROM admin_account WHERE username = ?').get('admin') as { failed_count: number }).failed_count).toBe(5);

    // 到 15 分钟：自动解锁且成功登录清零
    const at15 = new Date(Date.parse(expectedUnlock)).toISOString();
    setFixedNow(at15);
    const unlocked = await request(env, 'POST', '/api/auth/admin/login', {
      payload: { username: 'admin', password: ADMIN_PASSWORD },
    });
    expect(unlocked.statusCode, unlocked.body).toBe(200);
    const cleared = env.db
      .prepare('SELECT failed_count, locked_until FROM admin_account WHERE username = ?')
      .get('admin') as { failed_count: number; locked_until: string | null };
    expect(cleared.failed_count).toBe(0);
    expect(cleared.locked_until).toBeNull();
  });

  it('读者连续 5 次登录失败 → 锁定 15 分钟，到点后正确口令登录成功', async () => {
    const { readerId } = await seedReaderWithSession(env, 'CLK0001', '锁定读者', readerHash);
    const expectedUnlock = nowPlusMinutes(15);
    for (let i = 1; i <= 5; i += 1) {
      const res = await request(env, 'POST', '/api/auth/reader/login', {
        payload: { cardNo: 'CLK0001', password: 'WrongPass!2026' },
      });
      expect(res.statusCode, `第 ${i} 次`).toBe(401);
      expect(res.json()).toMatchObject({ code: 'E_AUTH_FAILED' });
    }
    const locked = env.db
      .prepare('SELECT failed_count, locked_until FROM reader WHERE id = ?')
      .get(readerId) as { failed_count: number; locked_until: string | null };
    expect(locked.failed_count).toBe(5);
    expect(locked.locked_until).toBe(expectedUnlock);

    setFixedNow(expectedUnlock);
    const ok = await request(env, 'POST', '/api/auth/reader/login', {
      payload: { cardNo: 'CLK0001', password: READER_PASSWORD },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(cookieOf(ok)).toMatch(new RegExp(`^${SESSION_COOKIE_NAME}=`));
    const cleared = env.db
      .prepare('SELECT failed_count, locked_until FROM reader WHERE id = ?')
      .get(readerId) as { failed_count: number; locked_until: string | null };
    expect(cleared.failed_count).toBe(0);
    expect(cleared.locked_until).toBeNull();
  });

  it('预约保留截止日当天可取书；次日取书 E_HOLD_EXPIRED 且同事务失效并写通知', async () => {
    const readerA = await seedReaderWithSession(env, 'CLK0002', '当天取书读者', readerHash);
    const readerB = await seedReaderWithSession(env, 'CLK0003', '次日失效读者', readerHash);
    const biblioId = seedBiblio(env.db, '保留边界书目');
    const copyA = seedCopy(env.db, biblioId, 'CP-CLK-A', '预约保留');
    const copyB = seedCopy(env.db, biblioId, 'CP-CLK-B', '预约保留');
    const readyDate = '2026-03-10';
    const holdDays = 3;
    const deadline = addDays(readyDate, holdDays);
    expect(deadline).toBe('2026-03-13');
    const resvA = seedReadyReservation(env.db, {
      readerId: readerA.readerId, biblioId, copyId: copyA, readyDate, holdDays,
    });
    const resvB = seedReadyReservation(env.db, {
      readerId: readerB.readerId, biblioId, copyId: copyB, readyDate, holdDays,
    });

    // 截止日当天：可取
    setFixedNow(deadline);
    syncSessions(env.db);
    const onTime = await request(env, 'POST', '/api/admin/pickups', {
      cookie: adminCookie,
      payload: { reservationId: resvA },
    });
    expect(onTime.statusCode, onTime.body).toBe(200);
    expect(onTime.json().data).toMatchObject({ reservationId: resvA, reservationStatus: '已完成', loanDate: deadline });
    expect((env.db.prepare('SELECT status FROM reservation WHERE id = ?').get(resvA) as { status: string }).status).toBe('已完成');

    // 次日：E_HOLD_EXPIRED + 同事务失效处置（预约失效通知 + 副本释放）
    const nextDay = addDays(deadline, 1);
    expect(compareDates(nextDay, deadline)).toBe(1);
    setFixedNow(nextDay);
    syncSessions(env.db);
    const late = await request(env, 'POST', '/api/admin/pickups', {
      cookie: adminCookie,
      payload: { reservationId: resvB },
    });
    expect(late.statusCode).toBe(409);
    expect(late.json().code).toBe('E_HOLD_EXPIRED');
    const expiredRow = env.db
      .prepare('SELECT status, terminal_reason FROM reservation WHERE id = ?')
      .get(resvB) as { status: string; terminal_reason: string | null };
    expect(expiredRow).toMatchObject({ status: '已失效', terminal_reason: '到期未取' });
    expect((env.db.prepare('SELECT status FROM copy WHERE id = ?').get(copyB) as { status: string }).status).toBe('在馆');
    const note = env.db
      .prepare('SELECT type, reservation_id FROM notification WHERE reservation_id = ?')
      .get(resvB) as { type: string; reservation_id: number } | undefined;
    expect(note).toMatchObject({ type: '预约失效', reservation_id: resvB });
  });

  it('跨年跨日应还日：借出日 2026-12-30 + 30 天 = 2027-01-29，续借 +30 天 = 2027-02-28', async () => {
    const reader = await seedReaderWithSession(env, 'CLK0004', '跨年读者', readerHash);
    const biblioId = seedBiblio(env.db, '跨年书目');
    const copyId = seedCopy(env.db, biblioId, 'CP-CLK-C', '在馆');

    setFixedNow('2026-12-30');
    syncSessions(env.db);
    const borrow = await request(env, 'POST', '/api/admin/loans', {
      cookie: adminCookie,
      payload: { cardNo: reader.cardNo, copyCode: 'CP-CLK-C' },
    });
    expect(borrow.statusCode, borrow.body).toBe(200);
    expect(borrow.json().data).toMatchObject({
      loanDate: '2026-12-30',
      dueDate: '2027-01-29',
      snapLoanDays: 30,
      snapRenewDays: 30,
    });
    const loanId = Number(borrow.json().data.loanId);

    // 次日续借：按当前应还日 +15，而非借出日 +15
    setFixedNow('2026-12-31');
    syncSessions(env.db);
    const renew = await request(env, 'POST', '/api/admin/loans/renew', {
      cookie: adminCookie,
      payload: { copyCode: 'CP-CLK-C' },
    });
    expect(renew.statusCode, renew.body).toBe(200);
    expect(renew.json().data).toMatchObject({
      loanId,
      previousDueDate: '2027-01-29',
      dueDate: '2027-02-28',
      remainingRenew: 0,
      renewedCount: 1,
    });
    expect((env.db.prepare('SELECT due_date FROM loan WHERE id = ?').get(loanId) as { due_date: string }).due_date).toBe('2027-02-28');
  });
});

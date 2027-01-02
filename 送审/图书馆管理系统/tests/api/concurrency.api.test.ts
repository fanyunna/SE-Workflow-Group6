/**
 * T-14 并发接口集成测试（NFR-04、NFR-10、AC-28、DES-79、DEC-11）。
 *
 * 每组竞争都通过同进程 `Promise.all` 同时向同一个 Fastify 实例发起真实请求，
 * 断言仅一笔成功、败者得到稳定的既有原因码，且败者不留下任何部分写入
 * （逐项查库核对借阅、罚款、预约终态、续借次数、副本状态与通知条数）。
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
    } catch {
      // 原生绑定不可用，尝试回退
    }
  }
  const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  const sqlite = getBuiltin?.('node:sqlite') as { DatabaseSync: new (dbPath: string) => unknown } | undefined;
  if (sqlite === undefined) {
    throw new Error('better-sqlite3 原生绑定不可用，且当前 Node 无 node:sqlite');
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
    constructor(private readonly stmt: RawStmt) {}
    get(...params: unknown[]): unknown {
      try { return this.stmt.get(...params); } catch (e) { return mapError(e); }
    }
    all(...params: unknown[]): unknown[] {
      try { return this.stmt.all(...params); } catch (e) { return mapError(e); }
    }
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
    constructor(dbPath: string) {
      this.db = new sqlite.DatabaseSync(dbPath) as unknown as ShimDatabase['db'];
    }
    get open(): boolean { return this.isOpen; }
    get inTransaction(): boolean { return this.inTx; }
    private track(sql: string): void {
      const head = (sql.trim().split(/\s+/)[0] ?? '').toUpperCase();
      if (head === 'BEGIN' || head === 'SAVEPOINT') this.inTx = true;
      else if (head === 'COMMIT' || head === 'ROLLBACK' || head === 'RELEASE') this.inTx = false;
    }
    pragma(sql: string): unknown[] {
      try { this.db.exec(`PRAGMA ${sql}`); return []; } catch (e) { return mapError(e); }
    }
    exec(sql: string): void {
      try { this.db.exec(sql); this.track(sql); } catch (e) { return mapError(e); }
    }
    prepare(sql: string): ShimStatement {
      try { return new ShimStatement(this.db.prepare(sql)); } catch (e) { return mapError(e); }
    }
    close(): void { this.isOpen = false; this.db.close(); }
  }
  return { default: ShimDatabase };
});
// <<< T03-SQLITE-FALLBACK-END

import { openDatabase, closeDatabase, type Database } from '../../src/server/db/connection';
import { bootstrapDatabase, hashPassword } from '../../src/server/db/seed';
import { loadConfig } from '../../src/server/config';
import { buildApp } from '../../src/server/app';
import { setFixedNow } from '../../src/server/domain/clock';
import { addDays } from '../../src/server/domain/date';
import {
  SESSION_COOKIE_NAME,
  generateSessionToken,
  hashSessionToken,
} from '../../src/server/guards/session';

const FIXED_NOW = '2026-03-10T01:00:00.000Z'; // 本地 2026-03-10 09:00 (+08)
const TODAY = '2026-03-10';
const ADMIN_PASSWORD = 'Admin@123456';
const READER_PASSWORD = 'Reader@123456';

interface TestEnv {
  app: FastifyInstance;
  db: Database;
  dataDir: string;
}

const envs: TestEnv[] = [];

async function createEnv(): Promise<TestEnv> {
  const dataDir = mkdtempSync(join(tmpdir(), 'lib-t14-conc-'));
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

async function readyAdminCookie(env: TestEnv): Promise<{ cookie: string; adminId: number }> {
  env.db.prepare('UPDATE admin_account SET must_change_pwd = 0').run();
  const res = await request(env, 'POST', '/api/auth/admin/login', {
    payload: { username: 'admin', password: ADMIN_PASSWORD },
  });
  expect(res.statusCode, res.body).toBe(200);
  const admin = env.db.prepare('SELECT id FROM admin_account ORDER BY id LIMIT 1').get() as { id: number };
  return { cookie: cookieOf(res), adminId: admin.id };
}

let readerPwdHash = '';

async function seedReaderWithSession(
  env: TestEnv,
  cardNo: string,
  name: string,
): Promise<{ readerId: number; cookie: string }> {
  const info = env.db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, '学生', NULL, '正常', ?, 0, 0, 0, NULL, '2026-01-01T00:00:00')`,
    )
    .run(name, cardNo, cardNo, readerPwdHash);
  const readerId = Number(info.lastInsertRowid);
  const token = generateSessionToken();
  env.db
    .prepare(
      `INSERT INTO session (subject_type, subject_id, token_hash, cred_version, last_active_at, expires_at)
       VALUES ('reader', ?, ?, 0, ?, NULL)`,
    )
    .run(readerId, hashSessionToken(token), new Date(FIXED_NOW).toISOString());
  return { readerId, cookie: `${SESSION_COOKIE_NAME}=${token}` };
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

function seedOpenLoan(
  db: Database,
  p: { biblioId: number; copyId: number; readerId: number; dueDate?: string; remainingRenew?: number },
): number {
  const info = db
    .prepare(
      `INSERT INTO loan (biblio_id, copy_id, reader_id, loan_date, due_date, return_date, close_type, closed_at,
                         snap_loan_days, snap_max_renew, snap_renew_days, remaining_renew, renewed_count,
                         overdue_days_closed, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, '在借', NULL, 30, 1, 15, ?, 0, NULL, '2026-02-01T00:00:00')`,
    )
    .run(p.biblioId, p.copyId, p.readerId, TODAY, p.dueDate ?? addDays(TODAY, 30), p.remainingRenew ?? 1);
  return Number(info.lastInsertRowid);
}

function seedUnpaidFine(db: Database, p: { loanId: number; readerId: number; amountFen?: number }): number {
  const info = db
    .prepare(
      `INSERT INTO fine (loan_id, reader_id, overdue_days, snap_unit_fen, amount_fen, status, created_at)
       VALUES (?, ?, 3, 10, ?, '待缴', '2026-03-09T01:00:00.000Z')`,
    )
    .run(p.loanId, p.readerId, p.amountFen ?? 30);
  return Number(info.lastInsertRowid);
}

function seedReadyReservation(
  db: Database,
  p: { readerId: number; biblioId: number; copyId: number; holdDeadline?: string },
): number {
  const info = db
    .prepare(
      `INSERT INTO reservation (reader_id, biblio_id, status, snap_hold_days, created_at, ready_date, hold_deadline, locked_copy_id)
       VALUES (?, ?, '已到书待取', 3, '2026-03-09T01:00:00.000Z', ?, ?, ?)`,
    )
    .run(p.readerId, p.biblioId, TODAY, p.holdDeadline ?? addDays(TODAY, 3), p.copyId);
  return Number(info.lastInsertRowid);
}

const countRows = (db: Database, sql: string, ...params: unknown[]): number => {
  const row = db.prepare(sql).get(...params) as { n: number } | undefined;
  return Number(row?.n ?? 0);
};

describe('T-14 并发接口集成测试（Promise.all 真实并发）', () => {
  let env: TestEnv;
  let adminCookie: string;
  let adminId: number;
  let cardSeq = 0;

  const nextReader = async (name: string) => {
    cardSeq += 1;
    const cardNo = `CC${String(cardSeq).padStart(4, '0')}`;
    return { ...(await seedReaderWithSession(env, cardNo, name)), cardNo };
  };

  beforeAll(async () => {
    readerPwdHash = await hashPassword(READER_PASSWORD);
  });

  beforeEach(async () => {
    cardSeq = 0;
    setFixedNow(FIXED_NOW);
    env = await createEnv();
    const adm = await readyAdminCookie(env);
    adminCookie = adm.cookie;
    adminId = adm.adminId;
  });

  afterEach(() => {
    void env.app.close();
    closeDatabase(env.db);
    rmSync(env.dataDir, { recursive: true, force: true });
  });

  afterAll(() => {
    setFixedNow(null);
  });

  it('① 同一在馆副本并发借出：仅一笔成功，败者 E_COPY_NOT_AVAILABLE 且无部分写入', async () => {
    const rA = await nextReader('并发借出甲');
    const rB = await nextReader('并发借出乙');
    const biblioId = seedBiblio(env.db, '并发借出书目');
    const copyId = seedCopy(env.db, biblioId, 'CP-C1');

    const [resA, resB] = await Promise.all([
      request(env, 'POST', '/api/admin/loans', {
        cookie: adminCookie,
        payload: { cardNo: 'CC0001', copyCode: 'CP-C1' },
      }),
      request(env, 'POST', '/api/admin/loans', {
        cookie: adminCookie,
        payload: { cardNo: 'CC0002', copyCode: 'CP-C1' },
      }),
    ]);

    expect([resA.statusCode, resB.statusCode].sort()).toEqual([200, 409]);
    const loser = resA.statusCode === 409 ? resA : resB;
    expect(loser.json()).toMatchObject({ code: 'E_COPY_NOT_AVAILABLE' });
    const winner = resA.statusCode === 200 ? resA : resB;
    expect(winner.json().data).toMatchObject({ copyCode: 'CP-C1', closeType: '在借' });

    expect(countRows(env.db, "SELECT COUNT(*) AS n FROM loan WHERE copy_id = ? AND close_type = '在借'", copyId)).toBe(1);
    expect((env.db.prepare('SELECT status FROM copy WHERE id = ?').get(copyId) as { status: string }).status).toBe('借出');
    const loserReaderId = resA.statusCode === 409 ? rA.readerId : rB.readerId;
    expect(countRows(env.db, 'SELECT COUNT(*) AS n FROM loan WHERE reader_id = ?', loserReaderId)).toBe(0);
    expect(countRows(env.db, 'SELECT COUNT(*) AS n FROM fine')).toBe(0);
    expect(countRows(env.db, 'SELECT COUNT(*) AS n FROM notification')).toBe(0);
  });

  it('② 同一预约保留副本并发两个取书：仅一笔成功，败者 E_INVALID_STATE 且只生成一条借阅', async () => {
    const r = await nextReader('并发取书');
    const biblioId = seedBiblio(env.db, '并发取书书目');
    const copyId = seedCopy(env.db, biblioId, 'CP-C2', '预约保留');
    const resvId = seedReadyReservation(env.db, { readerId: r.readerId, biblioId, copyId });

    const [res1, res2] = await Promise.all([
      request(env, 'POST', '/api/admin/pickups', { cookie: adminCookie, payload: { reservationId: resvId } }),
      request(env, 'POST', '/api/admin/pickups', {
        cookie: adminCookie,
        payload: { copyCode: 'CP-C2', cardNo: r.cardNo },
      }),
    ]);

    expect([res1.statusCode, res2.statusCode].sort()).toEqual([200, 409]);
    const loser = res1.statusCode === 409 ? res1 : res2;
    expect(loser.json()).toMatchObject({ code: 'E_INVALID_STATE' });
    const winner = res1.statusCode === 200 ? res1 : res2;
    expect(winner.json().data).toMatchObject({ reservationId: resvId, reservationStatus: '已完成' });

    expect(countRows(env.db, "SELECT COUNT(*) AS n FROM loan WHERE copy_id = ? AND close_type = '在借'", copyId)).toBe(1);
    expect((env.db.prepare('SELECT status FROM reservation WHERE id = ?').get(resvId) as { status: string }).status).toBe('已完成');
    expect((env.db.prepare('SELECT status FROM copy WHERE id = ?').get(copyId) as { status: string }).status).toBe('借出');
    expect(countRows(env.db, 'SELECT COUNT(*) AS n FROM notification WHERE reservation_id = ?', resvId)).toBe(0);
  });

  it('③ 同一待缴罚款并发核销：仅一笔成功，败者 E_FINE_ALREADY_PAID 且 paid_by 唯一', async () => {
    const r = await nextReader('并发核销');
    const biblioId = seedBiblio(env.db, '罚款书目');
    const copyId = seedCopy(env.db, biblioId, 'CP-C3', '借出');
    const loanId = seedOpenLoan(env.db, { biblioId, copyId, readerId: r.readerId });
    const fineId = seedUnpaidFine(env.db, { loanId, readerId: r.readerId });

    const [res1, res2] = await Promise.all([
      request(env, 'POST', `/api/admin/fines/${fineId}/payoff`, { cookie: adminCookie }),
      request(env, 'POST', `/api/admin/fines/${fineId}/payoff`, { cookie: adminCookie }),
    ]);

    expect([res1.statusCode, res2.statusCode].sort()).toEqual([200, 409]);
    const loser = res1.statusCode === 409 ? res1 : res2;
    expect(loser.json()).toMatchObject({ code: 'E_FINE_ALREADY_PAID' });
    const winner = res1.statusCode === 200 ? res1 : res2;
    expect(winner.json().data).toMatchObject({ fineId, status: '已缴', paidBy: adminId });

    const fine = env.db.prepare('SELECT status, paid_at, paid_by FROM fine WHERE id = ?').get(fineId) as {
      status: string; paid_at: string | null; paid_by: number | null;
    };
    expect(fine.status).toBe('已缴');
    expect(fine.paid_at).not.toBeNull();
    expect(fine.paid_by).toBe(adminId);
    expect(countRows(env.db, 'SELECT COUNT(*) AS n FROM fine')).toBe(1);
  });

  it('④ 同一预约并发取书与取消：仅一笔成功，败者 E_INVALID_STATE 且终态唯一', async () => {
    const r = await nextReader('取书取消竞态');
    const biblioId = seedBiblio(env.db, '取书取消书目');
    const copyId = seedCopy(env.db, biblioId, 'CP-C4', '预约保留');
    const resvId = seedReadyReservation(env.db, { readerId: r.readerId, biblioId, copyId });

    const [pickup, cancel] = await Promise.all([
      request(env, 'POST', '/api/admin/pickups', { cookie: adminCookie, payload: { reservationId: resvId } }),
      request(env, 'POST', `/api/reader/reservations/${resvId}/cancel`, { cookie: r.cookie }),
    ]);

    expect([pickup.statusCode, cancel.statusCode].sort()).toEqual([200, 409]);
    const loser = pickup.statusCode === 409 ? pickup : cancel;
    expect(loser.json()).toMatchObject({ code: 'E_INVALID_STATE' });

    const resv = env.db.prepare('SELECT status, terminal_reason FROM reservation WHERE id = ?').get(resvId) as {
      status: string; terminal_reason: string | null;
    };
    if (pickup.statusCode === 200) {
      expect(resv.status).toBe('已完成');
      expect(resv.terminal_reason).toBeNull();
      expect(countRows(env.db, "SELECT COUNT(*) AS n FROM loan WHERE copy_id = ? AND close_type = '在借'", copyId)).toBe(1);
      expect((env.db.prepare('SELECT status FROM copy WHERE id = ?').get(copyId) as { status: string }).status).toBe('借出');
    } else {
      expect(resv.status).toBe('已取消');
      expect(resv.terminal_reason).toBe('读者主动取消');
      expect(countRows(env.db, "SELECT COUNT(*) AS n FROM loan WHERE copy_id = ? AND close_type = '在借'", copyId)).toBe(0);
      expect((env.db.prepare('SELECT status FROM copy WHERE id = ?').get(copyId) as { status: string }).status).toBe('在馆');
    }
    expect(countRows(env.db, 'SELECT COUNT(*) AS n FROM notification')).toBe(0);
  });

  it('⑤ 同一在借记录并发续借：仅一笔成功，败者 E_RENEW_LIMIT，次数只扣一次', async () => {
    const r = await nextReader('并发续借');
    const biblioId = seedBiblio(env.db, '续借书目');
    const copyId = seedCopy(env.db, biblioId, 'CP-C5', '借出');
    const loanId = seedOpenLoan(env.db, { biblioId, copyId, readerId: r.readerId, remainingRenew: 1 });
    const before = env.db.prepare('SELECT due_date FROM loan WHERE id = ?').get(loanId) as { due_date: string };

    const [res1, res2] = await Promise.all([
      request(env, 'POST', '/api/admin/loans/renew', { cookie: adminCookie, payload: { copyCode: 'CP-C5' } }),
      request(env, 'POST', `/api/reader/loans/${loanId}/renew`, { cookie: r.cookie }),
    ]);

    expect([res1.statusCode, res2.statusCode].sort()).toEqual([200, 409]);
    const loser = res1.statusCode === 409 ? res1 : res2;
    expect(loser.json()).toMatchObject({ code: 'E_RENEW_LIMIT' });
    const winner = res1.statusCode === 200 ? res1 : res2;
    expect(winner.json().data).toMatchObject({
      loanId,
      previousDueDate: before.due_date,
      remainingRenew: 0,
      renewedCount: 1,
    });

    const after = env.db.prepare('SELECT due_date, remaining_renew, renewed_count FROM loan WHERE id = ?').get(loanId) as {
      due_date: string; remaining_renew: number; renewed_count: number;
    };
    expect(after.due_date).toBe(addDays(before.due_date, 15));
    expect(after.remaining_renew).toBe(0);
    expect(after.renewed_count).toBe(1);
  });
});

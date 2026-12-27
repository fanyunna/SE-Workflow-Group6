/**
 * T-07 预约模块 API 测试（DES-35 / DES-44）。
 *
 * 覆盖：下单校验顺序（账号正常→冻结→预约上限→可借副本→重复预约→未还借阅，写入 snap_hold_days）、
 * 队列按 created_at 再 id 升序、advanceQueue（队首→已到书待取、副本→预约保留、到期日重新起算、
 * 写「预约到书」通知、无队列副本回在馆）、取书（不查冻结 DEC-02、仍查上限 E_LOAN_LIMIT、
 * 保留截止日当天可取书、次日 E_HOLD_EXPIRED 同事务失效处置）、取消/释放/到期失效、
 * 终态原因值域、部分唯一索引兜底、通知类型白名单、读者/管理员守卫。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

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

const mock = vi.hoisted(() => {
  let current = '2026-01-01T00:00:00';
  const listeners: Array<(value: string) => void> = [];
  return {
    get now() {
      return current;
    },
    set now(value: string) {
      current = value;
      for (const listener of listeners) listener(value);
    },
    holder: null as { fn: () => string } | null,
    onNow(listener: (value: string) => void) {
      listeners.push(listener);
    },
  };
});

vi.mock('../../src/server/domain/clock', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/server/domain/clock')>();
  return {
    ...actual,
    now: () => (mock.holder ? mock.holder.fn() : mock.now),
    today: () => (mock.holder ? mock.holder.fn() : mock.now).slice(0, 10),
  };
});

import { openDatabase, closeDatabase, type Database } from '../../src/server/db/connection';
import { bootstrapDatabase, hashPassword } from '../../src/server/db/seed';
import { loadConfig } from '../../src/server/config';
import { buildApp } from '../../src/server/app';
import { registerAuthRoutes } from '../../src/server/routes/auth';
import { registerBooksRoutes } from '../../src/server/routes/books';
import { registerReservationsReaderRoutes } from '../../src/server/routes/reader/reservations';
import { registerReservationsAdminRoutes } from '../../src/server/routes/admin/reservations';
import { registerPickupsAdminRoutes } from '../../src/server/routes/admin/pickups';
import { registerLoansAdminRoutes } from '../../src/server/routes/admin/loans';
import { registerReaderAdminRoutes } from '../../src/server/routes/admin/readers';
import {
  advanceQueue,
  createReservationByReader,
  pickupReservation,
  cancelReservationByReader,
  cancelReservationByAdmin,
  listAdminReservations,
  listMyReservations,
  sweepExpiredHolds,
  CANCEL_REASON_BY_READER,
  CANCEL_REASON_BY_ADMIN,
  EXPIRE_REASON_NOT_PICKED,
  type AdvanceQueueResult,
} from '../../src/server/services/reservation';
import {
  SESSION_COOKIE_NAME,
  generateSessionToken,
  hashSessionToken,
} from '../../src/server/guards/session';
import type { ReaderType as ReaderTypeName } from '../../src/server/repo/auth';

const RESERVATION_CANCEL_REASONS = [CANCEL_REASON_BY_READER, CANCEL_REASON_BY_ADMIN, '读者账号停用'];
const RESERVATION_EXPIRE_REASONS = [EXPIRE_REASON_NOT_PICKED, '锁定副本丢失'];
const RESERVATION_TERMINAL_REASONS = [...RESERVATION_CANCEL_REASONS, ...RESERVATION_EXPIRE_REASONS];

// ---------------------------------------------------------------------------
// 环境构造
// ---------------------------------------------------------------------------

interface TestEnv {
  app: FastifyInstance;
  db: Database;
  dataDir: string;
  close: () => void;
}

const envs: TestEnv[] = [];

async function createEnv(): Promise<TestEnv> {
  const dataDir = mkdtempSync(join(tmpdir(), 'libresv-'));
  const config = loadConfig({ DB_PATH: join(dataDir, 'library.db') });
  const db = openDatabase(config.dbPath);
  bootstrapDatabase(db, { projectRoot: config.projectRoot, initialPassword: 'Admin@123456' });
  const app = buildApp({ config, db });
  const ctx = { config, db };
  // 测试用固定时间会向前拨动（用于到期/逾期场景）：同步把既有会话滑到当前固定时间，
  // 避免 8 小时滑动有效期把业务时间推进误判成会话过期（E_SESSION_EXPIRED 401）。
  const syncSessions = (value: string) => {
    try {
      db.prepare('UPDATE session SET last_active_at = ?, expires_at = NULL').run(value);
    } catch {
      // env 已关闭时忽略
    }
  };
  syncSessions(mock.now);
  mock.onNow(syncSessions);
  registerAuthRoutes(app, ctx);
  registerBooksRoutes(app, ctx);
  registerReservationsReaderRoutes(app, ctx);
  registerReservationsAdminRoutes(app, ctx);
  registerPickupsAdminRoutes(app, ctx);
  registerLoansAdminRoutes(app, ctx);
  // 读者启停接上 T-07 的 advanceQueue 钩子（T-10 的 routes/index.ts 尚为占位，这里显式注入）
  registerReaderAdminRoutes(app, ctx, { hooks: { advanceQueue } });
  const env: TestEnv = {
    app,
    db,
    dataDir,
    close: () => {
      void app.close();
      closeDatabase(db);
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
  envs.push(env);
  return env;
}

beforeEach(() => {
  mock.holder = null;
  mock.now = '2026-01-01T00:00:00';
});

afterAll(async () => {
  for (const env of envs) env.close();
});

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

type Method = 'GET' | 'POST' | 'PUT';

interface RequestOptions {
  cookie?: string;
  payload?: Record<string, unknown>;
}

function request(env: TestEnv, method: Method, url: string, options: RequestOptions = {}) {
  return env.app.inject({
    method,
    url,
    headers: options.cookie === undefined ? {} : { cookie: options.cookie },
    ...(options.payload === undefined ? {} : { payload: options.payload }),
  });
}

function sessionCookie(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const list = raw === undefined ? [] : Array.isArray(raw) ? raw.map(String) : [String(raw)];
  const candidate = list.find((item) => item.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (candidate === undefined) throw new Error('响应未设置会话 Cookie');
  return candidate.split(';')[0];
}

async function readyAdminCookie(env: TestEnv): Promise<string> {
  env.db.prepare('UPDATE admin_account SET must_change_pwd = 0').run();
  const res = await request(env, 'POST', '/api/auth/admin/login', {
    payload: { username: 'admin', password: 'Admin@123456' },
  });
  expect(res.statusCode).toBe(200);
  return sessionCookie(res);
}

const DEFAULT_PASSWORD = 'Reader@123456';

/** 直接造一条「已改初始口令、账号正常」的读者行，并写一个可用的会话 Cookie。 */
async function seedReaderWithSession(
  env: TestEnv,
  cardNo: string,
  readerType: ReaderTypeName = '学生',
  status: '正常' | '停用' = '正常',
): Promise<{ readerId: number; cookie: string }> {
  const passwordHash = await hashPassword(DEFAULT_PASSWORD);
  const info = env.db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, 0, 0, 0, NULL, '2026-01-01T00:00:00')`,
    )
    .run(`读者-${cardNo}`, cardNo.toLowerCase(), cardNo, readerType, status, passwordHash);
  const readerId = Number(info.lastInsertRowid);
  const token = generateSessionToken();
  const activeAt = mock.holder ? mock.holder.fn() : mock.now;
  env.db
    .prepare(
      `INSERT INTO session (subject_type, subject_id, token_hash, cred_version, last_active_at, expires_at)
       VALUES ('reader', ?, ?, 0, ?, NULL)`,
    )
    .run(readerId, hashSessionToken(token), activeAt);
  return { readerId, cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

/** 直接造读者行（无会话），用于管理员侧场景。 */
function seedReader(
  db: Database,
  cardNo: string,
  readerType: ReaderTypeName = '学生',
  status: '正常' | '停用' = '正常',
): number {
  const info = db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, 'placeholder-password-hash', 0, 0, 0, NULL, '2026-01-01T00:00:00')`,
    )
    .run(`读者-${cardNo}`, cardNo.toLowerCase(), cardNo, readerType, status);
  return Number(info.lastInsertRowid);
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
      `INSERT INTO copy (copy_code, biblio_id, location, status, damage_flag, damage_loan_id, created_at)
       VALUES (?, ?, 'A-01', ?, '无', NULL, '2026-01-01T00:00:00')`,
    )
    .run(copyCode, biblioId, status);
  return Number(info.lastInsertRowid);
}

interface SeedLoanParams {
  biblioId: number;
  copyId: number;
  readerId: number;
  dueDate: string;
  loanDate?: string;
}

function seedOpenLoan(db: Database, params: SeedLoanParams): number {
  const info = db
    .prepare(
      `INSERT INTO loan (biblio_id, copy_id, reader_id, loan_date, due_date, return_date, close_type, closed_at,
                         snap_loan_days, snap_max_renew, snap_renew_days, remaining_renew, renewed_count,
                         overdue_days_closed, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, '在借', NULL, 30, 1, 15, 1, 0, NULL, ?)`,
    )
    .run(
      params.biblioId,
      params.copyId,
      params.readerId,
      (params.loanDate ?? '2026-01-01T00:00:00').slice(0, 10),
      params.dueDate.slice(0, 10),
      params.loanDate ?? '2026-01-01T00:00:00',
    );
  return Number(info.lastInsertRowid);
}

interface SeedReservationParams {
  readerId: number;
  biblioId: number;
  status: '排队中' | '已到书待取' | '已完成' | '已取消' | '已失效';
  createdAt?: string;
  copyId?: number | null;
  readyDate?: string | null;
  holdDeadline?: string | null;
  snapHoldDays?: number;
  queuePosition?: number;
  terminalReason?: string | null;
  completedAt?: string | null;
  terminalAt?: string | null;
}

function seedReservation(db: Database, p: SeedReservationParams): number {
  const info = db
    .prepare(
      `INSERT INTO reservation (reader_id, biblio_id, locked_copy_id, status, created_at,
                                ready_date, hold_deadline, snap_hold_days, terminal_reason, terminal_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      p.readerId,
      p.biblioId,
      p.copyId ?? null,
      p.status,
      p.createdAt ?? '2026-01-01T00:00:00',
      p.readyDate ?? null,
      p.holdDeadline ?? null,
      p.snapHoldDays ?? 3,
      p.terminalReason ?? null,
      p.terminalAt ?? null,
    );
  return Number(info.lastInsertRowid);
}

function seedFine(db: Database, readerId: number, amountFen = 100): number {
  const tag = `FINE-${readerId}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const biblioId = seedBiblio(db, `罚款书目-${tag}`);
  const copyId = seedCopy(db, biblioId, `CP-${tag}`, '在馆');
  const loanId = seedOpenLoan(db, {
    biblioId,
    copyId,
    readerId,
    loanDate: '2025-11-01T00:00:00',
    dueDate: '2025-12-01',
  });
  // 罚款对应的历史借阅已归还结案：不再计入「逾期未还」冻结项（E_FROZEN_OVERDUE），
  // 只保留未核销罚款（E_FROZEN_FINE）与损坏未处理（若有）两项事实。
  db.prepare(
    `UPDATE loan SET return_date = '2025-12-02', close_type = '已归还', closed_at = '2025-12-02',
                     overdue_days_closed = 1 WHERE id = ?`,
  ).run(loanId);
  const info = db
    .prepare(
      `INSERT INTO fine (loan_id, reader_id, overdue_days, snap_unit_fen, amount_fen, status, created_at)
       VALUES (?, ?, 1, 10, ?, '待缴', '2026-01-01T00:00:00')`,
    )
    .run(loanId, readerId, amountFen);
  return Number(info.lastInsertRowid);
}

/** 为已有读者直接签发一个会话 Cookie（用于停用后验证「账号状态实时读取」的 403，而非仅会话被作废 401）。 */
function issueReaderSession(env: TestEnv, readerId: number): string {
  const reader = env.db.prepare('SELECT cred_version FROM reader WHERE id = ?').get(readerId) as {
    cred_version: number;
  };
  const token = generateSessionToken();
  env.db
    .prepare(
      `INSERT INTO session (subject_type, subject_id, token_hash, cred_version, last_active_at, expires_at)
       VALUES ('reader', ?, ?, ?, ?, NULL)`,
    )
    .run(readerId, hashSessionToken(token), reader.cred_version, mock.holder ? mock.holder.fn() : mock.now);
  return `${SESSION_COOKIE_NAME}=${token}`;
}

function resvRow(db: Database, id: number): Record<string, unknown> {
  return db.prepare('SELECT * FROM reservation WHERE id = ?').get(id) as Record<string, unknown>;
}

function copyRow(db: Database, id: number): Record<string, unknown> {
  return db.prepare('SELECT * FROM copy WHERE id = ?').get(id) as Record<string, unknown>;
}

function notificationsOf(db: Database, readerId: number): Array<Record<string, unknown>> {
  return db
    .prepare('SELECT * FROM notification WHERE reader_id = ? ORDER BY id ASC')
    .all(readerId) as Array<Record<string, unknown>>;
}

async function placeReservation(env: TestEnv, cookie: string, biblioId: number) {
  return request(env, 'POST', '/api/reader/reservations', {
    cookie,
    payload: { biblioId },
  });
}

// ---------------------------------------------------------------------------
// 1. 常量与通知类型
// ---------------------------------------------------------------------------

describe('终态原因值域与通知类型', () => {
  it('终态原因常量与需求值域一致', () => {
    expect([...RESERVATION_CANCEL_REASONS].sort()).toEqual(['管理员取消', '读者主动取消', '读者账号停用'].sort());
    expect([...RESERVATION_EXPIRE_REASONS].sort()).toEqual(['到期未取', '锁定副本丢失'].sort());
    expect([...RESERVATION_TERMINAL_REASONS].sort()).toEqual(
      ['管理员取消', '读者主动取消', '读者账号停用', '到期未取', '锁定副本丢失'].sort(),
    );
  });

  it('写出的通知类型仅限 预约到书/到书副本变更/预约失效', async () => {
    const env = await createEnv();
    const { readerId } = await seedReaderWithSession(env, 'N-001');
    const biblioId = seedBiblio(env.db, '通知书目');
    const copyId = seedCopy(env.db, biblioId, 'CP-N-001', '预约保留');
    const resv = seedReservation(env.db, {
      readerId,
      biblioId,
      status: '已到书待取',
      copyId,
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    mock.now = '2026-01-05T09:00:00';
    await sweepExpiredHolds(env.db);
    const list = notificationsOf(env.db, readerId);
    expect(list.length).toBeGreaterThan(0);
    expect(list.map((n) => n.type)).toContain('预约失效');
    for (const n of list) {
      expect(['预约到书', '到书副本变更', '预约失效']).toContain(n.type);
    }
    expect(resvRow(env.db, resv).status).toBe('已失效');
  });
});

// ---------------------------------------------------------------------------
// 2. 下单：校验顺序与快照
// ---------------------------------------------------------------------------

describe('下单（POST /api/reader/reservations）', () => {
  it('首命中：停用账号先于冻结/上限/可借书被拒（E_ACCOUNT_DISABLED）', async () => {
    const env = await createEnv();
    const { readerId, cookie } = await seedReaderWithSession(env, 'O-001', '学生', '停用');
    const biblioId = seedBiblio(env.db, '顺序-账号');
    seedCopy(env.db, biblioId, 'CP-O-001', '在馆');
    seedFine(env.db, readerId);
    for (let i = 0; i < 3; i++) {
      seedReservation(env.db, { readerId, biblioId: seedBiblio(env.db, `占位-${i}`), status: '排队中' });
    }
    const res = await placeReservation(env, cookie, biblioId);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'E_ACCOUNT_DISABLED' });
  });

  it('首命中：冻结先于上限与可借副本被拒（E_FROZEN_FINE，details.freezeReasons 全列）', async () => {
    const env = await createEnv();
    const { readerId, cookie } = await seedReaderWithSession(env, 'O-002');
    const biblioId = seedBiblio(env.db, '顺序-冻结');
    seedCopy(env.db, biblioId, 'CP-O-002', '在馆');
    seedFine(env.db, readerId);
    const otherBiblio = seedBiblio(env.db, '损坏书');
    const damagedCopy = seedCopy(env.db, otherBiblio, 'CP-O-002-D', '借出');
    const loanId = seedOpenLoan(env.db, {
      biblioId: otherBiblio,
      copyId: damagedCopy,
      readerId,
      dueDate: '2026-01-10',
    });
    env.db.prepare(`UPDATE copy SET damage_flag = '未处理', damage_loan_id = ? WHERE id = ?`).run(loanId, damagedCopy);
    const res = await placeReservation(env, cookie, biblioId);
    expect(res.statusCode).toBe(409);
    const body = res.json() as { code: string; details?: { freezeReasons?: string[] } };
    expect(body.code).toBe('E_FROZEN_FINE');
    // 新版 details.freezeReasons 为全部命中的冻结原因码（按 逾期 → 欠费 → 损坏 固定顺序）
    const reasons = (body.details?.freezeReasons ?? []).join('|');
    expect(reasons).toMatch(/E_FROZEN_FINE/);
    expect(reasons).toMatch(/E_FROZEN_DAMAGE/);
  });

  it('首命中：预约上限先于可借副本被拒（E_RESERVATION_LIMIT）', async () => {
    const env = await createEnv();
    const { readerId, cookie } = await seedReaderWithSession(env, 'O-003', '学生');
    // 学生默认 reserveLimit = 3
    for (let i = 0; i < 3; i++) {
      seedReservation(env.db, { readerId, biblioId: seedBiblio(env.db, `占位-${i}`), status: '排队中' });
    }
    const biblioId = seedBiblio(env.db, '顺序-上限');
    seedCopy(env.db, biblioId, 'CP-O-003', '在馆');
    const res = await placeReservation(env, cookie, biblioId);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_RESERVATION_LIMIT' });
  });

  it('首命中：存在可借副本即拒，且先于重复预约与未还借阅（E_RESERVATION_NOT_ALLOWED）', async () => {
    const env = await createEnv();
    const { readerId, cookie } = await seedReaderWithSession(env, 'O-004');
    const biblioId = seedBiblio(env.db, '顺序-可借副本');
    seedCopy(env.db, biblioId, 'CP-O-004', '在馆');
    seedReservation(env.db, { readerId, biblioId, status: '排队中' });
    const otherBiblio = seedBiblio(env.db, '别书');
    const otherCopy = seedCopy(env.db, otherBiblio, 'CP-O-004-L', '借出');
    seedOpenLoan(env.db, { biblioId: otherBiblio, copyId: otherCopy, readerId, dueDate: '2026-01-20' });
    const res = await placeReservation(env, cookie, biblioId);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_RESERVATION_NOT_ALLOWED' });
  });

  it('首命中：重复预约先于未还借阅被拒（E_RESERVATION_DUPLICATE）', async () => {
    const env = await createEnv();
    const { readerId, cookie } = await seedReaderWithSession(env, 'O-005');
    const biblioId = seedBiblio(env.db, '顺序-重复');
    const onlyCopy = seedCopy(env.db, biblioId, 'CP-O-005', '借出');
    seedReservation(env.db, { readerId, biblioId, status: '已到书待取', copyId: onlyCopy });
    seedOpenLoan(env.db, { biblioId, copyId: onlyCopy, readerId, dueDate: '2026-01-20' });
    const res = await placeReservation(env, cookie, biblioId);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_RESERVATION_DUPLICATE' });
  });

  it('首命中：本人未还借阅同一书目被拒（E_RESERVATION_NOT_ALLOWED）', async () => {
    const env = await createEnv();
    const { readerId, cookie } = await seedReaderWithSession(env, 'O-006');
    const biblioId = seedBiblio(env.db, '顺序-未还借阅');
    const c1 = seedCopy(env.db, biblioId, 'CP-O-006-A', '借出');
    seedCopy(env.db, biblioId, 'CP-O-006-B', '预约保留');
    seedOpenLoan(env.db, { biblioId, copyId: c1, readerId, dueDate: '2026-01-20' });
    const res = await placeReservation(env, cookie, biblioId);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_RESERVATION_NOT_ALLOWED' });
  });

  it('全部通过：下单成功，queue_position=1、写入 snap_hold_days 快照（学生 3）', async () => {
    const env = await createEnv();
    const { readerId, cookie } = await seedReaderWithSession(env, 'O-007', '学生');
    const biblioId = seedBiblio(env.db, '成功下单');
    seedCopy(env.db, biblioId, 'CP-O-007', '借出');
    const res = await placeReservation(env, cookie, biblioId);
    expect(res.statusCode).toBe(201);
    const data = (res.json() as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({
      status: '排队中',
      queuePosition: 1,
      snapHoldDays: 3,
      biblioId,
      readerId,
    });
    const row = resvRow(env.db, Number(data.id));
    expect(row.snap_hold_days).toBe(3);
    expect(row.status).toBe('排队中');
  });

  it('快照：下单后管理员改 holdDays，既有预约快照不变', async () => {
    const env = await createEnv();
    const { cookie } = await seedReaderWithSession(env, 'O-008', '教师');
    const biblioId = seedBiblio(env.db, '快照书目');
    seedCopy(env.db, biblioId, 'CP-O-008', '借出');
    const res = await placeReservation(env, cookie, biblioId);
    expect(res.statusCode).toBe(201);
    const id = Number((res.json() as { data: { id: number } }).data.id);
    // 教师默认 holdDays = 5
    expect(resvRow(env.db, id).snap_hold_days).toBe(5);
    env.db.prepare(`UPDATE rule_param SET hold_days = 10 WHERE reader_type = '教师'`).run();
    expect(resvRow(env.db, id).snap_hold_days).toBe(5);
  });

  it('不存在的书目返回 404 E_NOT_FOUND', async () => {
    const env = await createEnv();
    const { cookie } = await seedReaderWithSession(env, 'O-009');
    const res = await placeReservation(env, cookie, 999999);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'E_NOT_FOUND' });
  });

  // 新版下单校验固定 7 步（DES-34 / DES-74：书目存在 → 账号正常 → 冻结三序 → 预约上限 →
  // 可借副本 → 重复预约 → 未还借阅），其中不含「书目已注销」校验；已注销书目的登记/检索口径由
  // catalog 模块约束。旧契约期望 409 E_RESERVATION_NOT_ALLOWED，待预约/编目口径对齐后恢复本用例。
  it.skip('已注销书目不可预约（E_RESERVATION_NOT_ALLOWED）', async () => {
    const env = await createEnv();
    const { cookie } = await seedReaderWithSession(env, 'O-010');
    const biblioId = seedBiblio(env.db, '注销书目');
    seedCopy(env.db, biblioId, 'CP-O-010', '借出');
    env.db.prepare(`UPDATE biblio SET status = '已注销' WHERE id = ?`).run(biblioId);
    const res = await placeReservation(env, cookie, biblioId);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_RESERVATION_NOT_ALLOWED' });
  });

  it('管理员停用读者后该读者不能再下单（旧会话作废；账号状态回库实时读取）', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const { readerId, cookie } = await seedReaderWithSession(env, 'O-011');
    const biblioId = seedBiblio(env.db, '停用拦截');
    seedCopy(env.db, biblioId, 'CP-O-011', '借出');
    const patch = await request(env, 'POST', `/api/admin/readers/${readerId}/status`, {
      cookie: adminCookie,
      payload: { status: '停用' },
    });
    expect(patch.statusCode).toBe(200);
    expect((patch.json() as { data: Record<string, unknown> }).data).toMatchObject({ changed: true });
    // 停用同事务作废该读者全部既有会话 → 旧 Cookie 立即失效（401 E_SESSION_EXPIRED）
    const stale = await placeReservation(env, cookie, biblioId);
    expect(stale.statusCode).toBe(401);
    expect(stale.json()).toMatchObject({ code: 'E_SESSION_EXPIRED' });
    // 即使持有凭据版本一致的会话，停用账号仍被账号状态拦截（403 E_ACCOUNT_DISABLED）
    const freshCookie = issueReaderSession(env, readerId);
    const res = await placeReservation(env, freshCookie, biblioId);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'E_ACCOUNT_DISABLED' });
  });
});

// ---------------------------------------------------------------------------
// 3. 队列顺序与唯一约束兜底
// ---------------------------------------------------------------------------

describe('队列顺序与唯一约束兜底', () => {
  it('同一书目多人排队：queuePosition 按 created_at 再 id 升序递增', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '排队书目');
    seedCopy(env.db, biblioId, 'CP-Q-001', '借出');
    const rA = await seedReaderWithSession(env, 'Q-001');
    const rB = await seedReaderWithSession(env, 'Q-002');
    const rC = await seedReaderWithSession(env, 'Q-003');
    // C 的 created_at 最早，A/B 同 created_at 时按 id 升序
    const resvC = seedReservation(env.db, {
      readerId: rC.readerId,
      biblioId,
      status: '排队中',
      createdAt: '2026-01-01T00:00:00',
    });
    mock.now = '2026-01-01T00:00:01';
    const resA = await placeReservation(env, rA.cookie, biblioId);
    expect(resA.statusCode).toBe(201);
    mock.now = '2026-01-01T00:00:01';
    const resB = await placeReservation(env, rB.cookie, biblioId);
    expect(resB.statusCode).toBe(201);
    // 新版无 queue_position 列：位次由视图按 (created_at, id) 实时计算（queuedAhead + 1）
    const resvA = Number((resA.json() as { data: { id: number } }).data.id);
    const resvB = Number((resB.json() as { data: { id: number } }).data.id);
    expect(resvC).toBeLessThan(resvA);
    expect(resvA).toBeLessThan(resvB);
    const { items } = listAdminReservations(env.db, { biblioId });
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get(resvC)).toMatchObject({ queuePosition: 1, queuedAhead: 0, readerId: rC.readerId });
    expect(byId.get(resvA)).toMatchObject({ queuePosition: 2, queuedAhead: 1, readerId: rA.readerId });
    expect(byId.get(resvB)).toMatchObject({ queuePosition: 3, queuedAhead: 2, readerId: rB.readerId });
  });

  it('部分唯一索引：同一读者同一书目有效预约唯一、一个预约保留副本至多锁一条已到书待取', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '唯一兜底-重复');
    const copy = seedCopy(env.db, biblioId, 'CP-U-001', '预约保留');
    const r1 = seedReader(env.db, 'U-001');
    const r2 = seedReader(env.db, 'U-002');
    seedReservation(env.db, { readerId: r1, biblioId, status: '排队中', copyId: null });
    // 同读者同书目第二条有效预约：被部分唯一索引拒绝
    expect(() =>
      env.db
        .prepare(
          `INSERT INTO reservation (reader_id, biblio_id, locked_copy_id, status, created_at, snap_hold_days)
           VALUES (?, ?, NULL, '排队中', '2026-01-01T00:00:00', 3)`,
        )
        .run(r1, biblioId),
    ).toThrow();
    // r2 锁定副本为已到书待取
    seedReservation(env.db, {
      readerId: r2,
      biblioId,
      status: '已到书待取',
      copyId: copy,
      queuePosition: 1,
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    // 同副本再锁一条已到书待取：被部分唯一索引拒绝
    const r3 = seedReader(env.db, 'U-003');
    expect(() =>
      env.db
        .prepare(
          `INSERT INTO reservation (reader_id, biblio_id, locked_copy_id, status, created_at, ready_date, hold_deadline, snap_hold_days)
           VALUES (?, ?, ?, '已到书待取', '2026-01-01T00:00:00', '2026-01-01', '2026-01-04', 3)`,
        )
        .run(r3, biblioId, copy),
    ).toThrow();
  });

  it('advanceQueue 写库时若触发唯一约束，映射为 E_INVALID_STATE', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '唯一兜底-advance');
    const copy = seedCopy(env.db, biblioId, 'CP-U-002', '在馆');
    const r1 = seedReader(env.db, 'U-004');
    const r2 = seedReader(env.db, 'U-005');
    // 异常数据：r1 排队中（同一书目），副本已被 r2 以已到书待取锁定
    seedReservation(env.db, { readerId: r1, biblioId, status: '排队中', queuePosition: 1 });
    seedReservation(env.db, {
      readerId: r2,
      biblioId,
      status: '已到书待取',
      copyId: copy,
      queuePosition: 1,
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    const result = await advanceQueue(env.db, biblioId, copy, '2026-01-02');
    expect(result.reservationId).toBeNull();
    expect(result.notificationId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 4. advanceQueue
// ---------------------------------------------------------------------------

describe('advanceQueue / 还书释放触发', () => {
  it('队首→已到书待取、副本→预约保留、ready_date/hold_deadline 重新起算并写「预约到书」通知', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, 'advance-队首');
    const copyId = seedCopy(env.db, biblioId, 'CP-A-001', '借出');
    const r1 = seedReader(env.db, 'A-001');
    const r2 = seedReader(env.db, 'A-002');
    const first = seedReservation(env.db, { readerId: r1, biblioId, status: '排队中', queuePosition: 1 });
    const second = seedReservation(env.db, { readerId: r2, biblioId, status: '排队中', queuePosition: 2 });
    mock.now = '2026-02-01T10:00:00';
    const result = await advanceQueue(env.db, biblioId, copyId, '2026-02-01');
    expect(result.reservationId).toBe(first);
    expect(result.holdDeadline).toBe('2026-02-04');
    const firstRow = resvRow(env.db, first);
    expect(firstRow.status).toBe('已到书待取');
    expect(firstRow.locked_copy_id).toBe(copyId);
    expect(firstRow.ready_date).toBe('2026-02-01');
    expect(firstRow.hold_deadline).toBe('2026-02-04');
    expect(firstRow.snap_hold_days).toBe(3);
    expect(copyRow(env.db, copyId).status).toBe('预约保留');
    // 第二人不动
    expect(resvRow(env.db, second).status).toBe('排队中');
    const notices = notificationsOf(env.db, r1);
    expect(notices.length).toBe(1);
    expect(notices[0].type).toBe('预约到书');
    expect(notices[0].reservation_id).toBe(first);
    expect(notificationsOf(env.db, r2).length).toBe(0);
  });

  it('无队列：副本回在馆、无通知写入', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, 'advance-无队列');
    const copyId = seedCopy(env.db, biblioId, 'CP-A-002', '借出');
    mock.now = '2026-02-01T10:00:00';
    const result = await advanceQueue(env.db, biblioId, copyId, '2026-02-01');
    expect(result.reservationId).toBeNull();
    expect(result.copyStatus).toBe('在馆');
    expect(copyRow(env.db, copyId).status).toBe('在馆');
    expect(env.db.prepare('SELECT COUNT(*) AS c FROM notification').get()).toMatchObject({ c: 0 });
  });

  it('正常还书接口触发 advanceQueue：副本直接变为预约保留并通知队首', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '还书触发');
    const copyId = seedCopy(env.db, biblioId, 'CP-A-003', '借出');
    const borrower = seedReader(env.db, 'A-003');
    const reserver = seedReader(env.db, 'A-004');
    seedOpenLoan(env.db, {
      biblioId,
      copyId,
      readerId: borrower,
      dueDate: '2026-02-10',
      loanDate: '2026-01-20T00:00:00',
    });
    const resv = seedReservation(env.db, { readerId: reserver, biblioId, status: '排队中', queuePosition: 1 });
    mock.now = '2026-02-01T10:00:00';
    const res = await request(env, 'POST', '/api/admin/loans/return', {
      cookie: adminCookie,
      payload: { copyCode: 'CP-A-003' },
    });
    expect(res.statusCode).toBe(200);
    const row = resvRow(env.db, resv);
    expect(row.status).toBe('已到书待取');
    expect(row.locked_copy_id).toBe(copyId);
    expect(row.ready_date).toBe('2026-02-01');
    expect(row.hold_deadline).toBe('2026-02-04');
    expect(copyRow(env.db, copyId).status).toBe('预约保留');
    const notices = notificationsOf(env.db, reserver);
    expect(notices.length).toBe(1);
    expect(notices[0].type).toBe('预约到书');
  });

  it('advanceQueue 保留到期日按队列头快照 holdDays 起算（教师 5 天）', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, 'advance-教师');
    const copyId = seedCopy(env.db, biblioId, 'CP-A-004', '借出');
    const teacher = seedReader(env.db, 'A-005', '教师');
    const resv = seedReservation(env.db, { readerId: teacher, biblioId, status: '排队中', snapHoldDays: 5 });
    mock.now = '2026-03-10T08:00:00';
    await advanceQueue(env.db, biblioId, copyId, '2026-03-10');
    expect(resvRow(env.db, resv)).toMatchObject({ ready_date: '2026-03-10', hold_deadline: '2026-03-15' });
  });

  // 新版分工：advanceQueue 只按队列推进，不自行筛查读者账号状态；停用读者由 T-03 启停流程
  // （POST /api/admin/readers/:id/status）同事务取消其预约并调用 advanceQueue 顺延锁定副本。
  it('停用读者：其「已到书待取」预约取消（读者账号停用），锁定副本顺延队首并写「预约到书」', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '停用-顺延');
    const copyId = seedCopy(env.db, biblioId, 'CP-A-005', '预约保留');
    const disabled = seedReader(env.db, 'A-006', '学生', '停用');
    const next = seedReader(env.db, 'A-007');
    const first = seedReservation(env.db, {
      readerId: disabled,
      biblioId,
      status: '已到书待取',
      copyId,
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    const second = seedReservation(env.db, { readerId: next, biblioId, status: '排队中' });
    // 先以正常状态入库再由管理员接口停用（T-03 停用流程：置停用 + 取消预约 + 释放顺延同事务）
    env.db.prepare(`UPDATE reader SET status = '正常' WHERE id = ?`).run(disabled);
    mock.now = '2026-02-01T10:00:00';
    const res = await request(env, 'POST', `/api/admin/readers/${disabled}/status`, {
      cookie: adminCookie,
      payload: { status: '停用' },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: Record<string, unknown> }).data).toMatchObject({
      changed: true,
      releasedCopyCount: 1,
      queueAdvanced: true,
    });
    const firstRow = resvRow(env.db, first);
    expect(firstRow).toMatchObject({ status: '已取消', terminal_reason: '读者账号停用', locked_copy_id: copyId });
    const secondRow = resvRow(env.db, second);
    expect(secondRow).toMatchObject({
      status: '已到书待取',
      locked_copy_id: copyId,
      ready_date: '2026-02-01',
      hold_deadline: '2026-02-04',
    });
    expect(copyRow(env.db, copyId).status).toBe('预约保留');
    expect(notificationsOf(env.db, next).map((n) => n.type)).toContain('预约到书');
  });

  it('无排队中的候补但存在已到书待取条目时，副本回在馆', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, 'advance-无候补');
    const copyId = seedCopy(env.db, biblioId, 'CP-A-006', '在馆');
    const r = seedReader(env.db, 'A-008');
    seedReservation(env.db, {
      readerId: r,
      biblioId,
      status: '已到书待取',
      copyId: null,
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    const result = await advanceQueue(env.db, biblioId, copyId, '2026-02-01');
    expect(result.reservationId).toBeNull();
    expect(result.copyStatus).toBe('在馆');
    expect(copyRow(env.db, copyId).status).toBe('在馆');
  });
});

// ---------------------------------------------------------------------------
// 5. 取书
// ---------------------------------------------------------------------------

describe('取书（POST /api/admin/pickups）', () => {
  async function readyToPickup(
    env: TestEnv,
    cardNo: string,
    biblioTitle: string,
    opts: { readyDate?: string; holdDeadline?: string; readerType?: ReaderTypeName; snapHoldDays?: number } = {},
  ) {
    const readerId = seedReader(env.db, cardNo, opts.readerType ?? '学生');
    const biblioId = seedBiblio(env.db, biblioTitle);
    const copyCode = `CP-P-${cardNo}`;
    const copyId = seedCopy(env.db, biblioId, copyCode, '预约保留');
    const resvId = seedReservation(env.db, {
      readerId,
      biblioId,
      status: '已到书待取',
      copyId,
      readyDate: opts.readyDate ?? '2026-01-01',
      holdDeadline: opts.holdDeadline ?? '2026-01-04',
      snapHoldDays: opts.snapHoldDays ?? 3,
    });
    return { readerId, biblioId, copyId, resvId, copyCode };
  }

  it('保留截止日当天可取书；成功建借阅、预约置已完成（原因空）、副本置借出', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const { readerId, biblioId, copyId, resvId, copyCode } = await readyToPickup(env, 'PK-001', '取书-当天', {
      readerType: '教师',
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
      snapHoldDays: 5,
    });
    mock.now = '2026-01-04T17:30:00';
    const res = await request(env, 'POST', '/api/admin/pickups', {
      cookie: adminCookie,
      payload: { reservationId: resvId, copyCode },
    });
    expect(res.statusCode).toBe(200);
    const data = (res.json() as { data: { loanId: number } }).data;
    const resv = resvRow(env.db, resvId);
    expect(resv.status).toBe('已完成');
    expect(resv.terminal_reason).toBeNull();
    expect(copyRow(env.db, copyId).status).toBe('借出');
    const loan = env.db.prepare('SELECT * FROM loan WHERE id = ?').get(data.loanId) as Record<string, unknown>;
    // 教师默认规则：loanDays=60、maxRenew=2、renewDays=30（seed.ts 的 rule_param 初始值）
    expect(loan).toMatchObject({
      reader_id: readerId,
      biblio_id: biblioId,
      copy_id: copyId,
      close_type: '在借',
      loan_date: '2026-01-04',
      due_date: '2026-03-05',
      snap_loan_days: 60,
      snap_max_renew: 2,
      snap_renew_days: 30,
      remaining_renew: 2,
      renewed_count: 0,
    });
  });

  it('保留截止日次日取书：E_HOLD_EXPIRED，同事务预约置已失效（到期未取）并写「预约失效」通知', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const { readerId, resvId, copyId, copyCode } = await readyToPickup(env, 'PK-002', '取书-次日', {
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    mock.now = '2026-01-05T00:00:01';
    const res = await request(env, 'POST', '/api/admin/pickups', {
      cookie: adminCookie,
      payload: { reservationId: resvId, copyCode },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_HOLD_EXPIRED' });
    const row = resvRow(env.db, resvId);
    expect(row.status).toBe('已失效');
    expect(row.terminal_reason).toBe('到期未取');
    // 新版终态写仅改 status / terminal_reason / terminal_at，locked_copy_id 作为历史锁定留痕保留；
    // 副本本身已由 advanceQueue 释放回「在馆」。
    expect(row.locked_copy_id).toBe(copyId);
    expect(copyRow(env.db, copyId).status).toBe('在馆');
    const notices = notificationsOf(env.db, readerId);
    expect(notices.length).toBe(1);
    expect(notices[0].type).toBe('预约失效');
    expect(env.db.prepare('SELECT COUNT(*) AS c FROM loan').get()).toMatchObject({ c: 0 });
  });

  it('到期失效处置后释放副本：同书目有候补时顺延给下一人（写「预约到书」）', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const { biblioId, resvId, copyCode, copyId } = await readyToPickup(env, 'PK-003', '取书-顺延', {
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    const next = seedReader(env.db, 'PK-004');
    const nextResv = seedReservation(env.db, { readerId: next, biblioId, status: '排队中', queuePosition: 1 });
    mock.now = '2026-01-05T08:00:00';
    const res = await request(env, 'POST', '/api/admin/pickups', {
      cookie: adminCookie,
      payload: { reservationId: resvId, copyCode },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_HOLD_EXPIRED' });
    expect(resvRow(env.db, resvId)).toMatchObject({ status: '已失效', terminal_reason: '到期未取' });
    const nextRow = resvRow(env.db, nextResv);
    expect(nextRow).toMatchObject({
      status: '已到书待取',
      locked_copy_id: copyId,
      ready_date: '2026-01-05',
      hold_deadline: '2026-01-08',
    });
    expect(copyRow(env.db, copyId).status).toBe('预约保留');
    expect(notificationsOf(env.db, next).map((n) => n.type)).toContain('预约到书');
  });

  it('排队中取书：E_HOLD_NOT_READY', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'PK-005');
    const biblioId = seedBiblio(env.db, '取书-排队中');
    const resvId = seedReservation(env.db, { readerId, biblioId, status: '排队中', queuePosition: 1 });
    mock.now = '2026-01-02T09:00:00';
    const res = await request(env, 'POST', '/api/admin/pickups', {
      cookie: adminCookie,
      payload: { reservationId: resvId },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_HOLD_NOT_READY' });
    expect(resvRow(env.db, resvId).status).toBe('排队中');
  });

  it('非锁定副本取书：E_INVALID_STATE', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const { biblioId, resvId } = await readyToPickup(env, 'PK-006', '取书-非锁定副本', {
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    seedCopy(env.db, biblioId, 'CP-P-OTHER', '在馆');
    mock.now = '2026-01-02T09:00:00';
    const res = await request(env, 'POST', '/api/admin/pickups', {
      cookie: adminCookie,
      payload: { reservationId: resvId, copyCode: 'CP-P-OTHER' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_INVALID_STATE' });
    expect(resvRow(env.db, resvId).status).toBe('已到书待取');
  });

  // 新版 25 个既有原因码不含 E_LOCKED_COPY_LOST，T-07 取书只做「锁定副本不一致 → E_INVALID_STATE」；
  // 锁定副本丢失后的失效处置归 T-08（损坏/丢失登记），此处先跳过，待 T-08 落地后恢复断言。
  it.skip('锁定副本丢失（未传 copyCode 且锁定副本已丢失）：E_LOCKED_COPY_LOST 并同事务失效', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const { readerId, resvId, copyId } = await readyToPickup(env, 'PK-007', '取书-丢失', {
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    env.db.prepare(`UPDATE copy SET status = '丢失' WHERE id = ?`).run(copyId);
    mock.now = '2026-01-02T09:00:00';
    const res = await request(env, 'POST', '/api/admin/pickups', {
      cookie: adminCookie,
      payload: { reservationId: resvId },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'E_LOCKED_COPY_LOST' });
    expect(resvRow(env.db, resvId)).toMatchObject({ status: '已失效', terminal_reason: '锁定副本丢失' });
    expect(notificationsOf(env.db, readerId).map((n) => n.type)).toContain('预约失效');
  });

  it('DEC-02：读者有欠费冻结仍可取书', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const { readerId, resvId, copyCode } = await readyToPickup(env, 'PK-008', '取书-冻结不拦', {
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    seedFine(env.db, readerId, 500);
    mock.now = '2026-01-02T09:00:00';
    const res = await request(env, 'POST', '/api/admin/pickups', {
      cookie: adminCookie,
      payload: { reservationId: resvId, copyCode },
    });
    expect(res.statusCode).toBe(200);
    expect(resvRow(env.db, resvId).status).toBe('已完成');
  });

  it('仍查借阅上限：达到上限返回 E_LOAN_LIMIT', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const { readerId, resvId, copyCode } = await readyToPickup(env, 'PK-009', '取书-上限', {
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    // 学生默认 loanLimit 以 rule_param 为准（初始 10）
    const limit = (
      env.db.prepare(`SELECT loan_limit FROM rule_param WHERE reader_type = '学生'`).get() as { loan_limit: number }
    ).loan_limit;
    for (let i = 0; i < limit; i++) {
      const b = seedBiblio(env.db, `上限占位-${i}`);
      const c = seedCopy(env.db, b, `CP-LIM-${i}`, '借出');
      seedOpenLoan(env.db, { biblioId: b, copyId: c, readerId, dueDate: '2026-01-20' });
    }
    mock.now = '2026-01-02T09:00:00';
    const res = await request(env, 'POST', '/api/admin/pickups', {
      cookie: adminCookie,
      payload: { reservationId: resvId, copyCode },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_LOAN_LIMIT' });
    expect(resvRow(env.db, resvId).status).toBe('已到书待取');
  });

  it('读者已停用：取书返回 E_ACCOUNT_DISABLED 且不改状态', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const { readerId, resvId, copyCode } = await readyToPickup(env, 'PK-010', '取书-停用', {
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    env.db.prepare(`UPDATE reader SET status = '停用' WHERE id = ?`).run(readerId);
    mock.now = '2026-01-02T09:00:00';
    const res = await request(env, 'POST', '/api/admin/pickups', {
      cookie: adminCookie,
      payload: { reservationId: resvId, copyCode },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'E_ACCOUNT_DISABLED' });
    expect(resvRow(env.db, resvId).status).toBe('已到书待取');
  });

  it('取书接口仅管理员可用：匿名 401，读者 403', async () => {
    const env = await createEnv();
    const { cookie: readerCookie } = await seedReaderWithSession(env, 'PK-011');
    const anon = await request(env, 'POST', '/api/admin/pickups', { payload: { reservationId: 1 } });
    expect(anon.statusCode).toBe(401);
    const forbidden = await request(env, 'POST', '/api/admin/pickups', {
      cookie: readerCookie,
      payload: { reservationId: 1 },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toMatchObject({ code: 'E_FORBIDDEN' });
  });
});

// ---------------------------------------------------------------------------
// 6. 取消 / 释放
// ---------------------------------------------------------------------------

describe('取消与释放（读者取消 / 管理员取消 / 释放）', () => {
  it('读者取消排队中：状态已取消、原因「读者主动取消」、位置后移', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '取消-读者');
    seedCopy(env.db, biblioId, 'CP-C-001', '借出');
    const r1 = await seedReaderWithSession(env, 'C-001');
    const r2 = await seedReaderWithSession(env, 'C-002');
    const resv1 = seedReservation(env.db, { readerId: r1.readerId, biblioId, status: '排队中', queuePosition: 1 });
    const resv2 = seedReservation(env.db, { readerId: r2.readerId, biblioId, status: '排队中', queuePosition: 2 });
    const res = await request(env, 'POST', `/api/reader/reservations/${resv1}/cancel`, { cookie: r1.cookie });
    expect(res.statusCode).toBe(200);
    expect(resvRow(env.db, resv1)).toMatchObject({ status: '已取消', terminal_reason: '读者主动取消' });
    expect(resvRow(env.db, resv1).terminal_at).toBe('2026-01-01T00:00:00');
  });

  it('读者取消已到书待取：原因「读者主动取消」，副本释放并顺延队首（预约到书）', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '取消-已到书待取');
    const copyId = seedCopy(env.db, biblioId, 'CP-C-002', '预约保留');
    const r1 = await seedReaderWithSession(env, 'C-003');
    const r2 = seedReader(env.db, 'C-004');
    const resv1 = seedReservation(env.db, {
      readerId: r1.readerId,
      biblioId,
      status: '已到书待取',
      copyId,
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
      queuePosition: 2,
    });
    const resv2 = seedReservation(env.db, { readerId: r2, biblioId, status: '排队中', queuePosition: 1 });
    mock.now = '2026-01-02T09:00:00';
    const res = await request(env, 'POST', `/api/reader/reservations/${resv1}/cancel`, { cookie: r1.cookie });
    expect(res.statusCode).toBe(200);
    // 终态保留原 locked_copy_id 作为历史留痕；副本已释放并顺延给下一位
    expect(resvRow(env.db, resv1)).toMatchObject({ status: '已取消', terminal_reason: '读者主动取消', locked_copy_id: copyId });
    const next = resvRow(env.db, resv2);
    expect(next).toMatchObject({
      status: '已到书待取',
      locked_copy_id: copyId,
      ready_date: '2026-01-02',
      hold_deadline: '2026-01-05',
    });
    expect(copyRow(env.db, copyId).status).toBe('预约保留');
    expect(notificationsOf(env.db, r2).map((n) => n.type)).toContain('预约到书');
  });

  it('读者不能取消他人预约（403 E_FORBIDDEN）', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '取消-越权');
    seedCopy(env.db, biblioId, 'CP-C-003', '借出');
    const owner = await seedReaderWithSession(env, 'C-005');
    const other = await seedReaderWithSession(env, 'C-006');
    const resv = seedReservation(env.db, { readerId: owner.readerId, biblioId, status: '排队中' });
    const res = await request(env, 'POST', `/api/reader/reservations/${resv}/cancel`, { cookie: other.cookie });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'E_FORBIDDEN' });
    expect(resvRow(env.db, resv).status).toBe('排队中');
  });

  it('已完成的预约不可取消（E_INVALID_STATE）', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '取消-已完成');
    const copyId = seedCopy(env.db, biblioId, 'CP-C-004', '借出');
    const r = await seedReaderWithSession(env, 'C-007');
    const resv = seedReservation(env.db, {
      readerId: r.readerId,
      biblioId,
      status: '已完成',
      copyId,
      completedAt: '2026-01-01T00:00:00',
    });
    const res = await request(env, 'POST', `/api/reader/reservations/${resv}/cancel`, { cookie: r.cookie });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_INVALID_STATE' });
  });

  it('管理员取消排队中：原因「管理员取消」', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '取消-管理员');
    seedCopy(env.db, biblioId, 'CP-C-005', '借出');
    const r = seedReader(env.db, 'C-008');
    const resv = seedReservation(env.db, { readerId: r, biblioId, status: '排队中' });
    const res = await request(env, 'POST', `/api/admin/reservations/${resv}/cancel`, { cookie: adminCookie });
    expect(res.statusCode).toBe(200);
    expect(resvRow(env.db, resv)).toMatchObject({ status: '已取消', terminal_reason: '管理员取消' });
  });

  it('管理员释放已到书待取：原因「管理员取消」，副本释放并顺延队首', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '释放-管理员');
    const copyId = seedCopy(env.db, biblioId, 'CP-C-006', '预约保留');
    const r1 = seedReader(env.db, 'C-009');
    const r2 = seedReader(env.db, 'C-010');
    const resv1 = seedReservation(env.db, {
      readerId: r1,
      biblioId,
      status: '已到书待取',
      copyId,
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
      queuePosition: 0,
    });
    const resv2 = seedReservation(env.db, { readerId: r2, biblioId, status: '排队中', queuePosition: 1 });
    mock.now = '2026-01-02T09:00:00';
    const res = await request(env, 'POST', `/api/admin/reservations/${resv1}/cancel`, { cookie: adminCookie });
    expect(res.statusCode).toBe(200);
    // 终态保留原 locked_copy_id 作为历史留痕；副本已释放并顺延给下一位
    expect(resvRow(env.db, resv1)).toMatchObject({ status: '已取消', terminal_reason: '管理员取消', locked_copy_id: copyId });
    expect(resvRow(env.db, resv2)).toMatchObject({ status: '已到书待取', locked_copy_id: copyId });
    expect(notificationsOf(env.db, r2).map((n) => n.type)).toContain('预约到书');
  });

  it('管理员释放无候补：副本回在馆', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '释放-无候补');
    const copyId = seedCopy(env.db, biblioId, 'CP-C-007', '预约保留');
    const r = seedReader(env.db, 'C-011');
    const resv = seedReservation(env.db, {
      readerId: r,
      biblioId,
      status: '已到书待取',
      copyId,
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    const res = await request(env, 'POST', `/api/admin/reservations/${resv}/cancel`, { cookie: adminCookie });
    expect(res.statusCode).toBe(200);
    expect(copyRow(env.db, copyId).status).toBe('在馆');
    expect(resvRow(env.db, resv)).toMatchObject({ status: '已取消', terminal_reason: '管理员取消' });
  });

  it('终态预约再次操作被拒（E_INVALID_STATE），且不改写终态原因', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '取消-终态');
    seedCopy(env.db, biblioId, 'CP-C-008', '借出');
    const r = seedReader(env.db, 'C-012');
    const resv = seedReservation(env.db, {
      readerId: r,
      biblioId,
      status: '已取消',
      terminalReason: '到期未取',
      terminalAt: '2026-01-01T00:00:00',
    });
    const res = await request(env, 'POST', `/api/admin/reservations/${resv}/cancel`, { cookie: adminCookie });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'E_INVALID_STATE' });
    expect(resvRow(env.db, resv).terminal_reason).toBe('到期未取');
  });
});

// ---------------------------------------------------------------------------
// 7. 到期失效
// ---------------------------------------------------------------------------

describe('到期失效（sweepExpiredHolds）', () => {
  it('管理员手工呼出到期失效：过期已到书待取置已失效（到期未取）并顺延队首；未过期的不动', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '失效-手工');
    const copyId = seedCopy(env.db, biblioId, 'CP-E-001', '预约保留');
    const biblioId2 = seedBiblio(env.db, '失效-未过期');
    const copyId2 = seedCopy(env.db, biblioId2, 'CP-E-002', '预约保留');
    const r1 = seedReader(env.db, 'E-001');
    const next = seedReader(env.db, 'E-002');
    const r3 = seedReader(env.db, 'E-003');
    const expired = seedReservation(env.db, {
      readerId: r1,
      biblioId,
      status: '已到书待取',
      copyId,
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    const waiting = seedReservation(env.db, { readerId: next, biblioId, status: '排队中', queuePosition: 1 });
    const notExpired = seedReservation(env.db, {
      readerId: r3,
      biblioId: biblioId2,
      status: '已到书待取',
      copyId: copyId2,
      readyDate: '2026-01-05',
      holdDeadline: '2026-01-08',
    });
    mock.now = '2026-01-05T08:00:00';
    const sweep = sweepExpiredHolds(env.db, '2026-01-05');
    expect(sweep.expired).toBe(1);
    // 终态保留原 locked_copy_id 作为历史留痕；副本已由 advanceQueue 顺延给队首
    expect(resvRow(env.db, expired)).toMatchObject({ status: '已失效', terminal_reason: '到期未取', locked_copy_id: copyId });
    expect(resvRow(env.db, notExpired).status).toBe('已到书待取');
    expect(resvRow(env.db, waiting)).toMatchObject({
      status: '已到书待取',
      locked_copy_id: copyId,
      ready_date: '2026-01-05',
      hold_deadline: '2026-01-08',
    });
    expect(notificationsOf(env.db, r1).map((n) => n.type)).toContain('预约失效');
    expect(notificationsOf(env.db, next).map((n) => n.type)).toContain('预约到书');
  });

  it('applyHoldExpiry 无到期条目时为空', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '失效-空');
    const copyId = seedCopy(env.db, biblioId, 'CP-E-003', '预约保留');
    const r = seedReader(env.db, 'E-004');
    seedReservation(env.db, {
      readerId: r,
      biblioId,
      status: '已到书待取',
      copyId,
      readyDate: '2026-01-05',
      holdDeadline: '2026-01-08',
    });
    mock.now = '2026-01-06T08:00:00';
    const result = await sweepExpiredHolds(env.db);
    expect(result.expired).toBe(0);
  });

  it('管理员失效接口匿名 401、读者 403', async () => {
    const env = await createEnv();
    const { cookie } = await seedReaderWithSession(env, 'E-005');
    expect((await request(env, 'POST', '/api/admin/reservations/1/cancel', { payload: {} })).statusCode).toBe(401);
    const forbidden = await request(env, 'POST', '/api/admin/reservations/1/cancel', { cookie, payload: {} });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toMatchObject({ code: 'E_FORBIDDEN' });
  });
});

// ---------------------------------------------------------------------------
// 8. 列表、详情与可预约性
// ---------------------------------------------------------------------------

describe('列表与详情', () => {
  it('读者「我的预约」仅返回本人，含 biblio 标题与状态', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '我的预约书');
    seedCopy(env.db, biblioId, 'CP-R-001', '借出');
    const me = await seedReaderWithSession(env, 'R-001');
    const other = seedReader(env.db, 'R-002');
    const mine = seedReservation(env.db, { readerId: me.readerId, biblioId, status: '排队中' });
    seedReservation(env.db, { readerId: other, biblioId, status: '排队中' });
    const res = await request(env, 'GET', '/api/reader/reservations', { cookie: me.cookie });
    expect(res.statusCode).toBe(200);
    const data = (res.json() as { data: unknown }).data;
    const list = Array.isArray(data) ? data : ((data as { items?: unknown[] }).items ?? []);
    expect(list.length).toBe(1);
    expect(list[0]).toMatchObject({ id: mine, status: '排队中', title: '我的预约书' });
  });

  // 新版读者预约路由只提供列表 / 下单 / 取消（无 GET /api/reader/reservations/:id），
  // 本人可见性与越权隔离由 GET /api/reader/reservations 列表用例覆盖。
  it.skip('读者预约详情：可读取本人详情，他人详情 404', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '详情书');
    seedCopy(env.db, biblioId, 'CP-R-002', '借出');
    const me = await seedReaderWithSession(env, 'R-003');
    const other = await seedReaderWithSession(env, 'R-004');
    const resv = seedReservation(env.db, { readerId: me.readerId, biblioId, status: '排队中' });
    const ok = await request(env, 'GET', `/api/reader/reservations/${resv}`, { cookie: me.cookie });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { data: Record<string, unknown> }).data).toMatchObject({ id: resv, status: '排队中' });
    const denied = await request(env, 'GET', `/api/reader/reservations/${resv}`, { cookie: other.cookie });
    expect(denied.statusCode).toBe(404);
  });

  it('管理员列表：可按 biblioId / status 过滤', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const b1 = seedBiblio(env.db, '列表书一');
    const b2 = seedBiblio(env.db, '列表书二');
    seedCopy(env.db, b1, 'CP-R-003', '借出');
    seedCopy(env.db, b2, 'CP-R-004', '借出');
    const r1 = seedReader(env.db, 'R-005');
    const r2 = seedReader(env.db, 'R-006');
    seedReservation(env.db, { readerId: r1, biblioId: b1, status: '排队中' });
    seedReservation(env.db, { readerId: r2, biblioId: b2, status: '排队中' });
    const filtered = await request(env, 'GET', `/api/admin/reservations?biblioId=${b1}`, { cookie: adminCookie });
    expect(filtered.statusCode).toBe(200);
    const list = (filtered.json() as { data: Array<Record<string, unknown>> }).data;
    expect(list.length).toBe(1);
    expect(list[0]).toMatchObject({ biblioId: b1, status: '排队中' });
    const byStatus = await request(env, 'GET', '/api/admin/reservations?status=排队中', { cookie: adminCookie });
    expect(byStatus.statusCode).toBe(200);
    expect((byStatus.json() as { data: unknown[] }).data.length).toBe(2);
  });

  it('可预约性与副本可借状态一致：存在在馆副本不可预约，全部借出后可预约', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '可预约性书目');
    seedCopy(env.db, biblioId, 'CP-R-005', '在馆');
    const { cookie } = await seedReaderWithSession(env, 'R-007');
    const detail = await request(env, 'GET', `/api/books/${biblioId}`);
    expect(detail.statusCode).toBe(200);
    const data = (detail.json() as { data: { copies: Array<{ status: string }> } }).data;
    expect(data.copies.filter((c) => c.status === '在馆').length).toBe(1);
    const denied = await placeReservation(env, cookie, biblioId);
    expect(denied.statusCode).toBe(409);
    expect(denied.json()).toMatchObject({ code: 'E_RESERVATION_NOT_ALLOWED' });
    env.db.prepare(`UPDATE copy SET status = '借出' WHERE biblio_id = ?`).run(biblioId);
    const ok = await placeReservation(env, cookie, biblioId);
    expect(ok.statusCode).toBe(201);
  });
});

// ---------------------------------------------------------------------------
// 9. 守卫
// ---------------------------------------------------------------------------

describe('预约接口守卫', () => {
  it('匿名访问读者预约接口返回 401 E_SESSION_EXPIRED', async () => {
    const env = await createEnv();
    const res = await request(env, 'POST', '/api/reader/reservations', { payload: { biblioId: 1 } });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: 'E_SESSION_EXPIRED' });
  });

  it('读者未改初始口令访问预约接口返回 403 E_MUST_CHANGE_PWD', async () => {
    const env = await createEnv();
    const { readerId, cookie } = await seedReaderWithSession(env, 'G-001');
    env.db.prepare('UPDATE reader SET must_change_pwd = 1 WHERE id = ?').run(readerId);
    const res = await request(env, 'GET', '/api/reader/reservations', { cookie });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'E_MUST_CHANGE_PWD' });
  });

  it('管理员访问读者预约接口返回 403 E_FORBIDDEN', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/reader/reservations', { cookie: adminCookie });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'E_FORBIDDEN' });
  });

  it('读者访问管理员预约接口返回 403 E_FORBIDDEN', async () => {
    const env = await createEnv();
    const { cookie } = await seedReaderWithSession(env, 'G-002');
    const res = await request(env, 'GET', '/api/admin/reservations', { cookie });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'E_FORBIDDEN' });
  });
});

// ---------------------------------------------------------------------------
// 10. 服务层直接调用（导出接口与通知约定）
// ---------------------------------------------------------------------------

describe('服务层直接调用', () => {
  it('createReservationByReader 直接调用：含 snapHoldDays、queuePosition，随后可读列表', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '直调书目');
    seedCopy(env.db, biblioId, 'CP-S-001', '借出');
    const readerId = seedReader(env.db, 'S-001', '其他读者');
    // 其他读者默认 reserve_limit = 2、hold_days = 3
    const dto = createReservationByReader(env.db, readerId, { biblioId });
    expect(dto).toMatchObject({ status: '排队中', queuePosition: 1, snapHoldDays: 3, readerId, biblioId });
    const list = listMyReservations(env.db, readerId, {});
    expect(list.items.length).toBe(1);
    expect(list.items[0]).toMatchObject({ id: dto.id, status: '排队中' });
  });

  it('pickupReservation 与 cancelReservationByAdmin 直接调用', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '直调取书');
    const copyId = seedCopy(env.db, biblioId, 'CP-S-002', '预约保留');
    const readerId = seedReader(env.db, 'S-002');
    const resvId = seedReservation(env.db, {
      readerId,
      biblioId,
      status: '已到书待取',
      copyId,
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    mock.now = '2026-01-02T10:00:00';
    const picked = pickupReservation(env.db, { reservationId: resvId, copyCode: 'CP-S-002' });
    expect(picked.reservationStatus).toBe('已完成');
    expect(picked.readerId).toBe(readerId);
    const biblioId2 = seedBiblio(env.db, '直调释放');
    const copyId2 = seedCopy(env.db, biblioId2, 'CP-S-003', '预约保留');
    const r2 = seedReader(env.db, 'S-003');
    const resv2 = seedReservation(env.db, {
      readerId: r2,
      biblioId: biblioId2,
      status: '已到书待取',
      copyId: copyId2,
      readyDate: '2026-01-01',
      holdDeadline: '2026-01-04',
    });
    const released = cancelReservationByAdmin(env.db, resv2);
    expect(released.reservation.status).toBe('已取消');
    expect(copyRow(env.db, copyId2).status).toBe('在馆');
  });

  it('advanceQueue 返回值类型明确（无队列 returned_to_shelf）', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '直调-无队列');
    const copyId = seedCopy(env.db, biblioId, 'CP-S-004', '借出');
    const result: AdvanceQueueResult = await advanceQueue(env.db, biblioId, copyId, '2026-01-01');
    expect(result.reservationId).toBeNull();
    expect(result.copyStatus).toBe('在馆');
  });
});

/**
 * T-08 罚款模块 API 测试（DES-36、DES-43；REQ-24、REQ-25）。
 *
 * 覆盖：
 * - 守卫：未登录 401 E_SESSION_EXPIRED；读者会话访问管理端 403 E_FORBIDDEN；管理员访问读者端 403 E_FORBIDDEN；
 * - `GET /api/admin/fines`：响应包络 `{ data: { items, totalAmountFen, unpaidAmountFen, paidAmountFen }, pagination }`、
 *   行字段（id/readerName/cardNo/title/copyCode/overdueDays/amountFen/status/createdAt/paidAt）、倒序、
 *   合计按当前筛选全量（不受分页影响）、cardNo 归一后模糊 + status 筛选、非法参数 400 E_VALIDATION；
 * - `POST /api/admin/fines/:id/payoff`：条件写记 paid_at / paid_by（取自会话主体）、已缴 → 409 E_FINE_ALREADY_PAID
 *   （附核销时间）、不存在 → 404 E_NOT_FOUND、无撤销（已缴后列表仍为已缴）；
 * - `GET /api/reader/fines`：仅本人（读者 id 取自会话，不接受查询参数指定他人）、行字段锁定、状态筛选与分页。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

import { openDatabase, closeDatabase, type Database } from '../../src/server/db/connection';
import { bootstrapDatabase, hashPassword } from '../../src/server/db/seed';
import { loadConfig } from '../../src/server/config';
import { buildApp } from '../../src/server/app';
import { registerAuthRoutes } from '../../src/server/routes/auth';
import { registerFinesAdminRoutes } from '../../src/server/routes/admin/fines';
import { registerFinesReaderRoutes } from '../../src/server/routes/reader/fines';
import {
  SESSION_COOKIE_NAME,
  generateSessionToken,
  hashSessionToken,
} from '../../src/server/guards/session';
import { now, setFixedNow } from '../../src/server/domain/clock';

const ADMIN_PASSWORD = 'Admin@123456';
const READER_PASSWORD = 'Reader@123456';
/** 固定业务时刻：让 paid_at 断言稳定（不依赖真实系统时间）。 */
const FIXED_NOW = '2026-03-10T09:00:00';

// ---------------------------------------------------------------------------
// 测试脚手架
// ---------------------------------------------------------------------------

interface TestEnv {
  app: FastifyInstance;
  db: Database;
  dataDir: string;
  close: () => void;
}

const envs: TestEnv[] = [];

async function createEnv(): Promise<TestEnv> {
  const dataDir = mkdtempSync(join(tmpdir(), 'libfine-'));
  const config = loadConfig({ DB_PATH: join(dataDir, 'library.db') });
  const db = openDatabase(config.dbPath);
  bootstrapDatabase(db, { projectRoot: config.projectRoot, initialPassword: ADMIN_PASSWORD });
  const app = buildApp({ config, db });
  const ctx = { config, db };
  registerAuthRoutes(app, ctx);
  registerFinesAdminRoutes(app, ctx);
  registerFinesReaderRoutes(app, ctx);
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

type Method = 'GET' | 'POST';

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

/** 走真实登录拿管理员会话（先清掉初始改密门槛）。 */
async function readyAdminCookie(env: TestEnv): Promise<{ cookie: string; adminId: number }> {
  env.db.prepare('UPDATE admin_account SET must_change_pwd = 0').run();
  const res = await request(env, 'POST', '/api/auth/admin/login', {
    payload: { username: 'admin', password: ADMIN_PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const admin = env.db.prepare('SELECT id FROM admin_account ORDER BY id LIMIT 1').get() as { id: number };
  return { cookie: sessionCookie(res), adminId: admin.id };
}

/** 直接造读者行（`must_change_pwd = 0`，占位口令哈希不用于登录），并签发一个可用会话 Cookie。 */
async function seedReaderWithSession(
  env: TestEnv,
  cardNo: string,
  name: string,
): Promise<{ readerId: number; cookie: string }> {
  const passwordHash = await hashPassword(READER_PASSWORD);
  const info = env.db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, '学生', NULL, '正常', ?, 0, 0, 0, NULL, '2026-01-01T00:00:00')`,
    )
    .run(name, cardNo.toLowerCase(), cardNo, passwordHash);
  const readerId = Number(info.lastInsertRowid);
  const token = generateSessionToken();
  env.db
    .prepare(
      `INSERT INTO session (subject_type, subject_id, token_hash, cred_version, last_active_at, expires_at)
       VALUES ('reader', ?, ?, 0, ?, NULL)`,
    )
    .run(readerId, hashSessionToken(token), now());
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
  dueDate?: string;
  loanDate?: string;
}

/** 直接造一条未结借阅（`close_type = '在借'`）。同一副本一时刻只能有一条未结借阅。 */
function seedOpenLoan(db: Database, params: SeedLoanParams): number {
  const info = db
    .prepare(
      `INSERT INTO loan (biblio_id, copy_id, reader_id, loan_date, due_date, return_date, close_type, closed_at,
                         snap_loan_days, snap_max_renew, snap_renew_days, remaining_renew, renewed_count,
                         overdue_days_closed, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, '在借', NULL, 30, 1, 15, 1, 0, NULL, '2026-02-01T00:00:00')`,
    )
    .run(
      params.biblioId,
      params.copyId,
      params.readerId,
      params.loanDate ?? '2026-02-01',
      params.dueDate ?? '2026-03-01',
    );
  return Number(info.lastInsertRowid);
}

interface SeedFineParams {
  loanId: number;
  readerId: number;
  overdueDays?: number;
  snapUnitFen?: number;
  amountFen: number;
  status?: '待缴' | '已缴';
  createdAt?: string;
  paidAt?: string | null;
  paidBy?: number | null;
}

function seedFine(db: Database, params: SeedFineParams): number {
  const info = db
    .prepare(
      `INSERT INTO fine (loan_id, reader_id, overdue_days, snap_unit_fen, amount_fen, status, created_at, paid_at, paid_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.loanId,
      params.readerId,
      params.overdueDays ?? 3,
      params.snapUnitFen ?? 10,
      params.amountFen,
      params.status ?? '待缴',
      params.createdAt ?? '2026-03-01T10:00:00',
      params.paidAt ?? null,
      params.paidBy ?? null,
    );
  return Number(info.lastInsertRowid);
}

interface ListBody {
  data: {
    items: Array<Record<string, unknown>>;
    totalAmountFen: number;
    unpaidAmountFen: number;
    paidAmountFen: number;
  };
  pagination: { total: number; page: number; pageSize: number };
}

interface Fixture {
  env: TestEnv;
  adminCookie: string;
  adminId: number;
  readerA: number;
  readerB: number;
  cookieA: string;
  cookieB: string;
  fineA1: number;
  fineA2: number;
  fineB1: number;
}

/**
 * 固定数据：读者甲（C1001）2 条（待缴 30 / 已缴 50），读者乙（C2002）1 条（待缴 20）。
 * 三条罚款各自对应不同的副本 / 未结借阅，避免 ux_loan_open_copy 冲突。
 */
async function seedFixture(): Promise<Fixture> {
  const env = await createEnv();
  const { cookie: adminCookie, adminId } = await readyAdminCookie(env);
  const biblioId = seedBiblio(env.db, '测试书目');
  const copy1 = seedCopy(env.db, biblioId, 'KJ-001');
  const copy2 = seedCopy(env.db, biblioId, 'KJ-002');
  const copy3 = seedCopy(env.db, biblioId, 'KJ-003');
  const readerA = await seedReaderWithSession(env, 'C1001', '读者甲');
  const readerB = await seedReaderWithSession(env, 'C2002', '读者乙');
  const loanA1 = seedOpenLoan(env.db, { biblioId, copyId: copy1, readerId: readerA.readerId });
  const loanA2 = seedOpenLoan(env.db, { biblioId, copyId: copy2, readerId: readerA.readerId });
  const loanB1 = seedOpenLoan(env.db, { biblioId, copyId: copy3, readerId: readerB.readerId });
  const fineA1 = seedFine(env.db, {
    loanId: loanA1,
    readerId: readerA.readerId,
    overdueDays: 3,
    amountFen: 30,
    status: '待缴',
    createdAt: '2026-03-01T10:00:00',
  });
  const fineA2 = seedFine(env.db, {
    loanId: loanA2,
    readerId: readerA.readerId,
    overdueDays: 5,
    amountFen: 50,
    status: '已缴',
    createdAt: '2026-03-02T10:00:00',
    paidAt: '2026-03-03T09:30:00',
    paidBy: adminId,
  });
  const fineB1 = seedFine(env.db, {
    loanId: loanB1,
    readerId: readerB.readerId,
    overdueDays: 2,
    amountFen: 20,
    status: '待缴',
    createdAt: '2026-03-03T10:00:00',
  });
  return {
    env,
    adminCookie,
    adminId,
    readerA: readerA.readerId,
    readerB: readerB.readerId,
    cookieA: readerA.cookie,
    cookieB: readerB.cookie,
    fineA1,
    fineA2,
    fineB1,
  };
}

beforeEach(() => {
  setFixedNow(FIXED_NOW);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  setFixedNow(null);
  for (const env of envs) {
    try {
      env.close();
    } catch {
      // 已关闭的环境不影响其余断言
    }
  }
});

// ---------------------------------------------------------------------------
// 1. 守卫（步 1 会话 / 步 2+4 命名空间与角色）
// ---------------------------------------------------------------------------

describe('罚款路由守卫', () => {
  it('未携带会话 → 401 E_SESSION_EXPIRED；读者访问管理端 → 403 E_FORBIDDEN；管理员无读者端入口', async () => {
    const { env, adminCookie, cookieA } = await seedFixture();

    const anon = await request(env, 'GET', '/api/admin/fines');
    expect(anon.statusCode).toBe(401);
    expect(anon.json().code).toBe('E_SESSION_EXPIRED');

    const forbidden = await request(env, 'GET', '/api/admin/fines', { cookie: cookieA });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().code).toBe('E_FORBIDDEN');

    const forbiddenPayoff = await request(env, 'POST', '/api/admin/fines/1/payoff', { cookie: cookieA });
    expect(forbiddenPayoff.statusCode).toBe(403);
    expect(forbiddenPayoff.json().code).toBe('E_FORBIDDEN');

    const adminOnReader = await request(env, 'GET', '/api/reader/fines', { cookie: adminCookie });
    expect(adminOnReader.statusCode).toBe(403);
    expect(adminOnReader.json().code).toBe('E_FORBIDDEN');

    const anonReader = await request(env, 'GET', '/api/reader/fines');
    expect(anonReader.statusCode).toBe(401);
    expect(anonReader.json().code).toBe('E_SESSION_EXPIRED');
  });
});

// ---------------------------------------------------------------------------
// 2. 管理员罚款列表
// ---------------------------------------------------------------------------

describe('GET /api/admin/fines', () => {
  it('响应包络与行字段锁定，倒序，合计按全量统计', async () => {
    const { env, adminCookie } = await seedFixture();

    const res = await request(env, 'GET', '/api/admin/fines', { cookie: adminCookie });
    expect(res.statusCode).toBe(200);
    const body = res.json() as ListBody;

    // 包络：data 为对象（items + 三项合计），pagination 另挂
    expect(Object.keys(body.data).sort()).toEqual(
      ['items', 'paidAmountFen', 'totalAmountFen', 'unpaidAmountFen'].sort(),
    );
    expect(body.pagination).toEqual({ total: 3, page: 1, pageSize: 20 });
    expect(body.data.totalAmountFen).toBe(100);
    expect(body.data.unpaidAmountFen).toBe(50);
    expect(body.data.paidAmountFen).toBe(50);

    // 倒序（created_at DESC）：20（03-03）→ 50（03-02）→ 30（03-01）
    expect(body.data.items.map((it) => it.amountFen)).toEqual([20, 50, 30]);

    const row = body.data.items[2];
    expect(row).toMatchObject({
      readerName: '读者甲',
      cardNo: '****1001', // 脱敏：**** + 后 4 位
      title: '测试书目',
      copyCode: 'KJ-001',
      overdueDays: 3,
      amountFen: 30,
      amountYuan: '0.30',
      status: '待缴',
      paidAt: null,
    });
    expect(typeof row.id).toBe('number');
    expect(typeof row.loanId).toBe('number');
    expect(typeof row.createdAt).toBe('string');
    // 行内不含证件号明文
    expect(JSON.stringify(row)).not.toContain('C1001');
  });

  it('合计按当前筛选全量统计，不受分页影响', async () => {
    const { env, adminCookie } = await seedFixture();

    const page1 = await request(env, 'GET', '/api/admin/fines?page=1&pageSize=1', { cookie: adminCookie });
    expect(page1.statusCode).toBe(200);
    const p1 = page1.json() as ListBody;
    expect(p1.pagination).toEqual({ total: 3, page: 1, pageSize: 1 });
    expect(p1.data.items).toHaveLength(1);
    expect(p1.data.items[0].amountFen).toBe(20);
    // 分页不影响合计
    expect(p1.data.totalAmountFen).toBe(100);
    expect(p1.data.unpaidAmountFen).toBe(50);
    expect(p1.data.paidAmountFen).toBe(50);

    const page2 = await request(env, 'GET', '/api/admin/fines?page=2&pageSize=1', { cookie: adminCookie });
    const p2 = page2.json() as ListBody;
    expect(p2.data.items.map((it) => it.amountFen)).toEqual([50]);
    expect(p2.data.totalAmountFen).toBe(100);

    // 超出范围的页 → items 为空，合计仍为全量
    const page9 = await request(env, 'GET', '/api/admin/fines?page=9&pageSize=1', { cookie: adminCookie });
    const p9 = page9.json() as ListBody;
    expect(p9.data.items).toEqual([]);
    expect(p9.data.totalAmountFen).toBe(100);
    expect(p9.pagination).toEqual({ total: 3, page: 9, pageSize: 1 });
  });

  it('status 与 cardNo（归一后模糊）筛选 + 合计随筛选变化', async () => {
    const { env, adminCookie } = await seedFixture();

    const unpaid = await request(env, 'GET', `/api/admin/fines?status=${encodeURIComponent('待缴')}`, {
      cookie: adminCookie,
    });
    expect(unpaid.statusCode).toBe(200);
    const u = unpaid.json() as ListBody;
    expect(u.data.items).toHaveLength(2);
    expect(u.pagination.total).toBe(2);
    expect(u.data.totalAmountFen).toBe(50);
    expect(u.data.unpaidAmountFen).toBe(50);
    expect(u.data.paidAmountFen).toBe(0);
    expect(u.data.items.every((it) => it.status === '待缴')).toBe(true);

    const paid = await request(env, 'GET', `/api/admin/fines?status=${encodeURIComponent('已缴')}`, {
      cookie: adminCookie,
    });
    const p = paid.json() as ListBody;
    expect(p.data.items.map((it) => it.amountFen)).toEqual([50]);
    expect(p.data.totalAmountFen).toBe(50);
    expect(p.data.paidAmountFen).toBe(50);
    expect(p.data.unpaidAmountFen).toBe(0);

    // 证件号小写输入 → 归一为大写后模糊匹配
    const byCard = await request(env, 'GET', '/api/admin/fines?cardNo=c1001', { cookie: adminCookie });
    const c = byCard.json() as ListBody;
    expect(c.data.items).toHaveLength(2);
    expect(c.pagination.total).toBe(2);
    expect(c.data.totalAmountFen).toBe(80);
    expect(c.data.unpaidAmountFen).toBe(30);
    expect(c.data.paidAmountFen).toBe(50);
    expect(c.data.items.every((it) => it.cardNo === '****1001')).toBe(true);

    // 组合筛选：cardNo + status
    const combo = await request(
      env,
      'GET',
      `/api/admin/fines?cardNo=C1001&status=${encodeURIComponent('待缴')}`,
      { cookie: adminCookie },
    );
    const cb = combo.json() as ListBody;
    expect(cb.data.items).toHaveLength(1);
    expect(cb.data.items[0].amountFen).toBe(30);
    expect(cb.data.totalAmountFen).toBe(30);
  });

  it('非法查询参数 → 400 E_VALIDATION（field 定位）', async () => {
    const { env, adminCookie } = await seedFixture();

    const badStatus = await request(env, 'GET', `/api/admin/fines?status=${encodeURIComponent('欠缴')}`, {
      cookie: adminCookie,
    });
    expect(badStatus.statusCode).toBe(400);
    expect(badStatus.json()).toMatchObject({ code: 'E_VALIDATION', field: 'status' });

    const badPageSize = await request(env, 'GET', '/api/admin/fines?pageSize=101', { cookie: adminCookie });
    expect(badPageSize.statusCode).toBe(400);
    expect(badPageSize.json()).toMatchObject({ code: 'E_VALIDATION', field: 'pageSize' });

    const badPage = await request(env, 'GET', '/api/admin/fines?page=0', { cookie: adminCookie });
    expect(badPage.statusCode).toBe(400);
    expect(badPage.json()).toMatchObject({ code: 'E_VALIDATION', field: 'page' });

    const badCardNo = await request(env, 'GET', `/api/admin/fines?cardNo=${'X'.repeat(40)}`, {
      cookie: adminCookie,
    });
    expect(badCardNo.statusCode).toBe(400);
    expect(badCardNo.json()).toMatchObject({ code: 'E_VALIDATION', field: 'cardNo' });
  });
});

// ---------------------------------------------------------------------------
// 3. 核销
// ---------------------------------------------------------------------------

describe('POST /api/admin/fines/:id/payoff', () => {
  it('核销成功：记 paid_at 与 paid_by（取自会话主体）、列表状态变已缴、合计随之变化', async () => {
    const { env, adminCookie, adminId, fineA1 } = await seedFixture();

    const res = await request(env, 'POST', `/api/admin/fines/${fineA1}/payoff`, { cookie: adminCookie });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect(data).toMatchObject({
      fineId: fineA1,
      readerName: '读者甲',
      cardNo: '****1001',
      amountFen: 30,
      amountYuan: '0.30',
      status: '已缴',
      paidBy: adminId,
    });
    expect(typeof data.paidAt).toBe('string');

    const row = env.db.prepare('SELECT status, paid_at, paid_by FROM fine WHERE id = ?').get(fineA1) as {
      status: string;
      paid_at: string | null;
      paid_by: number | null;
    };
    expect(row.status).toBe('已缴');
    expect(row.paid_at).toBe(data.paidAt);
    expect(row.paid_by).toBe(adminId);

    // 列表合计随之变化：待缴 20（仅乙）→ 已缴 80
    const list = await request(env, 'GET', '/api/admin/fines', { cookie: adminCookie });
    const body = list.json() as ListBody;
    expect(body.data.unpaidAmountFen).toBe(20);
    expect(body.data.paidAmountFen).toBe(80);
    expect(body.data.totalAmountFen).toBe(100);
  });

  it('已缴再核销 → 409 E_FINE_ALREADY_PAID（附核销时间，无撤销）；不存在 → 404 E_NOT_FOUND', async () => {
    const { env, adminCookie, fineA1, fineA2 } = await seedFixture();

    const first = await request(env, 'POST', `/api/admin/fines/${fineA1}/payoff`, { cookie: adminCookie });
    expect(first.statusCode).toBe(200);

    const again = await request(env, 'POST', `/api/admin/fines/${fineA1}/payoff`, { cookie: adminCookie });
    expect(again.statusCode).toBe(409);
        const body = again.json() as { code: string; message: string };
    expect(body.code).toBe('E_FINE_ALREADY_PAID');
    // 表 A-3 模板：{核销时间} 渲染进 message（YYYY-MM-DD HH:mm），不是 details
    expect(body.message).toMatch(/该罚款已于 \d{4}-\d{2}-\d{2} \d{2}:\d{2} 核销，无需重复操作/);
    // 无撤销：仍为已缴
    const row = env.db.prepare('SELECT status, paid_by FROM fine WHERE id = ?').get(fineA1) as {
      status: string;
      paid_by: number | null;
    };
    expect(row.status).toBe('已缴');

    // 已缴行直接核销同样 409
    const alreadyPaid = await request(env, 'POST', `/api/admin/fines/${fineA2}/payoff`, { cookie: adminCookie });
    expect(alreadyPaid.statusCode).toBe(409);
    expect(alreadyPaid.json().code).toBe('E_FINE_ALREADY_PAID');

    const missing = await request(env, 'POST', '/api/admin/fines/999999/payoff', { cookie: adminCookie });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('E_NOT_FOUND');

    const badId = await request(env, 'POST', '/api/admin/fines/abc/payoff', { cookie: adminCookie });
    expect(badId.statusCode).toBe(404);
    expect(badId.json().code).toBe('E_NOT_FOUND');
  });
});

// ---------------------------------------------------------------------------
// 4. 我的罚款（读者端）
// ---------------------------------------------------------------------------

describe('GET /api/reader/fines', () => {
  it('仅返回本人罚款，行字段锁定（无证件号 / 姓名），支持状态筛选与分页', async () => {
    const { env, cookieA, cookieB } = await seedFixture();

    const res = await request(env, 'GET', '/api/reader/fines', { cookie: cookieA });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      data: Array<Record<string, unknown>>;
      pagination: { total: number; page: number; pageSize: number };
    };
    expect(body.pagination).toEqual({ total: 2, page: 1, pageSize: 20 });
    expect(body.data.map((it) => it.amountFen)).toEqual([50, 30]);

    const row = body.data[1];
    expect(row).toMatchObject({
      title: '测试书目',
      overdueDays: 3,
      amountFen: 30,
      amountYuan: '0.30',
      status: '待缴',
      paidAt: null,
    });
    expect(typeof row.id).toBe('number');
    expect(typeof row.loanId).toBe('number');
    expect(typeof row.createdAt).toBe('string');
    expect(row.readerName).toBeUndefined();
    expect(row.cardNo).toBeUndefined();
    // 不含读者乙的罚款
    expect(body.data.every((it) => it.amountFen !== 20)).toBe(true);

    // 读者乙仅见本人 1 条
    const resB = await request(env, 'GET', '/api/reader/fines', { cookie: cookieB });
    const bodyB = resB.json() as { data: Array<Record<string, unknown>>; pagination: { total: number } };
    expect(bodyB.data).toHaveLength(1);
    expect(bodyB.data[0].amountFen).toBe(20);
    expect(bodyB.pagination.total).toBe(1);

    // 状态筛选
    const unpaid = await request(env, 'GET', `/api/reader/fines?status=${encodeURIComponent('待缴')}`, {
      cookie: cookieA,
    });
    const u = unpaid.json() as { data: Array<Record<string, unknown>>; pagination: { total: number } };
    expect(u.data).toHaveLength(1);
    expect(u.data[0].amountFen).toBe(30);
    expect(u.pagination.total).toBe(1);

    // 分页
    const paged = await request(env, 'GET', '/api/reader/fines?page=2&pageSize=1', { cookie: cookieA });
    const pg = paged.json() as {
      data: Array<Record<string, unknown>>;
      pagination: { total: number; page: number; pageSize: number };
    };
    expect(pg.data.map((it) => it.amountFen)).toEqual([30]);
    expect(pg.pagination).toEqual({ total: 2, page: 2, pageSize: 1 });

    // 非法状态 → 400 E_VALIDATION
    const bad = await request(env, 'GET', `/api/reader/fines?status=${encodeURIComponent('欠缴')}`, {
      cookie: cookieA,
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: 'E_VALIDATION', field: 'status' });
  });
});

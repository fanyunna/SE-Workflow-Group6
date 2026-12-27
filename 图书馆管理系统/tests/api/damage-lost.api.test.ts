/**
 * T-08 损坏 / 丢失 / 找回模块 API 测试（DES-36、DES-45、DES-77；REQ-27）。
 *
 * 覆盖：
 * - 守卫：未登录 401 E_SESSION_EXPIRED；读者会话访问管理端 403 E_FORBIDDEN；
 * - `POST /api/admin/copies/:id/damage`：`damage_flag → 未处理`、副本状态不变、可空关联借阅与备注；
 *   重复登记 / 已丢失副本 → 409 E_INVALID_STATE；loanId 非本副本借阅 → 400 E_VALIDATION；不存在 → 404；
 * - `POST /api/admin/damages/:id/resolve`（`:id` 为副本 ID）：仅「未处理 → 已处理」；其余 → 409；
 * - `POST /api/admin/copies/:id/lost`：未结借阅按「丢失结案」（结案日 = today）并按逾期天数 × 单价计罚
 *   （未逾期不计罚；无未结借阅不结案）；一条借阅至多一条罚款；重复登记 → 409；
 *   锁定副本丢失两分支：A 可顶替（仅替换 locked_copy_id、日期不变、写「到书副本变更」通知）与
 *   B 不可顶替（预约「已失效 / 锁定副本丢失」、写「预约失效」通知、其余排队中保持排队）；
 * - `POST /api/admin/copies/:id/found`：仅「丢失 → 在馆」；此前失效预约不恢复；非丢失 → 409。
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
import { registerDamageLostAdminRoutes } from '../../src/server/routes/admin/damage-lost';
import {
  SESSION_COOKIE_NAME,
  generateSessionToken,
  hashSessionToken,
} from '../../src/server/guards/session';
import { now, setFixedNow } from '../../src/server/domain/clock';

const ADMIN_PASSWORD = 'Admin@123456';
const READER_PASSWORD = 'Reader@123456';
/** 固定业务时刻：结案日 / 逾期天数 / 通知时间戳均以此为准。 */
const FIXED_NOW = '2026-03-10T09:00:00';
const TODAY = '2026-03-10';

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
  const dataDir = mkdtempSync(join(tmpdir(), 'libdmg-'));
  const config = loadConfig({ DB_PATH: join(dataDir, 'library.db') });
  const db = openDatabase(config.dbPath);
  bootstrapDatabase(db, { projectRoot: config.projectRoot, initialPassword: ADMIN_PASSWORD });
  const app = buildApp({ config, db });
  const ctx = { config, db };
  registerAuthRoutes(app, ctx);
  registerDamageLostAdminRoutes(app, ctx);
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
async function readyAdminCookie(env: TestEnv): Promise<string> {
  env.db.prepare('UPDATE admin_account SET must_change_pwd = 0').run();
  const res = await request(env, 'POST', '/api/auth/admin/login', {
    payload: { username: 'admin', password: ADMIN_PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  return sessionCookie(res);
}

/** 直接造读者行（`must_change_pwd = 0`），返回读者 id。 */
async function seedReader(db: Database, cardNo: string, name: string): Promise<number> {
  const passwordHash = await hashPassword(READER_PASSWORD);
  const info = db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, '学生', NULL, '正常', ?, 0, 0, 0, NULL, '2026-01-01T00:00:00')`,
    )
    .run(name, cardNo.toLowerCase(), cardNo, passwordHash);
  return Number(info.lastInsertRowid);
}

/** 为读者签发一个可用会话（读者改密门槛已清）。 */
function issueReaderCookie(db: Database, readerId: number): string {
  const token = generateSessionToken();
  db.prepare(
    `INSERT INTO session (subject_type, subject_id, token_hash, cred_version, last_active_at, expires_at)
     VALUES ('reader', ?, ?, 0, ?, NULL)`,
  ).run(readerId, hashSessionToken(token), now());
  return `${SESSION_COOKIE_NAME}=${token}`;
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

function seedCopy(
  db: Database,
  biblioId: number,
  copyCode: string,
  status = '在馆',
  damageFlag = '无',
): number {
  const info = db
    .prepare(
      `INSERT INTO copy (copy_code, biblio_id, location, status, damage_flag, damage_loan_id, created_at)
       VALUES (?, ?, 'A-01', ?, ?, NULL, '2026-01-01T00:00:00')`,
    )
    .run(copyCode, biblioId, status, damageFlag);
  return Number(info.lastInsertRowid);
}

interface SeedLoanParams {
  biblioId: number;
  copyId: number;
  readerId: number;
  dueDate: string;
  loanDate?: string;
}

/** 直接造一条未结借阅（`close_type = '在借'`）。 */
function seedOpenLoan(db: Database, params: SeedLoanParams): number {
  const info = db
    .prepare(
      `INSERT INTO loan (biblio_id, copy_id, reader_id, loan_date, due_date, return_date, close_type, closed_at,
                         snap_loan_days, snap_max_renew, snap_renew_days, remaining_renew, renewed_count,
                         overdue_days_closed, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, '在借', NULL, 30, 1, 15, 1, 0, NULL, '2026-02-01T00:00:00')`,
    )
    .run(params.biblioId, params.copyId, params.readerId, params.loanDate ?? '2026-02-01', params.dueDate);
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
  terminalReason?: string | null;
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
      p.createdAt ?? '2026-03-01T00:00:00',
      p.readyDate ?? null,
      p.holdDeadline ?? null,
      p.snapHoldDays ?? 3,
      p.terminalReason ?? null,
      p.terminalAt ?? null,
    );
  return Number(info.lastInsertRowid);
}

interface CopyRow {
  status: string;
  damage_flag: string;
  damage_loan_id: number | null;
}

function copyRow(db: Database, copyId: number): CopyRow {
  return db.prepare('SELECT status, damage_flag, damage_loan_id FROM copy WHERE id = ?').get(copyId) as CopyRow;
}

interface ReservationRow {
  status: string;
  locked_copy_id: number | null;
  ready_date: string | null;
  hold_deadline: string | null;
  terminal_reason: string | null;
  terminal_at: string | null;
}

function reservationRow(db: Database, id: number): ReservationRow {
  return db
    .prepare(
      'SELECT status, locked_copy_id, ready_date, hold_deadline, terminal_reason, terminal_at FROM reservation WHERE id = ?',
    )
    .get(id) as ReservationRow;
}

interface NotificationRow {
  reader_id: number;
  type: string;
  title: string;
  body: string;
  reservation_id: number | null;
  biblio_id: number | null;
  is_read: number;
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
// 1. 守卫
// ---------------------------------------------------------------------------

describe('损坏 / 丢失 / 找回路由守卫', () => {
  it('未登录 → 401 E_SESSION_EXPIRED；读者会话访问管理端 → 403 E_FORBIDDEN', async () => {
    const env = await createEnv();
    const readerId = await seedReader(env.db, 'C1001', '读者甲');
    const readerCookie = issueReaderCookie(env.db, readerId);
    const biblioId = seedBiblio(env.db, '守卫书目');
    const copyId = seedCopy(env.db, biblioId, 'KJ-G1');

    for (const [method, url] of [
      ['POST', `/api/admin/copies/${copyId}/damage`],
      ['POST', `/api/admin/damages/${copyId}/resolve`],
      ['POST', `/api/admin/copies/${copyId}/lost`],
      ['POST', `/api/admin/copies/${copyId}/found`],
    ] as Array<[Method, string]>) {
      const anon = await request(env, method, url);
      expect(anon.statusCode, `${method} ${url} 未登录`).toBe(401);
      expect(anon.json().code).toBe('E_SESSION_EXPIRED');

      const forbidden = await request(env, method, url, { cookie: readerCookie });
      expect(forbidden.statusCode, `${method} ${url} 读者`).toBe(403);
      expect(forbidden.json().code).toBe('E_FORBIDDEN');
    }
  });
});

// ---------------------------------------------------------------------------
// 2. 损坏登记与置已处理
// ---------------------------------------------------------------------------

describe('POST /api/admin/copies/:id/damage 与 POST /api/admin/damages/:id/resolve', () => {
  it('登记损坏：damage_flag → 未处理、副本状态不变、关联借阅与备注写入摘要', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '损坏书目');
    const copyId = seedCopy(env.db, biblioId, 'KJ-D1', '借出');
    const readerId = await seedReader(env.db, 'C1001', '读者甲');
    const loanId = seedOpenLoan(env.db, { biblioId, copyId, readerId, dueDate: '2026-03-01' });

    const res = await request(env, 'POST', `/api/admin/copies/${copyId}/damage`, {
      cookie: adminCookie,
      payload: { loanId, note: '书脊破损' },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect(data).toMatchObject({
      copyId,
      copyCode: 'KJ-D1',
      copyStatus: '借出', // 副本状态不变
      damageFlag: '未处理',
      damageLoanId: loanId,
      readerId,
      readerName: '读者甲',
      cardNo: '****1001',
      note: '书脊破损',
    });
    expect(typeof data.summary).toBe('string');
    expect(String(data.summary)).toContain('KJ-D1');
    expect(String(data.summary)).toContain('未处理');

    // 库内：damage_flag = 未处理、damage_loan_id 关联借阅，副本状态仍为借出
    expect(copyRow(env.db, copyId)).toEqual({
      status: '借出',
      damage_flag: '未处理',
      damage_loan_id: loanId,
    });

    // 重复登记 → 409 E_INVALID_STATE / ILLEGAL_TRANSITION
    const again = await request(env, 'POST', `/api/admin/copies/${copyId}/damage`, {
      cookie: adminCookie,
      payload: {},
    });
    expect(again.statusCode).toBe(409);
        const againBody = again.json() as { code: string; message: string };
    expect(againBody.code).toBe('E_INVALID_STATE');
    // 表 A-3 模板：{对象名称}/{当前状态}/{操作名称} 渲染进 message
    expect(againBody.message).toContain('副本');
    expect(againBody.message).toContain('登记损坏');

    // 置已处理（:id 为副本 ID）
    const resolved = await request(env, 'POST', `/api/admin/damages/${copyId}/resolve`, {
      cookie: adminCookie,
      payload: { note: '已修复' },
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().data).toMatchObject({
      copyId,
      copyCode: 'KJ-D1',
      copyStatus: '借出',
      damageFlag: '已处理',
      damageLoanId: loanId,
      note: '已修复',
    });
    expect(copyRow(env.db, copyId)).toEqual({
      status: '借出',
      damage_flag: '已处理',
      damage_loan_id: loanId,
    });

    // 再次置已处理 → 409（当前并非「未处理」）；无损坏标记的副本同样 409
    const resolveAgain = await request(env, 'POST', `/api/admin/damages/${copyId}/resolve`, { cookie: adminCookie });
    expect(resolveAgain.statusCode).toBe(409);
    expect(resolveAgain.json().code).toBe('E_INVALID_STATE');

    const cleanCopy = seedCopy(env.db, biblioId, 'KJ-D2');
    const resolveClean = await request(env, 'POST', `/api/admin/damages/${cleanCopy}/resolve`, {
      cookie: adminCookie,
    });
    expect(resolveClean.statusCode).toBe(409);
    expect(resolveClean.json().code).toBe('E_INVALID_STATE');

    const resolveMissing = await request(env, 'POST', '/api/admin/damages/999999/resolve', {
      cookie: adminCookie,
    });
    expect(resolveMissing.statusCode).toBe(404);
    expect(resolveMissing.json().code).toBe('E_NOT_FOUND');
  });

  it('登记损坏的校验：loanId 非本副本借阅 400 / 借阅不存在 404 / 副本不存在 404 / 已丢失 409 / note 超长 400', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '损坏校验书目');
    const copyA = seedCopy(env.db, biblioId, 'KJ-V1', '借出');
    const copyB = seedCopy(env.db, biblioId, 'KJ-V2', '借出');
    const copyLost = seedCopy(env.db, biblioId, 'KJ-V3', '丢失');
    const readerId = await seedReader(env.db, 'C1002', '读者乙');
    const loanB = seedOpenLoan(env.db, { biblioId, copyId: copyB, readerId, dueDate: '2026-03-01' });

    // loanId 属于其它副本 → 400 E_VALIDATION field=loanId
    const wrongLoan = await request(env, 'POST', `/api/admin/copies/${copyA}/damage`, {
      cookie: adminCookie,
      payload: { loanId: loanB },
    });
    expect(wrongLoan.statusCode).toBe(400);
    expect(wrongLoan.json()).toMatchObject({ code: 'E_VALIDATION', field: 'loanId' });
    expect(copyRow(env.db, copyA).damage_flag).toBe('无');

    // 借阅不存在 → 404 E_NOT_FOUND
    const noLoan = await request(env, 'POST', `/api/admin/copies/${copyA}/damage`, {
      cookie: adminCookie,
      payload: { loanId: 999999 },
    });
    expect(noLoan.statusCode).toBe(404);
    expect(noLoan.json().code).toBe('E_NOT_FOUND');

    // 副本不存在 → 404 E_NOT_FOUND
    const noCopy = await request(env, 'POST', '/api/admin/copies/999999/damage', {
      cookie: adminCookie,
      payload: {},
    });
    expect(noCopy.statusCode).toBe(404);
    expect(noCopy.json().code).toBe('E_NOT_FOUND');

    // 副本已丢失 → 409 E_INVALID_STATE
    const lostCopy = await request(env, 'POST', `/api/admin/copies/${copyLost}/damage`, {
      cookie: adminCookie,
      payload: {},
    });
    expect(lostCopy.statusCode).toBe(409);
    expect(lostCopy.json().code).toBe('E_INVALID_STATE');

    // note 超过 200 字 → 400 E_VALIDATION field=note
    const longNote = await request(env, 'POST', `/api/admin/copies/${copyA}/damage`, {
      cookie: adminCookie,
      payload: { note: 'a'.repeat(201) },
    });
    expect(longNote.statusCode).toBe(400);
    expect(longNote.json()).toMatchObject({ code: 'E_VALIDATION', field: 'note' });
    expect(copyRow(env.db, copyA).damage_flag).toBe('无');

    // 不传 loanId / note 也可登记（关联借阅为空）
    const plain = await request(env, 'POST', `/api/admin/copies/${copyA}/damage`, {
      cookie: adminCookie,
      payload: {},
    });
    expect(plain.statusCode).toBe(200);
    expect(plain.json().data).toMatchObject({
      copyId: copyA,
      copyStatus: '借出',
      damageFlag: '未处理',
      damageLoanId: null,
      readerId: null,
      readerName: null,
      cardNo: null,
      note: null,
    });
    expect(copyRow(env.db, copyA)).toEqual({ status: '借出', damage_flag: '未处理', damage_loan_id: null });
  });
});

// ---------------------------------------------------------------------------
// 3. 丢失登记（借阅结案 / 计罚 / 预约两分支）
// ---------------------------------------------------------------------------

describe('POST /api/admin/copies/:id/lost', () => {
  it('逾期未还副本丢失：丢失结案 + 按逾期天数 × 单价生成 1 条待缴罚款（同事务）', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '丢失书目');
    const copyId = seedCopy(env.db, biblioId, 'KJ-C1', '借出');
    const readerId = await seedReader(env.db, 'C1001', '读者甲');
    // 应还日 2026-03-01，结案日（today）2026-03-10 → 逾期 9 天；单价 10 分 → 90 分
    const loanId = seedOpenLoan(env.db, { biblioId, copyId, readerId, dueDate: '2026-03-01' });

    const res = await request(env, 'POST', `/api/admin/copies/${copyId}/lost`, {
      cookie: adminCookie,
      payload: { note: '读者遗失' },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect(data).toMatchObject({
      copyId,
      copyCode: 'KJ-C1',
      previousStatus: '借出',
      copyStatus: '丢失',
      closedLoanId: loanId,
      overdueDays: 9,
      fineAmountFen: 90,
      fineAmountYuan: '0.90',
      reservationId: null,
      reservationOutcome: null,
      replacementCopyId: null,
      notificationId: null,
      notificationType: null,
      note: '读者遗失',
    });
    expect(typeof data.fineId).toBe('number');
    expect(String(data.summary)).toContain('丢失结案');

    // 副本 → 丢失
    expect(copyRow(env.db, copyId).status).toBe('丢失');

    // 借阅 → 丢失结案（结案日 = today，逾期天数入台账）
    const loan = env.db
      .prepare('SELECT close_type, closed_at, overdue_days_closed, return_date FROM loan WHERE id = ?')
      .get(loanId) as {
      close_type: string;
      closed_at: string | null;
      overdue_days_closed: number | null;
      return_date: string | null;
    };
    expect(loan).toEqual({
      close_type: '丢失结案',
      closed_at: TODAY,
      overdue_days_closed: 9,
      return_date: null,
    });

    // 罚款：一条借阅至多一条；金额 = 逾期天数 × 结案时单价；状态待缴
    const fine = env.db
      .prepare('SELECT id, loan_id, reader_id, overdue_days, snap_unit_fen, amount_fen, status, paid_at FROM fine WHERE loan_id = ?')
      .get(loanId) as {
      id: number;
      loan_id: number;
      reader_id: number;
      overdue_days: number;
      snap_unit_fen: number;
      amount_fen: number;
      status: string;
      paid_at: string | null;
    };
    expect(fine).toBeDefined();
    expect(fine.id).toBe(data.fineId);
    expect(fine).toMatchObject({
      loan_id: loanId,
      reader_id: readerId,
      overdue_days: 9,
      snap_unit_fen: 10,
      amount_fen: 90,
      status: '待缴',
      paid_at: null,
    });
    const fineCount = env.db.prepare('SELECT COUNT(*) AS n FROM fine WHERE loan_id = ?').get(loanId) as { n: number };
    expect(fineCount.n).toBe(1);

    // 重复登记丢失 → 409 E_INVALID_STATE，且不再生成罚款
    const again = await request(env, 'POST', `/api/admin/copies/${copyId}/lost`, { cookie: adminCookie });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('E_INVALID_STATE');
    const fineCountAfter = env.db.prepare('SELECT COUNT(*) AS n FROM fine WHERE loan_id = ?').get(loanId) as {
      n: number;
    };
    expect(fineCountAfter.n).toBe(1);
  });

  it('未逾期借阅丢失：结案但不生成罚款；无未结借阅的副本：不结案不计罚', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '丢失未逾期书目');
    const readerId = await seedReader(env.db, 'C2002', '读者乙');

    // 未逾期（应还日 2026-03-20 > today 2026-03-10）
    const copy1 = seedCopy(env.db, biblioId, 'KJ-N1', '借出');
    const loan1 = seedOpenLoan(env.db, { biblioId, copyId: copy1, readerId, dueDate: '2026-03-20' });
    const res1 = await request(env, 'POST', `/api/admin/copies/${copy1}/lost`, { cookie: adminCookie });
    expect(res1.statusCode).toBe(200);
    const data1 = res1.json().data as Record<string, unknown>;
    expect(data1).toMatchObject({
      closedLoanId: loan1,
      overdueDays: 0,
      fineId: null,
      fineAmountFen: null,
      fineAmountYuan: null,
    });
    const loan1Row = env.db
      .prepare('SELECT close_type, closed_at, overdue_days_closed FROM loan WHERE id = ?')
      .get(loan1) as { close_type: string; closed_at: string; overdue_days_closed: number };
    expect(loan1Row).toEqual({ close_type: '丢失结案', closed_at: TODAY, overdue_days_closed: 0 });
    const fineCount = env.db.prepare('SELECT COUNT(*) AS n FROM fine WHERE loan_id = ?').get(loan1) as { n: number };
    expect(fineCount.n).toBe(0);

    // 无未结借阅（在馆副本）
    const copy2 = seedCopy(env.db, biblioId, 'KJ-N2', '在馆');
    const res2 = await request(env, 'POST', `/api/admin/copies/${copy2}/lost`, { cookie: adminCookie });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().data).toMatchObject({
      previousStatus: '在馆',
      copyStatus: '丢失',
      closedLoanId: null,
      overdueDays: null,
      fineId: null,
      fineAmountFen: null,
      reservationId: null,
      reservationOutcome: null,
    });
    expect(copyRow(env.db, copy2).status).toBe('丢失');

    // 不存在副本 → 404
    const missing = await request(env, 'POST', '/api/admin/copies/999999/lost', { cookie: adminCookie });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('E_NOT_FOUND');
  });

  it('分支 A 可顶替：仅替换 locked_copy_id、日期不变，写「到书副本变更」通知；排队中保持排队', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '顶替书目');
    const reservedCopy = seedCopy(env.db, biblioId, 'KJ-L1', '预约保留');
    // 损坏未处理的副本不算可借，不得被选为顶替副本
    const damagedCopy = seedCopy(env.db, biblioId, 'KJ-000', '在馆', '未处理');
    const altCopy = seedCopy(env.db, biblioId, 'KJ-A1', '在馆');
    const readerA = await seedReader(env.db, 'C1001', '读者甲');
    const readerB = await seedReader(env.db, 'C2002', '读者乙');

    const readyResvId = seedReservation(env.db, {
      readerId: readerA,
      biblioId,
      status: '已到书待取',
      copyId: reservedCopy,
      readyDate: '2026-03-09',
      holdDeadline: '2026-03-12',
      snapHoldDays: 3,
      createdAt: '2026-03-09T01:00:00',
    });
    const queueResvId = seedReservation(env.db, {
      readerId: readerB,
      biblioId,
      status: '排队中',
      createdAt: '2026-03-08T01:00:00',
    });

    const res = await request(env, 'POST', `/api/admin/copies/${reservedCopy}/lost`, {
      cookie: adminCookie,
      payload: { note: '馆内遗失' },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect(data).toMatchObject({
      copyId: reservedCopy,
      copyCode: 'KJ-L1',
      previousStatus: '预约保留',
      copyStatus: '丢失',
      reservationId: readyResvId,
      reservationOutcome: '可顶替',
      replacementCopyId: altCopy,
      replacementCopyCode: 'KJ-A1',
      replacementCopyLocation: 'A-01',
      holdDeadline: '2026-03-12',
      notificationType: '到书副本变更',
    });
    expect(typeof data.notificationId).toBe('number');
    expect(data.closedLoanId).toBeNull();

    // 原副本 → 丢失；损坏副本不动；顶替副本 → 预约保留
    expect(copyRow(env.db, reservedCopy).status).toBe('丢失');
    expect(copyRow(env.db, damagedCopy)).toMatchObject({ status: '在馆', damage_flag: '未处理' });
    expect(copyRow(env.db, altCopy).status).toBe('预约保留');

    // 预约：保持「已到书待取」，只换 locked_copy_id；ready_date / hold_deadline 不变
    const ready = reservationRow(env.db, readyResvId);
    expect(ready).toEqual({
      status: '已到书待取',
      locked_copy_id: altCopy,
      ready_date: '2026-03-09',
      hold_deadline: '2026-03-12',
      terminal_reason: null,
      terminal_at: null,
    });

    // 通知：到书副本变更（同事务写入，未读，归属预约读者）
    const note = env.db
      .prepare('SELECT reader_id, type, title, body, reservation_id, biblio_id, is_read FROM notification WHERE id = ?')
      .get(data.notificationId as number) as NotificationRow;
    expect(note).toMatchObject({
      reader_id: readerA,
      type: '到书副本变更',
      reservation_id: readyResvId,
      biblio_id: biblioId,
      is_read: 0,
    });
    expect(note.title).toContain('顶替书目');
    expect(note.title).toContain('到书副本变更');
    expect(note.body).toContain('KJ-A1');

    // 队列中的预约保持「排队中」
    expect(reservationRow(env.db, queueResvId)).toMatchObject({
      status: '排队中',
      locked_copy_id: null,
      terminal_reason: null,
    });
  });

  it('分支 B 不可顶替：预约「已失效 / 锁定副本丢失」+「预约失效」通知；其余排队中保持排队', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '不可顶替书目');
    const reservedCopy = seedCopy(env.db, biblioId, 'KJ-L2', '预约保留');
    // 无任何可借（在馆且未处理损坏）副本：下架 + 损坏未处理
    const offShelf = seedCopy(env.db, biblioId, 'KJ-O1', '下架');
    const damaged = seedCopy(env.db, biblioId, 'KJ-O2', '在馆', '未处理');
    const readerA = await seedReader(env.db, 'C1001', '读者甲');
    const readerB = await seedReader(env.db, 'C2002', '读者乙');

    const readyResvId = seedReservation(env.db, {
      readerId: readerA,
      biblioId,
      status: '已到书待取',
      copyId: reservedCopy,
      readyDate: '2026-03-09',
      holdDeadline: '2026-03-11',
      snapHoldDays: 3,
      createdAt: '2026-03-09T01:00:00',
    });
    const queueResvId = seedReservation(env.db, {
      readerId: readerB,
      biblioId,
      status: '排队中',
      createdAt: '2026-03-08T01:00:00',
    });

    const res = await request(env, 'POST', `/api/admin/copies/${reservedCopy}/lost`, { cookie: adminCookie });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect(data).toMatchObject({
      copyId: reservedCopy,
      previousStatus: '预约保留',
      copyStatus: '丢失',
      reservationId: readyResvId,
      reservationOutcome: '不可顶替',
      holdDeadline: '2026-03-11',
      replacementCopyId: null,
      replacementCopyCode: null,
      replacementCopyLocation: null,
      notificationType: '预约失效',
    });
    expect(typeof data.notificationId).toBe('number');

    // 预约 → 已失效（原因：锁定副本丢失）
    const ready = reservationRow(env.db, readyResvId);
    expect(ready.status).toBe('已失效');
    expect(ready.terminal_reason).toBe('锁定副本丢失');
    expect(ready.terminal_at).not.toBeNull();

    // 通知：预约失效
    const note = env.db
      .prepare('SELECT reader_id, type, title, body, reservation_id, biblio_id, is_read FROM notification WHERE id = ?')
      .get(data.notificationId as number) as NotificationRow;
    expect(note).toMatchObject({
      reader_id: readerA,
      type: '预约失效',
      reservation_id: readyResvId,
      biblio_id: biblioId,
      is_read: 0,
    });
    expect(note.title).toContain('不可顶替书目');
    expect(note.body).toContain('预约编号');

    // 副本 → 丢失；下架 / 损坏副本状态不变
    expect(copyRow(env.db, reservedCopy).status).toBe('丢失');
    expect(copyRow(env.db, offShelf).status).toBe('下架');
    expect(copyRow(env.db, damaged)).toMatchObject({ status: '在馆', damage_flag: '未处理' });

    // 排队中的预约保持排队（不被顶替、不失效）
    expect(reservationRow(env.db, queueResvId)).toMatchObject({
      status: '排队中',
      locked_copy_id: null,
      terminal_reason: null,
    });
  });
});

// ---------------------------------------------------------------------------
// 4. 找回
// ---------------------------------------------------------------------------

describe('POST /api/admin/copies/:id/found', () => {
  it('仅「丢失 → 在馆」；此前因丢失失效的预约不恢复；非丢失副本 → 409', async () => {
    const env = await createEnv();
    const adminCookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db, '找回书目');
    const copyId = seedCopy(env.db, biblioId, 'KJ-F1', '丢失');
    const readerA = await seedReader(env.db, 'C1001', '读者甲');
    const expiredResvId = seedReservation(env.db, {
      readerId: readerA,
      biblioId,
      status: '已失效',
      copyId,
      readyDate: '2026-03-05',
      holdDeadline: '2026-03-08',
      terminalReason: '锁定副本丢失',
      terminalAt: '2026-03-06T02:00:00.000Z',
      createdAt: '2026-03-04T01:00:00',
    });

    const res = await request(env, 'POST', `/api/admin/copies/${copyId}/found`, {
      cookie: adminCookie,
      payload: { note: '读者送回' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      copyId,
      copyCode: 'KJ-F1',
      previousStatus: '丢失',
      copyStatus: '在馆',
      damageFlag: '无',
      note: '读者送回',
    });
    expect(copyRow(env.db, copyId).status).toBe('在馆');

    // 已失效预约不恢复：仍为已失效 / 锁定副本丢失，且未新增通知
    expect(reservationRow(env.db, expiredResvId)).toMatchObject({
      status: '已失效',
      terminal_reason: '锁定副本丢失',
    });
    const noteCount = env.db.prepare('SELECT COUNT(*) AS n FROM notification').get() as { n: number };
    expect(noteCount.n).toBe(0);

    // 非丢失副本找回 → 409 E_INVALID_STATE
    const foundAgain = await request(env, 'POST', `/api/admin/copies/${copyId}/found`, { cookie: adminCookie });
    expect(foundAgain.statusCode).toBe(409);
    expect(foundAgain.json().code).toBe('E_INVALID_STATE');

    const normalCopy = seedCopy(env.db, biblioId, 'KJ-F2', '在馆');
    const foundNormal = await request(env, 'POST', `/api/admin/copies/${normalCopy}/found`, {
      cookie: adminCookie,
    });
    expect(foundNormal.statusCode).toBe(409);
    expect(foundNormal.json().code).toBe('E_INVALID_STATE');

    const missing = await request(env, 'POST', '/api/admin/copies/999999/found', { cookie: adminCookie });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('E_NOT_FOUND');
  });
});

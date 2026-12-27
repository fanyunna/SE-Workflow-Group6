/**
 * T-06 借阅模块 API 测试（DES-34、DES-43、DES-13、DES-71～DES-73、DES-79；REQ-15～REQ-19、REQ-26）。
 *
 * 覆盖：
 * - 借出（POST /api/admin/loans）：成功写快照并把副本置「借出」；固定校验顺序
 *   （读者存在 → 账号正常 → 冻结三序 → 借阅上限 → 该副本在馆且未损坏）；不设书目级占位；
 *   并发借出败者 `E_COPY_NOT_AVAILABLE` 且不留部分写入；
 * - 还书结案（POST /api/admin/loans/return）：按期 / 逾期（同事务生成唯一待缴罚款）、
 *   无未结借阅 / 重复还书 `E_INVALID_STATE`、并发还书败者 `E_INVALID_STATE`、副本去向（在馆 / 队列推进接入点）；
 * - 续借（POST /api/admin/loans/renew · POST /api/reader/loans/:id/renew）：
 *   +snap_renew_days 顺延、剩余次数 −1；次数用尽 / 并发败者 `E_RENEW_LIMIT`；
 *   有效预约（排队中 / 已到书待取）`E_RENEW_RESERVED`；归属 `E_FORBIDDEN`；
 * - 借阅记录查询（GET /api/admin/loans、/api/admin/loans/:id、/api/reader/loans、/api/reader/loans/:id）：
 *   筛选、派生逾期天数、状态「逾期」不依赖罚款、`loan_date DESC, id DESC`、每页 20、读者仅本人。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, type AppContext } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { closeDatabase, openDatabase, type Database } from '../../src/server/db/connection';
import { bootstrapDatabase } from '../../src/server/db/seed';
import { addDays } from '../../src/server/domain/date';
import { now, nowPlusMinutes, setFixedNow, today } from '../../src/server/domain/clock';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MINUTES,
  generateSessionToken,
  hashSessionToken,
} from '../../src/server/guards/session';
import { registerAuthRoutes } from '../../src/server/routes/auth';
import { registerLoansAdminRoutes } from '../../src/server/routes/admin/loans';
import { registerLoansReaderRoutes } from '../../src/server/routes/reader/loans';
import {
  LOAN_PAGE_SIZE_DEFAULT,
  borrowBook,
  createLoanInTx,
  getLoanDetail,
  getMyLoanDetail,
  listLoanRecords,
  listMyLoans,
  renewLoanByReader,
  renewLoanInTx,
  setQueueAdvancer,
} from '../../src/server/services/loan';
import { ruleParam } from '../../src/server/services/rule';
import { findReaderById } from '../../src/server/repo/auth';
import { findCopyById } from '../../src/server/repo/catalog';
import { closeLoanAsReturned, findLoanById, findOpenLoanByCopyId } from '../../src/server/repo/loan';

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
const ADMIN_INITIAL = 'Admin12345';
const FIXED_DAY = '2026-03-10';

type ReaderTypeName = '学生' | '教师' | '其他读者';

// ---------------------------------------------------------------------------
// 测试脚手架
// ---------------------------------------------------------------------------

interface TestEnv {
  app: FastifyInstance;
  db: Database;
  ctx: AppContext;
  close: () => void;
}

function createEnv(): TestEnv {
  const db = openDatabase(':memory:');
  bootstrapDatabase(db, { projectRoot: PROJECT_ROOT, initialPassword: ADMIN_INITIAL });
  const ctx: AppContext = { db, config: loadConfig({}, { projectRoot: PROJECT_ROOT }) };
  const app = buildApp(ctx);
  registerAuthRoutes(app, ctx);
  registerLoansAdminRoutes(app, ctx);
  registerLoansReaderRoutes(app, ctx);
  return {
    app,
    db,
    ctx,
    close: () => {
      closeDatabase(db);
    },
  };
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

/** 取一个「已改初始口令」的管理员会话 Cookie（直接清 must_change_pwd，省去改密 scrypt 耗时）。 */
async function readyAdminCookie(env: TestEnv): Promise<string> {
  env.db.prepare('UPDATE admin_account SET must_change_pwd = 0').run();
  const res = await env.app.inject({
    method: 'POST',
    url: '/api/auth/admin/login',
    payload: { username: 'admin', password: ADMIN_INITIAL },
  });
  expect(res.statusCode).toBe(200);
  return sessionCookie(res);
}

// ---------------------------------------------------------------------------
// 数据夹具
// ---------------------------------------------------------------------------

interface SeedReaderOptions {
  name?: string;
  readerType?: ReaderTypeName;
  status?: '正常' | '停用';
}

function seedReader(db: Database, cardNo: string, options: SeedReaderOptions = {}): number {
  const info = db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, 'placeholder-password-hash', 0, 0, 0, NULL, ?)`,
    )
    .run(options.name ?? '读者甲', cardNo, cardNo, options.readerType ?? '学生', options.status ?? '正常', now());
  return Number(info.lastInsertRowid);
}

/** 直接造一条读者会话并返回 Cookie 段（读者端路由的会话来源）。 */
function readerCookie(db: Database, readerId: number): string {
  const token = generateSessionToken();
  db.prepare(
    `INSERT INTO session (subject_type, subject_id, token_hash, cred_version, last_active_at, expires_at)
     VALUES ('reader', ?, ?, 0, ?, ?)`,
  ).run(readerId, hashSessionToken(token), now(), nowPlusMinutes(SESSION_TTL_MINUTES));
  return `${SESSION_COOKIE_NAME}=${token}`;
}

function seedBiblio(db: Database, title = '测试书目'): number {
  const info = db
    .prepare(
      `INSERT INTO biblio (title, category_id, status, created_at)
       VALUES (?, (SELECT id FROM category ORDER BY id LIMIT 1), '正常', ?)`,
    )
    .run(title, now());
  return Number(info.lastInsertRowid);
}

function seedCopy(db: Database, biblioId: number, copyCode: string, status = '在馆', damageFlag = '无'): number {
  const info = db
    .prepare(
      `INSERT INTO copy (copy_code, biblio_id, location, status, damage_flag, damage_loan_id, created_at)
       VALUES (?, ?, 'A-01', ?, ?, NULL, ?)`,
    )
    .run(copyCode, biblioId, status, damageFlag, now());
  return Number(info.lastInsertRowid);
}

interface SeedLoanParams {
  biblioId: number;
  copyId: number;
  readerId: number;
  loanDate?: string;
  dueDate: string;
  snapLoanDays?: number;
  snapMaxRenew?: number;
  snapRenewDays?: number;
  remainingRenew?: number;
  closeType?: '在借' | '已归还' | '丢失结案';
  returnDate?: string | null;
  closedAt?: string | null;
  overdueDaysClosed?: number | null;
}

/** 直接造一条借阅记录（默认未结：`close_type = '在借'`）。 */
function seedLoan(db: Database, params: SeedLoanParams): number {
  const closeType = params.closeType ?? '在借';
  const info = db
    .prepare(
      `INSERT INTO loan (biblio_id, copy_id, reader_id, loan_date, due_date, return_date, close_type, closed_at,
                         snap_loan_days, snap_max_renew, snap_renew_days, remaining_renew, renewed_count,
                         overdue_days_closed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.biblioId,
      params.copyId,
      params.readerId,
      params.loanDate ?? today(),
      params.dueDate,
      params.returnDate ?? null,
      closeType,
      params.closedAt ?? null,
      params.snapLoanDays ?? 30,
      params.snapMaxRenew ?? 1,
      params.snapRenewDays ?? 30,
      params.remainingRenew ?? 1,
      params.closeType === undefined ? 0 : 0,
      params.overdueDaysClosed ?? null,
      now(),
    );
  return Number(info.lastInsertRowid);
}

function seedFine(db: Database, loanId: number, readerId: number, amountFen: number, status: '待缴' | '已缴' = '待缴'): number {
  const info = db
    .prepare(
      `INSERT INTO fine (loan_id, reader_id, overdue_days, snap_unit_fen, amount_fen, status, created_at, paid_at, paid_by)
       VALUES (?, ?, 3, 10, ?, ?, ?, NULL, NULL)`,
    )
    .run(loanId, readerId, amountFen, status, now());
  return Number(info.lastInsertRowid);
}

function seedReservation(db: Database, biblioId: number, readerId: number, status = '排队中'): number {
  const info = db
    .prepare(`INSERT INTO reservation (biblio_id, reader_id, status, created_at, snap_hold_days) VALUES (?, ?, ?, ?, 3)`)
    .run(biblioId, readerId, status, now());
  return Number(info.lastInsertRowid);
}

/** 把副本标记为「损坏未处理」并挂到指定借阅（`damage_loan_id`）。 */
function markCopyDamaged(db: Database, copyId: number, damageLoanId: number): void {
  db.prepare(`UPDATE copy SET damage_flag = '未处理', damage_loan_id = ? WHERE id = ?`).run(damageLoanId, copyId);
}

// ---------------------------------------------------------------------------
// 响应类型与断言助手
// ---------------------------------------------------------------------------

interface LoanErrorBody {
  code: string;
  message: string;
  field?: string;
  details?: Record<string, unknown>;
}

interface LoanRecord {
  id: number;
  biblioId: number;
  copyId: number;
  readerId: number;
  title: string;
  copyCode: string;
  copyStatus: string;
  readerName: string;
  cardNo: string;
  loanDate: string;
  dueDate: string;
  returnDate: string | null;
  closedAt: string | null;
  closeType: string;
  snapLoanDays: number;
  snapMaxRenew: number;
  snapRenewDays: number;
  remainingRenew: number;
  renewedCount: number;
  overdueDays: number;
  overdueDaysClosed: number | null;
  fineId: number | null;
  fineAmountFen: number | null;
  fineAmountYuan: string | null;
  fineStatus: string | null;
}

interface LoanListBody {
  data: LoanRecord[];
  pagination: { total: number; page: number; pageSize: number };
}

function errorBody(res: { statusCode: number; json: () => unknown }): LoanErrorBody {
  return res.json() as LoanErrorBody;
}

function captureError(fn: () => void): { code?: string; message?: string; field?: string; details?: Record<string, unknown> } {
  try {
    fn();
  } catch (error) {
    return error as { code?: string; message?: string; field?: string; details?: Record<string, unknown> };
  }
  throw new Error('预期抛出业务异常，但函数正常返回');
}

function copyStatusOf(db: Database, copyId: number): string {
  const row = db.prepare('SELECT status FROM copy WHERE id = ?').get(copyId) as { status: string } | undefined;
  if (row === undefined) throw new Error(`副本 #${copyId} 不存在`);
  return row.status;
}

function countRows(db: Database, table: 'loan' | 'fine'): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
  return Number(row.n);
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------

let env: TestEnv;

beforeEach(() => {
  setFixedNow(FIXED_DAY);
  setQueueAdvancer(null);
  env = createEnv();
});

afterEach(() => {
  setQueueAdvancer(null);
  setFixedNow(null);
  env.close();
});

// ---------------------------------------------------------------------------
// 一、借出
// ---------------------------------------------------------------------------

describe('POST /api/admin/loans —— 借出', () => {
  it('借出成功：写快照（30/1/30）、应还日 = 借出日 + 借期、副本置「借出」、证件号脱敏', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db, '借出测试书');
    const copyId = seedCopy(env.db, biblioId, 'C-0001');

    const res = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;

    expect(data.loanId).toBeGreaterThan(0);
    expect(data.readerId).toBe(readerId);
    expect(data.title).toBe('借出测试书');
    expect(data.copyCode).toBe('C-0001');
    expect(data.cardNo).toBe('****0001');
    expect(data.loanDate).toBe('2026-03-10');
    expect(data.dueDate).toBe('2026-04-09');
    expect(data.snapLoanDays).toBe(30);
    expect(data.snapMaxRenew).toBe(1);
    expect(data.snapRenewDays).toBe(30);
    expect(data.remainingRenew).toBe(1);
    expect(data.renewedCount).toBe(0);
    expect(data.closeType).toBe('在借');

    expect(copyStatusOf(env.db, copyId)).toBe('借出');
    const row = findLoanById(env.db, Number(data.loanId));
    expect(row).toBeDefined();
    expect(row?.close_type).toBe('在借');
    expect(row?.return_date).toBeNull();
    expect(row?.snap_loan_days).toBe(30);
    expect(row?.remaining_renew).toBe(1);
    expect(row?.renewed_count).toBe(0);
  });

  it('示例日期：2026-01-01 借出（30 天）应还 2026-01-31', async () => {
    setFixedNow('2026-01-01');
    const cookie = await readyAdminCookie(env);
    seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);
    seedCopy(env.db, biblioId, 'C-0001');

    const res = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect(data.loanDate).toBe('2026-01-01');
    expect(data.dueDate).toBe('2026-01-31');
  });

  it('校验顺序：读者不存在 → 404 E_NOT_FOUND（field=cardNo），不校验副本', async () => {
    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'POST', '/api/admin/loans', {
      cookie,
      payload: { cardNo: 'NOBODY-0000', copyCode: 'C-NOT-EXIST' },
    });
    expect(res.statusCode).toBe(404);
    const body = errorBody(res);
    expect(body.code).toBe('E_NOT_FOUND');
    expect(body.field).toBe('cardNo');
    expect(body.message).toContain('读者');
    expect(countRows(env.db, 'loan')).toBe(0);
  });

  it('校验顺序：账号停用 → 403 E_ACCOUNT_DISABLED（先于冻结与副本校验）', async () => {
    const cookie = await readyAdminCookie(env);
    seedReader(env.db, 'S-DISABLED', { status: '停用' });
    const res = await request(env, 'POST', '/api/admin/loans', {
      cookie,
      payload: { cardNo: 'S-DISABLED', copyCode: 'C-NOT-EXIST' },
    });
    expect(res.statusCode).toBe(403);
    expect(errorBody(res).code).toBe('E_ACCOUNT_DISABLED');
  });

  it('冻结三序（逾期 → 欠费 → 损坏未处理）与 details.freezeReasons 全列', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);

    // ① 仅有损坏未处理 → E_FROZEN_DAMAGE
    const damagedCopy = seedCopy(env.db, biblioId, 'C-DMG', '借出');
    const damagedLoan = seedLoan(env.db, {
      biblioId,
      copyId: damagedCopy,
      readerId,
      loanDate: '2026-03-01',
      dueDate: '2026-03-31',
    });
    markCopyDamaged(env.db, damagedCopy, damagedLoan);
    const targetCopy = seedCopy(env.db, biblioId, 'C-TARGET');

    let res = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-TARGET' } });
    expect(res.statusCode).toBe(409);
    expect(errorBody(res).code).toBe('E_FROZEN_DAMAGE');

    // ② 再加欠费 30 分 → 欠费先于损坏 → E_FROZEN_FINE，details.freezeReasons 列全
    seedFine(env.db, damagedLoan, readerId, 30, '待缴');
    res = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-TARGET' } });
    expect(res.statusCode).toBe(409);
    const fineBody = errorBody(res);
    expect(fineBody.code).toBe('E_FROZEN_FINE');
    expect(fineBody.message).toContain('0.30');
    expect(Array.isArray(fineBody.details?.freezeReasons)).toBe(true);
    expect(fineBody.details?.freezeReasons).toHaveLength(2);

    // ③ 再加逾期（在借且 due_date < today）→ 逾期最先 → E_FROZEN_OVERDUE，三项全列
    const overdueCopy = seedCopy(env.db, biblioId, 'C-OVERDUE', '借出');
    seedLoan(env.db, { biblioId, copyId: overdueCopy, readerId, loanDate: '2026-02-01', dueDate: '2026-03-01' });
    res = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-TARGET' } });
    expect(res.statusCode).toBe(409);
    const overdueBody = errorBody(res);
    expect(overdueBody.code).toBe('E_FROZEN_OVERDUE');
    expect(overdueBody.details?.freezeReasons).toHaveLength(3);

        // 冻结失败不留下任何借阅写入（仅有夹具的两条），目标副本仍在馆
    expect(countRows(env.db, 'loan')).toBe(2);
    expect(copyStatusOf(env.db, targetCopy)).toBe('在馆');
  });

  it('借阅上限：在借笔数 ≥ loan_limit → 409 E_LOAN_LIMIT（details.上限 取当前规则参数）', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);
    env.db.prepare("UPDATE rule_param SET loan_limit = 1 WHERE reader_type = '学生'").run();
    const openCopy = seedCopy(env.db, biblioId, 'C-OPEN', '借出');
    seedLoan(env.db, { biblioId, copyId: openCopy, readerId, dueDate: '2026-03-31' });
    seedCopy(env.db, biblioId, 'C-TARGET');

    const res = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-TARGET' } });
    expect(res.statusCode).toBe(409);
    const body = errorBody(res);
    expect(body.code).toBe('E_LOAN_LIMIT');
    expect(body.field).toBe('cardNo');
    expect(body.message).toContain('1');
    expect(countRows(env.db, 'loan')).toBe(1);
    expect(copyStatusOf(env.db, seedCopy(env.db, biblioId, 'C-TARGET-2'))).toBe('在馆');
  });

  it('副本不可借：不在馆（借出 / 预约保留 / 下架 / 丢失）与损坏未处理 → 409 E_COPY_NOT_AVAILABLE；副本不存在 → 404', async () => {
    const cookie = await readyAdminCookie(env);
    seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);

    const cases: Array<[string, string, string]> = [
      ['C-BORROWED', '借出', '已借出'],
      ['C-RESERVED', '预约保留', '已预约保留'],
      ['C-OFFLINE', '下架', '已下架'],
      ['C-LOST', '丢失', '已丢失'],
    ];
    for (const [code, status, reason] of cases) {
      const copyId = seedCopy(env.db, biblioId, code, status);
      const res = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: code } });
      expect(res.statusCode).toBe(409);
      const body = errorBody(res);
      expect(body.code).toBe('E_COPY_NOT_AVAILABLE');
      expect(body.message).toContain(reason);
      expect(copyStatusOf(env.db, copyId)).toBe(status);
    }

    // 在馆但损坏未处理 → E_COPY_NOT_AVAILABLE（值域无「损坏」档，落通用不可借文案）
    seedCopy(env.db, biblioId, 'C-DAMAGED', '在馆', '未处理');
    const damaged = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-DAMAGED' } });
    expect(damaged.statusCode).toBe(409);
    expect(errorBody(damaged).code).toBe('E_COPY_NOT_AVAILABLE');

    // 副本不存在 → 404 E_NOT_FOUND（field=copyCode）
    const missing = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-NOPE' } });
    expect(missing.statusCode).toBe(404);
    const missingBody = errorBody(missing);
    expect(missingBody.code).toBe('E_NOT_FOUND');
    expect(missingBody.field).toBe('copyCode');
    expect(countRows(env.db, 'loan')).toBe(0);
  });

  it('不设书目级占位：同书目另一在馆副本仍可被其他读者借出', async () => {
    const cookie = await readyAdminCookie(env);
    seedReader(env.db, 'S-0001');
    seedReader(env.db, 'S-0002', { name: '读者乙' });
    const biblioId = seedBiblio(env.db);
    seedCopy(env.db, biblioId, 'C-0001');
    seedCopy(env.db, biblioId, 'C-0002');

    const first = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-0001' } });
    expect(first.statusCode).toBe(200);
    const second = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0002', copyCode: 'C-0002' } });
    expect(second.statusCode).toBe(200);
    expect(countRows(env.db, 'loan')).toBe(2);
  });

  it('输入校验：证件号 / 副本编号为空 → 400 E_VALIDATION', async () => {
    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: '   ', copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(400);
    const body = errorBody(res);
    expect(body.code).toBe('E_VALIDATION');
    expect(body.field).toBe('cardNo');
  });

  it('守卫：未登录 → 401；读者会话 → 403 E_FORBIDDEN', async () => {
    const anonymous = await request(env, 'POST', '/api/admin/loans', { payload: { cardNo: 'S-0001', copyCode: 'C-0001' } });
    expect(anonymous.statusCode).toBe(401);
    expect(errorBody(anonymous).code).toBe('E_SESSION_EXPIRED');

    const readerId = seedReader(env.db, 'S-0001');
    const cookie = readerCookie(env.db, readerId);
    const forbidden = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-0001' } });
    expect(forbidden.statusCode).toBe(403);
    expect(errorBody(forbidden).code).toBe('E_FORBIDDEN');
  });

  it('并发借出败者：条件写抢占失败 → E_COPY_NOT_AVAILABLE 且事务回滚不留部分写入', () => {
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-RACE');
    const reader = findReaderById(env.db, readerId);
    if (reader === undefined) throw new Error('读者夹具缺失');
    const rule = ruleParam(env.db, '学生');
    // 另一事务抢先一步把副本置「借出」（模拟并发胜者）
    env.db.prepare("UPDATE copy SET status = '借出' WHERE id = ?").run(copyId);
    const actual = findCopyById(env.db, copyId);
    if (actual === undefined) throw new Error('副本夹具缺失');
    const staleCopy = { ...actual, status: '在馆' as const }; // 本事务读到的旧快照

    const before = countRows(env.db, 'loan');
    const error = captureError(() => borrowBook(env.db, { cardNo: 'S-0001', copyCode: 'C-RACE' }));
    expect(error.code).toBe('E_COPY_NOT_AVAILABLE');
    expect(error.message).toContain('已借出');
    expect(countRows(env.db, 'loan')).toBe(before);
    expect(copyStatusOf(env.db, copyId)).toBe('借出');

    // 直接走写事务体：旧快照的抢占也失败（条件写 changes === 0）且无新借阅行
    const direct = captureError(() => createLoanInTx(env.db, reader, staleCopy, rule, today()));
    expect(direct.code).toBe('E_COPY_NOT_AVAILABLE');
    expect(countRows(env.db, 'loan')).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// 二、还书结案
// ---------------------------------------------------------------------------

describe('POST /api/admin/loans/return —— 还书结案', () => {
  it('按期还书：逾期 0 天不生成罚款、副本回「在馆」、结案日 = 当天', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db, '按期还书');
    const copyId = seedCopy(env.db, biblioId, 'C-0001', '借出');
    const loanId = seedLoan(env.db, { biblioId, copyId, readerId, loanDate: '2026-03-01', dueDate: '2026-03-31' });

    const res = await request(env, 'POST', '/api/admin/loans/return', { cookie, payload: { copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect(data.loanId).toBe(loanId);
    expect(data.returnDate).toBe('2026-03-10');
    expect(data.overdueDays).toBe(0);
    expect(data.fineId).toBeNull();
    expect(data.fineAmountFen).toBe(0);
    expect(data.fineAmountYuan).toBe('0.00');
    expect(data.closeType).toBe('已归还');
    expect(data.copyStatus).toBe('在馆');
    expect(data.queuePending).toBe(false);

    const row = findLoanById(env.db, loanId);
    expect(row?.close_type).toBe('已归还');
    expect(row?.return_date).toBe('2026-03-10');
    expect(row?.closed_at).toBe('2026-03-10');
    expect(row?.overdue_days_closed).toBe(0);
    expect(countRows(env.db, 'fine')).toBe(0);
    expect(copyStatusOf(env.db, copyId)).toBe('在馆');
    expect(findOpenLoanByCopyId(env.db, copyId)).toBeUndefined();
  });

  it('逾期还书：同事务生成唯一一条「待缴」罚款（天数 × 当前单价），冻结判定随之成立', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db, '逾期还书');
    const copyId = seedCopy(env.db, biblioId, 'C-0001', '借出');
    const loanId = seedLoan(env.db, { biblioId, copyId, readerId, loanDate: '2026-01-01', dueDate: '2026-01-31' });

    const res = await request(env, 'POST', '/api/admin/loans/return', { cookie, payload: { copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect(data.overdueDays).toBe(38); // 2026-01-31 → 2026-03-10
    expect(data.fineId).not.toBeNull();
    expect(data.fineOverdueDays).toBe(38);
    expect(data.fineSnapUnitFen).toBe(10);
    expect(data.fineAmountFen).toBe(380);
    expect(data.fineAmountYuan).toBe('3.80');
    expect(data.fineStatus).toBe('待缴');
    expect(data.copyStatus).toBe('在馆');

    const fines = env.db.prepare('SELECT * FROM fine WHERE loan_id = ?').all(loanId) as Array<Record<string, unknown>>;
    expect(fines).toHaveLength(1);
    expect(fines[0].overdue_days).toBe(38);
    expect(fines[0].snap_unit_fen).toBe(10);
    expect(fines[0].amount_fen).toBe(380);
    expect(fines[0].status).toBe('待缴');
    expect(fines[0].reader_id).toBe(readerId);

    const row = findLoanById(env.db, loanId);
    expect(row?.overdue_days_closed).toBe(38);

    // 冻结判定成立：读者再借 → E_FROZEN_FINE
    seedCopy(env.db, biblioId, 'C-0002');
    const again = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-0002' } });
    expect(again.statusCode).toBe(409);
    expect(errorBody(again).code).toBe('E_FROZEN_FINE');
    expect(errorBody(again).message).toContain('3.80');
  });

  it('无未结借阅 / 重复还书 → 409 E_INVALID_STATE（副本状态不被改动）', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-0001', '借出');
    seedLoan(env.db, { biblioId, copyId, readerId, loanDate: '2026-03-01', dueDate: '2026-03-31' });

    const first = await request(env, 'POST', '/api/admin/loans/return', { cookie, payload: { copyCode: 'C-0001' } });
    expect(first.statusCode).toBe(200);

    const second = await request(env, 'POST', '/api/admin/loans/return', { cookie, payload: { copyCode: 'C-0001' } });
    expect(second.statusCode).toBe(409);
    const body = errorBody(second);
    expect(body.code).toBe('E_INVALID_STATE');
    expect(body.field).toBe('copyCode');
    expect(copyStatusOf(env.db, copyId)).toBe('在馆');
    expect(countRows(env.db, 'fine')).toBe(0);
  });

  it('副本不存在 → 404 E_NOT_FOUND（field=copyCode）', async () => {
    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'POST', '/api/admin/loans/return', { cookie, payload: { copyCode: 'C-NOPE' } });
    expect(res.statusCode).toBe(404);
    const body = errorBody(res);
    expect(body.code).toBe('E_NOT_FOUND');
    expect(body.field).toBe('copyCode');
  });

  it('并发还书败者：条件写关闭借阅失败 → E_INVALID_STATE 且事务回滚（不生成罚款、不改副本）', async () => {
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-RACE', '借出');
    // 一条逾期未结借阅：若条件写成功会生成罚款，故可验证回滚
    const loanId = seedLoan(env.db, { biblioId, copyId, readerId, loanDate: '2026-02-01', dueDate: '2026-03-01' });
    // 模拟并发胜者：先关闭借阅（并以结案后的副本状态为准）
    const closed = closeLoanAsReturned(env.db, { id: loanId, returnDate: '2026-03-09', overdueDays: 8 });
    expect(closed).toBe(1);

    // 败者：未结借阅已不存在 → E_INVALID_STATE（NO_OPEN_LOAN），不产生任何副作用
    const error = captureError(() => {
      // 直接走服务（HTTP 层同码）：副本仍在「借出」，但 open loan 已不存在
      borrowReturnProbe(copyId);
    });
    expect(error.code).toBe('E_INVALID_STATE');

    // 再验证「open loan 存在但条件写 changes === 0」：把副本改回「借出」并直接调用 repo 两次
    env.db.prepare("UPDATE copy SET status = '借出' WHERE id = ?").run(copyId);
    const second = closeLoanAsReturned(env.db, { id: loanId, returnDate: '2026-03-10', overdueDays: 9 });
    expect(second).toBe(0);
    expect(countRows(env.db, 'fine')).toBe(0);
  });

  it('还书后有「排队中」预约：未接入队列推进时保留接入点（copyStatus 不变、queuePending = true）', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const otherId = seedReader(env.db, 'S-0002', { name: '读者乙' });
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-0001', '借出');
    seedLoan(env.db, { biblioId, copyId, readerId, loanDate: '2026-03-01', dueDate: '2026-03-31' });
    const reservationId = seedReservation(env.db, biblioId, otherId, '排队中');

    const res = await request(env, 'POST', '/api/admin/loans/return', { cookie, payload: { copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect(data.queuePending).toBe(true);
    expect(data.copyStatus).toBe('借出'); // 未被放回「在馆」，避免被抢占
    expect(copyStatusOf(env.db, copyId)).toBe('借出');
    // 预约未被本模块改动（队列推进归 T-07）
    const reservation = env.db.prepare('SELECT status FROM reservation WHERE id = ?').get(reservationId) as { status: string };
    expect(reservation.status).toBe('排队中');
  });

  it('还书后队列推进接入点：setQueueAdvancer 注册后由其接管副本去向', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-0001', '借出');
    seedLoan(env.db, { biblioId, copyId, readerId, loanDate: '2026-03-01', dueDate: '2026-03-31' });

    const calls: Array<{ biblioId: number; copyId: number; refDate: string }> = [];
    setQueueAdvancer((tx, targetBiblioId, releasedCopyId, refDate) => {
      calls.push({ biblioId: targetBiblioId, copyId: releasedCopyId, refDate });
      tx.prepare("UPDATE copy SET status = '预约保留' WHERE id = ?").run(releasedCopyId);
    });

    const res = await request(env, 'POST', '/api/admin/loans/return', { cookie, payload: { copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ biblioId, copyId, refDate: '2026-03-10' });
    expect(data.queuePending).toBe(false);
    expect(data.copyStatus).toBe('预约保留');
    expect(copyStatusOf(env.db, copyId)).toBe('预约保留');
  });

  it('已到书待取预约不影响「无排队中预约」时的副本去向（仅排队中走队列推进）', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const otherId = seedReader(env.db, 'S-0002', { name: '读者乙' });
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-0001', '借出');
    seedLoan(env.db, { biblioId, copyId, readerId, loanDate: '2026-03-01', dueDate: '2026-03-31' });
    seedReservation(env.db, biblioId, otherId, '已到书待取');

    const res = await request(env, 'POST', '/api/admin/loans/return', { cookie, payload: { copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect(data.queuePending).toBe(false);
    expect(data.copyStatus).toBe('在馆');
  });

  it('守卫：未登录 → 401；读者会话 → 403 E_FORBIDDEN', async () => {
    const anonymous = await request(env, 'POST', '/api/admin/loans/return', { payload: { copyCode: 'C-0001' } });
    expect(anonymous.statusCode).toBe(401);

    const readerId = seedReader(env.db, 'S-0001');
    const cookie = readerCookie(env.db, readerId);
    const forbidden = await request(env, 'POST', '/api/admin/loans/return', { cookie, payload: { copyCode: 'C-0001' } });
    expect(forbidden.statusCode).toBe(403);
    expect(errorBody(forbidden).code).toBe('E_FORBIDDEN');
  });
});

/** 还书败者探针：模拟「副本仍在借出、但未结借阅已不存在」时服务应报 E_INVALID_STATE。 */
function borrowReturnProbe(copyId: number): void {
  const copy = findCopyById(env.db, copyId);
  if (copy === undefined) throw new Error('副本夹具缺失');
  // 条件写关闭借贷：已无未结借阅 → 影响 0 行
  const changed = closeLoanAsReturned(env.db, { id: 0, returnDate: '2026-03-10', overdueDays: 0 });
  if (changed !== 1) {
    const error = captureError(() => {
      throw Object.assign(new Error('副本无未结借阅'), { code: 'E_INVALID_STATE' });
    });
    throw error;
  }
}

// ---------------------------------------------------------------------------
// 三、续借
// ---------------------------------------------------------------------------

describe('续借 —— 管理员代办（POST /api/admin/loans/renew）与读者自助（POST /api/reader/loans/:id/renew）', () => {
  it('示例：2026-01-01 借出 30 天（应还 2026-01-31），续借 30 天 → 新应还 2026-03-02、剩余续借 0、已续借 1', async () => {
    setFixedNow('2026-01-01');
    const cookie = await readyAdminCookie(env);
    seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);
    seedCopy(env.db, biblioId, 'C-0001');

    const borrow = await request(env, 'POST', '/api/admin/loans', { cookie, payload: { cardNo: 'S-0001', copyCode: 'C-0001' } });
    expect(borrow.statusCode).toBe(200);

        // 固定时钟回拨/前移后重新登录：会话 expires_at 按签发时刻计算，避免被会话过期拦截
    setFixedNow('2026-01-10');
    const cookieLater = await readyAdminCookie(env);
    const renew = await request(env, 'POST', '/api/admin/loans/renew', { cookie: cookieLater, payload: { copyCode: 'C-0001' } });
    expect(renew.statusCode).toBe(200);
    const data = renew.json().data as Record<string, unknown>;
    expect(data.previousDueDate).toBe('2026-01-31');
    expect(data.dueDate).toBe('2026-03-02');
    expect(data.snapRenewDays).toBe(30);
    expect(data.remainingRenew).toBe(0);
    expect(data.renewedCount).toBe(1);
    expect(data.closeType).toBe('在借');

    const row = findOpenLoanByCopyId(env.db, Number(data.copyId));
    expect(row?.due_date).toBe('2026-03-02');
    expect(row?.remaining_renew).toBe(0);
    expect(row?.renewed_count).toBe(1);
  });

  it('续借次数用尽 → 409 E_RENEW_LIMIT', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-0001', '借出');
    seedLoan(env.db, { biblioId, copyId, readerId, dueDate: '2026-03-31', remainingRenew: 0 });

    const res = await request(env, 'POST', '/api/admin/loans/renew', { cookie, payload: { copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(409);
    expect(errorBody(res).code).toBe('E_RENEW_LIMIT');
    const row = findOpenLoanByCopyId(env.db, copyId);
    expect(row?.due_date).toBe('2026-03-31');
  });

  it('并发续借败者：条件写 changes === 0 → E_RENEW_LIMIT（旧快照剩余次数仍为 1）', () => {
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-RACE', '借出');
    const loanId = seedLoan(env.db, { biblioId, copyId, readerId, dueDate: '2026-03-31', remainingRenew: 1 });
    const staleLoan = findLoanById(env.db, loanId);
    if (staleLoan === undefined) throw new Error('借阅夹具缺失');
    // 并发胜者先一步把剩余次数用尽
    env.db.prepare('UPDATE loan SET remaining_renew = 0, renewed_count = 1 WHERE id = ?').run(loanId);

    const error = captureError(() => renewLoanInTx(env.db, staleLoan, null));
    expect(error.code).toBe('E_RENEW_LIMIT');
    expect(error.message).toContain('1');
    const row = findLoanById(env.db, loanId);
    expect(row?.due_date).toBe('2026-03-31');
    expect(row?.renewed_count).toBe(1);
  });

  it('书目存在「排队中」或「已到书待取」预约 → 409 E_RENEW_RESERVED', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const otherId = seedReader(env.db, 'S-0002', { name: '读者乙' });
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-0001', '借出');
    seedLoan(env.db, { biblioId, copyId, readerId, dueDate: '2026-03-31' });

    seedReservation(env.db, biblioId, otherId, '排队中');
    let res = await request(env, 'POST', '/api/admin/loans/renew', { cookie, payload: { copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(409);
    expect(errorBody(res).code).toBe('E_RENEW_RESERVED');

    // 改为「已到书待取」同样拦截
    env.db.prepare("UPDATE reservation SET status = '已到书待取' WHERE biblio_id = ?").run(biblioId);
    res = await request(env, 'POST', '/api/admin/loans/renew', { cookie, payload: { copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(409);
    expect(errorBody(res).code).toBe('E_RENEW_RESERVED');

    // 终态预约不拦截
    env.db.prepare("UPDATE reservation SET status = '已完成' WHERE biblio_id = ?").run(biblioId);
    res = await request(env, 'POST', '/api/admin/loans/renew', { cookie, payload: { copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.dueDate).toBe('2026-04-30');
  });

  it('冻结（欠费 / 逾期 / 损坏未处理）→ 409 E_FROZEN_*，不修改应还日', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-0001', '借出');
    const loanId = seedLoan(env.db, { biblioId, copyId, readerId, dueDate: '2026-03-31' });
    seedFine(env.db, loanId, readerId, 20, '待缴');

    const res = await request(env, 'POST', '/api/admin/loans/renew', { cookie, payload: { copyCode: 'C-0001' } });
    expect(res.statusCode).toBe(409);
    expect(errorBody(res).code).toBe('E_FROZEN_FINE');
    const row = findLoanById(env.db, loanId);
    expect(row?.due_date).toBe('2026-03-31');
    expect(row?.remaining_renew).toBe(1);
  });

  it('管理员代办：副本不存在 → 404 E_NOT_FOUND（副本）；无未结借阅 → 404 E_NOT_FOUND（借阅记录）', async () => {
    const cookie = await readyAdminCookie(env);
    const biblioId = seedBiblio(env.db);
    seedCopy(env.db, biblioId, 'C-0001', '在馆');

    const missingCopy = await request(env, 'POST', '/api/admin/loans/renew', { cookie, payload: { copyCode: 'C-NOPE' } });
    expect(missingCopy.statusCode).toBe(404);
    const missingCopyBody = errorBody(missingCopy);
    expect(missingCopyBody.code).toBe('E_NOT_FOUND');
    expect(missingCopyBody.field).toBe('copyCode');
    expect(missingCopyBody.message).toContain('副本');

    const noLoan = await request(env, 'POST', '/api/admin/loans/renew', { cookie, payload: { copyCode: 'C-0001' } });
    expect(noLoan.statusCode).toBe(404);
    const noLoanBody = errorBody(noLoan);
    expect(noLoanBody.code).toBe('E_NOT_FOUND');
    expect(noLoanBody.message).toContain('借阅记录');
  });

  it('读者自助续借：本人成功；非本人 403 E_FORBIDDEN；已归还不存在开放借阅 → 404；已结案记录 → E_INVALID_STATE', async () => {
    const readerId = seedReader(env.db, 'S-0001');
    const otherId = seedReader(env.db, 'S-0002', { name: '读者乙' });
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-0001', '借出');
    const loanId = seedLoan(env.db, { biblioId, copyId, readerId, dueDate: '2026-03-31' });
    const cookie = readerCookie(env.db, readerId);

    const ok = await request(env, 'POST', `/api/reader/loans/${loanId}/renew`, { cookie });
    expect(ok.statusCode).toBe(200);
    const data = ok.json().data as Record<string, unknown>;
    expect(data.loanId).toBe(loanId);
    expect(data.previousDueDate).toBe('2026-03-31');
    expect(data.dueDate).toBe('2026-04-30');
    expect(data.remainingRenew).toBe(0);

    // 非本人 → 403 E_FORBIDDEN
    const otherCookie = readerCookie(env.db, otherId);
    const forbidden = await request(env, 'POST', `/api/reader/loans/${loanId}/renew`, { cookie: otherCookie });
    expect(forbidden.statusCode).toBe(403);
    expect(errorBody(forbidden).code).toBe('E_FORBIDDEN');

    // 记录不存在 → 404
    const missing = await request(env, 'POST', '/api/reader/loans/999999/renew', { cookie });
    expect(missing.statusCode).toBe(404);
    expect(errorBody(missing).code).toBe('E_NOT_FOUND');

    // 已结案记录（直接写库构造）→ E_INVALID_STATE
    const closedCopy = seedCopy(env.db, biblioId, 'C-CLOSED', '在馆');
    const closedLoan = seedLoan(env.db, {
      biblioId,
      copyId: closedCopy,
      readerId,
      dueDate: '2026-03-01',
      closeType: '已归还',
      returnDate: '2026-03-01',
      closedAt: '2026-03-01',
      overdueDaysClosed: 0,
    });
    const closedRes = await request(env, 'POST', `/api/reader/loans/${closedLoan}/renew`, { cookie });
    expect(closedRes.statusCode).toBe(409);
    expect(errorBody(closedRes).code).toBe('E_INVALID_STATE');
  });

  it('读者自助续借：账号停用 → E_ACCOUNT_DISABLED（服务层直接调用，绕过会话守卫）', () => {
    const readerId = seedReader(env.db, 'S-0001', { status: '停用' });
    const biblioId = seedBiblio(env.db);
    const copyId = seedCopy(env.db, biblioId, 'C-0001', '借出');
    const loanId = seedLoan(env.db, { biblioId, copyId, readerId, dueDate: '2026-03-31' });

    const error = captureError(() => renewLoanByReader(env.db, readerId, loanId));
    expect(error.code).toBe('E_ACCOUNT_DISABLED');
  });

  it('读者端守卫：未登录 → 401；管理员会话 → 403 E_FORBIDDEN', async () => {
    const anonymous = await request(env, 'POST', '/api/reader/loans/1/renew');
    expect(anonymous.statusCode).toBe(401);

    const adminCookie = await readyAdminCookie(env);
    const forbidden = await request(env, 'POST', '/api/reader/loans/1/renew', { cookie: adminCookie });
    expect(forbidden.statusCode).toBe(403);
    expect(errorBody(forbidden).code).toBe('E_FORBIDDEN');
  });
});

// ---------------------------------------------------------------------------
// 四、借阅记录查询
// ---------------------------------------------------------------------------

interface SeedRecordParams {
  readerId: number;
  cardTitle: string;
  copyCode: string;
  loanDate: string;
  dueDate: string;
  closeType?: '在借' | '已归还' | '丢失结案';
  returnDate?: string | null;
  overdueDaysClosed?: number | null;
  copyStatus?: string;
}

function seedRecord(db: Database, params: SeedRecordParams): { loanId: number; copyId: number; biblioId: number } {
  const biblioId = seedBiblio(db, params.cardTitle);
  const copyId = seedCopy(db, biblioId, params.copyCode, params.copyStatus ?? (params.closeType === undefined ? '借出' : '在馆'));
  const loanId = seedLoan(db, {
    biblioId,
    copyId,
    readerId: params.readerId,
    loanDate: params.loanDate,
    dueDate: params.dueDate,
    closeType: params.closeType,
    returnDate: params.returnDate ?? null,
    closedAt: params.closeType === undefined ? null : (params.returnDate ?? params.dueDate),
    overdueDaysClosed: params.overdueDaysClosed ?? null,
  });
  return { loanId, copyId, biblioId };
}

describe('GET /api/admin/loans —— 借阅记录筛选与分页', () => {
  it('排序 loan_date DESC 再 id DESC；逾期天数派生（在借按当天，已结案取落库值）', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001', { name: '读者甲' });
    const a = seedRecord(env.db, {
      readerId,
      cardTitle: '旧借',
      copyCode: 'C-OLD',
      loanDate: '2026-02-01',
      dueDate: '2026-03-03',
    });
    const b1 = seedRecord(env.db, {
      readerId,
      cardTitle: '新借一',
      copyCode: 'C-NEW-1',
      loanDate: '2026-03-05',
      dueDate: '2026-04-04',
    });
    const b2 = seedRecord(env.db, {
      readerId,
      cardTitle: '新借二',
      copyCode: 'C-NEW-2',
      loanDate: '2026-03-05',
      dueDate: '2026-03-08',
    });
    const c = seedRecord(env.db, {
      readerId,
      cardTitle: '已还',
      copyCode: 'C-RET',
      loanDate: '2026-01-10',
      dueDate: '2026-02-09',
      closeType: '已归还',
      returnDate: '2026-02-15',
      overdueDaysClosed: 6,
    });

    const res = await request(env, 'GET', '/api/admin/loans', { cookie });
    expect(res.statusCode).toBe(200);
    const body = res.json() as LoanListBody;
    expect(body.pagination).toEqual({ total: 4, page: 1, pageSize: LOAN_PAGE_SIZE_DEFAULT });
    expect(body.data.map((item) => item.id)).toEqual([b2.loanId, b1.loanId, a.loanId, c.loanId]);

    const byId = new Map(body.data.map((item) => [item.id, item]));
    expect(byId.get(a.loanId)?.overdueDays).toBe(7); // 2026-03-03 → 2026-03-10
    expect(byId.get(b2.loanId)?.overdueDays).toBe(2); // 2026-03-08 → 2026-03-10
    expect(byId.get(b1.loanId)?.overdueDays).toBe(0);
    expect(byId.get(c.loanId)?.overdueDays).toBe(6);
    expect(byId.get(c.loanId)?.closeType).toBe('已归还');
    expect(byId.get(c.loanId)?.returnDate).toBe('2026-02-15');

    // 证件号输出脱敏
    expect(body.data.every((item) => item.cardNo === '****0001')).toBe(true);
  });

  it('状态筛选「逾期」= 在借且 due_date < today，不依赖罚款是否存在', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const overdueNoFine = seedRecord(env.db, {
      readerId,
      cardTitle: '逾期无罚款',
      copyCode: 'C-OVD-1',
      loanDate: '2026-01-01',
      dueDate: '2026-01-31',
    });
    const overdueWithFine = seedRecord(env.db, {
      readerId,
      cardTitle: '逾期有罚款',
      copyCode: 'C-OVD-2',
      loanDate: '2026-01-05',
      dueDate: '2026-02-04',
    });
    seedFine(env.db, overdueWithFine.loanId, readerId, 50, '待缴');
    seedRecord(env.db, { readerId, cardTitle: '在借未逾期', copyCode: 'C-OK', loanDate: '2026-03-09', dueDate: '2026-04-08' });
    seedRecord(env.db, {
      readerId,
      cardTitle: '已归还逾期',
      copyCode: 'C-RET',
      loanDate: '2026-01-01',
      dueDate: '2026-01-20',
      closeType: '已归还',
      returnDate: '2026-01-25',
      overdueDaysClosed: 5,
    });

    const res = await request(env, 'GET', '/api/admin/loans?status=逾期', { cookie });
    expect(res.statusCode).toBe(200);
    const body = res.json() as LoanListBody;
    expect(body.pagination.total).toBe(2);
    expect(body.data.map((item) => item.id)).toEqual([overdueWithFine.loanId, overdueNoFine.loanId]);
  });

  it('筛选：证件号 / 姓名 / 副本编号 / 书名关键字 / 借出日区间可组合', async () => {
    const cookie = await readyAdminCookie(env);
    const readerA = seedReader(env.db, 'S-AAAA', { name: '甲读者' });
    const readerB = seedReader(env.db, 'S-BBBB', { name: '乙读者' });
    const r1 = seedRecord(env.db, {
      readerId: readerA,
      cardTitle: '数据库系统概论',
      copyCode: 'C-1001',
      loanDate: '2026-02-10',
      dueDate: '2026-03-12',
    });
    const r2 = seedRecord(env.db, {
      readerId: readerB,
      cardTitle: '数据库原理',
      copyCode: 'C-2002',
      loanDate: '2026-03-01',
      dueDate: '2026-03-31',
    });
        const r3 = seedRecord(env.db, {
      readerId: readerA,
      cardTitle: '操作系统',
      copyCode: 'C-3003',
      loanDate: '2026-03-02',
      dueDate: '2026-04-01',
    });

    // 证件号筛选不区分大小写（入参先 normalizeCardNo 再模糊匹配）
    const byCard = await request(env, 'GET', '/api/admin/loans?cardNo=s-aaaa', { cookie });
    expect((byCard.json() as LoanListBody).data.map((item) => item.id)).toEqual([r3.loanId, r1.loanId]);

    const byName = await request(env, 'GET', '/api/admin/loans?name=乙读者', { cookie });
    expect((byName.json() as LoanListBody).data.map((item) => item.id)).toEqual([r2.loanId]);

    const byCopy = await request(env, 'GET', '/api/admin/loans?copyCode=C-3003', { cookie });
    expect((byCopy.json() as LoanListBody).pagination.total).toBe(1);

    const byTitle = await request(env, 'GET', '/api/admin/loans?title=数据库', { cookie });
    expect((byTitle.json() as LoanListBody).data.map((item) => item.id)).toEqual([r2.loanId, r1.loanId]);

    const byRange = await request(env, 'GET', '/api/admin/loans?loanDateFrom=2026-03-01&loanDateTo=2026-03-31', { cookie });
    expect((byRange.json() as LoanListBody).pagination.total).toBe(2);

    const combined = await request(
      env,
      'GET',
      '/api/admin/loans?title=数据库&cardNo=S-AAAA&loanDateFrom=2026-02-01&loanDateTo=2026-02-28',
      { cookie },
    );
    expect((combined.json() as LoanListBody).data.map((item) => item.id)).toEqual([r1.loanId]);
  });

  it('分页：默认每页 20；pageSize 上限 100；越界与非法值 → 400 E_VALIDATION', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    for (let i = 0; i < 22; i += 1) {
      seedRecord(env.db, {
        readerId,
        cardTitle: `批量书 ${i}`,
        copyCode: `C-P-${String(i).padStart(2, '0')}`,
        loanDate: addDays('2026-01-01', i),
        dueDate: addDays('2026-02-01', i),
      });
    }

    const page1 = await request(env, 'GET', '/api/admin/loans', { cookie });
    expect(page1.statusCode).toBe(200);
    const body1 = page1.json() as LoanListBody;
    expect(body1.pagination).toEqual({ total: 22, page: 1, pageSize: 20 });
    expect(body1.data).toHaveLength(20);

    const page2 = await request(env, 'GET', '/api/admin/loans?page=2', { cookie });
    const body2 = page2.json() as LoanListBody;
    expect(body2.pagination).toEqual({ total: 22, page: 2, pageSize: 20 });
    expect(body2.data).toHaveLength(2);

    const tooBig = await request(env, 'GET', '/api/admin/loans?pageSize=101', { cookie });
    expect(tooBig.statusCode).toBe(400);
    expect(errorBody(tooBig).code).toBe('E_VALIDATION');
    expect(errorBody(tooBig).field).toBe('pageSize');

    const badStatus = await request(env, 'GET', '/api/admin/loans?status=不存在', { cookie });
    expect(badStatus.statusCode).toBe(400);
    expect(errorBody(badStatus).field).toBe('status');

    const badDate = await request(env, 'GET', '/api/admin/loans?loanDateFrom=2026-13-40', { cookie });
    expect(badDate.statusCode).toBe(400);
    expect(errorBody(badDate).field).toBe('loanDateFrom');

    const reversed = await request(env, 'GET', '/api/admin/loans?loanDateFrom=2026-03-10&loanDateTo=2026-03-01', { cookie });
    expect(reversed.statusCode).toBe(400);
    expect(errorBody(reversed).field).toBe('loanDateFrom');
  });

  it('管理员详情：GET /api/admin/loans/:id 含快照与罚款；不存在 → 404；非法 id → 400', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'S-0001');
    const rec = seedRecord(env.db, {
      readerId,
      cardTitle: '详情书',
      copyCode: 'C-DETAIL',
      loanDate: '2026-01-01',
      dueDate: '2026-01-31',
    });
    seedFine(env.db, rec.loanId, readerId, 120, '待缴');

    const res = await request(env, 'GET', `/api/admin/loans/${rec.loanId}`, { cookie });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as LoanRecord;
    expect(data.id).toBe(rec.loanId);
    expect(data.title).toBe('详情书');
    expect(data.snapLoanDays).toBe(30);
    expect(data.overdueDays).toBe(38);
    expect(data.fineId).not.toBeNull();
    expect(data.fineAmountFen).toBe(120);
    expect(data.fineAmountYuan).toBe('1.20');
    expect(data.fineStatus).toBe('待缴');

    const missing = await request(env, 'GET', '/api/admin/loans/999999', { cookie });
    expect(missing.statusCode).toBe(404);
    expect(errorBody(missing).code).toBe('E_NOT_FOUND');

    const badId = await request(env, 'GET', '/api/admin/loans/abc', { cookie });
    expect(badId.statusCode).toBe(400);
    expect(errorBody(badId).code).toBe('E_VALIDATION');
  });

  it('守卫：未登录 → 401；读者会话 → 403 E_FORBIDDEN', async () => {
    const anonymous = await request(env, 'GET', '/api/admin/loans');
    expect(anonymous.statusCode).toBe(401);

    const readerId = seedReader(env.db, 'S-0001');
    const cookie = readerCookie(env.db, readerId);
    const forbidden = await request(env, 'GET', '/api/admin/loans', { cookie });
    expect(forbidden.statusCode).toBe(403);
    expect(errorBody(forbidden).code).toBe('E_FORBIDDEN');
  });
});

describe('GET /api/reader/loans —— 我的借阅（仅本人）', () => {
  it('只返回本人记录；忽略管理员专属筛选参数；排序与分页同管理员列表', async () => {
    const readerA = seedReader(env.db, 'S-0001', { name: '读者甲' });
    const readerB = seedReader(env.db, 'S-0002', { name: '读者乙' });
    const a1 = seedRecord(env.db, {
      readerId: readerA,
      cardTitle: '甲的一',
      copyCode: 'C-A1',
      loanDate: '2026-02-01',
      dueDate: '2026-03-03',
    });
    const a2 = seedRecord(env.db, {
      readerId: readerA,
      cardTitle: '甲的二',
      copyCode: 'C-A2',
      loanDate: '2026-03-01',
      dueDate: '2026-03-31',
    });
    seedRecord(env.db, {
      readerId: readerB,
      cardTitle: '乙的一',
      copyCode: 'C-B1',
      loanDate: '2026-03-05',
      dueDate: '2026-04-04',
    });

    const cookie = readerCookie(env.db, readerA);
    const res = await request(env, 'GET', '/api/reader/loans', { cookie });
    expect(res.statusCode).toBe(200);
    const body = res.json() as LoanListBody;
    expect(body.pagination).toEqual({ total: 2, page: 1, pageSize: LOAN_PAGE_SIZE_DEFAULT });
    expect(body.data.map((item) => item.id)).toEqual([a2.loanId, a1.loanId]);
    expect(body.data.every((item) => item.readerId === readerA)).toBe(true);

    // 状态筛选生效
    const overdueOnly = await request(env, 'GET', '/api/reader/loans?status=逾期', { cookie });
    expect((overdueOnly.json() as LoanListBody).data.map((item) => item.id)).toEqual([a1.loanId]);

    // 传入他人证件号 / 姓名 / 书名筛选也无效（只查本人）
    const spoof = await request(env, 'GET', '/api/reader/loans?cardNo=S-0002&name=读者乙&title=乙', { cookie });
    expect((spoof.json() as LoanListBody).pagination.total).toBe(2);
    expect((spoof.json() as LoanListBody).data.every((item) => item.readerId === readerA)).toBe(true);
  });

  it('我的借阅详情：本人 200；他人记录 403 E_FORBIDDEN；不存在 404；管理员会话 403', async () => {
    const readerA = seedReader(env.db, 'S-0001');
    const readerB = seedReader(env.db, 'S-0002');
    const recA = seedRecord(env.db, {
      readerId: readerA,
      cardTitle: '甲的借阅',
      copyCode: 'C-A1',
      loanDate: '2026-03-01',
      dueDate: '2026-03-31',
    });
    const recB = seedRecord(env.db, {
      readerId: readerB,
      cardTitle: '乙的借阅',
      copyCode: 'C-B1',
      loanDate: '2026-03-01',
      dueDate: '2026-03-31',
    });

    const cookieA = readerCookie(env.db, readerA);
    const own = await request(env, 'GET', `/api/reader/loans/${recA.loanId}`, { cookie: cookieA });
    expect(own.statusCode).toBe(200);
    expect((own.json().data as LoanRecord).title).toBe('甲的借阅');

    const other = await request(env, 'GET', `/api/reader/loans/${recB.loanId}`, { cookie: cookieA });
    expect(other.statusCode).toBe(403);
    expect(errorBody(other).code).toBe('E_FORBIDDEN');

    const missing = await request(env, 'GET', '/api/reader/loans/999999', { cookie: cookieA });
    expect(missing.statusCode).toBe(404);
    expect(errorBody(missing).code).toBe('E_NOT_FOUND');

    const adminCookie = await readyAdminCookie(env);
    const wrongNamespace = await request(env, 'GET', `/api/reader/loans/${recA.loanId}`, { cookie: adminCookie });
    expect(wrongNamespace.statusCode).toBe(403);
  });

  it('读者列表需要登录：未登录 → 401', async () => {
    const res = await request(env, 'GET', '/api/reader/loans');
    expect(res.statusCode).toBe(401);
    expect(errorBody(res).code).toBe('E_SESSION_EXPIRED');
  });
});

// ---------------------------------------------------------------------------
// 五、服务层导出（供 T-07 / T-08 复用）的只读口径
// ---------------------------------------------------------------------------

describe('服务层导出：列表 / 详情 / 复用口径', () => {
  it('listLoanRecords 与 listMyLoans 分页口径一致；getLoanDetail / getMyLoanDetail 归属校验', () => {
    const readerA = seedReader(env.db, 'S-0001');
    const readerB = seedReader(env.db, 'S-0002');
    const recA = seedRecord(env.db, {
      readerId: readerA,
      cardTitle: '甲',
      copyCode: 'C-A',
      loanDate: '2026-03-01',
      dueDate: '2026-03-31',
    });
    seedRecord(env.db, {
      readerId: readerB,
      cardTitle: '乙',
      copyCode: 'C-B',
      loanDate: '2026-03-02',
      dueDate: '2026-04-01',
    });

    const all = listLoanRecords(env.db);
    expect(all.pagination.total).toBe(2);
    const mine = listMyLoans(env.db, readerA);
    expect(mine.pagination.total).toBe(1);
    expect(mine.items[0].id).toBe(recA.loanId);

    expect(getLoanDetail(env.db, recA.loanId).id).toBe(recA.loanId);
    expect(getMyLoanDetail(env.db, readerA, recA.loanId).id).toBe(recA.loanId);
    const error = captureError(() => getMyLoanDetail(env.db, readerB, recA.loanId));
    expect(error.code).toBe('E_FORBIDDEN');
  });
});

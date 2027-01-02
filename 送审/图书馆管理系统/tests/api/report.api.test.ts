/**
 * T-09 验收测试：三张固定口径统计报表（REQ-29、REQ-30、REQ-31、NFR-03、NFR-13；DEC-08、DEC-11；DES-37、DES-46、DES-62、DES-85）。
 *
 * 说明：
 * - 直接装配 `buildApp` + `registerAuthRoutes` + `registerReportsAdminRoutes`，不经 `routes/index.ts`
 *   （该文件属 T-10 总装配）；
 * - 数据库用内存库 + `bootstrapDatabase` 初始化；固定时钟 `LIB_FIXED_NOW = '2026-03-10'`；
 * - 统计对象（分类 / 书目 / 副本 / 读者 / 借阅）由测试直接写库构造，不经借出/预约等业务 service；
 * - 覆盖：三条路由守卫（未登录 / 读者会话 / 未改初始口令 / 管理员正常）、三张表的空态结构、
 *   口径（全量历史借出次数含在借+已归还+丢失结案、并列排序、Top 10 截断、书目总数排除已注销、
 *   副本总数/在馆/可借、五种状态占比一位小数、分类分布只列未停用且有正常书目的分类、
 *   读者活跃度含已停用读者、脱敏 **** + 后 4 位且 4 位证件号输出 ****1234）、
 *   查询串（时间区间 / 分页 / 导出）一律忽略、响应结构（不含读者数 / 人均 / 类型汇总）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, type AppContext } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { closeDatabase, openDatabase, type Database } from '../../src/server/db/connection';
import { bootstrapDatabase } from '../../src/server/db/seed';
import { now, nowPlusMinutes, setFixedNow } from '../../src/server/domain/clock';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MINUTES,
  generateSessionToken,
  hashSessionToken,
} from '../../src/server/guards/session';
import { registerAuthRoutes } from '../../src/server/routes/auth';
import { registerReportsAdminRoutes } from '../../src/server/routes/admin/reports';
import {
  RANK_LIMIT,
  formatRatio,
  getCollectionReport,
  getLoanRankReport,
  getReaderActivityReport,
  maskCardNo,
} from '../../src/server/services/report';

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
  registerReportsAdminRoutes(app, ctx);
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

async function adminLogin(env: TestEnv) {
  return env.app.inject({
    method: 'POST',
    url: '/api/auth/admin/login',
    payload: { username: 'admin', password: ADMIN_INITIAL },
  });
}

/** 取一个「已改初始口令」的管理员会话 Cookie（直接清 must_change_pwd，省去改密 scrypt 耗时）。 */
async function readyAdminCookie(env: TestEnv): Promise<string> {
  env.db.prepare('UPDATE admin_account SET must_change_pwd = 0').run();
  const res = await adminLogin(env);
  expect(res.statusCode).toBe(200);
  return sessionCookie(res);
}

/** 直接造一条读者会话并返回 Cookie 段（用于验证 admin 命名空间对读者一律 E_FORBIDDEN）。 */
function seedReaderSessionCookie(db: Database): string {
  const readerId = seedReader(db, 'R-SESSION-1', '会话读者');
  const token = generateSessionToken();
  db.prepare(
    `INSERT INTO session (subject_type, subject_id, token_hash, cred_version, last_active_at, expires_at)
     VALUES ('reader', ?, ?, 0, ?, ?)`,
  ).run(readerId, hashSessionToken(token), now(), nowPlusMinutes(SESSION_TTL_MINUTES));
  return `${SESSION_COOKIE_NAME}=${token}`;
}

type ReaderTypeName = '学生' | '教师' | '其他读者';

/** 造一个分类（名称唯一，避免与 seed 内置分类冲突）。 */
function seedCategory(db: Database, name: string, enabled = 1): number {
  const info = db.prepare('INSERT INTO category (name, enabled) VALUES (?, ?)').run(name, enabled);
  return Number(info.lastInsertRowid);
}

function seedBiblio(
  db: Database,
  title: string,
  categoryId: number,
  status: '正常' | '已注销' = '正常',
): number {
  const info = db
    .prepare(`INSERT INTO biblio (title, category_id, status, created_at) VALUES (?, ?, ?, ?)`)
    .run(title, categoryId, status, now());
  return Number(info.lastInsertRowid);
}

function seedCopy(
  db: Database,
  biblioId: number,
  copyCode: string,
  status: '在馆' | '借出' | '预约保留' | '下架' | '丢失' = '在馆',
  damageFlag: '无' | '未处理' | '已处理' = '无',
): number {
  const info = db
    .prepare(
      `INSERT INTO copy (copy_code, biblio_id, location, status, damage_flag, damage_loan_id, created_at)
       VALUES (?, ?, 'A-01', ?, ?, NULL, ?)`,
    )
    .run(copyCode, biblioId, status, damageFlag, now());
  return Number(info.lastInsertRowid);
}

function seedReader(
  db: Database,
  cardNoNorm: string,
  name: string,
  readerType: ReaderTypeName = '学生',
  status: '正常' | '停用' = '正常',
): number {
  const info = db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, 'placeholder-password-hash', 0, 0, 0, NULL, ?)`,
    )
    .run(name, cardNoNorm, cardNoNorm, readerType, status, now());
  return Number(info.lastInsertRowid);
}

interface SeedLoanParams {
  biblioId: number;
  copyId: number;
  readerId: number;
  closeType?: '在借' | '已归还' | '丢失结案';
  loanDate?: string;
}

/** 直接造一条借阅记录（全量历史：在借 / 已归还 / 丢失结案）。 */
function seedLoan(db: Database, params: SeedLoanParams): number {
  const closeType = params.closeType ?? '在借';
  const closed = closeType !== '在借';
  const info = db
    .prepare(
      `INSERT INTO loan (biblio_id, copy_id, reader_id, loan_date, due_date, return_date, close_type, closed_at,
                         snap_loan_days, snap_max_renew, snap_renew_days, remaining_renew, renewed_count,
                         overdue_days_closed, created_at)
       VALUES (?, ?, ?, ?, '2026-04-09', ?, ?, ?, 30, 1, 15, ?, 0, NULL, ?)`,
    )
    .run(
      params.biblioId,
      params.copyId,
      params.readerId,
      params.loanDate ?? '2026-03-10',
      closeType === '已归还' ? '2026-03-20' : null,
      closeType,
      closed ? '2026-03-20' : null,
      closeType === '在借' ? 1 : 0,
      now(),
    );
  return Number(info.lastInsertRowid);
}

/**
 * 造一条「closing」借阅：不占用「同一副本至多一条未结借阅」的唯一索引（一律已归还），
 * 用于给某本书 / 某读者堆借出次数。
 */
function seedReturnedLoan(db: Database, biblioId: number, copyId: number, readerId: number, times: number): void {
  for (let i = 0; i < times; i += 1) {
    seedLoan(db, { biblioId, copyId, readerId, closeType: '已归还' });
  }
}

// ---------------------------------------------------------------------------
// 响应类型
// ---------------------------------------------------------------------------

interface ErrorBody {
  code: string;
  message: string;
  field?: string;
  details?: Record<string, unknown>;
}

interface BookRankItem {
  rank: number;
  title: string;
  totalCopyCount: number;
  loanCount: number;
}

interface CategoryRankItem {
  rank: number;
  categoryName: string;
  loanCount: number;
}

interface LoanRankData {
  books: BookRankItem[];
  categories: CategoryRankItem[];
}

interface StatusDistributionItem {
  status: string;
  count: number;
  ratio: string;
}

interface CategoryDistributionItem {
  categoryName: string;
  biblioCount: number;
  copyCount: number;
}

interface CollectionData {
  biblioTotal: number;
  copyTotal: number;
  inLibraryCopyCount: number;
  availableCopyCount: number;
  statusDistribution: StatusDistributionItem[];
  categoryDistribution: CategoryDistributionItem[];
}

interface ReaderActivityItem {
  rank: number;
  name: string;
  readerType: string;
  cardNoMasked: string;
  loanCount: number;
  currentLoanCount: number;
}

interface ReaderActivityData {
  items: ReaderActivityItem[];
}

const STATUS_ORDER = ['在馆', '借出', '预约保留', '下架', '丢失'];

async function fetchJson<T>(res: { statusCode: number; body: string }): Promise<T> {
  expect(res.statusCode).toBe(200);
  const body = JSON.parse(res.body) as { data: T };
  return body.data;
}

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

let env: TestEnv;

beforeEach(() => {
  setFixedNow(FIXED_DAY);
  env = createEnv();
});

afterEach(() => {
  env.close();
  setFixedNow(null);
});

describe('T-09 路由守卫与鉴权', () => {
  const REPORT_URLS = [
    '/api/admin/reports/loan-rank',
    '/api/admin/reports/collection',
    '/api/admin/reports/reader-activity',
  ];

  it('未登录访问三条报表路由一律 401 E_SESSION_EXPIRED', async () => {
    for (const url of REPORT_URLS) {
      const res = await request(env, 'GET', url);
      expect(res.statusCode).toBe(401);
      expect((JSON.parse(res.body) as ErrorBody).code).toBe('E_SESSION_EXPIRED');
    }
  });

  it('读者会话访问三条报表路由一律 403 E_FORBIDDEN（不泄露报表内容）', async () => {
    const cookie = seedReaderSessionCookie(env.db);
    for (const url of REPORT_URLS) {
      const res = await request(env, 'GET', url, { cookie });
      expect(res.statusCode).toBe(403);
      expect((JSON.parse(res.body) as ErrorBody).code).toBe('E_FORBIDDEN');
    }
  });

  it('管理员未改初始口令访问报表路由一律 403 E_MUST_CHANGE_PWD', async () => {
    const login = await adminLogin(env);
    expect(login.statusCode).toBe(200);
    const cookie = sessionCookie(login);
    for (const url of REPORT_URLS) {
      const res = await request(env, 'GET', url, { cookie });
      expect(res.statusCode).toBe(403);
      expect((JSON.parse(res.body) as ErrorBody).code).toBe('E_MUST_CHANGE_PWD');
    }
  });

  it('管理员会话可访问三条报表路由并返回 { data } 包装', async () => {
    const cookie = await readyAdminCookie(env);
    for (const url of REPORT_URLS) {
      const res = await request(env, 'GET', url, { cookie });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body) as { data: unknown };
      expect(typeof body.data).toBe('object');
      expect(body.data).not.toBeNull();
    }
  });
});

describe('T-09 表一：借阅量排行（loan-rank）', () => {
  it('空库返回空态结构 { books: [], categories: [] } 而非错误', async () => {
    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/admin/reports/loan-rank', { cookie });
    const data = await fetchJson<LoanRankData>(res);
    expect(data).toEqual({ books: [], categories: [] });
    expect(Object.keys(data).sort()).toEqual(['books', 'categories']);
  });

  it('全量历史借出次数（在借 + 已归还 + 丢失结案）、并列按名称再按编号、无借阅不列出', async () => {
    const c1 = seedCategory(env.db, 'T09排行分类A');
    const c2 = seedCategory(env.db, 'T09排行分类B');
    const c3 = seedCategory(env.db, 'T09排行分类C');
    const reader = seedReader(env.db, 'T09RANKR1', '排行读者甲');

    // b1：3 次借出（2 已归还 + 1 在借），2 个副本
    const b1 = seedBiblio(env.db, 'A书', c1);
    const b1c1 = seedCopy(env.db, b1, 'T09-RANK-B1-C1', '借出');
    seedCopy(env.db, b1, 'T09-RANK-B1-C2', '在馆');
    seedReturnedLoan(env.db, b1, b1c1, reader, 2);
    seedLoan(env.db, { biblioId: b1, copyId: b1c1, readerId: reader, closeType: '在借' });

    // b2：3 次借出（已归还），与 b1 并列 → 书名 'B书' > 'A书'，排 b1 之后
    const b2 = seedBiblio(env.db, 'B书', c1);
    const b2c1 = seedCopy(env.db, b2, 'T09-RANK-B2-C1', '在馆');
    seedReturnedLoan(env.db, b2, b2c1, reader, 3);

    // b3 / b4：同名「同书」，各 2 次借出 → 按书目编号升序，b3 在 b4 之前
    const b3 = seedBiblio(env.db, '同书', c2);
    const b3c1 = seedCopy(env.db, b3, 'T09-RANK-B3-C1', '在馆');
    seedReturnedLoan(env.db, b3, b3c1, reader, 2);
    const b4 = seedBiblio(env.db, '同书', c2);
    const b4c1 = seedCopy(env.db, b4, 'T09-RANK-B4-C1', '在馆');
    seedReturnedLoan(env.db, b4, b4c1, reader, 2);

    // b5：丢失结案 1 次
    const b5 = seedBiblio(env.db, 'C书', c2);
    const b5c1 = seedCopy(env.db, b5, 'T09-RANK-B5-C1', '丢失');
    seedLoan(env.db, { biblioId: b5, copyId: b5c1, readerId: reader, closeType: '丢失结案' });

    // b6：无借阅 → 不出现
    seedBiblio(env.db, '零借阅书', c2);
    // c3 分类无借阅 → 不出现

    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/admin/reports/loan-rank', { cookie });
    const data = await fetchJson<LoanRankData>(res);

    expect(data.books).toEqual([
      { rank: 1, title: 'A书', totalCopyCount: 2, loanCount: 3 },
      { rank: 2, title: 'B书', totalCopyCount: 1, loanCount: 3 },
      { rank: 3, title: '同书', totalCopyCount: 1, loanCount: 2 },
      { rank: 4, title: '同书', totalCopyCount: 1, loanCount: 2 },
      { rank: 5, title: 'C书', totalCopyCount: 1, loanCount: 1 },
    ]);
    expect(data.books.some((item) => item.title === '零借阅书')).toBe(false);

    // 分类：c1 = 6 次、c2 = 5 次（2+2+1）、c3 = 0（不列出）
    expect(data.categories).toEqual([
      { rank: 1, categoryName: 'T09排行分类A', loanCount: 6 },
      { rank: 2, categoryName: 'T09排行分类B', loanCount: 5 },
    ]);
    expect(data.categories.some((item) => item.categoryName === 'T09排行分类C')).toBe(false);
    void c3;
  });

  it('分类并列按分类名升序再按分类编号升序', async () => {
    const z = seedCategory(env.db, 'T09并列分类Z');
    const a = seedCategory(env.db, 'T09并列分类A');
    const reader = seedReader(env.db, 'T09RANKR2', '排行读者乙');
    for (const [cat, code] of [
      [z, 'T09-TIE-Z'],
      [a, 'T09-TIE-A'],
    ] as readonly [number, string][]) {
      const biblio = seedBiblio(env.db, `并列书目-${code}`, cat);
      const copy = seedCopy(env.db, biblio, `COPY-${code}`, '在馆');
      seedReturnedLoan(env.db, biblio, copy, reader, 2);
    }

    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/admin/reports/loan-rank', { cookie });
    const data = await fetchJson<LoanRankData>(res);

    expect(data.categories).toEqual([
      { rank: 1, categoryName: 'T09并列分类A', loanCount: 2 },
      { rank: 2, categoryName: 'T09并列分类Z', loanCount: 2 },
    ]);
  });

  it('已注销书目的历史借阅仍计入书目排行（全量历史口径，不按书目状态过滤）', async () => {
    const c1 = seedCategory(env.db, 'T09注销分类');
    const reader = seedReader(env.db, 'T09RANKR3', '排行读者丙');
    const biblio = seedBiblio(env.db, '已注销书', c1, '已注销');
    const copy = seedCopy(env.db, biblio, 'T09-DEREG-C1', '下架');
    seedReturnedLoan(env.db, biblio, copy, reader, 2);

    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/admin/reports/loan-rank', { cookie });
    const data = await fetchJson<LoanRankData>(res);

    expect(data.books).toEqual([{ rank: 1, title: '已注销书', totalCopyCount: 1, loanCount: 2 }]);
  });

  it('Top 10 在 SQL 内排序取前 10：12 本有借阅的书只返回 10 本，名次连续 1..10', async () => {
    const c1 = seedCategory(env.db, 'T09截断分类');
    const reader = seedReader(env.db, 'T09RANKR4', '排行读者丁');
    const titles: string[] = [];
    for (let i = 1; i <= 12; i += 1) {
      const title = `截断书${String(i).padStart(2, '0')}`;
      titles.push(title);
      const biblio = seedBiblio(env.db, title, c1);
      const copy = seedCopy(env.db, biblio, `T09-TRUNC-${i}`, '在馆');
      seedReturnedLoan(env.db, biblio, copy, reader, 1);
    }

    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/admin/reports/loan-rank', { cookie });
    const data = await fetchJson<LoanRankData>(res);

    expect(RANK_LIMIT).toBe(10);
    expect(data.books).toHaveLength(10);
    expect(data.books.map((item) => item.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // 借出次数全为 1 → 按书名升序取前 10（截断书01..截断书10）
    expect(data.books.map((item) => item.title)).toEqual(titles.slice(0, 10));
    expect(data.categories).toEqual([{ rank: 1, categoryName: 'T09截断分类', loanCount: 12 }]);
  });

  it('带时间区间 / 分页 / 导出查询串一律忽略（结果与不带参一致，不报错）', async () => {
    const c1 = seedCategory(env.db, 'T09查询串分类');
    const reader = seedReader(env.db, 'T09RANKR5', '排行读者戊');
    const biblio = seedBiblio(env.db, '查询串书', c1);
    const copy = seedCopy(env.db, biblio, 'T09-QUERY-C1', '在馆');
    seedReturnedLoan(env.db, biblio, copy, reader, 1);

    const cookie = await readyAdminCookie(env);
    const plain = await fetchJson<LoanRankData>(
      await request(env, 'GET', '/api/admin/reports/loan-rank', { cookie }),
    );
    const withQuery = await fetchJson<LoanRankData>(
      await request(
        env,
        'GET',
        '/api/admin/reports/loan-rank?from=2020-01-01&to=2020-01-02&limit=1&page=9&export=csv&range=all',
        { cookie },
      ),
    );
    expect(withQuery).toEqual(plain);
  });
});

describe('T-09 表二：馆藏概况与分类分布（collection）', () => {
  it('空库返回空态结构：四项 0、五种状态五行均 0 / "0.0%"、分类分布空数组', async () => {
    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/admin/reports/collection', { cookie });
    const data = await fetchJson<CollectionData>(res);

    expect(Object.keys(data).sort()).toEqual([
      'availableCopyCount',
      'biblioTotal',
      'categoryDistribution',
      'copyTotal',
      'inLibraryCopyCount',
      'statusDistribution',
    ]);
    expect(data.biblioTotal).toBe(0);
    expect(data.copyTotal).toBe(0);
    expect(data.inLibraryCopyCount).toBe(0);
    expect(data.availableCopyCount).toBe(0);
    expect(data.statusDistribution).toEqual(
      STATUS_ORDER.map((status) => ({ status, count: 0, ratio: '0.0%' })),
    );
    expect(data.categoryDistribution).toEqual([]);
  });

  it('书目总数排除已注销；副本总数含全部副本；在馆 / 可借口径；五种状态占比一位小数', async () => {
    const cNormal = seedCategory(env.db, 'T09馆藏分类正常');
    const cDereg = seedCategory(env.db, 'T09馆藏分类注销');
    const cDisabled = seedCategory(env.db, 'T09馆藏分类停用', 0);

    // 正常书目 2 本（cNormal）：7 个副本
    const b1 = seedBiblio(env.db, '馆藏书目一', cNormal);
    seedCopy(env.db, b1, 'T09-COL-1', '在馆', '无'); // 在馆：可借
    seedCopy(env.db, b1, 'T09-COL-2', '在馆', '未处理'); // 在馆：不可借（损坏未处理）
    seedCopy(env.db, b1, 'T09-COL-3', '在馆', '已处理'); // 在馆：可借（已处理）
    seedCopy(env.db, b1, 'T09-COL-4', '借出');
    seedCopy(env.db, b1, 'T09-COL-5', '预约保留');
    const b2 = seedBiblio(env.db, '馆藏书目二', cNormal);
    seedCopy(env.db, b2, 'T09-COL-6', '下架');
    seedCopy(env.db, b2, 'T09-COL-7', '丢失');

    // 已注销书目 1 本（cDereg）：1 个下架副本（注销要求全部副本下架）
    const bDereg = seedBiblio(env.db, '已注销书目', cDereg, '已注销');
    seedCopy(env.db, bDereg, 'T09-COL-8', '下架');

    // 停用分类下的正常书目 1 本：3 个副本（其在馆 / 借出计入馆藏概况，但不进分类分布）
    const bDisabled = seedBiblio(env.db, '停用分类书目', cDisabled);
    seedCopy(env.db, bDisabled, 'T09-COL-9', '在馆'); // 在馆：可借
    seedCopy(env.db, bDisabled, 'T09-COL-10', '借出');
    seedCopy(env.db, bDisabled, 'T09-COL-11', '丢失');

    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/admin/reports/collection', { cookie });
    const data = await fetchJson<CollectionData>(res);

    // 书目总数：正常 3 本（含停用分类下的正常书目），排除已注销
    expect(data.biblioTotal).toBe(3);
    // 副本总数：全部 11 个副本（含已注销书目的下架副本）
    expect(data.copyTotal).toBe(11);
    // 在馆：T09-COL-1 / 2 / 3 / 9 = 4
    expect(data.inLibraryCopyCount).toBe(4);
    // 可借：在馆且 damage_flag <> '未处理' → T09-COL-1 / 3 / 9 = 3
    expect(data.availableCopyCount).toBe(3);

    // 五种状态固定顺序，占比分母为 copyTotal=11（一位小数）
    expect(data.statusDistribution).toEqual([
      { status: '在馆', count: 4, ratio: '36.4%' },
      { status: '借出', count: 2, ratio: '18.2%' },
      { status: '预约保留', count: 1, ratio: '9.1%' },
      { status: '下架', count: 2, ratio: '18.2%' },
      { status: '丢失', count: 2, ratio: '18.2%' },
    ]);
    expect(data.statusDistribution.map((item) => item.status)).toEqual(STATUS_ORDER);
    expect(data.statusDistribution.reduce((sum, item) => sum + item.count, 0)).toBe(data.copyTotal);

    // 分类分布：只列未停用且有正常书目的分类（已注销书目不入；停用分类不入）
    // cNormal：2 本书目、7 个副本（按正常书目口径，已注销书目下架副本不计）
    expect(data.categoryDistribution).toEqual([
      { categoryName: 'T09馆藏分类正常', biblioCount: 2, copyCount: 7 },
    ]);
    expect(data.categoryDistribution.map((item) => item.categoryName)).not.toContain('T09馆藏分类注销');
    expect(data.categoryDistribution.map((item) => item.categoryName)).not.toContain('T09馆藏分类停用');
    void cDereg;
  });

  it('占比为一位小数百分数字符串：2/9 输出 "22.2%"、7/9 输出 "77.8%"', async () => {
    const c = seedCategory(env.db, 'T09占比分类');
    const b = seedBiblio(env.db, '占比书目', c);
    for (let i = 1; i <= 2; i += 1) seedCopy(env.db, b, `T09-RATIO-A${i}`, '在馆');
    for (let i = 1; i <= 7; i += 1) seedCopy(env.db, b, `T09-RATIO-B${i}`, '借出');

    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/admin/reports/collection', { cookie });
    const data = await fetchJson<CollectionData>(res);

    expect(data.copyTotal).toBe(9);
    expect(data.statusDistribution).toEqual([
      { status: '在馆', count: 2, ratio: '22.2%' },
      { status: '借出', count: 7, ratio: '77.8%' },
      { status: '预约保留', count: 0, ratio: '0.0%' },
      { status: '下架', count: 0, ratio: '0.0%' },
      { status: '丢失', count: 0, ratio: '0.0%' },
    ]);
    expect(formatRatio(2, 9)).toBe('22.2%');
    expect(formatRatio(0, 0)).toBe('0.0%');
  });

  it('分类分布按书目数降序、再按分类名升序（无数据分类不列出）', async () => {
    const small = seedCategory(env.db, 'T09分布小类');
    const big = seedCategory(env.db, 'T09分布大类');
    seedCategory(env.db, 'T09分布空类');
    seedBiblio(env.db, '小类书一', small);
    seedBiblio(env.db, '大类书一', big);
    const big2 = seedBiblio(env.db, '大类书二', big);
    seedCopy(env.db, big2, 'T09-DIST-C1', '在馆');

    const data = getCollectionReport(env.db);
    expect(data.categoryDistribution).toEqual([
      { categoryName: 'T09分布大类', biblioCount: 2, copyCount: 1 },
      { categoryName: 'T09分布小类', biblioCount: 1, copyCount: 0 },
    ]);
    expect(data.categoryDistribution.map((item) => item.categoryName)).not.toContain('T09分布空类');
  });
});

describe('T-09 表三：读者活跃度 Top 10（reader-activity）', () => {
  it('空库返回 { items: [] }，且 data 只含 items 键（无读者数 / 人均 / 类型汇总）', async () => {
    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/admin/reports/reader-activity', { cookie });
    const data = await fetchJson<ReaderActivityData>(res);

    expect(data).toEqual({ items: [] });
    expect(Object.keys(data)).toEqual(['items']);
  });

  it('借阅次数降序、并列按规范化证件号升序、含已停用读者、只列有借阅的读者、脱敏 **** + 后 4 位', async () => {
    const c = seedCategory(env.db, 'T09活跃分类');
    const biblio = seedBiblio(env.db, '活跃书目', c);
    const copyOpen = seedCopy(env.db, biblio, 'T09-ACT-C-OPEN', '借出');
    const copyClosed = seedCopy(env.db, biblio, 'T09-ACT-C-CLOSED', '在馆');

    // r1：3 次借阅（2 已归还 + 1 在借），学生，正常
    const r1 = seedReader(env.db, 'R0001', '张三', '学生', '正常');
    seedReturnedLoan(env.db, biblio, copyClosed, r1, 2);
    seedLoan(env.db, { biblioId: biblio, copyId: copyOpen, readerId: r1, closeType: '在借' });

    // r2：3 次借阅（已归还），教师，已停用 → 与 r1 并列，证件号 R0002 > R0001 排第二
    const r2 = seedReader(env.db, 'R0002', '李四', '教师', '停用');
    seedReturnedLoan(env.db, biblio, copyClosed, r2, 3);

    // r3：1 次借阅（丢失结案），其他读者，证件号恰为 4 位 → ****1234
    const r3 = seedReader(env.db, '1234', '王五', '其他读者', '正常');
    seedLoan(env.db, { biblioId: biblio, copyId: copyClosed, readerId: r3, closeType: '丢失结案' });

    // r4：无借阅 → 不列出
    seedReader(env.db, 'B999', '赵六', '学生', '正常');

    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/admin/reports/reader-activity', { cookie });
    const data = await fetchJson<ReaderActivityData>(res);

    expect(data.items).toEqual([
      {
        rank: 1,
        name: '张三',
        readerType: '学生',
        cardNoMasked: '****0001',
        loanCount: 3,
        currentLoanCount: 1,
      },
      {
        rank: 2,
        name: '李四',
        readerType: '教师',
        cardNoMasked: '****0002',
        loanCount: 3,
        currentLoanCount: 0,
      },
      {
        rank: 3,
        name: '王五',
        readerType: '其他读者',
        cardNoMasked: '****1234',
        loanCount: 1,
        currentLoanCount: 0,
      },
    ]);
    expect(data.items.some((item) => item.name === '赵六')).toBe(false);

    // 响应中不得出现未脱敏证件号；行字段名与 A-9 锁定
    expect(res.body).not.toContain('R0001');
    expect(res.body).not.toContain('R0002');
    expect(Object.keys(data.items[0]).sort()).toEqual([
      'cardNoMasked',
      'currentLoanCount',
      'loanCount',
      'name',
      'rank',
      'readerType',
    ]);
  });

  it('Top 10 截断：11 位有借阅的读者只返回 10 位，名次连续 1..10', async () => {
    const c = seedCategory(env.db, 'T09活跃截断分类');
    const biblio = seedBiblio(env.db, '活跃截断书目', c);
    const copy = seedCopy(env.db, biblio, 'T09-ACT-TRUNC', '在馆');
    for (let i = 1; i <= 11; i += 1) {
      const card = `T09CARD${String(i).padStart(2, '0')}`;
      const reader = seedReader(env.db, card, `读者${String(i).padStart(2, '0')}`);
      seedReturnedLoan(env.db, biblio, copy, reader, 1);
    }

    const cookie = await readyAdminCookie(env);
    const res = await request(env, 'GET', '/api/admin/reports/reader-activity', { cookie });
    const data = await fetchJson<ReaderActivityData>(res);

    expect(data.items).toHaveLength(10);
    expect(data.items.map((item) => item.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        // 借阅次数全为 1 → 按规范化证件号升序取前 10：T09CARD01..T09CARD10（脱敏后为 **** + 后 4 位，即 ****RD01）
    expect(data.items.map((item) => item.name)).toEqual(
      Array.from({ length: 10 }, (_, i) => `读者${String(i + 1).padStart(2, '0')}`),
    );
    expect(data.items[0].cardNoMasked).toBe('****RD01');
  });

  it('脱敏函数集中导出且恒为 **** + 后 4 位（4 位证件号输出 ****1234）', () => {
    expect(maskCardNo('R0001')).toBe('****0001');
    expect(maskCardNo('1234')).toBe('****1234');
    expect(maskCardNo('AB')).toBe('****AB');
    expect(maskCardNo('T09CARD01')).toBe('****RD01');
  });

  it('带查询串不改变结果（无时间区间 / 分页 / 导出参数）', async () => {
    const c = seedCategory(env.db, 'T09活跃查询串分类');
    const biblio = seedBiblio(env.db, '活跃查询串书目', c);
    const copy = seedCopy(env.db, biblio, 'T09-ACT-Q', '在馆');
    const reader = seedReader(env.db, 'T09QUERY1', '查询串读者');
    seedReturnedLoan(env.db, biblio, copy, reader, 1);

    const cookie = await readyAdminCookie(env);
    const plain = await fetchJson<ReaderActivityData>(
      await request(env, 'GET', '/api/admin/reports/reader-activity', { cookie }),
    );
    const withQuery = await fetchJson<ReaderActivityData>(
      await request(
        env,
        'GET',
        '/api/admin/reports/reader-activity?from=2020-01-01&to=2020-01-02&limit=1&export=xlsx',
        { cookie },
      ),
    );
    expect(withQuery).toEqual(plain);
  });
});

describe('T-09 服务层直调（不绕 HTTP）', () => {
  it('三张报表服务函数在空库上返回空态结构（与 HTTP 结果一致）', () => {
    expect(getLoanRankReport(env.db)).toEqual({ books: [], categories: [] });
    const collection = getCollectionReport(env.db);
    expect(collection.biblioTotal).toBe(0);
    expect(collection.copyTotal).toBe(0);
    expect(collection.statusDistribution).toHaveLength(5);
    expect(collection.categoryDistribution).toEqual([]);
    expect(getReaderActivityReport(env.db)).toEqual({ items: [] });
    expect(RANK_LIMIT).toBe(10);
  });
});

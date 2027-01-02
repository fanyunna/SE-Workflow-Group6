/**
 * T-04 验收测试：馆藏、分类与检索模块（REQ-06～REQ-10、NFR-06/13/15、DES-33、DES-42、DES-62、DES-79、DES-82）。
 *
 * 说明：
 * - 直接装配 `buildApp` + `registerAuthRoutes` + `registerBooksRoutes` + `registerCatalogAdminRoutes`，
 *   不经 `routes/index.ts`（该文件由 T-10 覆盖为完整装配）；
 * - 数据库用内存库 + `bootstrapDatabase` 初始化（含初始 6 个分类：文学、科技、历史、艺术、教育、其他）；
 * - 「可借副本」口径 = `status='在馆' AND damage_flag <> '未处理'`；
 *   「是否在馆」展示口径 = 存在 ≥1 个 `status='在馆'` 的副本（含损坏未处理）；
 * - 借阅 / 预约相关行由测试直接写库构造（借出、预约属 T-05 / T-07，本任务只用其存在性验证下架前置）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, type AppContext } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { closeDatabase, openDatabase, type Database } from '../../src/server/db/connection';
import { bootstrapDatabase } from '../../src/server/db/seed';
import { now, nowPlusMinutes, setFixedNow, today } from '../../src/server/domain/clock';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MINUTES,
  generateSessionToken,
  hashSessionToken,
} from '../../src/server/guards/session';
import { registerAuthRoutes } from '../../src/server/routes/auth';
import { registerBooksRoutes } from '../../src/server/routes/books';
import { registerCatalogAdminRoutes } from '../../src/server/routes/admin/catalog';
import * as catalogRepo from '../../src/server/repo/catalog';
import {
  assertCategoryAssignable,
  countAvailableCopiesOfBiblio,
  countInLibraryCopiesOfBiblio,
  getBiblioCopyStats,
  hasAvailableCopyOfBiblio,
  listAvailableCopiesOfBiblio,
} from '../../src/server/services/catalog';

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
  registerBooksRoutes(app, ctx);
  registerCatalogAdminRoutes(app, ctx);
  return {
    app,
    db,
    ctx,
    close: () => {
      closeDatabase(db);
    },
  };
}

type Method = 'GET' | 'POST' | 'PATCH';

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

async function adminLogin(env: TestEnv, username: string = ADMIN_USERNAME, password: string = ADMIN_INITIAL) {
  return env.app.inject({ method: 'POST', url: '/api/auth/admin/login', payload: { username, password } });
}

/** 取一个「已改初始口令」的管理员会话 Cookie（直接清 must_change_pwd，省去改密 scrypt 耗时）。 */
async function readyAdminCookie(env: TestEnv): Promise<string> {
  env.db.prepare('UPDATE admin_account SET must_change_pwd = 0').run();
  const res = await adminLogin(env);
  expect(res.statusCode).toBe(200);
  return sessionCookie(res);
}

/** 直接造一条「已改初始口令」的读者行（占位口令哈希，不用于登录）。 */
function seedReader(db: Database, cardNo = 'R-0001'): number {
  const info = db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES ('读者甲', ?, ?, '学生', NULL, '正常', 'placeholder-password-hash', 0, 0, 0, NULL, ?)`,
    )
    .run(cardNo, cardNo, now());
  return Number(info.lastInsertRowid);
}

/** 直接造一条读者会话并返回 Cookie 段（用于验证 admin 命名空间对读者一律 E_FORBIDDEN）。 */
function seedReaderSessionCookie(db: Database): string {
  const readerId = seedReader(db, 'R-SESSION-1');
  const token = generateSessionToken();
  db.prepare(
    `INSERT INTO session (subject_type, subject_id, token_hash, cred_version, last_active_at, expires_at)
     VALUES ('reader', ?, ?, 0, ?, ?)`,
  ).run(readerId, hashSessionToken(token), now(), nowPlusMinutes(SESSION_TTL_MINUTES));
  return `${SESSION_COOKIE_NAME}=${token}`;
}

/** 直接造一条未结借阅（`close_type='在借'`），用于验证下架前置「无未结借阅」。 */
function seedOpenLoan(db: Database, biblioId: number, copyId: number, readerId: number): void {
  db.prepare(
    `INSERT INTO loan (biblio_id, copy_id, reader_id, loan_date, due_date, return_date, close_type, closed_at,
                       snap_loan_days, snap_max_renew, snap_renew_days, remaining_renew, renewed_count,
                       overdue_days_closed, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, '在借', NULL, 30, 1, 15, 1, 0, NULL, ?)`,
  ).run(biblioId, copyId, readerId, today(), today(), now());
}

/** 直接造一条有效预约（默认排队中），用于验证下架前置「无有效预约」。 */
function seedActiveReservation(db: Database, biblioId: number, readerId: number): void {
  db.prepare(
    `INSERT INTO reservation (biblio_id, reader_id, status, created_at, snap_hold_days)
     VALUES (?, ?, '排队中', ?, 3)`,
  ).run(biblioId, readerId, now());
}

interface CategoryItem {
  id: number;
  name: string;
  enabled: boolean;
  biblioCount: number;
  activeBiblioCount: number;
}

interface CopyItem {
  id: number;
  biblioId: number;
  copyCode: string;
  location: string;
  status: string;
  damageFlag: string;
  createdAt: string;
}

interface BookItem {
  id: number;
  title: string;
  isbn: string | null;
  author: string | null;
  publisher: string | null;
  pubYear: number | null;
  categoryId: number;
  categoryName: string;
  inLibrary: boolean;
  inLibraryCopyCount: number;
  availableCopyCount: number;
  totalCopyCount: number;
  status: string;
}

interface BookDetail extends BookItem {
  summary: string | null;
  createdAt: string;
  copies: CopyItem[];
}

async function listCategoriesApi(env: TestEnv, cookie: string): Promise<CategoryItem[]> {
  const res = await request(env, 'GET', '/api/admin/categories', { cookie });
  expect(res.statusCode).toBe(200);
  return res.json().data as CategoryItem[];
}

async function categoryIdByName(env: TestEnv, cookie: string, name: string): Promise<number> {
  const found = (await listCategoriesApi(env, cookie)).find((item) => item.name === name);
  if (found === undefined) throw new Error(`初始分类缺失：${name}`);
  return found.id;
}

async function createCategoryOk(env: TestEnv, cookie: string, name: string): Promise<CategoryItem> {
  const res = await request(env, 'POST', '/api/admin/categories', { cookie, payload: { name } });
  expect(res.statusCode).toBe(201);
  return res.json().data as CategoryItem;
}

async function createBiblioOk(env: TestEnv, cookie: string, payload: Record<string, unknown>): Promise<BookDetail> {
  const res = await request(env, 'POST', '/api/admin/biblio', { cookie, payload });
  expect(res.statusCode).toBe(201);
  return res.json().data as BookDetail;
}

async function addCopyOk(
  env: TestEnv,
  cookie: string,
  biblioId: number,
  payload: { copyCode: string; location: string },
): Promise<CopyItem> {
  const res = await request(env, 'POST', `/api/admin/biblio/${biblioId}/copies`, { cookie, payload });
  expect(res.statusCode).toBe(201);
  return res.json().data as CopyItem;
}

const enc = (text: string): string => encodeURIComponent(text);

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

describe('T-04 馆藏、分类与检索模块', () => {
  let env: TestEnv;

  beforeEach(() => {
    env = createEnv();
  });

  afterEach(() => {
    env.close();
    setFixedNow(null);
  });

  // -------------------------------------------------------------------------
  // 一、访问控制（匿名白名单与管理员守卫）
  // -------------------------------------------------------------------------

  describe('访问控制', () => {
    it('匿名可访问 GET /api/books 与 GET /api/books/:id（public 命名空间白名单）', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '匿名可读之书', categoryId });

      const list = await request(env, 'GET', '/api/books');
      expect(list.statusCode).toBe(200);
      expect(Array.isArray(list.json().data)).toBe(true);
      expect(list.json().pagination).toEqual({ total: 1, page: 1, pageSize: 20 });

      const detail = await request(env, 'GET', `/api/books/${biblio.id}`);
      expect(detail.statusCode).toBe(200);
      expect(detail.json().data.title).toBe('匿名可读之书');
    });

    it('未登录访问管理端馆藏路由 → 401 E_SESSION_EXPIRED', async () => {
      const get = await request(env, 'GET', '/api/admin/categories');
      expect(get.statusCode).toBe(401);
      expect(get.json().code).toBe('E_SESSION_EXPIRED');

      const post = await request(env, 'POST', '/api/admin/biblio', { payload: { title: '书', categoryId: 1 } });
      expect(post.statusCode).toBe(401);
      expect(post.json().code).toBe('E_SESSION_EXPIRED');
    });

    it('读者会话访问管理端馆藏路由 → 403 E_FORBIDDEN（不泄露对象是否存在）', async () => {
      const readerCookie = seedReaderSessionCookie(env.db);

      const create = await request(env, 'POST', '/api/admin/biblio', {
        cookie: readerCookie,
        payload: { title: '越权', categoryId: 1 },
      });
      expect(create.statusCode).toBe(403);
      expect(create.json().code).toBe('E_FORBIDDEN');

      // 对不存在的对象与存在的对象返回同一错误，不泄露存在性（DES-81）
      const patchMissing = await request(env, 'PATCH', '/api/admin/biblio/99999', {
        cookie: readerCookie,
        payload: { title: '越权' },
      });
      expect(patchMissing.statusCode).toBe(403);
      expect(patchMissing.json().code).toBe('E_FORBIDDEN');

      const categories = await request(env, 'GET', '/api/admin/categories', { cookie: readerCookie });
      expect(categories.statusCode).toBe(403);
      expect(categories.json().code).toBe('E_FORBIDDEN');
    });

    it('未改初始口令的管理员访问管理端馆藏路由 → E_MUST_CHANGE_PWD（步 3 门槛）', async () => {
      const login = await adminLogin(env);
      expect(login.statusCode).toBe(200);
      const blocked = await request(env, 'GET', '/api/admin/categories', { cookie: sessionCookie(login) });
      expect(blocked.statusCode).not.toBe(200);
      expect(blocked.json().code).toBe('E_MUST_CHANGE_PWD');
    });
  });

  // -------------------------------------------------------------------------
  // 二、分类字典（名称唯一、停用规则）
  // -------------------------------------------------------------------------

  describe('分类字典', () => {
    it('新建分类 201 返回引用计数；列表按编号升序并包含新建项', async () => {
      const cookie = await readyAdminCookie(env);
      const res = await request(env, 'POST', '/api/admin/categories', { cookie, payload: { name: '  科幻  ' } });
      expect(res.statusCode).toBe(201);
      const created = res.json().data as CategoryItem;
      expect(created.name).toBe('科幻');
      expect(created.enabled).toBe(true);
      expect(created.biblioCount).toBe(0);
      expect(created.activeBiblioCount).toBe(0);

      const list = await listCategoriesApi(env, cookie);
      expect(list.some((item) => item.id === created.id && item.name === '科幻')).toBe(true);
      const ids = list.map((item) => item.id);
      expect([...ids].sort((a, b) => a - b)).toEqual(ids);
    });

    it('分类重名（去首尾空白后同名）→ 400 E_VALIDATION，field=name', async () => {
      const cookie = await readyAdminCookie(env);
      await createCategoryOk(env, cookie, '科幻');
      const dup = await request(env, 'POST', '/api/admin/categories', { cookie, payload: { name: ' 科幻 ' } });
      expect(dup.statusCode).toBe(400);
      expect(dup.json().code).toBe('E_VALIDATION');
      expect(dup.json().field).toBe('name');

      // 与初始分类重名同样拒绝
      const dupInitial = await request(env, 'POST', '/api/admin/categories', { cookie, payload: { name: '文学' } });
      expect(dupInitial.statusCode).toBe(400);
      expect(dupInitial.json().code).toBe('E_VALIDATION');
      expect(dupInitial.json().field).toBe('name');
    });

    it('分类名称为空 / 超长 → 400 E_VALIDATION，field=name', async () => {
      const cookie = await readyAdminCookie(env);
      const blank = await request(env, 'POST', '/api/admin/categories', { cookie, payload: { name: '   ' } });
      expect(blank.statusCode).toBe(400);
      expect(blank.json().code).toBe('E_VALIDATION');
      expect(blank.json().field).toBe('name');

      const tooLong = await request(env, 'POST', '/api/admin/categories', {
        cookie,
        payload: { name: '类'.repeat(31) },
      });
      expect(tooLong.statusCode).toBe(400);
      expect(tooLong.json().field).toBe('name');
    });

    it('改名成功；改成其他分类已用名称 → 400；PATCH /api/admin/categories/:id 等价可用', async () => {
      const cookie = await readyAdminCookie(env);
      const a = await createCategoryOk(env, cookie, '分类甲');
      const b = await createCategoryOk(env, cookie, '分类乙');

      const rename = await request(env, 'PATCH', '/api/admin/categories', {
        cookie,
        payload: { id: a.id, name: '分类甲改' },
      });
      expect(rename.statusCode).toBe(200);
      expect(rename.json().data.name).toBe('分类甲改');

      const conflict = await request(env, 'PATCH', '/api/admin/categories', {
        cookie,
        payload: { id: a.id, name: '分类乙' },
      });
      expect(conflict.statusCode).toBe(400);
      expect(conflict.json().code).toBe('E_VALIDATION');
      expect(conflict.json().field).toBe('name');

      const byPath = await request(env, 'PATCH', `/api/admin/categories/${b.id}`, {
        cookie,
        payload: { enabled: false },
      });
      expect(byPath.statusCode).toBe(200);
      expect(byPath.json().data.enabled).toBe(false);

      // 名称与启停都未变化：幂等成功
      const idempotent = await request(env, 'PATCH', `/api/admin/categories/${b.id}`, {
        cookie,
        payload: { name: '分类乙', enabled: false },
      });
      expect(idempotent.statusCode).toBe(200);
    });

    it('未提供 name 与 enabled → 400 E_VALIDATION；分类不存在 → 404 E_NOT_FOUND', async () => {
      const cookie = await readyAdminCookie(env);
      const cat = await createCategoryOk(env, cookie, '分类丙');

      const empty = await request(env, 'PATCH', '/api/admin/categories', { cookie, payload: { id: cat.id } });
      expect(empty.statusCode).toBe(400);
      expect(empty.json().code).toBe('E_VALIDATION');

      const missing = await request(env, 'PATCH', '/api/admin/categories', {
        cookie,
        payload: { id: 99999, enabled: false },
      });
      expect(missing.statusCode).toBe(404);
      expect(missing.json().code).toBe('E_NOT_FOUND');
    });

    it('停用分类不可分配给新书目；既有归属保留（可继续编辑与检索命中）', async () => {
      const cookie = await readyAdminCookie(env);
      const cat = await createCategoryOk(env, cookie, '停用测试');
      const biblio = await createBiblioOk(env, cookie, { title: '既有归属之书', categoryId: cat.id });

      const disable = await request(env, 'PATCH', '/api/admin/categories', {
        cookie,
        payload: { id: cat.id, enabled: false },
      });
      expect(disable.statusCode).toBe(200);
      expect(disable.json().data.enabled).toBe(false);
      expect(disable.json().data.biblioCount).toBe(1);
      expect(disable.json().data.activeBiblioCount).toBe(1);

      // 新书目不可使用停用分类
      const fresh = await request(env, 'POST', '/api/admin/biblio', {
        cookie,
        payload: { title: '新书', categoryId: cat.id },
      });
      expect(fresh.statusCode).toBe(400);
      expect(fresh.json().code).toBe('E_VALIDATION');
      expect(fresh.json().field).toBe('categoryId');

      // 既有归属：编辑其他字段保持原分类允许
      const keep = await request(env, 'PATCH', `/api/admin/biblio/${biblio.id}`, {
        cookie,
        payload: { title: '既有归属之书（改）' },
      });
      expect(keep.statusCode).toBe(200);
      expect(keep.json().data.categoryId).toBe(cat.id);

      // 显式保持原分类同样允许
      const same = await request(env, 'PATCH', `/api/admin/biblio/${biblio.id}`, {
        cookie,
        payload: { categoryId: cat.id },
      });
      expect(same.statusCode).toBe(200);
      expect(same.json().data.categoryId).toBe(cat.id);

      // 检索仍可按停用分类命中（按分类筛选与关键字均可）
      const byCategory = await request(env, 'GET', `/api/books?categoryId=${cat.id}`);
      expect(byCategory.statusCode).toBe(200);
      expect(byCategory.json().data.map((item: BookItem) => item.id)).toEqual([biblio.id]);
      expect(byCategory.json().data[0].categoryName).toBe('停用测试');

      const byKeyword = await request(env, 'GET', `/api/books?keyword=${enc('既有归属之书')}`);
      expect(byKeyword.json().data.map((item: BookItem) => item.id)).toEqual([biblio.id]);

      // 改为其他启用分类允许；再改回停用分类不允许（此时不是既有归属）
      const other = await createCategoryOk(env, cookie, '启用分类');
      const move = await request(env, 'PATCH', `/api/admin/biblio/${biblio.id}`, {
        cookie,
        payload: { categoryId: other.id },
      });
      expect(move.statusCode).toBe(200);
      expect(move.json().data.categoryId).toBe(other.id);

      const back = await request(env, 'PATCH', `/api/admin/biblio/${biblio.id}`, {
        cookie,
        payload: { categoryId: cat.id },
      });
      expect(back.statusCode).toBe(400);
      expect(back.json().code).toBe('E_VALIDATION');
      expect(back.json().field).toBe('categoryId');
    });
  });

  // -------------------------------------------------------------------------
  // 三、书目维护（新建 / 编辑）
  // -------------------------------------------------------------------------

  describe('书目维护', () => {
    it('新建书目：最小字段 201，状态固定正常，忽略请求中的 status / createdAt / id', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const res = await request(env, 'POST', '/api/admin/biblio', {
        cookie,
        payload: {
          title: ' 三体 ',
          categoryId,
          status: '已注销',
          createdAt: '1999-01-01T00:00:00.000Z',
          id: 777,
        },
      });
      expect(res.statusCode).toBe(201);
      const data = res.json().data as BookDetail;
      expect(data.id).not.toBe(777);
      expect(data.title).toBe('三体');
      expect(data.status).toBe('正常');
      expect(data.createdAt).not.toBe('1999-01-01T00:00:00.000Z');
      expect(data.copies).toEqual([]);
      expect(data.inLibrary).toBe(false);
      expect(data.inLibraryCopyCount).toBe(0);
      expect(data.availableCopyCount).toBe(0);
      expect(data.totalCopyCount).toBe(0);
      expect(data.categoryId).toBe(categoryId);
      expect(data.categoryName).toBe('文学');
      expect(data.isbn).toBeNull();
      expect(data.author).toBeNull();
      expect(data.publisher).toBeNull();
      expect(data.pubYear).toBeNull();
      expect(data.summary).toBeNull();
    });

    it('新建书目：全字段透传；ISBN 不唯一（同 ISBN 第二本同样 201）', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const payload = {
        title: '深入理解计算机系统',
        isbn: '978-7-111',
        author: 'Randal',
        publisher: '机械工业出版社',
        pubYear: 2016,
        summary: '简介文本',
        categoryId,
      };
      const first = await request(env, 'POST', '/api/admin/biblio', { cookie, payload });
      expect(first.statusCode).toBe(201);
      const data = first.json().data as BookDetail;
      expect(data.isbn).toBe('978-7-111');
      expect(data.author).toBe('Randal');
      expect(data.publisher).toBe('机械工业出版社');
      expect(data.pubYear).toBe(2016);
      expect(data.summary).toBe('简介文本');

      const second = await request(env, 'POST', '/api/admin/biblio', {
        cookie,
        payload: { ...payload, title: '同 ISBN 第二本' },
      });
      expect(second.statusCode).toBe(201);
      expect(second.json().data.isbn).toBe('978-7-111');
    });

    it('新建书目校验：书名缺失 / 书名超长 / 分类不存在 / 出版年越界', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');

      const noTitle = await request(env, 'POST', '/api/admin/biblio', { cookie, payload: { categoryId } });
      expect(noTitle.statusCode).toBe(400);
      expect(noTitle.json().code).toBe('E_VALIDATION');
      expect(noTitle.json().field).toBe('title');

      const longTitle = await request(env, 'POST', '/api/admin/biblio', {
        cookie,
        payload: { title: '书'.repeat(201), categoryId },
      });
      expect(longTitle.statusCode).toBe(400);
      expect(longTitle.json().code).toBe('E_VALIDATION');
      expect(longTitle.json().field).toBe('title');

      const badCategory = await request(env, 'POST', '/api/admin/biblio', {
        cookie,
        payload: { title: '书', categoryId: 99999 },
      });
      expect(badCategory.statusCode).toBe(400);
      expect(badCategory.json().code).toBe('E_VALIDATION');
      expect(badCategory.json().field).toBe('categoryId');

      const badYear = await request(env, 'POST', '/api/admin/biblio', {
        cookie,
        payload: { title: '书', categoryId, pubYear: 999 },
      });
      expect(badYear.statusCode).toBe(400);
      expect(badYear.json().code).toBe('E_VALIDATION');
      expect(badYear.json().field).toBe('pubYear');
    });

    it('编辑书目：部分更新语义、可空字段传 null 清空、未提供字段保持', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, {
        title: '原书名',
        isbn: 'ISBN-1',
        author: '作者甲',
        pubYear: 2001,
        categoryId,
      });

      const res = await request(env, 'PATCH', `/api/admin/biblio/${biblio.id}`, {
        cookie,
        payload: { title: '新书名', isbn: null },
      });
      expect(res.statusCode).toBe(200);
      const data = res.json().data as BookDetail;
      expect(data.title).toBe('新书名');
      expect(data.isbn).toBeNull();
      expect(data.author).toBe('作者甲');
      expect(data.pubYear).toBe(2001);
      expect(data.categoryId).toBe(categoryId);
      expect(data.status).toBe('正常');

      // 空串同样清空可空字段；snake_case 别名可用
      const cleared = await request(env, 'PATCH', `/api/admin/biblio/${biblio.id}`, {
        cookie,
        payload: { author: '   ', pub_year: 2020 },
      });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().data.author).toBeNull();
      expect(cleared.json().data.pubYear).toBe(2020);
    });

    it('编辑不存在的书目 → 404 E_NOT_FOUND；:id 非正整数 → 404 E_NOT_FOUND', async () => {
      const cookie = await readyAdminCookie(env);

      const missing = await request(env, 'PATCH', '/api/admin/biblio/99999', {
        cookie,
        payload: { title: '改' },
      });
      expect(missing.statusCode).toBe(404);
      expect(missing.json().code).toBe('E_NOT_FOUND');

      const nonNumeric = await request(env, 'PATCH', '/api/admin/biblio/abc', {
        cookie,
        payload: { title: '改' },
      });
      expect(nonNumeric.statusCode).toBe(404);
      expect(nonNumeric.json().code).toBe('E_NOT_FOUND');

      const zero = await request(env, 'PATCH', '/api/admin/biblio/0', {
        cookie,
        payload: { title: '改' },
      });
      expect(zero.statusCode).toBe(404);
      expect(zero.json().code).toBe('E_NOT_FOUND');
    });
  });

  // -------------------------------------------------------------------------
  // 四、副本登记与状态迁移（REQ-08）
  // -------------------------------------------------------------------------

  describe('副本登记与状态迁移', () => {
    it('登记副本 201：状态固定「在馆」、损坏标记固定「无」（忽略请求传入的 status / damageFlag）', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '副本之书', categoryId });

      const res = await request(env, 'POST', `/api/admin/biblio/${biblio.id}/copies`, {
        cookie,
        payload: { copyCode: 'CP-001', location: 'A区1架', status: '丢失', damageFlag: '已处理' },
      });
      expect(res.statusCode).toBe(201);
      const copy = res.json().data as CopyItem;
      expect(copy.biblioId).toBe(biblio.id);
      expect(copy.copyCode).toBe('CP-001');
      expect(copy.location).toBe('A区1架');
      expect(copy.status).toBe('在馆');
      expect(copy.damageFlag).toBe('无');
      expect(copy.createdAt).toBeTruthy();
    });

    it('副本编号全局唯一：同书目重复与本任务跨书目重复 → 409 E_DUPLICATE_COPY，field=copyCode', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '唯一性之书', categoryId });
      const biblio2 = await createBiblioOk(env, cookie, { title: '唯一性之书二', categoryId });

      await addCopyOk(env, cookie, biblio.id, { copyCode: 'CP-DUP', location: 'A区' });

      const sameBiblio = await request(env, 'POST', `/api/admin/biblio/${biblio.id}/copies`, {
        cookie,
        payload: { copyCode: 'CP-DUP', location: 'B区' },
      });
      expect(sameBiblio.statusCode).toBe(409);
      expect(sameBiblio.json().code).toBe('E_DUPLICATE_COPY');
      expect(sameBiblio.json().field).toBe('copyCode');

      const otherBiblio = await request(env, 'POST', `/api/admin/biblio/${biblio2.id}/copies`, {
        cookie,
        payload: { copyCode: 'CP-DUP', location: 'B区' },
      });
      expect(otherBiblio.statusCode).toBe(409);
      expect(otherBiblio.json().code).toBe('E_DUPLICATE_COPY');
      expect(otherBiblio.json().field).toBe('copyCode');
    });

    it('登记副本缺少副本编号 / 馆藏位置 → 400 E_VALIDATION', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '校验之书', categoryId });

      const noCode = await request(env, 'POST', `/api/admin/biblio/${biblio.id}/copies`, {
        cookie,
        payload: { location: 'A区' },
      });
      expect(noCode.statusCode).toBe(400);
      expect(noCode.json().code).toBe('E_VALIDATION');
      expect(noCode.json().field).toBe('copyCode');

      const noLocation = await request(env, 'POST', `/api/admin/biblio/${biblio.id}/copies`, {
        cookie,
        payload: { copyCode: 'CP-NOLOC' },
      });
      expect(noLocation.statusCode).toBe(400);
      expect(noLocation.json().code).toBe('E_VALIDATION');
      expect(noLocation.json().field).toBe('location');
    });

    it('修改馆藏位置 200：只改位置，不改状态与损坏标记', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '位置之书', categoryId });
      const copy = await addCopyOk(env, cookie, biblio.id, { copyCode: 'CP-LOC', location: 'A区1架' });

      env.db.prepare('UPDATE copy SET damage_flag = ? WHERE id = ?').run('未处理', copy.id);

      const res = await request(env, 'PATCH', `/api/admin/copies/${copy.id}`, {
        cookie,
        payload: { location: 'B区2架', status: '下架', damageFlag: '无' },
      });
      expect(res.statusCode).toBe(200);
      const data = res.json().data as CopyItem;
      expect(data.location).toBe('B区2架');
      expect(data.status).toBe('在馆');
      expect(data.damageFlag).toBe('未处理');

      const missing = await request(env, 'PATCH', '/api/admin/copies/99999', {
        cookie,
        payload: { location: 'C区' },
      });
      expect(missing.statusCode).toBe(404);
      expect(missing.json().code).toBe('E_NOT_FOUND');
    });

    it('状态迁移：在馆→下架、下架→在馆 均 200；借出 / 预约保留 / 丢失 目标与表外迁移一律 409 E_INVALID_STATE', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '迁移之书', categoryId });
      const copy = await addCopyOk(env, cookie, biblio.id, { copyCode: 'CP-T1', location: 'A区' });

      for (const badTarget of ['借出', '预约保留', '丢失']) {
        const res = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
          cookie,
          payload: { status: badTarget },
        });
        expect(res.statusCode).toBe(409);
        expect(res.json().code).toBe('E_INVALID_STATE');
      }

      const off = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
        cookie,
        payload: { status: '下架' },
      });
      expect(off.statusCode).toBe(200);
      expect(off.json().data).toMatchObject({ id: copy.id, status: '下架', fromStatus: '在馆', changed: true });

      // 表外迁移：下架→下架
      const offAgain = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
        cookie,
        payload: { status: '下架' },
      });
      expect(offAgain.statusCode).toBe(409);
      expect(offAgain.json().code).toBe('E_INVALID_STATE');

      const on = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
        cookie,
        payload: { status: '在馆' },
      });
      expect(on.statusCode).toBe(200);
      expect(on.json().data).toMatchObject({ status: '在馆', fromStatus: '下架', changed: true });

      // 表外迁移：在馆→在馆
      const onAgain = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
        cookie,
        payload: { status: '在馆' },
      });
      expect(onAgain.statusCode).toBe(409);
      expect(onAgain.json().code).toBe('E_INVALID_STATE');

      // 目标状态非法 → 400 E_VALIDATION（不属五态之一）
      const bogus = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
        cookie,
        payload: { status: '已报废' },
      });
      expect(bogus.statusCode).toBe(400);
      expect(bogus.json().code).toBe('E_VALIDATION');
      expect(bogus.json().field).toBe('status');

      // 副本不存在 / 非正整数 id → 404
      const missing = await request(env, 'POST', '/api/admin/copies/99999/status', {
        cookie,
        payload: { status: '下架' },
      });
      expect(missing.statusCode).toBe(404);
      expect(missing.json().code).toBe('E_NOT_FOUND');

      const nonNumeric = await request(env, 'POST', '/api/admin/copies/xyz/status', {
        cookie,
        payload: { status: '下架' },
      });
      expect(nonNumeric.statusCode).toBe(404);
      expect(nonNumeric.json().code).toBe('E_NOT_FOUND');
    });

    it('预约保留副本不得直接改回在馆或改为下架 → 409 E_INVALID_STATE；丢失副本可找回为在馆、不可下架', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '预约保留之书', categoryId });
      const copy = await addCopyOk(env, cookie, biblio.id, { copyCode: 'CP-R1', location: 'A区' });
      env.db.prepare('UPDATE copy SET status = ? WHERE id = ?').run('预约保留', copy.id);

      for (const target of ['在馆', '下架']) {
        const res = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
          cookie,
          payload: { status: target },
        });
        expect(res.statusCode).toBe(409);
        expect(res.json().code).toBe('E_INVALID_STATE');
      }
      // 状态未被改动
      expect((catalogRepo.findCopyById(env.db, copy.id) as { status: string }).status).toBe('预约保留');

      // 丢失副本：找回（丢失→在馆）允许；丢失→下架 表外迁移拒绝
      env.db.prepare('UPDATE copy SET status = ? WHERE id = ?').run('丢失', copy.id);
      const toOff = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
        cookie,
        payload: { status: '下架' },
      });
      expect(toOff.statusCode).toBe(409);
      expect(toOff.json().code).toBe('E_INVALID_STATE');

      const found = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
        cookie,
        payload: { status: '在馆' },
      });
      expect(found.statusCode).toBe(200);
      expect(found.json().data).toMatchObject({ status: '在馆', fromStatus: '丢失', changed: true });
    });

    it('下架前置：存在未结借阅 → 409 E_INVALID_STATE（OPEN_LOAN_EXISTS）', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '未结借阅之书', categoryId });
      const readerId = seedReader(env.db, 'R-LOAN-1');

      // 借出副本直接下架：表外迁移（借出→下架）拒绝
      const borrowed = await addCopyOk(env, cookie, biblio.id, { copyCode: 'CP-L1', location: 'A区' });
      env.db.prepare('UPDATE copy SET status = ? WHERE id = ?').run('借出', borrowed.id);
      seedOpenLoan(env.db, biblio.id, borrowed.id, readerId);
      const direct = await request(env, 'POST', `/api/admin/copies/${borrowed.id}/status`, {
        cookie,
        payload: { status: '下架' },
      });
      expect(direct.statusCode).toBe(409);
      expect(direct.json().code).toBe('E_INVALID_STATE');

      // 状记仍为「在馆」但存在未结借阅（数据漂移场景）：命中下架前置校验 OPEN_LOAN_EXISTS
      const drifted = await addCopyOk(env, cookie, biblio.id, { copyCode: 'CP-L2', location: 'A区' });
      seedOpenLoan(env.db, biblio.id, drifted.id, readerId);
      const blocked = await request(env, 'POST', `/api/admin/copies/${drifted.id}/status`, {
        cookie,
        payload: { status: '下架' },
      });
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().code).toBe('E_INVALID_STATE');
      expect(blocked.json().details?.reason).toBe('OPEN_LOAN_EXISTS');

      // 结案借阅后可下架
      env.db
        .prepare('UPDATE loan SET close_type = ?, closed_at = ?, return_date = ? WHERE copy_id = ? AND close_type = ?')
        .run('已归还', today(), today(), drifted.id, '在借');
      const ok = await request(env, 'POST', `/api/admin/copies/${drifted.id}/status`, {
        cookie,
        payload: { status: '下架' },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().data.status).toBe('下架');
    });

    it('下架前置：书目存在有效预约 → 409 E_INVALID_STATE（ACTIVE_RESERVATION_EXISTS）；预约终态后可下架', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '有效预约之书', categoryId });
      const copy = await addCopyOk(env, cookie, biblio.id, { copyCode: 'CP-RSV1', location: 'A区' });
      const readerId = seedReader(env.db, 'R-RSV-1');
      seedActiveReservation(env.db, biblio.id, readerId);

      const blocked = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
        cookie,
        payload: { status: '下架' },
      });
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().code).toBe('E_INVALID_STATE');
      expect(blocked.json().details?.reason).toBe('ACTIVE_RESERVATION_EXISTS');

      // 已到书待取（锁定在该副本上）同样视为有效预约
      env.db
        .prepare('UPDATE reservation SET status = ?, ready_date = ?, hold_deadline = ?, locked_copy_id = ? WHERE biblio_id = ?')
        .run('已到书待取', today(), today(), copy.id, biblio.id);
      const blockedByLocked = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
        cookie,
        payload: { status: '下架' },
      });
      expect(blockedByLocked.statusCode).toBe(409);
      expect(blockedByLocked.json().code).toBe('E_INVALID_STATE');

      // 预约取消（终态）后可下架
      env.db
        .prepare('UPDATE reservation SET status = ?, terminal_reason = ?, locked_copy_id = NULL WHERE biblio_id = ?')
        .run('已取消', '管理员取消', biblio.id);
      const ok = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
        cookie,
        payload: { status: '下架' },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().data.status).toBe('下架');
    });
  });

  // -------------------------------------------------------------------------
  // 五、注销 / 恢复
  // -------------------------------------------------------------------------

  describe('书目注销与恢复', () => {
    it('未全部下架不可注销；全部下架后可注销且幂等；已注销不可再登记副本；恢复可逆', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '待注销之书', categoryId });
      const copy = await addCopyOk(env, cookie, biblio.id, { copyCode: 'XJ-001', location: 'A区1架' });

      const blocked = await request(env, 'POST', `/api/admin/biblio/${biblio.id}/deregister`, { cookie });
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().code).toBe('E_INVALID_STATE');

      const shelve = await request(env, 'POST', `/api/admin/copies/${copy.id}/status`, {
        cookie,
        payload: { status: '下架' },
      });
      expect(shelve.statusCode).toBe(200);

      const done = await request(env, 'POST', `/api/admin/biblio/${biblio.id}/deregister`, { cookie });
      expect(done.statusCode).toBe(200);
      expect(done.json().data).toMatchObject({
        id: biblio.id,
        status: '已注销',
        changed: true,
        totalCopyCount: 1,
        nonShelvedCopyCount: 0,
      });

      const again = await request(env, 'POST', `/api/admin/biblio/${biblio.id}/deregister`, { cookie });
      expect(again.statusCode).toBe(200);
      expect(again.json().data.changed).toBe(false);

      // 已注销书目不可再登记副本
      const addAfter = await request(env, 'POST', `/api/admin/biblio/${biblio.id}/copies`, {
        cookie,
        payload: { copyCode: 'XJ-002', location: 'A区1架' },
      });
      expect(addAfter.statusCode).toBe(409);
      expect(addAfter.json().code).toBe('E_INVALID_STATE');

      // 已注销不出检索结果，但详情仍可取
      const list = await request(env, 'GET', `/api/books?keyword=${enc('待注销之书')}`);
      expect(list.statusCode).toBe(200);
      expect(list.json().data.some((item: BookItem) => item.id === biblio.id)).toBe(false);
      const detail = await request(env, 'GET', `/api/books/${biblio.id}`);
      expect(detail.statusCode).toBe(200);
      expect(detail.json().data.status).toBe('已注销');
      expect(detail.json().data.copies).toHaveLength(1);

      // 恢复后重新进入检索
      const restored = await request(env, 'POST', `/api/admin/biblio/${biblio.id}/restore`, { cookie });
      expect(restored.statusCode).toBe(200);
      expect(restored.json().data).toMatchObject({ id: biblio.id, status: '正常', changed: true });

      const restoredAgain = await request(env, 'POST', `/api/admin/biblio/${biblio.id}/restore`, { cookie });
      expect(restoredAgain.statusCode).toBe(200);
      expect(restoredAgain.json().data.changed).toBe(false);

      const listBack = await request(env, 'GET', `/api/books?keyword=${enc('待注销之书')}`);
      expect(listBack.json().data.some((item: BookItem) => item.id === biblio.id)).toBe(true);
    });

    it('无副本的书目可直接注销；注销 / 恢复不存在的书目 → 404 E_NOT_FOUND', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '无副本可注销', categoryId });

      const done = await request(env, 'POST', `/api/admin/biblio/${biblio.id}/deregister`, { cookie });
      expect(done.statusCode).toBe(200);
      expect(done.json().data).toMatchObject({ status: '已注销', changed: true, totalCopyCount: 0 });

      const missingOff = await request(env, 'POST', '/api/admin/biblio/99999/deregister', { cookie });
      expect(missingOff.statusCode).toBe(404);
      expect(missingOff.json().code).toBe('E_NOT_FOUND');

      const missingOn = await request(env, 'POST', '/api/admin/biblio/99999/restore', { cookie });
      expect(missingOn.statusCode).toBe(404);
      expect(missingOn.json().code).toBe('E_NOT_FOUND');
    });
  });

  // -------------------------------------------------------------------------
  // 六、检索与详情
  // -------------------------------------------------------------------------

  describe('检索与详情', () => {
    it('列表：默认每页 20、排除已注销、title ASC 再 id ASC、分页元信息', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const b = await createBiblioOk(env, cookie, { title: 'B 检索书', categoryId });
      const a1 = await createBiblioOk(env, cookie, { title: 'A 检索书', categoryId });
      const a2 = await createBiblioOk(env, cookie, { title: 'A 检索书', categoryId });
      const c = await createBiblioOk(env, cookie, { title: 'C 检索书', categoryId });

      const dereg = await request(env, 'POST', `/api/admin/biblio/${c.id}/deregister`, { cookie });
      expect(dereg.statusCode).toBe(200);

      const res = await request(env, 'GET', `/api/books?keyword=${enc('检索书')}`);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.pagination).toEqual({ total: 3, page: 1, pageSize: 20 });
      expect(body.data.map((item: BookItem) => item.id)).toEqual([a1.id, a2.id, b.id]);
    });

    it('筛选：分类、关键字（书名 / 作者 / ISBN、不区分大小写）', async () => {
      const cookie = await readyAdminCookie(env);
      const lit = await categoryIdByName(env, cookie, '文学');
      const sci = await categoryIdByName(env, cookie, '科技');
      const b1 = await createBiblioOk(env, cookie, {
        title: '红楼梦',
        author: '曹雪芹',
        isbn: 'ISBN-RED-1',
        categoryId: lit,
      });
      const b2 = await createBiblioOk(env, cookie, {
        title: 'Python 编程',
        author: 'Guido',
        isbn: 'ISBN-PY-2',
        categoryId: sci,
      });

      const byCategory = await request(env, 'GET', `/api/books?categoryId=${sci}`);
      expect(byCategory.statusCode).toBe(200);
      expect(byCategory.json().data.map((item: BookItem) => item.id)).toEqual([b2.id]);
      expect(byCategory.json().data[0].categoryName).toBe('科技');

      const byAuthor = await request(env, 'GET', `/api/books?keyword=${enc('曹雪芹')}`);
      expect(byAuthor.json().data.map((item: BookItem) => item.id)).toEqual([b1.id]);

      const byIsbnLower = await request(env, 'GET', `/api/books?keyword=${enc('isbn-py-2')}`);
      expect(byIsbnLower.json().data.map((item: BookItem) => item.id)).toEqual([b2.id]);

      const byTitleLower = await request(env, 'GET', `/api/books?keyword=${enc('python')}`);
      expect(byTitleLower.json().data.map((item: BookItem) => item.id)).toEqual([b2.id]);

      const none = await request(env, 'GET', `/api/books?keyword=${enc('不存在的关键字')}`);
      expect(none.json().data).toEqual([]);
      expect(none.json().pagination.total).toBe(0);
    });

    it('关键字通配符转义：% 与 _ 按字面匹配', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      await createBiblioOk(env, cookie, { title: '普通书名', categoryId });
      const percent = await createBiblioOk(env, cookie, { title: '百分百 100% 指南', categoryId });
      const underscore = await createBiblioOk(env, cookie, { title: 'file_name 手册', categoryId });

      const p = await request(env, 'GET', `/api/books?keyword=${enc('%')}`);
      expect(p.statusCode).toBe(200);
      expect(p.json().data.map((item: BookItem) => item.id)).toEqual([percent.id]);

      const u = await request(env, 'GET', `/api/books?keyword=${enc('_')}`);
      expect(u.statusCode).toBe(200);
      expect(u.json().data.map((item: BookItem) => item.id)).toEqual([underscore.id]);
    });

    it('在馆状态筛选（onlyAvailable）：可借副本口径；唯一在馆副本损坏未处理时仍显示在馆但可借副本数为 0', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');

      const available = await createBiblioOk(env, cookie, { title: '筛选-可借', categoryId });
      await addCopyOk(env, cookie, available.id, { copyCode: 'SF-001', location: 'A区' });

      const damaged = await createBiblioOk(env, cookie, { title: '筛选-损坏未处理', categoryId });
      const damagedCopy = await addCopyOk(env, cookie, damaged.id, { copyCode: 'SF-002', location: 'A区' });
      env.db.prepare('UPDATE copy SET damage_flag = ? WHERE id = ?').run('未处理', damagedCopy.id);

      const borrowed = await createBiblioOk(env, cookie, { title: '筛选-全部借出', categoryId });
      const borrowedCopy = await addCopyOk(env, cookie, borrowed.id, { copyCode: 'SF-003', location: 'A区' });
      env.db.prepare('UPDATE copy SET status = ? WHERE id = ?').run('借出', borrowedCopy.id);

      const filtered = await request(env, 'GET', `/api/books?keyword=${enc('筛选-')}&onlyAvailable=true`);
      expect(filtered.statusCode).toBe(200);
      expect(filtered.json().data.map((item: BookItem) => item.id)).toEqual([available.id]);

      // onlyAvailable=false 与缺省等价
      const all = await request(env, 'GET', `/api/books?keyword=${enc('筛选-')}&onlyAvailable=false`);
      expect(all.statusCode).toBe(200);
      expect(all.json().pagination.total).toBe(3);

      const damagedItem = all.json().data.find((item: BookItem) => item.id === damaged.id) as BookItem;
      expect(damagedItem.inLibrary).toBe(true);
      expect(damagedItem.inLibraryCopyCount).toBe(1);
      expect(damagedItem.availableCopyCount).toBe(0);
      expect(damagedItem.totalCopyCount).toBe(1);

      const borrowedItem = all.json().data.find((item: BookItem) => item.id === borrowed.id) as BookItem;
      expect(borrowedItem.inLibrary).toBe(false);
      expect(borrowedItem.inLibraryCopyCount).toBe(0);
      expect(borrowedItem.availableCopyCount).toBe(0);
      expect(borrowedItem.totalCopyCount).toBe(1);
    });

    it('分页：pageSize=1 翻页；非法 page / pageSize / categoryId → 400 E_VALIDATION', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const first = await createBiblioOk(env, cookie, { title: '分页书 1', categoryId });
      const second = await createBiblioOk(env, cookie, { title: '分页书 2', categoryId });
      const third = await createBiblioOk(env, cookie, { title: '分页书 3', categoryId });

      const page1 = await request(env, 'GET', `/api/books?keyword=${enc('分页书')}&pageSize=1`);
      expect(page1.statusCode).toBe(200);
      expect(page1.json().pagination).toEqual({ total: 3, page: 1, pageSize: 1 });
      expect(page1.json().data.map((item: BookItem) => item.id)).toEqual([first.id]);

      const page2 = await request(env, 'GET', `/api/books?keyword=${enc('分页书')}&pageSize=1&page=2`);
      expect(page2.json().pagination).toEqual({ total: 3, page: 2, pageSize: 1 });
      expect(page2.json().data.map((item: BookItem) => item.id)).toEqual([second.id]);

      const page3 = await request(env, 'GET', `/api/books?keyword=${enc('分页书')}&pageSize=1&page=3`);
      expect(page3.json().data.map((item: BookItem) => item.id)).toEqual([third.id]);

      const pageBeyond = await request(env, 'GET', `/api/books?keyword=${enc('分页书')}&pageSize=1&page=9`);
      expect(pageBeyond.statusCode).toBe(200);
      expect(pageBeyond.json().data).toEqual([]);
      expect(pageBeyond.json().pagination).toEqual({ total: 3, page: 9, pageSize: 1 });

      const overLimit = await request(env, 'GET', '/api/books?pageSize=101');
      expect(overLimit.statusCode).toBe(400);
      expect(overLimit.json().code).toBe('E_VALIDATION');
      expect(overLimit.json().field).toBe('pageSize');

      const zeroPage = await request(env, 'GET', '/api/books?page=0');
      expect(zeroPage.statusCode).toBe(400);
      expect(zeroPage.json().code).toBe('E_VALIDATION');
      expect(zeroPage.json().field).toBe('page');

      const badCategory = await request(env, 'GET', '/api/books?categoryId=abc');
      expect(badCategory.statusCode).toBe(400);
      expect(badCategory.json().code).toBe('E_VALIDATION');
      expect(badCategory.json().field).toBe('categoryId');
    });

    it('详情：副本清单（按副本编号升序）与计数口径；不返回任何读者信息', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '详情之书', categoryId });
      const copyA = await addCopyOk(env, cookie, biblio.id, { copyCode: 'DT-002', location: 'B区' });
      const copyB = await addCopyOk(env, cookie, biblio.id, { copyCode: 'DT-001', location: 'A区' });

      // 造一个读者与一条未结借阅（借出 DT-001）
      const readerId = seedReader(env.db, 'R-SECRET-9');
      env.db.prepare('UPDATE copy SET status = ? WHERE id = ?').run('借出', copyB.id);
      seedOpenLoan(env.db, biblio.id, copyB.id, readerId);

      const res = await request(env, 'GET', `/api/books/${biblio.id}`);
      expect(res.statusCode).toBe(200);
      const data = res.json().data as BookDetail;
      expect(data.id).toBe(biblio.id);
      expect(data.title).toBe('详情之书');
      expect(data.copies.map((item) => item.copyCode)).toEqual(['DT-001', 'DT-002']);
      expect(data.copies.find((item) => item.id === copyA.id)?.status).toBe('在馆');
      expect(data.copies.find((item) => item.id === copyB.id)?.status).toBe('借出');
      expect(data.inLibrary).toBe(true);
      expect(data.inLibraryCopyCount).toBe(1);
      expect(data.availableCopyCount).toBe(1);
      expect(data.totalCopyCount).toBe(2);

      // 不泄露任何读者信息：正文不得出现读者姓名、读者证号与读者相关字段名
      const raw = res.body;
      expect(raw).not.toContain('读者甲');
      expect(raw).not.toContain('R-SECRET-9');
      expect(raw).not.toContain('readerId');
      expect(raw).not.toContain('cardNo');
      expect(raw).not.toContain('password');
    });

    it('详情 404：书目不存在 / :id 非正整数', async () => {
      const missing = await request(env, 'GET', '/api/books/99999');
      expect(missing.statusCode).toBe(404);
      expect(missing.json().code).toBe('E_NOT_FOUND');

      const nonNumeric = await request(env, 'GET', '/api/books/abc');
      expect(nonNumeric.statusCode).toBe(404);
      expect(nonNumeric.json().code).toBe('E_NOT_FOUND');
    });
  });

  // -------------------------------------------------------------------------
  // 七、服务复用接口（供 T-05 借出、T-07 预约、T-08 损坏丢失、T-09 报表复用）
  // -------------------------------------------------------------------------

  describe('服务复用接口（可借副本统计 / 条件写 / 分类校验）', () => {
    it('三口径统计：展示在馆 vs 可借副本（在馆且 damage_flag<>未处理）', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '口径之书', categoryId });

      const c1 = await addCopyOk(env, cookie, biblio.id, { copyCode: 'KJ-001', location: 'A区' });
      await addCopyOk(env, cookie, biblio.id, { copyCode: 'KJ-002', location: 'A区' });
      const c3 = await addCopyOk(env, cookie, biblio.id, { copyCode: 'KJ-003', location: 'A区' });
      env.db.prepare('UPDATE copy SET damage_flag = ? WHERE id = ?').run('未处理', c1.id);
      env.db.prepare('UPDATE copy SET status = ? WHERE id = ?').run('借出', c3.id);

      // 初始态：c1 在馆但损坏未处理、c2 在馆可借、c3 借出 → 在馆 2、可借 1、总数 3
      expect(countInLibraryCopiesOfBiblio(env.db, biblio.id)).toBe(2);
      expect(countAvailableCopiesOfBiblio(env.db, biblio.id)).toBe(1);
      expect(hasAvailableCopyOfBiblio(env.db, biblio.id)).toBe(true);
      expect(getBiblioCopyStats(env.db, biblio.id)).toEqual({
        inLibrary: true,
        inLibraryCopyCount: 2,
        availableCopyCount: 1,
        totalCopyCount: 3,
      });

            // 唯一在馆副本登记损坏未处理：仍显示在馆，但可借副本数为 0
      // （先让 KJ-001 下架，使在馆副本只剩 KJ-002；再登记其损坏未处理）
      env.db.prepare('UPDATE copy SET status = ? WHERE copy_code = ?').run('下架', 'KJ-001');
      env.db.prepare('UPDATE copy SET damage_flag = ? WHERE copy_code = ?').run('未处理', 'KJ-002');
      expect(countInLibraryCopiesOfBiblio(env.db, biblio.id)).toBe(1);
      expect(countAvailableCopiesOfBiblio(env.db, biblio.id)).toBe(0);
      expect(hasAvailableCopyOfBiblio(env.db, biblio.id)).toBe(false);
      expect(getBiblioCopyStats(env.db, biblio.id)).toEqual({
        inLibrary: true,
        inLibraryCopyCount: 1,
        availableCopyCount: 0,
        totalCopyCount: 3,
      });

            // 可借副本清单只含「在馆且未处理损坏」，按 copy_code ASC
      // （KJ-001 恢复在馆且损坏已处理 → 可借；KJ-002 损坏处理完毕 → 可借）
      env.db.prepare('UPDATE copy SET status = ?, damage_flag = ? WHERE copy_code = ?').run('在馆', '已处理', 'KJ-001');
      env.db.prepare('UPDATE copy SET damage_flag = ? WHERE copy_code = ?').run('无', 'KJ-002');
      const availableCopies = listAvailableCopiesOfBiblio(env.db, biblio.id);
      expect(availableCopies.map((item) => item.copyCode)).toEqual(['KJ-001', 'KJ-002']);
    });

    it('repo 条件写：markCopyBorrowed 仅在馆且未处理损坏命中一次；markCopyStatus 期望状态不符返回 0', async () => {
      const cookie = await readyAdminCookie(env);
      const categoryId = await categoryIdByName(env, cookie, '文学');
      const biblio = await createBiblioOk(env, cookie, { title: '条件写之书', categoryId });
      const copy = await addCopyOk(env, cookie, biblio.id, { copyCode: 'TJ-001', location: 'A区' });

      // 损坏未处理：抢占失败（0）
      env.db.prepare('UPDATE copy SET damage_flag = ? WHERE id = ?').run('未处理', copy.id);
      expect(catalogRepo.markCopyBorrowed(env.db, copy.id)).toBe(0);

      // 恢复为无损坏：抢占成功一次（1），再次抢占失败（0）
      env.db.prepare('UPDATE copy SET damage_flag = ? WHERE id = ?').run('无', copy.id);
      expect(catalogRepo.markCopyBorrowed(env.db, copy.id)).toBe(1);
      expect(catalogRepo.markCopyBorrowed(env.db, copy.id)).toBe(0);
      expect(catalogRepo.findCopyById(env.db, copy.id)?.status).toBe('借出');

      // markCopyStatus：期望状态不符（当前为借出，期望在馆）→ 0；匹配 → 1
      expect(catalogRepo.markCopyStatus(env.db, copy.id, '预约保留', '在馆')).toBe(0);
      expect(catalogRepo.markCopyStatus(env.db, copy.id, '在馆', '借出')).toBe(1);
      expect(catalogRepo.findCopyById(env.db, copy.id)?.status).toBe('在馆');

      // 下架副本不可被借出抢占
      expect(catalogRepo.markCopyStatus(env.db, copy.id, '下架', '在馆')).toBe(1);
      expect(catalogRepo.markCopyBorrowed(env.db, copy.id)).toBe(0);
    });

    it('assertCategoryAssignable：停用分类对「新分配」拒绝，对「既有归属」放行；不存在的分类拒绝', async () => {
      const cookie = await readyAdminCookie(env);
      const cat = await createCategoryOk(env, cookie, '校验分类');
      const disable = await request(env, 'PATCH', '/api/admin/categories', {
        cookie,
        payload: { id: cat.id, enabled: false },
      });
      expect(disable.statusCode).toBe(200);

      expect(() => assertCategoryAssignable(env.db, cat.id)).toThrowError(/./);
      try {
        assertCategoryAssignable(env.db, cat.id);
      } catch (error) {
        expect((error as { code?: string }).code).toBe('E_VALIDATION');
        expect((error as { field?: string }).field).toBe('categoryId');
      }

      // 既有归属（currentCategoryId === 所选分类）放行
      expect(assertCategoryAssignable(env.db, cat.id, cat.id).id).toBe(cat.id);

      // 分类不存在 → E_VALIDATION
      try {
        assertCategoryAssignable(env.db, 99999);
        throw new Error('应当抛出校验错误');
      } catch (error) {
        expect((error as { code?: string }).code).toBe('E_VALIDATION');
      }
    });
  });
});

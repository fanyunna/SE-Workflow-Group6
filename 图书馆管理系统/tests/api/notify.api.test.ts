/**
 * T-08 站内通知与每日到期失效定时清扫 API 测试（DES-37、DES-45、DES-63、DES-76；REQ-28、NFR-04、NFR-06、NFR-10）。
 *
 * 覆盖：
 * - 守卫：未登录 401 E_SESSION_EXPIRED；管理员访问读者通知 403 E_FORBIDDEN；未改初始口令 403 E_MUST_CHANGE_PWD；
 * - `GET /api/reader/notifications`：仅本人、倒序（created_at DESC, id DESC）、行字段锁定
 *   （id/type/title/body/isRead/createdAt/biblioId/reservationId）、分页（默认 20，上限 100）、
 *   unreadOnly / isRead 筛选与优先级、非法参数 400 E_VALIDATION（field 定位）、unreadCount 口径；
 * - `POST /api/reader/notifications/:id/read`：本人未读 → changed:true；重复调用幂等 changed:false；
 *   非本人 403 E_FORBIDDEN（不改任何行）；不存在 / 非法 id 404 E_NOT_FOUND；
 * - `POST /api/reader/notifications/read-all`：仅本人未读行，幂等，unreadCount 归 0，他人不受影响；
 * - unreadCount 与 `/api/auth/me` 的 unreadNotificationCount 同口径；
 * - `runExpirySweep`：到期未取 → 已失效/到期未取 + 预约失效通知同事务 + 释放锁定副本（无队列回在馆 /
 *   有队列顺延并写预约到书通知、用快照保留天数重算保留截止日）；截止日当天不算过期；重复扫描不重复通知与顺延；
 * - `startExpiryScheduler`：runOnStart=false 不补扫、runNow 执行一次并记日志（不含读者标识与会话令牌）、
 *   stop 幂等、同一 db 重复启动先停旧表、默认启动即补扫一次。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { registerNotificationsReaderRoutes } from '../../src/server/routes/reader/notifications';
import {
  SESSION_COOKIE_NAME,
  generateSessionToken,
  hashSessionToken,
} from '../../src/server/guards/session';
import { now, setFixedNow } from '../../src/server/domain/clock';
import { msUntilNextExpirySweep, runExpirySweep, startExpiryScheduler } from '../../src/server/db/cron';

const ADMIN_PASSWORD = 'Admin@123456';
const READER_PASSWORD = 'Reader@123456';
/** 固定业务时刻：让今天日期（today()）稳定为 2026-03-10。 */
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
  const dataDir = mkdtempSync(join(tmpdir(), 'libnotify-'));
  const config = loadConfig({ DB_PATH: join(dataDir, 'library.db') });
  const db = openDatabase(config.dbPath);
  bootstrapDatabase(db, { projectRoot: config.projectRoot, initialPassword: ADMIN_PASSWORD });
  const app = buildApp({ config, db });
  const ctx = { config, db };
  registerAuthRoutes(app, ctx);
  registerNotificationsReaderRoutes(app, ctx);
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

/** 直接造读者行（`must_change_pwd = 0`，占位口令哈希不用于登录），并签发一个可用会话 Cookie。 */
async function seedReaderWithSession(
  env: TestEnv,
  cardNo: string,
  name: string,
): Promise<{ readerId: number; cookie: string; token: string }> {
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
  return { readerId, cookie: `${SESSION_COOKIE_NAME}=${token}`, token };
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

interface SeedNotificationParams {
  readerId: number;
  type?: '预约到书' | '到书副本变更' | '预约失效';
  title?: string;
  body?: string;
  reservationId?: number | null;
  biblioId?: number | null;
  isRead?: 0 | 1;
  createdAt: string;
}

/** 直接造一条通知（绕开业务写入口，用于列表/已读接口的可控数据）。 */
function seedNotification(db: Database, params: SeedNotificationParams): number {
  const type = params.type ?? '预约到书';
  const title = params.title ?? `《测试书目》${type}`;
  const body = params.body ?? `通知正文（${type}）`;
  const info = db
    .prepare(
      `INSERT INTO notification (reader_id, type, title, body, reservation_id, biblio_id, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.readerId,
      type,
      title,
      body,
      params.reservationId ?? null,
      params.biblioId ?? null,
      params.isRead ?? 0,
      params.createdAt,
    );
  return Number(info.lastInsertRowid);
}

interface SeedReservationParams {
  biblioId: number;
  readerId: number;
  status?: '排队中' | '已到书待取';
  snapHoldDays?: number;
  createdAt?: string;
  readyDate?: string | null;
  holdDeadline?: string | null;
  lockedCopyId?: number | null;
}

function seedReservation(db: Database, params: SeedReservationParams): number {
  const info = db
    .prepare(
      `INSERT INTO reservation (biblio_id, reader_id, status, created_at, snap_hold_days,
                                ready_date, hold_deadline, locked_copy_id, terminal_reason, terminal_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
    )
    .run(
      params.biblioId,
      params.readerId,
      params.status ?? '排队中',
      params.createdAt ?? '2026-03-01T10:00:00',
      params.snapHoldDays ?? 3,
      params.readyDate ?? null,
      params.holdDeadline ?? null,
      params.lockedCopyId ?? null,
    );
  return Number(info.lastInsertRowid);
}

interface ReservationState {
  status: string;
  terminal_reason: string | null;
  terminal_at: string | null;
  ready_date: string | null;
  hold_deadline: string | null;
  locked_copy_id: number | null;
}

function reservationState(db: Database, id: number): ReservationState {
  return db
    .prepare(
      `SELECT status, terminal_reason, terminal_at, ready_date, hold_deadline, locked_copy_id
         FROM reservation WHERE id = ?`,
    )
    .get(id) as ReservationState;
}

function copyStatus(db: Database, id: number): string {
  return (db.prepare('SELECT status FROM copy WHERE id = ?').get(id) as { status: string }).status;
}

interface NotificationRowLite {
  id: number;
  reader_id: number;
  type: string;
  title: string;
  body: string;
  reservation_id: number | null;
  biblio_id: number | null;
  is_read: number;
  created_at: string;
}

function allNotifications(db: Database): NotificationRowLite[] {
  return db
    .prepare(
      `SELECT id, reader_id, type, title, body, reservation_id, biblio_id, is_read, created_at
         FROM notification ORDER BY id ASC`,
    )
    .all() as NotificationRowLite[];
}

interface NotificationListBody {
  data: Array<Record<string, unknown>>;
  pagination: { total: number; page: number; pageSize: number };
  unreadCount: number;
}

interface Fixture {
  env: TestEnv;
  readerA: number;
  readerB: number;
  cookieA: string;
  cookieB: string;
  n1: number;
  n2: number;
  n3: number;
  nB1: number;
}

/**
 * 固定数据：
 * - 读者甲（C1001）3 条：n1 未读（03-01）、n2 已读（03-02）、n3 未读（03-03）；
 * - 读者乙（C2002）1 条：nB1 未读（03-04）。
 */
async function seedFixture(): Promise<Fixture> {
  const env = await createEnv();
  const readerA = await seedReaderWithSession(env, 'C1001', '通知读者甲');
  const readerB = await seedReaderWithSession(env, 'C2002', '通知读者乙');
  const n1 = seedNotification(env.db, {
    readerId: readerA.readerId,
    type: '预约到书',
    title: '《测试书目》预约到书',
    body: '您预约的《测试书目》已到书（预约编号 #1），请于 2026-03-05 前到馆办理取书。',
    createdAt: '2026-03-01T10:00:00',
  });
  const n2 = seedNotification(env.db, {
    readerId: readerA.readerId,
    type: '到书副本变更',
    title: '《测试书目》到书副本变更',
    body: '原锁定副本已丢失，已为您改挂副本 KJ-002，请按时到馆办理取书。',
    isRead: 1,
    createdAt: '2026-03-02T10:00:00',
  });
  const n3 = seedNotification(env.db, {
    readerId: readerA.readerId,
    type: '预约失效',
    title: '《测试书目》预约失效',
    body: '您预约的《测试书目》未于 2026-03-04 前取书，预约已失效，如需请重新预约。',
    createdAt: '2026-03-03T10:00:00',
  });
  const nB1 = seedNotification(env.db, {
    readerId: readerB.readerId,
    type: '预约到书',
    title: '《乙的书目》预约到书',
    body: '您预约的《乙的书目》已到书，请按时到馆办理取书。',
    createdAt: '2026-03-04T10:00:00',
  });
  return {
    env,
    readerA: readerA.readerId,
    readerB: readerB.readerId,
    cookieA: readerA.cookie,
    cookieB: readerB.cookie,
    n1,
    n2,
    n3,
    nB1,
  };
}

beforeEach(() => {
  setFixedNow(FIXED_NOW);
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
// 1. 守卫（步 1 会话 / 步 2+4 角色 / 步 3 未改初始口令门槛）
// ---------------------------------------------------------------------------

describe('读者通知路由守卫', () => {
  it('未登录 401 E_SESSION_EXPIRED；管理员 403 E_FORBIDDEN；未改初始口令 403 E_MUST_CHANGE_PWD', async () => {
    const { env, cookieA } = await seedFixture();
    const adminCookie = await readyAdminCookie(env);

    const anonList = await request(env, 'GET', '/api/reader/notifications');
    expect(anonList.statusCode).toBe(401);
    expect(anonList.json().code).toBe('E_SESSION_EXPIRED');

    const anonRead = await request(env, 'POST', '/api/reader/notifications/1/read');
    expect(anonRead.statusCode).toBe(401);
    expect(anonRead.json().code).toBe('E_SESSION_EXPIRED');

    const anonReadAll = await request(env, 'POST', '/api/reader/notifications/read-all');
    expect(anonReadAll.statusCode).toBe(401);
    expect(anonReadAll.json().code).toBe('E_SESSION_EXPIRED');

    // 管理员无通知入口（不代读读者通知）
    const adminList = await request(env, 'GET', '/api/reader/notifications', { cookie: adminCookie });
    expect(adminList.statusCode).toBe(403);
    expect(adminList.json().code).toBe('E_FORBIDDEN');

    const adminReadAll = await request(env, 'POST', '/api/reader/notifications/read-all', { cookie: adminCookie });
    expect(adminReadAll.statusCode).toBe(403);
    expect(adminReadAll.json().code).toBe('E_FORBIDDEN');

    // 读者未改初始口令 → 步 3 门槛
    env.db.prepare('UPDATE reader SET must_change_pwd = 1 WHERE id = ?').run(
      Number(env.db.prepare('SELECT id FROM reader ORDER BY id LIMIT 1').get()!.id ?? 0),
    );
    const gated = await request(env, 'GET', '/api/reader/notifications', { cookie: cookieA });
    expect(gated.statusCode).toBe(403);
    expect(gated.json().code).toBe('E_MUST_CHANGE_PWD');
  });
});

// ---------------------------------------------------------------------------
// 2. 通知列表
// ---------------------------------------------------------------------------

describe('GET /api/reader/notifications', () => {
  it('仅返回本人通知、倒序、行字段锁定、默认分页 20 与 unreadCount', async () => {
    const { env, cookieA, n1, n2, n3, nB1 } = await seedFixture();

    const res = await request(env, 'GET', '/api/reader/notifications', { cookie: cookieA });
    expect(res.statusCode).toBe(200);
    const body = res.json() as NotificationListBody;

    expect(body.pagination).toEqual({ total: 3, page: 1, pageSize: 20 });
    expect(body.unreadCount).toBe(2);
    // 倒序：03-03 → 03-02 → 03-01
    expect(body.data.map((it) => it.id)).toEqual([n3, n2, n1]);
    // 不含他人通知
    expect(body.data.map((it) => it.id)).not.toContain(nB1);

    // 行字段锁定（与 reader client 对齐）
    expect(Object.keys(body.data[0]).sort()).toEqual(
      ['biblioId', 'body', 'createdAt', 'id', 'isRead', 'reservationId', 'title', 'type'].sort(),
    );
    expect(body.data[2]).toMatchObject({
      id: n1,
      type: '预约到书',
      title: '《测试书目》预约到书',
      isRead: false,
      createdAt: '2026-03-01T10:00:00',
      biblioId: null,
      reservationId: null,
    });
    expect(body.data[1].isRead).toBe(true);
    expect(body.data[0].isRead).toBe(false);
    expect(typeof body.data[0].body).toBe('string');
  });

  it('unreadOnly / isRead 筛选与优先级；total 按当前筛选全量', async () => {
    const { env, cookieA, n1, n2, n3 } = await seedFixture();

    const unreadOnly = await request(env, 'GET', '/api/reader/notifications?unreadOnly=true', {
      cookie: cookieA,
    });
    expect(unreadOnly.statusCode).toBe(200);
    const u = unreadOnly.json() as NotificationListBody;
    expect(u.pagination).toEqual({ total: 2, page: 1, pageSize: 20 });
    expect(u.data.map((it) => it.id)).toEqual([n3, n1]);
    // 筛选不改变未读总数口径
    expect(u.unreadCount).toBe(2);

    const readOnly = await request(env, 'GET', '/api/reader/notifications?isRead=true', { cookie: cookieA });
    expect(readOnly.statusCode).toBe(200);
    const r = readOnly.json() as NotificationListBody;
    expect(r.pagination.total).toBe(1);
    expect(r.data.map((it) => it.id)).toEqual([n2]);
    expect(r.unreadCount).toBe(2);

    const isReadFalse = await request(env, 'GET', '/api/reader/notifications?isRead=false', { cookie: cookieA });
    expect(isReadFalse.statusCode).toBe(200);
    expect((isReadFalse.json() as NotificationListBody).data.map((it) => it.id)).toEqual([n3, n1]);

    // unreadOnly=true 优先于 isRead=true
    const precedence = await request(env, 'GET', '/api/reader/notifications?unreadOnly=true&isRead=true', {
      cookie: cookieA,
    });
    expect(precedence.statusCode).toBe(200);
    expect((precedence.json() as NotificationListBody).data.map((it) => it.id)).toEqual([n3, n1]);

    // unreadOnly=false 不生效（未指定 isRead 时不过滤）
    const unreadOnlyFalse = await request(env, 'GET', '/api/reader/notifications?unreadOnly=false', {
      cookie: cookieA,
    });
    expect(unreadOnlyFalse.statusCode).toBe(200);
    expect((unreadOnlyFalse.json() as NotificationListBody).pagination.total).toBe(3);
  });

  it('分页：pageSize 生效、超出页返回空、total 为筛选全量', async () => {
    const { env, cookieA, n1 } = await seedFixture();

    const page1 = await request(env, 'GET', '/api/reader/notifications?page=1&pageSize=2', { cookie: cookieA });
    expect(page1.statusCode).toBe(200);
    const p1 = page1.json() as NotificationListBody;
    expect(p1.pagination).toEqual({ total: 3, page: 1, pageSize: 2 });
    expect(p1.data).toHaveLength(2);
    expect(p1.unreadCount).toBe(2);

    const page2 = await request(env, 'GET', '/api/reader/notifications?page=2&pageSize=2', { cookie: cookieA });
    expect(page2.statusCode).toBe(200);
    const p2 = page2.json() as NotificationListBody;
    expect(p2.pagination).toEqual({ total: 3, page: 2, pageSize: 2 });
    expect(p2.data.map((it) => it.id)).toEqual([n1]);

    const beyond = await request(env, 'GET', '/api/reader/notifications?page=5&pageSize=2', { cookie: cookieA });
    expect(beyond.statusCode).toBe(200);
    const p5 = beyond.json() as NotificationListBody;
    expect(p5.data).toEqual([]);
    expect(p5.pagination).toEqual({ total: 3, page: 5, pageSize: 2 });
  });

  it('非法参数 → 400 E_VALIDATION 并给出 field', async () => {
    const { env, cookieA } = await seedFixture();

    const badUnread = await request(env, 'GET', '/api/reader/notifications?unreadOnly=maybe', { cookie: cookieA });
    expect(badUnread.statusCode).toBe(400);
    expect(badUnread.json().code).toBe('E_VALIDATION');
    expect(badUnread.json().field).toBe('unreadOnly');

    const badIsRead = await request(env, 'GET', '/api/reader/notifications?isRead=maybe', { cookie: cookieA });
    expect(badIsRead.statusCode).toBe(400);
    expect(badIsRead.json().code).toBe('E_VALIDATION');
    expect(badIsRead.json().field).toBe('isRead');

    const badPage = await request(env, 'GET', '/api/reader/notifications?page=0', { cookie: cookieA });
    expect(badPage.statusCode).toBe(400);
    expect(badPage.json().code).toBe('E_VALIDATION');
    expect(badPage.json().field).toBe('page');

    const badPageSize = await request(env, 'GET', '/api/reader/notifications?pageSize=101', { cookie: cookieA });
    expect(badPageSize.statusCode).toBe(400);
    expect(badPageSize.json().code).toBe('E_VALIDATION');
    expect(badPageSize.json().field).toBe('pageSize');

    const nonNumeric = await request(env, 'GET', '/api/reader/notifications?page=abc', { cookie: cookieA });
    expect(nonNumeric.statusCode).toBe(400);
    expect(nonNumeric.json().field).toBe('page');
  });
});

// ---------------------------------------------------------------------------
// 3. 标记单条已读 / 全部已读
// ---------------------------------------------------------------------------

describe('POST /api/reader/notifications/:id/read', () => {
  it('本人未读 → changed:true；重复调用幂等 changed:false；未读数递减', async () => {
    const { env, cookieA, n1 } = await seedFixture();

    const first = await request(env, 'POST', `/api/reader/notifications/${n1}/read`, { cookie: cookieA });
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toEqual({ id: n1, isRead: true, changed: true });

    const row = env.db.prepare('SELECT is_read FROM notification WHERE id = ?').get(n1) as { is_read: number };
    expect(row.is_read).toBe(1);

    const again = await request(env, 'POST', `/api/reader/notifications/${n1}/read`, { cookie: cookieA });
    expect(again.statusCode).toBe(200);
    expect(again.json().data).toEqual({ id: n1, isRead: true, changed: false });

    const list = await request(env, 'GET', '/api/reader/notifications', { cookie: cookieA });
    expect((list.json() as NotificationListBody).unreadCount).toBe(1);
  });

  it('非本人通知 → 403 E_FORBIDDEN 且不改任何行；不存在 / 非法 id → 404 E_NOT_FOUND', async () => {
    const { env, cookieA, nB1 } = await seedFixture();

    const forbidden = await request(env, 'POST', `/api/reader/notifications/${nB1}/read`, { cookie: cookieA });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().code).toBe('E_FORBIDDEN');
    const untouched = env.db.prepare('SELECT is_read FROM notification WHERE id = ?').get(nB1) as {
      is_read: number;
    };
    expect(untouched.is_read).toBe(0);

    const missing = await request(env, 'POST', '/api/reader/notifications/999999/read', { cookie: cookieA });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('E_NOT_FOUND');

    const invalid = await request(env, 'POST', '/api/reader/notifications/abc/read', { cookie: cookieA });
    expect(invalid.statusCode).toBe(404);
    expect(invalid.json().code).toBe('E_NOT_FOUND');

    const zero = await request(env, 'POST', '/api/reader/notifications/0/read', { cookie: cookieA });
    expect(zero.statusCode).toBe(404);
    expect(zero.json().code).toBe('E_NOT_FOUND');
  });
});

describe('POST /api/reader/notifications/read-all', () => {
  it('仅本人未读行置已读，幂等，unreadCount 归 0，他人不受影响', async () => {
    const { env, cookieA, cookieB, readerB, nB1 } = await seedFixture();

    const first = await request(env, 'POST', '/api/reader/notifications/read-all', { cookie: cookieA });
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toEqual({ updatedCount: 2, unreadCount: 0 });

    const listA = await request(env, 'GET', '/api/reader/notifications?unreadOnly=true', { cookie: cookieA });
    expect(listA.statusCode).toBe(200);
    expect((listA.json() as NotificationListBody).data).toEqual([]);
    expect((listA.json() as NotificationListBody).unreadCount).toBe(0);

    // 幂等：重复调用 updatedCount 为 0
    const again = await request(env, 'POST', '/api/reader/notifications/read-all', { cookie: cookieA });
    expect(again.statusCode).toBe(200);
    expect(again.json().data).toEqual({ updatedCount: 0, unreadCount: 0 });

    // 他人通知不受影响
    const rowB = env.db
      .prepare('SELECT reader_id, is_read FROM notification WHERE id = ?')
      .get(nB1) as { reader_id: number; is_read: number };
    expect(rowB.reader_id).toBe(readerB);
    expect(rowB.is_read).toBe(0);
    const listB = await request(env, 'GET', '/api/reader/notifications', { cookie: cookieB });
    expect((listB.json() as NotificationListBody).unreadCount).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 4. 未读口径与 /api/auth/me 一致
// ---------------------------------------------------------------------------

describe('unreadCount 与 /api/auth/me 的 unreadNotificationCount 同口径', () => {
  it('列表 unreadCount 随已读操作变化，并与 /api/auth/me 保持一致', async () => {
    const { env, cookieA, n1, n3 } = await seedFixture();

    const me1 = await request(env, 'GET', '/api/auth/me', { cookie: cookieA });
    expect(me1.statusCode).toBe(200);
    expect(me1.json().data.unreadNotificationCount).toBe(2);

    const list1 = await request(env, 'GET', '/api/reader/notifications', { cookie: cookieA });
    expect((list1.json() as NotificationListBody).unreadCount).toBe(me1.json().data.unreadNotificationCount);

    await request(env, 'POST', `/api/reader/notifications/${n1}/read`, { cookie: cookieA });
    await request(env, 'POST', `/api/reader/notifications/${n3}/read`, { cookie: cookieA });

    const me2 = await request(env, 'GET', '/api/auth/me', { cookie: cookieA });
    expect(me2.json().data.unreadNotificationCount).toBe(0);
    const list2 = await request(env, 'GET', '/api/reader/notifications', { cookie: cookieA });
    expect((list2.json() as NotificationListBody).unreadCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 5. 到期失效清扫（runExpirySweep）
// ---------------------------------------------------------------------------

describe('runExpirySweep（每日到期失效清扫）', () => {
  it('到期未取（无后续队列）：已失效/到期未取 + 预约失效通知 + 锁定副本回在馆', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '清扫书目A');
    const copyId = seedCopy(env.db, biblioId, 'QS-001', '预约保留');
    const reader = await seedReaderWithSession(env, 'N1001', '清扫读者甲');
    const resId = seedReservation(env.db, {
      biblioId,
      readerId: reader.readerId,
      status: '已到书待取',
      snapHoldDays: 3,
      readyDate: '2026-03-02',
      holdDeadline: '2026-03-05',
      lockedCopyId: copyId,
    });

    const result = runExpirySweep(env.db, '2026-03-10');
    expect(result).toEqual({
      refDate: '2026-03-10',
      scanned: 1,
      expired: 1,
      skipped: 0,
      failed: 0,
      advanced: 0,
      failures: [],
    });

    const state = reservationState(env.db, resId);
    expect(state.status).toBe('已失效');
    expect(state.terminal_reason).toBe('到期未取');
    expect(typeof state.terminal_at).toBe('string');

    // 无「排队中」预约 → 锁定副本释放回在馆
    expect(copyStatus(env.db, copyId)).toBe('在馆');

    const notes = allNotifications(env.db);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      reader_id: reader.readerId,
      type: '预约失效',
      reservation_id: resId,
      biblio_id: biblioId,
      is_read: 0,
    });
    expect(notes[0].title).toBe('《清扫书目A》预约失效');
    expect(notes[0].body).toContain('2026-03-05');
    expect(notes[0].body).toContain(`#${resId}`);
  });

  it('有后续队列：顺延队首（已到书待取 + 快照保留天数重算截止日）+ 预约到书通知；重复扫描不重复通知与顺延', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '清扫书目B');
    const copyId = seedCopy(env.db, biblioId, 'QS-002', '预约保留');
    const readerA = await seedReaderWithSession(env, 'N2001', '清扫读者乙');
    const readerB = await seedReaderWithSession(env, 'N2002', '清扫读者丙');
    const expiredId = seedReservation(env.db, {
      biblioId,
      readerId: readerA.readerId,
      status: '已到书待取',
      snapHoldDays: 3,
      readyDate: '2026-03-02',
      holdDeadline: '2026-03-05',
      lockedCopyId: copyId,
    });
    // 队首：同一书目下「排队中」，下单时快照保留 5 天（与旧预约的 3 天不同）
    const queuedId = seedReservation(env.db, {
      biblioId,
      readerId: readerB.readerId,
      status: '排队中',
      snapHoldDays: 5,
      createdAt: '2026-03-03T09:00:00',
    });

    const result = runExpirySweep(env.db, '2026-03-10');
    expect(result).toEqual({
      refDate: '2026-03-10',
      scanned: 1,
      expired: 1,
      skipped: 0,
      failed: 0,
      advanced: 1,
      failures: [],
    });

    expect(reservationState(env.db, expiredId).status).toBe('已失效');
    // 顺延：ready_date = 清扫日期 2026-03-10，hold_deadline = 2026-03-10 + 5 天（快照），锁定同一副本
    const queuedState = reservationState(env.db, queuedId);
    expect(queuedState).toMatchObject({
      status: '已到书待取',
      ready_date: '2026-03-10',
      hold_deadline: '2026-03-15',
      locked_copy_id: copyId,
      terminal_reason: null,
    });
    expect(copyStatus(env.db, copyId)).toBe('预约保留');

    const notes = allNotifications(env.db);
    expect(notes).toHaveLength(2);
    const expiredNote = notes.find((n) => n.type === '预约失效');
    const readyNote = notes.find((n) => n.type === '预约到书');
    expect(expiredNote).toBeDefined();
    expect(readyNote).toBeDefined();
    expect(expiredNote!.reader_id).toBe(readerA.readerId);
    expect(expiredNote!.reservation_id).toBe(expiredId);
    expect(readyNote!.reader_id).toBe(readerB.readerId);
    expect(readyNote!.reservation_id).toBe(queuedId);
    expect(readyNote!.biblio_id).toBe(biblioId);
    expect(readyNote!.title).toBe('《清扫书目B》预约到书');
    expect(readyNote!.body).toContain('2026-03-15');

    // 重复扫描：已失效行不再被选中 → 不再通知、不再顺延
    const repeat = runExpirySweep(env.db, '2026-03-10');
    expect(repeat).toEqual({
      refDate: '2026-03-10',
      scanned: 0,
      expired: 0,
      skipped: 0,
      failed: 0,
      advanced: 0,
      failures: [],
    });
    expect(allNotifications(env.db)).toHaveLength(2);
    expect(reservationState(env.db, queuedId).hold_deadline).toBe('2026-03-15');
  });

  it('边界：hold_deadline 当天不算过期，次日起才失效', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '清扫书目C');
    const copyId = seedCopy(env.db, biblioId, 'QS-003', '预约保留');
    const reader = await seedReaderWithSession(env, 'N3001', '清扫读者丁');
    const resId = seedReservation(env.db, {
      biblioId,
      readerId: reader.readerId,
      status: '已到书待取',
      snapHoldDays: 3,
      readyDate: '2026-03-07',
      holdDeadline: '2026-03-10',
      lockedCopyId: copyId,
    });

    // 截止日当天：未过期
    const sameDay = runExpirySweep(env.db, '2026-03-10');
    expect(sameDay.scanned).toBe(0);
    expect(sameDay.expired).toBe(0);
    expect(reservationState(env.db, resId).status).toBe('已到书待取');
    expect(allNotifications(env.db)).toHaveLength(0);

    // 次日：过期
    const nextDay = runExpirySweep(env.db, '2026-03-11');
    expect(nextDay.scanned).toBe(1);
    expect(nextDay.expired).toBe(1);
    expect(reservationState(env.db, resId).status).toBe('已失效');
    expect(allNotifications(env.db)).toHaveLength(1);
  });

  it('缺省 refDate 取 today()（固定时钟下的当天日期）', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '清扫书目D');
    const copyId = seedCopy(env.db, biblioId, 'QS-004', '预约保留');
    const reader = await seedReaderWithSession(env, 'N4001', '清扫读者戊');
    seedReservation(env.db, {
      biblioId,
      readerId: reader.readerId,
      status: '已到书待取',
      snapHoldDays: 3,
      readyDate: '2026-03-02',
      holdDeadline: '2026-03-05',
      lockedCopyId: copyId,
    });

    const result = runExpirySweep(env.db);
    expect(result.refDate).toBe('2026-03-10');
    expect(result.expired).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 6. 进程内每日定时任务（startExpiryScheduler）
// ---------------------------------------------------------------------------

describe('startExpiryScheduler（每日 00:10 到期失效定时任务）', () => {
  it('msUntilNextExpirySweep：到下一个本地 00:10 的毫秒数', () => {
    expect(msUntilNextExpirySweep(new Date(2026, 0, 15, 0, 0, 0, 0))).toBe(10 * 60 * 1000);
    const fromAfter = msUntilNextExpirySweep(new Date(2026, 0, 15, 0, 10, 0, 0));
    // 恰在 00:10:00 → 顺延到次日 00:10（±1 小时容差以防夏令时环境）
    expect(fromAfter).toBeGreaterThanOrEqual(23 * 60 * 60 * 1000);
    expect(fromAfter).toBeLessThanOrEqual(25 * 60 * 60 * 1000);
  });

  it('runOnStart=false 不补扫；runNow 执行一次并记日志（不含读者标识/证件号/会话令牌）；stop 幂等', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '定时书目A');
    const copyId = seedCopy(env.db, biblioId, 'DS-001', '预约保留');
    const reader = await seedReaderWithSession(env, 'N5001', '定时读者甲');
    const resId = seedReservation(env.db, {
      biblioId,
      readerId: reader.readerId,
      status: '已到书待取',
      snapHoldDays: 3,
      readyDate: '2026-03-02',
      holdDeadline: '2026-03-05',
      lockedCopyId: copyId,
    });

    const logs: string[] = [];
    const handle = startExpiryScheduler(env.db, {
      runOnStart: false,
      log: (message) => logs.push(message),
      logError: (message) => logs.push(message),
    });
    try {
      expect(handle.running).toBe(true);
      expect(typeof handle.nextRunAt()).toBe('number');
      // 未补扫
      expect(logs).toEqual([]);
      expect(reservationState(env.db, resId).status).toBe('已到书待取');
      expect(allNotifications(env.db)).toHaveLength(0);

      const result = handle.runNow('2026-03-10');
      expect(result.refDate).toBe('2026-03-10');
      expect(result.expired).toBe(1);
      expect(reservationState(env.db, resId).status).toBe('已失效');
      expect(allNotifications(env.db)).toHaveLength(1);

      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain('2026-03-10');
      expect(logs[0]).toContain('扫描 1 条');
      // 运行日志不含读者标识与凭据
      expect(logs.join('\n')).not.toContain('N5001');
      expect(logs.join('\n')).not.toContain('定时读者甲');
      expect(logs.join('\n')).not.toContain(reader.token);
    } finally {
      handle.stop();
    }
    expect(handle.running).toBe(false);
    expect(handle.nextRunAt()).toBeNull();
    // 幂等
    handle.stop();
    expect(handle.running).toBe(false);
  });

  it('默认 runOnStart=true 启动即补扫一次（today() 口径）；同一 db 重复启动先停旧定时器', async () => {
    const env = await createEnv();
    const biblioId = seedBiblio(env.db, '定时书目B');
    const copyId = seedCopy(env.db, biblioId, 'DS-002', '预约保留');
    const reader = await seedReaderWithSession(env, 'N6001', '定时读者乙');
    const resId = seedReservation(env.db, {
      biblioId,
      readerId: reader.readerId,
      status: '已到书待取',
      snapHoldDays: 3,
      readyDate: '2026-03-02',
      holdDeadline: '2026-03-05',
      lockedCopyId: copyId,
    });

    const logs: string[] = [];
    const log = (message: string): void => {
      logs.push(message);
    };

    const first = startExpiryScheduler(env.db, { log, logError: log });
    try {
      expect(first.running).toBe(true);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain('2026-03-10');
      expect(reservationState(env.db, resId).status).toBe('已失效');
      expect(allNotifications(env.db)).toHaveLength(1);
      expect(copyStatus(env.db, copyId)).toBe('在馆');

      // 同一 db 再次启动：旧句柄被停掉，不重复建表/定时
      const second = startExpiryScheduler(env.db, { runOnStart: false, log, logError: log });
      try {
        expect(first.running).toBe(false);
        expect(first.nextRunAt()).toBeNull();
        expect(second.running).toBe(true);
        expect(typeof second.nextRunAt()).toBe('number');
      } finally {
        second.stop();
      }
      expect(second.running).toBe(false);
    } finally {
      first.stop();
    }
  });
});

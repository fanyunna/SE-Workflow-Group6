/**
 * T-05 验收测试：规则参数与全局日罚款单价（REQ-13、REQ-14、NFR-09、NFR-15、DEC-06；DES-32、DES-46、DES-61、DES-82）。
 *
 * 说明：
 * - 直接装配 `buildApp` + `registerAuthRoutes` + `registerBooksRoutes` + `registerRuleParamsAdminRoutes`，
 *   不经 `routes/index.ts`（该文件由 T-10 覆盖为完整装配）；
 * - 数据库用内存库 + `bootstrapDatabase` 初始化（含 3 条 rule_param 与 1 条 sys_config）；
 * - 固定时钟 `LIB_FIXED_NOW = '2026-03-10'`，使 `today()` 可预期；
 * - 借阅 / 预约 / 罚款 / 损坏等行由测试直接写库构造（借出、预约属 T-06 / T-07 / T-08，本任务只用其存在性验证
 *   导出的冻结与上限查询，以及「历史快照不随参数变化」）。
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
import { registerBooksRoutes } from '../../src/server/routes/books';
import { registerRuleParamsAdminRoutes } from '../../src/server/routes/admin/rule-params';
import {
  assertReaderNotFrozen,
  countActiveReservations,
  countOpenLoans,
  currentLoanSnapshot,
  currentReservationSnapshot,
  existsOverdueLoan,
  existsUnhandledDamage,
  existsUnpaidFine,
  fineUnitFen,
  getRuleParams,
  loadFreezeFacts,
  ruleParam,
  ruleParamValues,
  saveRuleParams,
  sysConfig,
  unpaidFineFen,
} from '../../src/server/services/rule';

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
  registerBooksRoutes(app, ctx);
  registerRuleParamsAdminRoutes(app, ctx);
  return {
    app,
    db,
    ctx,
    close: () => {
      closeDatabase(db);
    },
  };
}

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

/** 直接造一条「已改初始口令」的读者行（占位口令哈希，不用于登录）。 */
function seedReader(db: Database, cardNo: string, readerType: ReaderTypeName = '学生'): number {
  const info = db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES ('读者甲', ?, ?, ?, NULL, '正常', 'placeholder-password-hash', 0, 0, 0, NULL, ?)`,
    )
    .run(cardNo, cardNo, readerType, now());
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

function seedBiblio(db: Database, title = '测试书目'): number {
  const info = db
    .prepare(
      `INSERT INTO biblio (title, category_id, status, created_at)
       VALUES (?, (SELECT id FROM category ORDER BY id LIMIT 1), '正常', ?)`,
    )
    .run(title, now());
  return Number(info.lastInsertRowid);
}

function seedCopy(db: Database, biblioId: number, copyCode: string, status = '在馆'): number {
  const info = db
    .prepare(
      `INSERT INTO copy (copy_code, biblio_id, location, status, damage_flag, damage_loan_id, created_at)
       VALUES (?, ?, 'A-01', ?, '无', NULL, ?)`,
    )
    .run(copyCode, biblioId, status, now());
  return Number(info.lastInsertRowid);
}

interface SeedLoanParams {
  biblioId: number;
  copyId: number;
  readerId: number;
  dueDate: string;
  loanDate?: string;
  snapLoanDays?: number;
}

/** 直接造一条未结借阅（`close_type = '在借'`）。 */
function seedOpenLoan(db: Database, params: SeedLoanParams): number {
  const info = db
    .prepare(
      `INSERT INTO loan (biblio_id, copy_id, reader_id, loan_date, due_date, return_date, close_type, closed_at,
                         snap_loan_days, snap_max_renew, snap_renew_days, remaining_renew, renewed_count,
                         overdue_days_closed, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, '在借', NULL, ?, 1, 15, 1, 0, NULL, ?)`,
    )
    .run(
      params.biblioId,
      params.copyId,
      params.readerId,
      params.loanDate ?? today(),
      params.dueDate,
      params.snapLoanDays ?? 30,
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
// 响应类型与数据夹具
// ---------------------------------------------------------------------------

interface RuleParamItem {
  readerType: string;
  loanLimit: number;
  loanDays: number;
  maxRenew: number;
  renewDays: number;
  reserveLimit: number;
  holdDays: number;
}

interface RuleParamsData {
  fineUnitFen: number;
  params: RuleParamItem[];
}

interface ErrorBody {
  code: string;
  message: string;
  field?: string;
  details?: Record<string, unknown>;
}

type ReaderTypeName = '学生' | '教师' | '其他读者';
type ParamKey = 'loanLimit' | 'loanDays' | 'maxRenew' | 'renewDays' | 'reserveLimit' | 'holdDays';

/** 附录 B 默认值（由 db/seed.ts 写入，代码中不得写死）：借阅上限 / 借期 / 可续借 / 每次续借 / 预约上限 / 到书保留。 */
const DEFAULT_ROWS: Record<ReaderTypeName, readonly [number, number, number, number, number, number]> = {
  学生: [10, 30, 1, 30, 3, 3],
  教师: [20, 60, 2, 30, 5, 5],
  其他读者: [5, 15, 1, 15, 2, 3],
};

const READER_TYPE_ORDER: readonly ReaderTypeName[] = ['学生', '教师', '其他读者'];

function row(readerType: ReaderTypeName, overrides: Partial<Record<ParamKey, unknown>> = {}): Record<string, unknown> {
  const [loanLimit, loanDays, maxRenew, renewDays, reserveLimit, holdDays] = DEFAULT_ROWS[readerType];
  return { readerType, loanLimit, loanDays, maxRenew, renewDays, reserveLimit, holdDays, ...overrides };
}

function valuesOf(item: RuleParamItem): number[] {
  return [item.loanLimit, item.loanDays, item.maxRenew, item.renewDays, item.reserveLimit, item.holdDays];
}

function findParam(data: RuleParamsData, readerType: string): RuleParamItem {
  const found = data.params.find((item) => item.readerType === readerType);
  if (found === undefined) throw new Error(`响应缺少读者类型：${readerType}`);
  return found;
}

function captureError(fn: () => void): { code?: string; message?: string; details?: Record<string, unknown> } {
  try {
    fn();
  } catch (error) {
    return error as { code?: string; message?: string; details?: Record<string, unknown> };
  }
  throw new Error('预期抛出业务异常，但函数正常返回');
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

async function getRuleParamsViaApi(cookie: string) {
  return request(env, 'GET', '/api/admin/rule-params', { cookie });
}

async function putRuleParams(cookie: string, payload: Record<string, unknown>) {
  return request(env, 'PUT', '/api/admin/rule-params', { cookie, payload });
}

describe('GET /api/admin/rule-params —— 守卫与读取', () => {
  it('未登录访问返回 401 E_SESSION_EXPIRED', async () => {
    const res = await request(env, 'GET', '/api/admin/rule-params');
    expect(res.statusCode).toBe(401);
    expect((res.json() as ErrorBody).code).toBe('E_SESSION_EXPIRED');
  });

  it('读者会话访问管理端返回 403 E_FORBIDDEN', async () => {
    const cookie = seedReaderSessionCookie(env.db);
    const res = await getRuleParamsViaApi(cookie);
    expect(res.statusCode).toBe(403);
    expect((res.json() as ErrorBody).code).toBe('E_FORBIDDEN');
  });

  it('未改初始口令的管理员返回 403 E_MUST_CHANGE_PWD', async () => {
    const login = await adminLogin(env);
    expect(login.statusCode).toBe(200);
    const res = await getRuleParamsViaApi(sessionCookie(login));
    expect(res.statusCode).toBe(403);
    expect((res.json() as ErrorBody).code).toBe('E_MUST_CHANGE_PWD');
  });

  it('读取三类默认值与附录 B 一致（学生 10/30/1/30/3/3、教师 20/60/2/30/5/5、其他读者 5/15/1/15/2/3，单价 10 分）', async () => {
    const cookie = await readyAdminCookie(env);
    const res = await getRuleParamsViaApi(cookie);
    expect(res.statusCode).toBe(200);
    const data = (res.json() as { data: RuleParamsData }).data;
    expect(data.fineUnitFen).toBe(10);
    expect(data.params.map((item) => item.readerType)).toEqual([...READER_TYPE_ORDER]);
    for (const readerType of READER_TYPE_ORDER) {
      expect(valuesOf(findParam(data, readerType))).toEqual([...DEFAULT_ROWS[readerType]]);
    }
  });
});

describe('PUT /api/admin/rule-params —— 校验与整批拒绝', () => {
  it('单价为 0 被拒：400 E_PARAM_RANGE（field=fine_unit_fen），同批其他改动也不落库', async () => {
    const cookie = await readyAdminCookie(env);
    const res = await putRuleParams(cookie, {
      fineUnitFen: 0,
      params: [row('学生', { loanLimit: 12 })],
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as ErrorBody;
    expect(body.code).toBe('E_PARAM_RANGE');
    expect(body.field).toBe('fine_unit_fen');
    expect(body.message).toContain('逾期日罚款单价超出允许范围（整数 1–1000 分/册/天）');

    const after = (await getRuleParamsViaApi(cookie)).json() as { data: RuleParamsData };
    expect(after.data.fineUnitFen).toBe(10);
    expect(valuesOf(findParam(after.data, '学生'))).toEqual([...DEFAULT_ROWS['学生']]);
  });

  it('借期为 0 被拒：400 E_PARAM_RANGE（field=loan_days），同批合法单价也不落库', async () => {
    const cookie = await readyAdminCookie(env);
    const res = await putRuleParams(cookie, {
      fineUnitFen: 20,
      params: [row('教师', { loanDays: 0 })],
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as ErrorBody;
    expect(body.code).toBe('E_PARAM_RANGE');
    expect(body.field).toBe('loan_days');
    expect(body.message).toContain('借期天数超出允许范围（整数 1–365 天）');

    const after = (await getRuleParamsViaApi(cookie)).json() as { data: RuleParamsData };
    expect(after.data.fineUnitFen).toBe(10);
    expect(valuesOf(findParam(after.data, '教师'))).toEqual([...DEFAULT_ROWS['教师']]);
  });

  it('六项参数逐项越界 / 非整数 / 非数字一律 E_PARAM_RANGE（field 为 snake_case 参数名）', async () => {
    const cookie = await readyAdminCookie(env);
    const cases: Array<{
      camel: ParamKey;
      snake: string;
      label: string;
      constraint: string;
      values: unknown[];
    }> = [
      { camel: 'loanLimit', snake: 'loan_limit', label: '借阅上限', constraint: '整数 1–100 册', values: [0, 101, -1, 1.5, '10', null] },
      { camel: 'loanDays', snake: 'loan_days', label: '借期天数', constraint: '整数 1–365 天', values: [0, 366, 2.5, '30'] },
      { camel: 'maxRenew', snake: 'max_renew', label: '续借次数上限', constraint: '整数 0–10 次', values: [-1, 11, 0.5, '1'] },
      { camel: 'renewDays', snake: 'renew_days', label: '每次续借天数', constraint: '整数 1–365 天', values: [0, 366, 3.5] },
      { camel: 'reserveLimit', snake: 'reserve_limit', label: '预约上限', constraint: '整数 0–20 册', values: [-1, 21, 1.5] },
      { camel: 'holdDays', snake: 'hold_days', label: '到书保留天数', constraint: '整数 1–30 天', values: [0, 31, 1.5] },
    ];

    for (const item of cases) {
      for (const value of item.values) {
        const res = await putRuleParams(cookie, { params: [row('学生', { [item.camel]: value })] });
        expect(res.statusCode, `${item.camel}=${String(value)} 应返回 400`).toBe(400);
        const body = res.json() as ErrorBody;
        expect(body.code, `${item.camel}=${String(value)}`).toBe('E_PARAM_RANGE');
        expect(body.field, `${item.camel}=${String(value)}`).toBe(item.snake);
        expect(body.message).toContain(`${item.label}超出允许范围（${item.constraint}）`);
      }
    }

    const after = (await getRuleParamsViaApi(cookie)).json() as { data: RuleParamsData };
    for (const readerType of READER_TYPE_ORDER) {
      expect(valuesOf(findParam(after.data, readerType))).toEqual([...DEFAULT_ROWS[readerType]]);
    }
  });

  it('全局单价越界 / 非整数 / 非数字一律 E_PARAM_RANGE（field=fine_unit_fen）', async () => {
    const cookie = await readyAdminCookie(env);
    for (const value of [0, 1001, -5, 1.5, '10', null]) {
      const res = await putRuleParams(cookie, { fineUnitFen: value });
      expect(res.statusCode, `fineUnitFen=${String(value)} 应返回 400`).toBe(400);
      const body = res.json() as ErrorBody;
      expect(body.code).toBe('E_PARAM_RANGE');
      expect(body.field).toBe('fine_unit_fen');
      expect(body.message).toContain('逾期日罚款单价超出允许范围（整数 1–1000 分/册/天）');
    }
    const after = (await getRuleParamsViaApi(cookie)).json() as { data: RuleParamsData };
    expect(after.data.fineUnitFen).toBe(10);
  });

  it('读者类型非法 / 重复 / 无内容一律 400 E_VALIDATION', async () => {
    const cookie = await readyAdminCookie(env);

    const unknownType = await putRuleParams(cookie, {
      params: [{ ...row('学生'), readerType: '管理员' }],
    });
    expect(unknownType.statusCode).toBe(400);
    expect(unknownType.json()).toMatchObject({ code: 'E_VALIDATION', field: 'readerType' });

    const duplicate = await putRuleParams(cookie, {
      params: [row('学生'), row('学生', { loanLimit: 11 })],
    });
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.json()).toMatchObject({ code: 'E_VALIDATION', field: 'readerType' });

    const empty = await putRuleParams(cookie, {});
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toMatchObject({ code: 'E_VALIDATION', field: 'params' });

    const notArray = await putRuleParams(cookie, { params: 'oops' });
    expect(notArray.statusCode).toBe(400);
    expect(notArray.json()).toMatchObject({ code: 'E_VALIDATION', field: 'params' });

    const emptyRows = await putRuleParams(cookie, { params: [] });
    expect(emptyRows.statusCode).toBe(400);
    expect(emptyRows.json()).toMatchObject({ code: 'E_VALIDATION', field: 'params' });
  });

  it('边界最小值 / 最大值均可保存（含 max_renew 0 与 reserve_limit 0、单价 1 与 1000）', async () => {
    const cookie = await readyAdminCookie(env);

    const lower = await putRuleParams(cookie, {
      fineUnitFen: 1000,
      params: [{ readerType: '学生', loanLimit: 1, loanDays: 1, maxRenew: 0, renewDays: 1, reserveLimit: 0, holdDays: 1 }],
    });
    expect(lower.statusCode).toBe(200);
    const lowerData = (lower.json() as { data: RuleParamsData }).data;
    expect(lowerData.fineUnitFen).toBe(1000);
    expect(valuesOf(findParam(lowerData, '学生'))).toEqual([1, 1, 0, 1, 0, 1]);

    const upper = await putRuleParams(cookie, {
      fineUnitFen: 1,
      params: [{ readerType: '教师', loanLimit: 100, loanDays: 365, maxRenew: 10, renewDays: 365, reserveLimit: 20, holdDays: 30 }],
    });
    expect(upper.statusCode).toBe(200);
    const upperData = (upper.json() as { data: RuleParamsData }).data;
    expect(upperData.fineUnitFen).toBe(1);
    expect(valuesOf(findParam(upperData, '教师'))).toEqual([100, 365, 10, 365, 20, 30]);
    // 未提交的读者类型保持原值
    expect(valuesOf(findParam(upperData, '学生'))).toEqual([1, 1, 0, 1, 0, 1]);
    expect(valuesOf(findParam(upperData, '其他读者'))).toEqual([...DEFAULT_ROWS['其他读者']]);
  });
});

describe('PUT /api/admin/rule-params —— 保存后立即生效', () => {
  it('合法保存返回保存后的最新值，GET 与服务层读取一致', async () => {
    const cookie = await readyAdminCookie(env);
    const res = await putRuleParams(cookie, {
      fineUnitFen: 25,
      params: [row('学生', { loanLimit: 12, loanDays: 45, maxRenew: 3, renewDays: 20, reserveLimit: 4, holdDays: 6 })],
    });
    expect(res.statusCode).toBe(200);
    const data = (res.json() as { data: RuleParamsData }).data;
    expect(data.fineUnitFen).toBe(25);
    expect(valuesOf(findParam(data, '学生'))).toEqual([12, 45, 3, 20, 4, 6]);

    const after = (await getRuleParamsViaApi(cookie)).json() as { data: RuleParamsData };
    expect(after.data).toEqual(data);

    const serviceView = getRuleParams(env.db);
    expect(serviceView).toEqual(data);
    expect(ruleParam(env.db, '学生')).toEqual({
      readerType: '学生',
      loanLimit: 12,
      loanDays: 45,
      maxRenew: 3,
      renewDays: 20,
      reserveLimit: 4,
      holdDays: 6,
    });
    expect(ruleParamValues(env.db, '学生')).toEqual({
      loan_limit: 12,
      loan_days: 45,
      max_renew: 3,
      renew_days: 20,
      reserve_limit: 4,
      hold_days: 6,
    });
    expect(sysConfig(env.db)).toEqual({ fineUnitFen: 25 });
    expect(fineUnitFen(env.db)).toBe(25);
    // 未提交的读者类型不受影响
    expect(ruleParam(env.db, '教师').loanLimit).toBe(20);
    expect(ruleParam(env.db, '其他读者').holdDays).toBe(3);
  });

  it('兼容 snake_case 别名与 rules 键；只提交部分读者类型 / 只提交单价时不改其余行', async () => {
    const cookie = await readyAdminCookie(env);

    const snake = await putRuleParams(cookie, {
      fine_unit_fen: 30,
      rules: [
        { reader_type: '教师', loan_limit: 25, loan_days: 50, max_renew: 3, renew_days: 25, reserve_limit: 6, hold_days: 4 },
      ],
    });
    expect(snake.statusCode).toBe(200);
    const snakeData = (snake.json() as { data: RuleParamsData }).data;
    expect(snakeData.fineUnitFen).toBe(30);
    expect(valuesOf(findParam(snakeData, '教师'))).toEqual([25, 50, 3, 25, 6, 4]);
    expect(valuesOf(findParam(snakeData, '学生'))).toEqual([...DEFAULT_ROWS['学生']]);

    const priceOnly = await putRuleParams(cookie, { fineUnitFen: 15 });
    expect(priceOnly.statusCode).toBe(200);
    const priceData = (priceOnly.json() as { data: RuleParamsData }).data;
    expect(priceData.fineUnitFen).toBe(15);
    expect(valuesOf(findParam(priceData, '学生'))).toEqual([...DEFAULT_ROWS['学生']]);
    expect(valuesOf(findParam(priceData, '教师'))).toEqual([25, 50, 3, 25, 6, 4]);
    expect(valuesOf(findParam(priceData, '其他读者'))).toEqual([...DEFAULT_ROWS['其他读者']]);

    const oneRow = await putRuleParams(cookie, { params: [row('其他读者', { holdDays: 9 })] });
    expect(oneRow.statusCode).toBe(200);
    const oneData = (oneRow.json() as { data: RuleParamsData }).data;
    expect(oneData.fineUnitFen).toBe(15);
    expect(valuesOf(findParam(oneData, '其他读者'))).toEqual([5, 15, 1, 15, 2, 9]);
    expect(valuesOf(findParam(oneData, '教师'))).toEqual([25, 50, 3, 25, 6, 4]);
  });

  it('保存后新业务取到新参数与新快照；既有借阅 / 预约按各自快照不变', async () => {
    const cookie = await readyAdminCookie(env);
    const readerId = seedReader(env.db, 'R-SNAP-1', '学生');
    const biblioId = seedBiblio(env.db, '快照测试书目');
    const copyId = seedCopy(env.db, biblioId, 'C-SNAP-1', '借出');
    const loanDate = today();
    const dueDate = addDays(loanDate, 30);
    const loanId = seedOpenLoan(env.db, { biblioId, copyId, readerId, loanDate, dueDate, snapLoanDays: 30 });
    const reservationId = seedReservation(env.db, biblioId, readerId, '排队中');

    // 保存新参数：借期 60 天、可续借 4 次、每次续借 10 天、到书保留 7 天、借阅上限 9
    const res = await putRuleParams(cookie, {
      params: [row('学生', { loanLimit: 9, loanDays: 60, maxRenew: 4, renewDays: 10, holdDays: 7 })],
    });
    expect(res.statusCode).toBe(200);

    // 下一笔新业务（T-06/T-07 调用点）立即取到新值
    expect(ruleParam(env.db, '学生').loanLimit).toBe(9);
    expect(currentLoanSnapshot(env.db, '学生')).toEqual({
      snap_loan_days: 60,
      snap_max_renew: 4,
      snap_renew_days: 10,
      remaining_renew: 4,
      renewed_count: 0,
    });
    expect(currentReservationSnapshot(env.db, '学生')).toEqual({ snap_hold_days: 7 });

    // 既有借阅 / 预约的快照列与应还日不随参数变化
    const loanRow = env.db
      .prepare('SELECT snap_loan_days, snap_max_renew, snap_renew_days, remaining_renew, due_date FROM loan WHERE id = ?')
      .get(loanId) as { snap_loan_days: number; snap_max_renew: number; snap_renew_days: number; remaining_renew: number; due_date: string };
    expect(loanRow).toEqual({ snap_loan_days: 30, snap_max_renew: 1, snap_renew_days: 15, remaining_renew: 1, due_date: dueDate });

    const reservationRow = env.db
      .prepare('SELECT snap_hold_days FROM reservation WHERE id = ?')
      .get(reservationId) as { snap_hold_days: number };
    expect(reservationRow.snap_hold_days).toBe(3);
  });

  it('服务层 saveRuleParams 直调与路由保存等价（同事务写入并返回最新值）', async () => {
    const before = getRuleParams(env.db);
    expect(before.fineUnitFen).toBe(10);

    const saved = saveRuleParams(env.db, {
      fineUnitFen: 40,
      params: [row('其他读者', { loanLimit: 8, reserveLimit: 1 })],
    });
    expect(saved.fineUnitFen).toBe(40);
    expect(valuesOf(findParam(saved, '其他读者'))).toEqual([8, 15, 1, 15, 1, 3]);
    expect(getRuleParams(env.db)).toEqual(saved);
    expect(fineUnitFen(env.db)).toBe(40);
  });
});

describe('冻结与上限查询导出（供 T-06 / T-07 / T-08 复用）', () => {
  it('countOpenLoans 只统计在借；existsOverdueLoan 以 today() > due_date 判定（应还日当天不算逾期）', () => {
    const readerId = seedReader(env.db, 'R-FRZ-1', '学生');
    const biblioId = seedBiblio(env.db, '逾期测试书目');
    const copy1 = seedCopy(env.db, biblioId, 'C-FRZ-1', '借出');
    const copy2 = seedCopy(env.db, biblioId, 'C-FRZ-2', '借出');
    seedOpenLoan(env.db, { biblioId, copyId: copy1, readerId, dueDate: today() }); // 应还日 = 今天 → 未逾期
    seedOpenLoan(env.db, { biblioId, copyId: copy2, readerId, dueDate: addDays(today(), -1) }); // 昨天到期 → 逾期

    expect(countOpenLoans(env.db, readerId)).toBe(2);
    expect(existsOverdueLoan(env.db, readerId)).toBe(true);
    expect(existsOverdueLoan(env.db, readerId, addDays(today(), -1))).toBe(false);

    expect(loadFreezeFacts(env.db, readerId)).toEqual({
      overdueLoanCount: 1,
      unpaidFineFen: 0,
      unhandledDamageCount: 0,
    });

    const error = captureError(() => assertReaderNotFrozen(env.db, readerId));
    expect(error.code).toBe('E_FROZEN_OVERDUE');
    expect(error.details?.freezeReasons).toEqual(['E_FROZEN_OVERDUE']);
  });

  it('unpaidFineFen / existsUnpaidFine 只统计待缴罚款金额合计（分）', () => {
    const readerId = seedReader(env.db, 'R-FRZ-2', '学生');
    const biblioId = seedBiblio(env.db, '欠费测试书目');
    const copy1 = seedCopy(env.db, biblioId, 'C-FRZ-3', '在馆');
    const copy2 = seedCopy(env.db, biblioId, 'C-FRZ-4', '在馆');
    const loan1 = seedOpenLoan(env.db, { biblioId, copyId: copy1, readerId, dueDate: today() });
    const loan2 = seedOpenLoan(env.db, { biblioId, copyId: copy2, readerId, dueDate: today() });
    seedFine(env.db, loan1, readerId, 30, '待缴');
    seedFine(env.db, loan2, readerId, 50, '已缴');

    expect(unpaidFineFen(env.db, readerId)).toBe(30);
    expect(existsUnpaidFine(env.db, readerId)).toBe(true);
    expect(loadFreezeFacts(env.db, readerId)).toEqual({
      overdueLoanCount: 0,
      unpaidFineFen: 30,
      unhandledDamageCount: 0,
    });

    const error = captureError(() => assertReaderNotFrozen(env.db, readerId));
    expect(error.code).toBe('E_FROZEN_FINE');
    expect(error.details?.freezeReasons).toEqual(['E_FROZEN_FINE']);
  });

  it('existsUnhandledDamage 只看挂在本人借阅上的「未处理」损坏副本', () => {
    const readerId = seedReader(env.db, 'R-FRZ-3', '学生');
    const otherReaderId = seedReader(env.db, 'R-FRZ-4', '教师');
    const biblioId = seedBiblio(env.db, '损坏测试书目');
    const copy1 = seedCopy(env.db, biblioId, 'C-FRZ-5', '借出');
    const copy2 = seedCopy(env.db, biblioId, 'C-FRZ-6', '在馆');
    const copy3 = seedCopy(env.db, biblioId, 'C-FRZ-7', '借出');
    const loan1 = seedOpenLoan(env.db, { biblioId, copyId: copy1, readerId, dueDate: today() });
    markCopyDamaged(env.db, copy2, loan1); // 读者甲的借阅登记了损坏未处理
    const otherLoan = seedOpenLoan(env.db, { biblioId, copyId: copy3, readerId: otherReaderId, dueDate: today() });
    markCopyDamaged(env.db, copy3, otherLoan); // 读者乙的借阅也登记损坏

    expect(existsUnhandledDamage(env.db, readerId)).toBe(true);
    expect(loadFreezeFacts(env.db, readerId).unhandledDamageCount).toBe(1);
    expect(loadFreezeFacts(env.db, otherReaderId).unhandledDamageCount).toBe(1);

    const error = captureError(() => assertReaderNotFrozen(env.db, readerId));
    expect(error.code).toBe('E_FROZEN_DAMAGE');
    expect(error.details?.freezeReasons).toEqual(['E_FROZEN_DAMAGE']);
  });

  it('三条件同时命中时按 逾期 → 欠费 → 损坏 取首个码，details.freezeReasons 附全部命中码', () => {
    const readerId = seedReader(env.db, 'R-FRZ-5', '学生');
    const biblioId = seedBiblio(env.db, '冻结顺序书目');
    const copy1 = seedCopy(env.db, biblioId, 'C-FRZ-8', '借出');
    const copy2 = seedCopy(env.db, biblioId, 'C-FRZ-9', '在馆');
    const loanId = seedOpenLoan(env.db, { biblioId, copyId: copy1, readerId, dueDate: addDays(today(), -2) });
    seedFine(env.db, loanId, readerId, 40, '待缴');
    markCopyDamaged(env.db, copy2, loanId);

    expect(loadFreezeFacts(env.db, readerId)).toEqual({
      overdueLoanCount: 1,
      unpaidFineFen: 40,
      unhandledDamageCount: 1,
    });

    const error = captureError(() => assertReaderNotFrozen(env.db, readerId));
    expect(error.code).toBe('E_FROZEN_OVERDUE');
    expect(error.details?.freezeReasons).toEqual(['E_FROZEN_OVERDUE', 'E_FROZEN_FINE', 'E_FROZEN_DAMAGE']);

    // 单独看欠费与损坏也各自可判定（调用方按需取用）
    expect(existsOverdueLoan(env.db, readerId)).toBe(true);
    expect(existsUnpaidFine(env.db, readerId)).toBe(true);
    expect(existsUnhandledDamage(env.db, readerId)).toBe(true);
  });

  it('countActiveReservations 只统计有效预约（排队中 + 已到书待取）', () => {
    const readerId = seedReader(env.db, 'R-FRZ-6', '学生');
    const biblio1 = seedBiblio(env.db, '预约书目一');
    const biblio2 = seedBiblio(env.db, '预约书目二');
    const biblio3 = seedBiblio(env.db, '预约书目三');
    seedReservation(env.db, biblio1, readerId, '排队中');
    seedReservation(env.db, biblio2, readerId, '已到书待取');
    seedReservation(env.db, biblio3, readerId, '已取消');

    expect(countActiveReservations(env.db, readerId)).toBe(2);
    // 无借阅 / 罚款 / 损坏时冻结事实全为 0，assertReaderNotFrozen 不抛
    expect(loadFreezeFacts(env.db, readerId)).toEqual({ overdueLoanCount: 0, unpaidFineFen: 0, unhandledDamageCount: 0 });
    expect(() => assertReaderNotFrozen(env.db, readerId)).not.toThrow();
  });
});

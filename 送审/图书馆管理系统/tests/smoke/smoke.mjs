#!/usr/bin/env node
/**
 * 启动冒烟脚本（T-10；REQ-32、REQ-33、NFR-10、NFR-11、NFR-16、NFR-19、AC-01、AC-03、AC-39）。
 *
 * 用途：在**真实构建产物**（`dist/server/index.js` + `dist/web`）上，用一条命令验证「一条命令启动」后的交付状态：
 *   0) 清库首启 → 初始数据（1 管理员 / 3 条规则 / 1 条单价 10 分 / 6 个基础分类），业务表 0 条；
 *   1) `routes/index.ts` 装配完成：54 条业务路由 + `GET /api/health` 全部注册在 Fastify 路由表；
 *   2) 同源静态托管：`GET /` 返回前端 HTML，可回取构建 JS，且 15 个页面 chunk（A1..A9 / R1..R6）均在 `dist/web/assets`；
 *   3) 匿名白名单只有 `GET /api/books`、`GET /api/books/:id`、两个登录接口；其余接口匿名 → 401 `E_SESSION_EXPIRED`；
 *   4) 首次管理员登录 → 强制改密门槛（403 `E_MUST_CHANGE_PWD`）→ 改密后恢复正常访问（`GET /api/admin/rule-params` 200）；
 *   5) `routes/index.ts` 注入的 `hooks.advanceQueue` 真的走通：停用读者 → 取消其「已到书待取」预约并释放锁定副本 →
 *      顺延队首「排队中」预约（`queueAdvanced === true`）→ 新「已到书待取」+ 副本「预约保留」+「预约到书」通知；
 *   6) 错误兜底响应体 `{ code, message }`（404 / 400 / 403 / 401），且不含堆栈与 SQL；缺失静态资源不退回 index.html；
 *   7) 定时任务随启动接通：`onListen` → `startExpiryScheduler` 的启动补扫日志可见；二次启动幂等（`seeded=false`）
 *      且停机期间已过期的「已到书待取」预约在启动时被清扫为「已失效 / 到期未取」。
 *
 * 用法（在项目根目录）：
 *   npm run build
 *   node tests/smoke/smoke.mjs
 *
 * 约定与边界：
  * - **只读取**构建产物与临时数据库（`os.tmpdir()` 下的临时目录，跑完即删），不触碰 `data/library.db`；
 * - **数据库驱动**：优先用真实的 `better-sqlite3` 原生模块（Node 20 环境）；若本机原生绑定不可用且当前 Node 自带
 *   `node:sqlite`（Node ≥ 22.5），脚本在进程内以 `node:sqlite` 实现的最小 API 子集回退（仅本脚本生效，生产代码不引用；
 *   与 tests/api/*.test.ts 的 T03-SQLITE-FALLBACK 同一策略），并在开头打印实际使用的驱动；
 * - 冒烟中通过 `LIB_FIXED_NOW=2026-03-10` 注入固定时钟（仅测试/验收用，见 README）；业务写入用少量直接 SQL 造数据
 *   （等价于 tests/api/*.test.ts 的种子函数），其余全部走真实 HTTP（真实监听 `127.0.0.1:<空闲端口>`）；
 * - 退出码：0 = 全部通过；1 = 有任一项失败或启动失败。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, '..', '..');
process.chdir(PROJECT_ROOT);

const DIST_SERVER_ENTRY = path.join(PROJECT_ROOT, 'dist', 'server', 'index.js');
const DIST_ROUTES_ENTRY = path.join(PROJECT_ROOT, 'dist', 'server', 'routes', 'index.js');
const DIST_SESSION_ENTRY = path.join(PROJECT_ROOT, 'dist', 'server', 'guards', 'session.js');
const DIST_WEB_DIR = path.join(PROJECT_ROOT, 'dist', 'web');
const DIST_WEB_INDEX = path.join(DIST_WEB_DIR, 'index.html');

if (!fs.existsSync(DIST_SERVER_ENTRY) || !fs.existsSync(DIST_WEB_INDEX)) {
  console.error('[smoke] 缺少构建产物：请先在项目根目录执行 `npm run build`（需要 dist/server/index.js 与 dist/web/index.html）。');
  process.exit(1);
}

/* ------------------------------------------------------------------ *
 * 环境适配：better-sqlite3 原生绑定不可用时回退到 node:sqlite（仅本脚本进程内生效）
 * ------------------------------------------------------------------ *
 * 与 tests/api/*.test.ts 的 T03-SQLITE-FALLBACK 同一策略（生产代码不引用本适配）：
 * - 原生模块可用（Node 20 + 已安装/已编译 better-sqlite3）→ 原样使用真实模块；
 * - 原生绑定不可用（如离线环境未执行 install 脚本，本机 Node 版本与引擎不一致）且当前 Node 自带 node:sqlite
 *   （Node ≥ 22.5）→ 用 node:sqlite 实现的最小 better-sqlite3 API 子集
 *   （项目只用 exec / prepare / pragma / inTransaction / open / close）。
 * 真实环境（Node 20 + better-sqlite3）应复跑本脚本以确认原生路径；命中回退时脚本会在开头打印提示行。
 */
function installBetterSqlite3Fallback() {
  const originalLoad = Module._load;
  let resolved = null; // 'real' | 'shim'
  let cachedModule = null;

  Module._load = function loadWithFallback(request, parent, isMain) {
    if (request !== 'better-sqlite3') return originalLoad.call(Module, request, parent, isMain);
    if (resolved !== null) return cachedModule;

    // 1) 先试真实原生模块：构造 :memory: 探针判定是否真的可用
    try {
      const real = originalLoad.call(Module, request, parent, isMain);
      for (const candidate of [real?.default, real]) {
        if (typeof candidate !== 'function') continue;
        try {
          const probe = new candidate(':memory:');
          probe.close?.();
          resolved = 'real';
          cachedModule = real;
          return real;
        } catch {
          /* 换一个导出形状再试；都不可用则走回退 */
        }
      }
    } catch {
      /* 模块加载本身失败也走回退 */
    }

    // 2) 回退：node:sqlite 最小 API 子集
    const getBuiltin = process.getBuiltinModule;
    const sqlite = typeof getBuiltin === 'function' ? getBuiltin.call(process, 'node:sqlite') : undefined;
    if (sqlite === undefined || typeof sqlite.DatabaseSync !== 'function') {
      throw new Error(
        'better-sqlite3 原生绑定不可用，且当前 Node 无 node:sqlite（需 Node ≥ 22 或安装 better-sqlite3 原生模块后重跑）',
      );
    }

    const mapError = (error) => {
      const message = typeof error?.message === 'string' ? error.message : String(error);
      if (message.startsWith('UNIQUE constraint failed')) error.code = 'SQLITE_CONSTRAINT_UNIQUE';
      else if (message.startsWith('CHECK constraint failed')) error.code = 'SQLITE_CONSTRAINT_CHECK';
      else if (message.startsWith('FOREIGN KEY constraint failed')) error.code = 'SQLITE_CONSTRAINT_FOREIGNKEY';
      else if (message.startsWith('NOT NULL constraint failed')) error.code = 'SQLITE_CONSTRAINT_NOTNULL';
      throw error;
    };

    class ShimStatement {
      constructor(stmt) {
        this.stmt = stmt;
      }
      get(...params) {
        try {
          return this.stmt.get(...params);
        } catch (error) {
          return mapError(error);
        }
      }
      all(...params) {
        try {
          return this.stmt.all(...params);
        } catch (error) {
          return mapError(error);
        }
      }
      run(...params) {
        try {
          const info = this.stmt.run(...params);
          return { changes: Number(info.changes), lastInsertRowid: Number(info.lastInsertRowid) };
        } catch (error) {
          return mapError(error);
        }
      }
    }

    class ShimDatabase {
      constructor(dbPath) {
        this.db = new sqlite.DatabaseSync(dbPath);
        this.isOpen = true;
        this.inTx = false;
      }
      get open() {
        return this.isOpen;
      }
      get inTransaction() {
        return this.inTx;
      }
      track(sql) {
        const head = (sql.trim().split(/\s+/)[0] ?? '').toUpperCase();
        if (head === 'BEGIN' || head === 'SAVEPOINT') this.inTx = true;
        else if (head === 'COMMIT' || head === 'ROLLBACK' || head === 'RELEASE') this.inTx = false;
      }
      pragma(sql) {
        try {
          this.db.exec(`PRAGMA ${sql}`);
          return [];
        } catch (error) {
          return mapError(error);
        }
      }
      exec(sql) {
        try {
          this.db.exec(sql);
          this.track(sql);
        } catch (error) {
          mapError(error);
        }
      }
      prepare(sql) {
        try {
          return new ShimStatement(this.db.prepare(sql));
        } catch (error) {
          return mapError(error);
        }
      }
      close() {
        this.isOpen = false;
        this.db.close();
      }
    }

        ShimDatabase.__libShim = true;
    resolved = 'shim';
    cachedModule = ShimDatabase;
    return ShimDatabase;
  };
}

installBetterSqlite3Fallback();
console.log(
  `[smoke] 数据库驱动：${(() => {
    try {
      const probe = require('better-sqlite3');
      const Candidate = typeof probe === 'function' ? probe : probe?.default;
      return Candidate && Candidate.__libShim === true
        ? 'node:sqlite 回退（本机 better-sqlite3 原生绑定不可用；真实环境请在 Node 20 + better-sqlite3 下复跑）'
        : 'better-sqlite3 原生模块';
    } catch (error) {
      return `不可用（${error instanceof Error ? error.message : String(error)}）`;
    }
  })()}`,
);

const { startServer } = require(DIST_SERVER_ENTRY);
const routes = require(DIST_ROUTES_ENTRY);
const { SESSION_COOKIE_NAME } = require(DIST_SESSION_ENTRY);

/** 固定时钟（仅验收/测试注入；见 domain/clock.ts 与 README）。 */
const FIXED_NOW = '2026-03-10';
/** 改密后使用的新管理员口令（满足策略：≥ 8 位且含字母与数字）。 */
const NEW_ADMIN_PASSWORD = 'SmokeAdmin2026';
/** 业务表（首启必须 0 条）。 */
const BUSINESS_TABLES = ['biblio', 'copy', 'reader', 'loan', 'reservation', 'fine', 'notification', 'session'];
/** 15 个页面 chunk 的前缀（A1..A9 管理端 + R1..R6 读者端）。 */
const PAGE_CHUNK_RE = /^(A[1-9]|R[1-6])[A-Za-z0-9]*-[A-Za-z0-9_-]+\.js$/;

const results = [];
let port = 0;

/* ------------------------------------------------------------------ *
 * 断言步骤收集
 * ------------------------------------------------------------------ */

async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  [PASS] ${name}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({ name, ok: false, message });
    console.log(`  [FAIL] ${name}`);
    console.log(`         ${message.split('\n').join('\n         ')}`);
  }
}

/* ------------------------------------------------------------------ *
 * 基础设施：空闲端口 / HTTP / 日志捕获 / 直接 SQL 造数
 * ------------------------------------------------------------------ */

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const found = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => resolve(found));
    });
  });
}

async function http(method, pathname, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (options.cookie) headers.cookie = options.cookie;
  let payload;
  if (options.rawBody !== undefined) {
    payload = options.rawBody;
    if (headers['content-type'] === undefined) headers['content-type'] = 'application/json';
  } else if (options.body !== undefined) {
    payload = JSON.stringify(options.body);
    headers['content-type'] = 'application/json';
  }
    const url = `http://127.0.0.1:${port}${pathname}`;
  const init = { method, headers, body: payload };
  let response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    // 「关闭 → 同一端口二次启动」后，Node 内置 fetch（undici）可能复用指向旧实例的失效 keep-alive 连接，
    // 表现为 fetch failed；仅对幂等方法（GET/HEAD）换新连接重试一次，避免对写请求造成重复提交。
    if ((method === 'GET' || method === 'HEAD') && error instanceof TypeError) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      response = await fetch(url, init);
    } else {
      throw error;
    }
  }
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const rawSetCookie =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : response.headers.get('set-cookie') === null
        ? []
        : [String(response.headers.get('set-cookie'))];
  const sid = rawSetCookie.map((item) => item.split(';')[0]).find((item) => item.startsWith(`${SESSION_COOKIE_NAME}=`)) ?? null;
  return { status: response.status, text, json, setCookies: rawSetCookie, cookie: sid, contentType: response.headers.get('content-type') ?? '' };
}

/** 捕获启动期间的 console.log（`quiet:true` 时仅定时任务会打印启动补扫日志）。 */
function captureLogs() {
  const lines = [];
  const original = console.log;
  console.log = (...args) => {
    lines.push(args.map((arg) => (typeof arg === 'string' ? arg : String(arg))).join(' '));
  };
  return { lines, restore: () => { console.log = original; } };
}

function countRows(db, table) {
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
}

function insertBiblioRow(db, title) {
  const category = db.prepare('SELECT id FROM category ORDER BY id LIMIT 1').get();
  const info = db
    .prepare(`INSERT INTO biblio (title, category_id, status, created_at) VALUES (?, ?, '正常', '2026-03-01T00:00:00.000Z')`)
    .run(title, category.id);
  return Number(info.lastInsertRowid);
}

function insertCopyRow(db, biblioId, copyCode, status) {
  const info = db
    .prepare(
      `INSERT INTO copy (copy_code, biblio_id, location, status, damage_flag, damage_loan_id, created_at)
       VALUES (?, ?, 'A-01', ?, '无', NULL, '2026-03-01T00:00:00.000Z')`,
    )
    .run(copyCode, biblioId, status);
  return Number(info.lastInsertRowid);
}

function insertReaderRow(db, cardNo, name) {
  const info = db
    .prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, contact, status, password_hash,
                           cred_version, must_change_pwd, failed_count, locked_until, created_at)
       VALUES (?, ?, ?, '学生', NULL, '正常', 'smoke-placeholder-password-hash', 0, 0, 0, NULL, '2026-03-01T00:00:00.000Z')`,
    )
    .run(name, cardNo.toLowerCase(), cardNo);
  return Number(info.lastInsertRowid);
}

function insertReservationRow(db, p) {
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
      p.createdAt,
      p.readyDate ?? null,
      p.holdDeadline ?? null,
      p.snapHoldDays ?? 3,
      p.terminalReason ?? null,
      p.terminalAt ?? null,
    );
  return Number(info.lastInsertRowid);
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-smoke-'));
  const dbPath = path.join(tmpDir, 'library.db');
  const dataDir = path.join(PROJECT_ROOT, 'data');
  const logDir = path.join(dataDir, 'logs');
  const hadLogDir = fs.existsSync(logDir);
  const savedEnv = {
    PORT: process.env.PORT,
    HOST: process.env.HOST,
    DB_PATH: process.env.DB_PATH,
    LIB_FIXED_NOW: process.env.LIB_FIXED_NOW,
  };

  port = await findFreePort();
  process.env.PORT = String(port);
  process.env.HOST = '127.0.0.1';
  process.env.DB_PATH = dbPath;
  process.env.LIB_FIXED_NOW = FIXED_NOW;

  console.log(`[smoke] 项目根目录：${PROJECT_ROOT}`);
  console.log(`[smoke] 临时数据库：${dbPath}`);
  console.log(`[smoke] 监听地址：http://127.0.0.1:${port}（固定时钟 LIB_FIXED_NOW=${FIXED_NOW}）`);

  let started1 = null;
  let started2 = null;
  let adminCookie = null;
  let mainError = null;

  try {
    /* ---------------- 第一次启动：清库首启 ---------------- */
    console.log('\n— 第一次启动（清库首启） —');
    const cap1 = captureLogs();
    try {
      started1 = await startServer({ quiet: true });
    } finally {
      cap1.restore();
    }
    const db1 = started1.db;

    await step('首启初始化状态：1 管理员 / 3 条规则 / 单价 10 分 / 6 个基础分类 / 业务表 0 条', () => {
      assert.equal(started1.seed.seeded, true, '首次启动应执行初始化写入（seed.seeded === true）');
      assert.equal(countRows(db1, 'admin_account'), 1);
      assert.equal(countRows(db1, 'rule_param'), 3);
      assert.equal(countRows(db1, 'sys_config'), 1);
      assert.equal(db1.prepare('SELECT fine_unit_fen FROM sys_config WHERE id = 1').get().fine_unit_fen, 10);
      assert.equal(countRows(db1, 'category'), 6);
      for (const table of BUSINESS_TABLES) {
        assert.equal(countRows(db1, table), 0, `${table} 在初始状态下应为 0 条`);
      }
    });

    await step('路由装配：54 条业务路由 + GET /api/health 全部在 Fastify 路由表中', () => {
      assert.equal(routes.BUSINESS_ROUTES.length, 54, '业务路由签名应为 54 条');
      assert.equal(routes.BUSINESS_ROUTES.length, 54);
      const missing = routes.BUSINESS_ROUTES.filter((signature) => {
        const index = signature.indexOf(' ');
        const method = signature.slice(0, index);
        const url = signature.slice(index + 1);
        return !started1.app.hasRoute({ method, url });
      });
      assert.deepEqual(missing, [], `以下声明路由未注册到 Fastify：${missing.join(' , ')}`);
      assert.equal(started1.app.hasRoute({ method: 'GET', url: routes.HEALTH_PATH }), true, '健康检查路由未注册');
      assert.equal(routes.HEALTH_ROUTE, `GET ${routes.HEALTH_PATH}`);
    });

    await step('健康检查：GET /api/health → 200 { data: { status: "ok" } }', async () => {
      const res = await http('GET', '/api/health');
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { data: { status: 'ok' } });
    });

    await step('同源静态托管：GET / 返回前端 HTML（含 #root 与构建 JS），15 个页面 chunk（A1..A9 / R1..R6）齐备', async () => {
      const html = await http('GET', '/');
      assert.equal(html.status, 200);
      assert.match(html.contentType, /text\/html/);
      assert.match(html.text, /id="root"/, 'index.html 应含 #root 挂载点');
      const srcMatch = /src="([^"]+\.js)"/.exec(html.text);
      assert.ok(srcMatch !== null, 'index.html 应引用构建后的入口 JS');
      const rawSrc = srcMatch[1];
      const assetPath = rawSrc.startsWith('./') ? `/${rawSrc.slice(2)}` : rawSrc.startsWith('/') ? rawSrc : `/${rawSrc}`;
      const asset = await http('GET', assetPath);
      assert.equal(asset.status, 200, `入口 JS ${assetPath} 应可回取`);
      assert.match(asset.contentType, /javascript/);
      assert.ok(asset.text.length > 0, '入口 JS 不应为空');

      const assetFiles = fs.readdirSync(path.join(DIST_WEB_DIR, 'assets'));
      const pageChunks = assetFiles.filter((file) => PAGE_CHUNK_RE.test(file));
      const pagePrefixes = new Set(pageChunks.map((file) => /^(A[1-9]|R[1-6])/.exec(file)[0]));
      const expected = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6'];
      const missing = expected.filter((prefix) => !pagePrefixes.has(prefix));
      assert.deepEqual(missing, [], `缺少页面 chunk：${missing.join(' , ')}（实际 chunk：${pageChunks.join(' , ')}）`);
    });

    await step('匿名白名单：仅 GET /api/books、GET /api/books/:id 与两个登录接口可匿名；其余匿名 → 401 E_SESSION_EXPIRED', async () => {
      const books = await http('GET', '/api/books');
      assert.equal(books.status, 200);
      assert.ok(Array.isArray(books.json.data), 'GET /api/books 应返回 data 数组');

      const bookOne = await http('GET', '/api/books/1');
      assert.equal(bookOne.status, 404, 'GET /api/books/:id 匿名可访问（无数据 → 404 而非 401）');
      assert.equal(bookOne.json.code, 'E_NOT_FOUND');

      const badLogin = await http('POST', '/api/auth/admin/login', { body: { username: 'admin', password: 'wrong-pass-1' } });
      assert.equal(badLogin.status, 401, '登录接口匿名可访问（凭据错误 → 401 E_AUTH_FAILED）');
      assert.equal(badLogin.json.code, 'E_AUTH_FAILED');

      const guarded = [
        ['GET', '/api/auth/me'],
        ['GET', '/api/admin/rule-params'],
        ['GET', '/api/admin/reports/collection'],
        ['GET', '/api/reader/loans'],
        ['POST', '/api/admin/readers'],
        ['POST', '/api/reader/reservations'],
      ];
      for (const [method, pathname] of guarded) {
        const res = await http(method, pathname, method === 'POST' ? { body: {} } : {});
        assert.equal(res.status, 401, `${method} ${pathname} 匿名应为 401，实际 ${res.status}`);
        assert.equal(res.json.code, 'E_SESSION_EXPIRED', `${method} ${pathname} 原因码应为 E_SESSION_EXPIRED`);
      }
    });

    await step('首次管理员登录 → 强制改密门槛：未改密前管理端业务接口 403 E_MUST_CHANGE_PWD', async () => {
      assert.equal(typeof started1.seed.initialPassword, 'string', '首次启动应返回一次性初始口令（仅供参考，不打印）');
      const login = await http('POST', '/api/auth/admin/login', {
        body: { username: 'admin', password: started1.seed.initialPassword },
      });
      assert.equal(login.status, 200);
      assert.equal(login.json.data.mustChangePassword, true);
      assert.ok(login.cookie !== null, `响应应写入 ${SESSION_COOKIE_NAME} Cookie`);
      assert.ok(!login.text.includes(started1.seed.initialPassword), '响应体不得回显口令明文');

      const blocked = await http('GET', '/api/admin/rule-params', { cookie: login.cookie });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.json.code, 'E_MUST_CHANGE_PWD');
      adminCookie = login.cookie;
    });

    await step('改密后进入管理端：GET /api/admin/rule-params → 单价 10 分 + 学生/教师/其他读者 3 条规则', async () => {
      assert.ok(adminCookie !== null, '前置步骤未取得改密前的管理员会话');
      const changed = await http('POST', '/api/auth/password/change', {
        cookie: adminCookie,
        body: { newPassword: NEW_ADMIN_PASSWORD, confirmPassword: NEW_ADMIN_PASSWORD },
      });
      assert.equal(changed.status, 200);
      assert.equal(changed.json.data.mustChangePassword, false);

      const relogin = await http('POST', '/api/auth/admin/login', { body: { username: 'admin', password: NEW_ADMIN_PASSWORD } });
      assert.equal(relogin.status, 200);
      assert.equal(relogin.json.data.mustChangePassword, false);
      assert.ok(relogin.cookie !== null);
      adminCookie = relogin.cookie;

      const ruleParams = await http('GET', '/api/admin/rule-params', { cookie: adminCookie });
      assert.equal(ruleParams.status, 200);
      assert.equal(ruleParams.json.data.fineUnitFen, 10);
      assert.equal(ruleParams.json.data.params.length, 3);
      const types = ruleParams.json.data.params.map((item) => item.readerType).sort();
      assert.deepEqual(types, ['其他读者', '学生', '教师'].sort());
    });

    await step('注入的 hooks.advanceQueue 真的走通：停用读者 → 取消已到书待取并释放锁定副本 → 顺延队首 + 预约到书通知', async () => {
      assert.ok(adminCookie !== null, '前置步骤未取得管理员会话');
      const biblioId = insertBiblioRow(db1, '冒烟-队列顺延');
      const copyId = insertCopyRow(db1, biblioId, 'SMOKE-CP-001', '预约保留');
      const readerA = insertReaderRow(db1, 'SMOKEA001', '冒烟读者甲');
      const readerB = insertReaderRow(db1, 'SMOKEB001', '冒烟读者乙');
      const resA = insertReservationRow(db1, {
        readerId: readerA,
        biblioId,
        copyId,
        status: '已到书待取',
        createdAt: '2026-03-01T00:00:00.000Z',
        readyDate: FIXED_NOW,
        holdDeadline: '2026-03-13',
        snapHoldDays: 3,
      });
      const resB = insertReservationRow(db1, {
        readerId: readerB,
        biblioId,
        status: '排队中',
        createdAt: '2026-03-05T00:00:00.000Z',
        snapHoldDays: 3,
      });

      const disabled = await http('POST', `/api/admin/readers/${readerA}/status`, {
        cookie: adminCookie,
        body: { status: '停用' },
      });
      assert.equal(disabled.status, 200);
      assert.equal(disabled.json.data.changed, true);
      assert.equal(disabled.json.data.releasedCopyCount, 1, '应释放 1 个锁定副本');
      assert.equal(
        disabled.json.data.queueAdvanced,
        true,
        'queueAdvanced 应为 true（false 说明 routes/index.ts 未把 hooks.advanceQueue 注入 registerReaderAdminRoutes）',
      );

      const rowA = db1.prepare('SELECT status, terminal_reason FROM reservation WHERE id = ?').get(resA);
      assert.equal(rowA.status, '已取消');
      assert.equal(rowA.terminal_reason, '读者账号停用');

      const rowB = db1.prepare('SELECT status, locked_copy_id, ready_date, hold_deadline FROM reservation WHERE id = ?').get(resB);
      assert.equal(rowB.status, '已到书待取', '队首「排队中」预约应被顺延为「已到书待取」');
      assert.equal(rowB.locked_copy_id, copyId, '顺延后应锁定刚释放的副本');
      assert.equal(rowB.ready_date, FIXED_NOW, '到书日应取服务端当天日期');
      assert.equal(rowB.hold_deadline, '2026-03-13', '保留截止日 = 到书日 + 快照保留天数（3）');

      assert.equal(db1.prepare('SELECT status FROM copy WHERE id = ?').get(copyId).status, '预约保留');
      assert.equal(
        Number(db1.prepare(`SELECT COUNT(*) AS n FROM notification WHERE reservation_id = ? AND type = '预约到书'`).get(resB).n),
        1,
        '顺延应写 1 条「预约到书」通知',
      );
    });

    await step('角色边界与出参形状：管理员访问读者端 → 403 E_FORBIDDEN；未登录管理员端 401；管理端列表返回 data + pagination', async () => {
      assert.ok(adminCookie !== null, '前置步骤未取得管理员会话');
      const forbidden = await http('GET', '/api/reader/loans', { cookie: adminCookie });
      assert.equal(forbidden.status, 403);
      assert.equal(forbidden.json.code, 'E_FORBIDDEN');

      const readers = await http('GET', '/api/admin/readers', { cookie: adminCookie });
      assert.equal(readers.status, 200);
      assert.ok(Array.isArray(readers.json.data));
      assert.ok(readers.json.pagination !== undefined, '列表响应应带 pagination');
      assert.equal(readers.json.pagination.total, 2, '应能读到冒烟造出的 2 个读者');
    });

    await step('错误兜底：未知 API → 404 { code, message }；坏 JSON → 400 E_VALIDATION；缺失静态资源 → 404 不退回 index.html；响应不含堆栈/SQL', async () => {
      const notFound = await http('GET', '/api/not-exist');
      assert.equal(notFound.status, 404);
      assert.equal(notFound.json.code, 'E_NOT_FOUND');
      assert.equal(typeof notFound.json.message, 'string');
      assert.ok(!/stack|Error:|SELECT |INSERT |sqlite/i.test(notFound.text), '404 响应不得泄露内部细节');

      const badJson = await http('POST', '/api/auth/admin/login', { rawBody: '{' });
      assert.equal(badJson.status, 400);
      assert.equal(badJson.json.code, 'E_VALIDATION');
      assert.ok(!/stack|Error:|SyntaxError/i.test(badJson.text), '400 响应不得泄露解析细节');

      const missingAsset = await http('GET', '/assets/not-exist-file.js');
      assert.equal(missingAsset.status, 404);
      assert.equal(missingAsset.json.code, 'E_NOT_FOUND');
    });

    await step('定时任务随启动接通：onListen → startExpiryScheduler 的启动补扫日志出现在启动输出中', () => {
      const sweepLines = cap1.lines.filter((line) => line.includes('[到期失效定时任务]'));
      assert.ok(sweepLines.length >= 1, `启动输出未出现到期失效补扫日志（实际输出：${cap1.lines.join(' | ') || '（空）'}）`);
      assert.match(sweepLines[0], new RegExp(FIXED_NOW), '补扫日志应使用当天日期（受 LIB_FIXED_NOW 固定）');
    });

    /* ---------------- 二次启动：幂等 + 启动补扫 ---------------- */
    const biblio2 = insertBiblioRow(db1, '冒烟-到期失效');
    const copy2 = insertCopyRow(db1, biblio2, 'SMOKE-CP-002', '预约保留');
    const readerC = insertReaderRow(db1, 'SMOKEC001', '冒烟读者丙');
    const resC = insertReservationRow(db1, {
      readerId: readerC,
      biblioId: biblio2,
      copyId: copy2,
      status: '已到书待取',
      createdAt: '2026-02-20T00:00:00.000Z',
      readyDate: '2026-02-26',
      holdDeadline: '2026-03-01',
      snapHoldDays: 3,
    });

    await step('关闭服务：close() 幂等（连续两次调用不抛错）', async () => {
      await started1.close();
      await started1.close();
    });

    console.log('\n— 第二次启动（同一数据库：验证幂等初始化与启动补扫） —');
    const cap2 = captureLogs();
    try {
      started2 = await startServer({ quiet: true });
    } finally {
      cap2.restore();
    }
    const db2 = started2.db;

    await step('二次启动幂等：seeded=false，初始数据不重复写入（仍 1 管理员 / 3 规则 / 6 分类）', () => {
      assert.equal(started2.seed.seeded, false, '同一数据库二次启动不应再写初始数据');
      assert.equal(started2.seed.initialPassword, null, '二次启动不应再产生一次性初始口令');
      assert.equal(countRows(db2, 'admin_account'), 1);
      assert.equal(countRows(db2, 'rule_param'), 3);
      assert.equal(countRows(db2, 'sys_config'), 1);
      assert.equal(countRows(db2, 'category'), 6);
    });

    await step('启动补扫：停机期间已过期的「已到书待取」→「已失效 / 到期未取」+ 预约失效通知 + 副本回在馆', () => {
      const rowC = db2.prepare('SELECT status, terminal_reason FROM reservation WHERE id = ?').get(resC);
      assert.equal(rowC.status, '已失效');
      assert.equal(rowC.terminal_reason, '到期未取');
      assert.equal(db2.prepare('SELECT status FROM copy WHERE id = ?').get(copy2).status, '在馆', '无排队预约时释放副本应回到「在馆」');
      assert.equal(
        Number(db2.prepare(`SELECT COUNT(*) AS n FROM notification WHERE reservation_id = ? AND type = '预约失效'`).get(resC).n),
        1,
        '到期失效应写 1 条「预约失效」通知',
      );
      const sweepLines = cap2.lines.filter((line) => line.includes('[到期失效定时任务]'));
      assert.ok(sweepLines.length >= 1, '二次启动应出现到期失效补扫日志');
      assert.ok(sweepLines[0].includes('成功 1 条'), `启动补扫应成功处置 1 条，实际日志：${sweepLines[0]}`);
    });

    await step('二次启动后服务仍可正常访问（健康检查 200）', async () => {
      const health = await http('GET', '/api/health');
      assert.equal(health.status, 200);
      assert.deepEqual(health.json, { data: { status: 'ok' } });
    });

    await step('关闭服务：close() 幂等（第二次启动的实例）', async () => {
      await started2.close();
      await started2.close();
    });
  } catch (error) {
    mainError = error;
    console.error('\n[smoke] 启动或执行过程中出现未捕获异常：');
    console.error(error);
  } finally {
    // 清理：关闭可能未关闭的服务、恢复环境变量、删除临时库与临时目录
    for (const started of [started1, started2]) {
      if (started !== null) {
        try {
          await started.close();
        } catch {
          /* 已关闭或关闭失败：不影响清理 */
        }
      }
    }
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败不影响结论 */
    }
    if (!hadLogDir) {
      // startServer 会创建 data/logs 空目录（日志目录）；本次冒烟未写任何文件，若原本不存在且为空则回收
      try {
        if (fs.existsSync(logDir) && fs.readdirSync(logDir).length === 0) fs.rmdirSync(logDir);
        if (fs.existsSync(dataDir) && fs.readdirSync(dataDir).length === 0) fs.rmdirSync(dataDir);
      } catch {
        /* 目录清理失败不影响结论 */
      }
    }
  }

  /* ---------------- 结论 ---------------- */
  const failed = results.filter((item) => !item.ok);
  console.log('\n================ 冒烟结论 ================');
  console.log(`通过 ${results.length - failed.length} / ${results.length} 项`);
  if (mainError !== null) console.log('存在未捕获异常，见上方输出');
  if (failed.length > 0) {
    console.log('失败项：');
    for (const item of failed) console.log(`  - ${item.name}\n    ${item.message}`);
    process.exitCode = 1;
  } else if (mainError !== null) {
    process.exitCode = 1;
  } else {
    console.log('全部通过：一条命令启动后的初始状态、路由装配、静态托管、守卫与错误兜底、hooks.advanceQueue、定时任务与幂等启动均符合预期。');
    process.exitCode = 0;
  }
}

main().catch((error) => {
  console.error('[smoke] 致命错误：', error);
  process.exitCode = 1;
});

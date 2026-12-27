/**
 * SQLite 连接与事务助手（DES-10、DES-13、DES-61、DES-63）。
 *
 * 约定：
 * - 打开连接即启用 WAL（读并发不阻塞写）、`foreign_keys=ON`、`busy_timeout`、`synchronous=NORMAL`；
 * - 写动作统一走 `withImmediateTransaction(db, fn)`：`BEGIN IMMEDIATE` → fn → `COMMIT`，抛错即 `ROLLBACK` 并原样抛出；
 *   只有 L3 service 层允许开启事务（DES-11、DES-13），L4 domain 不导入本模块；
 * - DDL（schema.sql）与初始化数据可在同一 `BEGIN IMMEDIATE` 事务内执行（SQLite 的 DDL 可回滚，保证初始化原子性）；
 * - 唯一约束冲突兜底：`isUniqueConstraintError` / `describeConstraintError` 供 service 层按约束名 / 索引名映射既有原因码。
 */

import fs from 'node:fs';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';

/** better-sqlite3 的数据库实例类型（全项目统一别名，repo / service 直接使用）。 */
export type Database = BetterSqlite3.Database;

/** 数据库忙等待毫秒数（单写者场景下避免瞬时 SQLITE_BUSY）。 */
export const BUSY_TIMEOUT_MS = 5000;

const SCHEMA_REL_PATH = path.resolve('src', 'server', 'db', 'schema.sql');

export interface OpenDatabaseOptions {
  /** 项目根目录（用于定位 schema.sql）；默认从本模块位置向上查找 package.json */
  projectRoot?: string;
  /** 覆盖 busy_timeout（毫秒），默认 5000 */
  busyTimeoutMs?: number;
  /** 是否启用 WAL（默认 true；仅内存库 / 测试临时库可关） */
  wal?: boolean;
  /** 是否启用外键（默认 true；不得关闭） */
  foreignKeys?: boolean;
}

function findProjectRoot(startDir: string): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 12; i += 1) {
    if (fs.existsSync(path.join(current, 'package.json'))) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

/**
 * 定位 schema.sql：优先 `<projectRoot>/src/server/db/schema.sql`，
 * 其次编译产物旁的 `schema.sql`（`build` 脚本会把 schema.sql 复制到 `dist/server/db/`）。
 */
export function resolveSchemaPath(projectRoot: string = findProjectRoot(__dirname)): string {
  const candidates = [
    path.resolve(projectRoot, SCHEMA_REL_PATH),
    path.resolve(__dirname, 'schema.sql'),
    path.resolve(__dirname, '..', '..', '..', SCHEMA_REL_PATH),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`未找到 schema.sql，已尝试：${candidates.join(' , ')}`);
}

/** 读取 schema.sql 文本。 */
export function readSchemaSql(projectRoot?: string): string {
  return fs.readFileSync(resolveSchemaPath(projectRoot), 'utf8');
}

/** 执行 schema.sql（全部语句为 `CREATE TABLE/INDEX IF NOT EXISTS`，可重复执行）。 */
export function applySchema(db: Database, projectRoot?: string): void {
  db.exec(readSchemaSql(projectRoot));
}

/** 打开数据库连接并设置运行参数（WAL、foreign_keys、busy_timeout、synchronous）。 */
export function openDatabase(dbPath: string, options: OpenDatabaseOptions = {}): Database {
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new BetterSqlite3(dbPath);
  const wal = options.wal ?? true;
  const foreignKeys = options.foreignKeys ?? true;
  if (wal && !isMemory) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }
  if (foreignKeys) db.pragma('foreign_keys = ON');
  db.pragma(`busy_timeout = ${Math.trunc(options.busyTimeoutMs ?? BUSY_TIMEOUT_MS)}`);
  return db;
}

/** 关闭连接（幂等：已关闭时直接返回）。 */
export function closeDatabase(db: Database): void {
  if (db.open) db.close();
}

/** 当前连接是否已在事务中（供 service 防止嵌套 BEGIN）。 */
export function isInTransaction(db: Database): boolean {
  return db.inTransaction;
}

/**
 * 在 `BEGIN IMMEDIATE` 事务内执行 `fn`：
 * - `fn` 正常返回 → `COMMIT` 并返回其结果；
 * - `fn` 抛错 → `ROLLBACK` 后原样抛出（不吞错、不自动重试，DES-13）。
 */
export function withImmediateTransaction<T>(db: Database, fn: () => T): T {
  if (db.inTransaction) {
    throw new Error('已在事务中：写事务不可嵌套，请复用外层事务（DES-13）');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.inTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * 生成一个「在 IMMEDIATE 事务内执行」的函数包装器（同一 db 上可反复调用），
 * 供 service 在模块初始化时绑定：`const tx = immediateTransaction(db); tx(() => {...})`。
 */
export function immediateTransaction(db: Database): <T>(fn: () => T) => T {
  return <T>(fn: () => T): T => withImmediateTransaction(db, fn);
}

export interface ConstraintErrorInfo {
  /** SQLite 扩展错误码名，如 `SQLITE_CONSTRAINT_UNIQUE`、`SQLITE_CONSTRAINT_CHECK`、`SQLITE_CONSTRAINT_FOREIGNKEY` */
  sqliteCode: string | null;
  /** 冲突对象（约束 / 索引名或 `表.列` 形式，来自 SQLite 错误消息），无法解析时为 null */
  target: string | null;
  /** 原始错误消息 */
  message: string;
}

/** 解析 better-sqlite3 抛出的约束错误；非约束错误返回 null。 */
export function describeConstraintError(error: unknown): ConstraintErrorInfo | null {
  if (typeof error !== 'object' || error === null) return null;
  const err = error as { code?: unknown; message?: unknown };
  const code = typeof err.code === 'string' ? err.code : null;
  const message = typeof err.message === 'string' ? err.message : String(error);
  if (code === null || !code.startsWith('SQLITE_CONSTRAINT')) return null;
  let target: string | null = null;
  const uniqueIndex = /UNIQUE constraint failed: index '([^']+)'/.exec(message);
  const uniqueColumns = /UNIQUE constraint failed: ([^\s]+)/.exec(message);
  const check = /CHECK constraint failed: ([^\s]+)/.exec(message);
  const foreignKey = /FOREIGN KEY constraint failed/.exec(message);
  if (uniqueIndex) target = uniqueIndex[1];
  else if (uniqueColumns && uniqueColumns[1] !== 'index') target = uniqueColumns[1];
  else if (check) target = check[1];
  else if (foreignKey) target = 'FOREIGN KEY';
  return { sqliteCode: code, target, message };
}

/** 是否为唯一约束（含部分唯一索引）冲突。 */
export function isUniqueConstraintError(error: unknown): boolean {
  const info = describeConstraintError(error);
  return info !== null && info.sqliteCode === 'SQLITE_CONSTRAINT_UNIQUE';
}

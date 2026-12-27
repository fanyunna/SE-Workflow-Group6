/**
 * 运行时配置（DES-12、DES-84）。
 *
 * 环境变量（DES-84 口径，全部可选）：
 * - `PORT`           监听端口，默认 8080；
 * - `HOST`           监听地址，默认 127.0.0.1（仅本机回环，不暴露公网，NFR-16）；
 * - `DB_PATH`        SQLite 数据库文件路径，默认 `data/library.db`（相对路径按项目根目录解析）；
 * - `TZ`             本地时区（如 `Asia/Shanghai`），未设置时沿用操作系统时区；
 * - `LIB_FIXED_NOW`  仅验收/测试注入固定时钟（见 domain/clock.ts），生产不得设置。
 */

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8080;
export const DEFAULT_DB_PATH = 'data/library.db';
export const DB_PATH_ENV = 'DB_PATH';
export const PORT_ENV = 'PORT';
export const HOST_ENV = 'HOST';
export const TZ_ENV = 'TZ';
export const FIXED_NOW_ENV = 'LIB_FIXED_NOW';

export interface AppConfig {
  /** 监听地址（HOST，默认 127.0.0.1） */
  host: string;
  /** 监听端口（PORT，默认 8080） */
  port: number;
  /** SQLite 数据库文件绝对路径 */
  dbPath: string;
  /** 本地时区（TZ），未设置时为 null（沿用系统时区） */
  tz: string | null;
  /** 验收固定时钟（LIB_FIXED_NOW），未设置时为 null */
  fixedNow: string | null;
  /** 项目根目录（含 package.json 的目录） */
  projectRoot: string;
  /** 运行期数据目录（<projectRoot>/data） */
  dataDir: string;
  /** 运行日志目录（<projectRoot>/data/logs） */
  logDir: string;
  /** 前端构建产物目录（<projectRoot>/dist/web，静态托管根） */
  webDistDir: string;
}

/** 从起始目录向上查找含 package.json 的项目根目录；找不到时回退到当前工作目录。 */
export function findProjectRoot(startDir: string = __dirname): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 12; i += 1) {
    if (fs.existsSync(path.join(current, 'package.json'))) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

function readEnv(env: NodeJS.ProcessEnv, key: string): string | null {
  const raw = env[key];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

function parsePort(raw: string | null, warnings: string[]): number {
  if (raw === null) return DEFAULT_PORT;
  if (/^\d+$/.test(raw)) {
    const value = Number(raw);
    if (value >= 1 && value <= 65535) return value;
  }
  warnings.push(`${PORT_ENV}=${raw} 不是合法端口（1–65535），已回退为默认值 ${DEFAULT_PORT}`);
  return DEFAULT_PORT;
}

/**
 * 读取配置。纯函数，不读写数据库、不改动 process.env；
 * 非法 `PORT` 回退默认值并把告警写入 `warnings`（调用方决定是否打印）。
 */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { projectRoot?: string; warnings?: string[] } = {},
): AppConfig {
  const warnings = options.warnings ?? [];
  const projectRoot = options.projectRoot ?? findProjectRoot();
  const host = readEnv(env, HOST_ENV) ?? DEFAULT_HOST;
    const port = parsePort(readEnv(env, PORT_ENV), warnings);
  const rawDbPath = readEnv(env, DB_PATH_ENV) ?? DEFAULT_DB_PATH;
  const dbPath = path.isAbsolute(rawDbPath) ? rawDbPath : path.resolve(projectRoot, rawDbPath);
  const tz = readEnv(env, TZ_ENV);
  const fixedNow = readEnv(env, FIXED_NOW_ENV);
  const dataDir = path.dirname(dbPath);
  const logDir = path.resolve(projectRoot, 'data', 'logs');
  const webDistDir = path.resolve(projectRoot, 'dist', 'web');
  return { host, port, dbPath, tz, fixedNow, projectRoot, dataDir, logDir, webDistDir };
}

/**
 * 把 `TZ` 落到进程环境（必须在任何日期计算之前调用，使 `clock.today()` 的本地日历日与之一致）。
 * 未设置 `TZ` 时不改动进程环境；Node 在部分平台需重启才生效，部署时建议在启动命令前设置 `TZ`。
 */
export function applyTimezone(config: AppConfig, env: NodeJS.ProcessEnv = process.env): void {
  if (config.tz !== null) {
    env[TZ_ENV] = config.tz;
    if (!process.env[TZ_ENV]) process.env[TZ_ENV] = config.tz;
  }
}

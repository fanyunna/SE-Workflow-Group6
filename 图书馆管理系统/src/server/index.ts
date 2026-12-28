/**
 * 服务入口（DES-12、DES-13、DES-63、DES-84）。
 *
 * 启动顺序（DES-63）：
 *   读取配置（PORT/HOST/DB_PATH/TZ/LIB_FIXED_NOW）→ 应用 TZ →
 *   `bootstrapDatabase`（单个 BEGIN IMMEDIATE 事务内：执行 schema.sql + 写初始数据）→
 *   构建应用（错误兜底 + 路由 + 静态托管）→ 监听 HOST:PORT →
 *   控制台打印访问地址、初始管理员用户名与一次性初始口令（仅打印一次，不写日志）。
 *
 * 清库重建 = 删除 `data/library.db*` 后重跑启动命令（REQ-32、NFR-19）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { DEMO_NAME, lockDemo } from './db/demo';
import type { FastifyInstance } from 'fastify';
import { applyTimezone, loadConfig, type AppConfig } from './config';
import { buildApp } from './app';
import { closeDatabase, openDatabase, type Database } from './db/connection';
import { bootstrapDatabase, type SeedResult } from './db/seed';
import {
  ADMIN_SESSION_COOKIE_NAME,
  ADMIN_SITE_PORT,
  READER_SESSION_COOKIE_NAME,
  READER_SITE_PORT,
} from './guards/session';

export interface StartedServer {
  app: FastifyInstance;
  db: Database;
  config: AppConfig;
  seed: SeedResult;
  /** 停止监听并关闭数据库连接（幂等） */
  close: () => Promise<void>;
}

/**
 * 启动服务并返回可关闭的句柄（供 index.ts 与测试/smoke 复用）。
 * 控制台打印只在「本次启动」发生一次；一次性初始口令仅在本次新建初始库时存在。
 */
export async function startServer(options: { quiet?: boolean } = {}): Promise<StartedServer> {
  const warnings: string[] = [];
  const config = loadConfig(process.env, { warnings });
  applyTimezone(config);
  const quiet = options.quiet === true;

  if (!quiet) {
    for (const warning of warnings) console.warn(`[配置] ${warning}`);
  }

  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.logDir, { recursive: true });

  const demo = path.basename(config.dbPath).toLowerCase() === DEMO_NAME;
  if (!demo) return listen(config, quiet, false);
  const lock = lockDemo(config.dataDir);
  try {
    if (!fs.existsSync(config.dbPath)) throw new Error('请先运行 npm run seed:demo 生成演示库');
    const server = await listen(config, quiet, true);
    let closing: Promise<void> | undefined;
    return {
      ...server,
      close() {
        return closing ??= server.close().finally(() => lock.close());
      },
    };
  } catch (error) {
    lock.close();
    throw error;
  }
}

async function listen(config: AppConfig, quiet: boolean, demo: boolean): Promise<StartedServer> {
  const db = openDatabase(config.dbPath, { projectRoot: config.projectRoot });
  let seed: SeedResult;
  try {
    seed = bootstrapDatabase(db, { projectRoot: config.projectRoot });
  } catch (error) {
    closeDatabase(db);
    throw error;
  }

  const app = buildApp({ db, config });
  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    closeDatabase(db);
    throw error;
  }

  if (!quiet) {
    const address = `http://${config.host}:${config.port}`;
    console.log('[启动] 图书馆管理系统已启动');
    console.log(`[启动] 访问地址：${address}`);
    console.log(`[启动] 数据库文件：${config.dbPath}`);
    if (seed.seeded) {
      console.log(
        `[初始化] 已写入初始数据：管理员用户名 ${seed.adminUsername}；读者类型规则参数 ${seed.ruleParamCount} 条；` +
          `日罚款单价 ${seed.fineUnitFen} 分；基础分类 ${seed.categoryCount} 个（未写入任何示例书目 / 副本 / 读者）`,
      );
      console.log(
        `[初始化] 一次性初始口令（仅本次启动打印一次，不写入日志，首次登录后必须修改）：${seed.initialPassword}`,
      );
      console.log('[初始化] 首次登录管理员端将强制要求修改初始口令');
    } else if (demo) {
      console.log('[演示] 停止服务后可运行 npm run seed:demo 重建演示数据');
    } else {
      console.log('[启动] 数据库已初始化，本次未写入初始数据（如需重置，请删除 data/library.db* 后重新启动）');
    }
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      await app.close();
    } finally {
      closeDatabase(db);
    }
  };

  return { app, db, config, seed, close };
}

/** 双站点部署句柄：8080 用户端与 8081 管理端共享同一数据库，会话 Cookie 相互独立。 */
export interface StartedDualSiteServer {
  readerApp: FastifyInstance;
  adminApp: FastifyInstance;
  db: Database;
  config: AppConfig;
  seed: SeedResult;
  /** 停止两个监听并关闭数据库连接（幂等） */
  close: () => Promise<void>;
}

/**
 * 双站点启动：用户端 `HOST:8080`、管理端 `HOST:8081`，共享一次数据库初始化。
 * 仅用户端实例启动到期失效定时任务，避免重复补扫；两个实例各自装配端口级 API 隔离钩子。
 */
export async function startDualSiteServer(options: { quiet?: boolean } = {}): Promise<StartedDualSiteServer> {
  const warnings: string[] = [];
  const config = loadConfig(process.env, { warnings });
  applyTimezone(config);
  const quiet = options.quiet === true;

  if (!quiet) {
    for (const warning of warnings) console.warn(`[配置] ${warning}`);
  }

  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.logDir, { recursive: true });

  const demo = path.basename(config.dbPath).toLowerCase() === DEMO_NAME;
  if (demo) {
    const lock = lockDemo(config.dataDir);
    try {
      if (!fs.existsSync(config.dbPath)) throw new Error('请先运行 npm run seed:demo 生成演示库');
      const server = await listenDual(config, quiet, true);
      let closing: Promise<void> | undefined;
      return {
        ...server,
        close() {
          return closing ??= server.close().finally(() => lock.close());
        },
      };
    } catch (error) {
      lock.close();
      throw error;
    }
  }
  return listenDual(config, quiet, false);
}

async function listenDual(config: AppConfig, quiet: boolean, demo: boolean): Promise<StartedDualSiteServer> {
  const db = openDatabase(config.dbPath, { projectRoot: config.projectRoot });
  let seed: SeedResult;
  try {
    seed = bootstrapDatabase(db, { projectRoot: config.projectRoot });
  } catch (error) {
    closeDatabase(db);
    throw error;
  }

  const readerApp = buildApp({ db, config }, { scheduler: true });
  const adminApp = buildApp({ db, config }, { scheduler: false });
  try {
    await readerApp.listen({ host: config.host, port: READER_SITE_PORT });
    try {
      await adminApp.listen({ host: config.host, port: ADMIN_SITE_PORT });
    } catch (error) {
      await readerApp.close();
      throw error;
    }
  } catch (error) {
    closeDatabase(db);
    throw error;
  }

  if (!quiet) {
    console.log('[启动] 图书馆管理系统已启动（双站点模式）');
    console.log(`[启动] 用户端地址：http://${config.host}:${READER_SITE_PORT}（会话 Cookie ${READER_SESSION_COOKIE_NAME}）`);
    console.log(`[启动] 管理端地址：http://${config.host}:${ADMIN_SITE_PORT}（会话 Cookie ${ADMIN_SESSION_COOKIE_NAME}）`);
    console.log(`[启动] 数据库文件：${config.dbPath}`);
    if (seed.seeded) {
      console.log(
        `[初始化] 已写入初始数据：管理员用户名 ${seed.adminUsername}；读者类型规则参数 ${seed.ruleParamCount} 条；` +
          `日罚款单价 ${seed.fineUnitFen} 分；基础分类 ${seed.categoryCount} 个（未写入任何示例书目 / 副本 / 读者）`,
      );
      console.log(
        `[初始化] 一次性初始口令（仅本次启动打印一次，不写入日志，首次登录后必须修改）：${seed.initialPassword}`,
      );
      console.log('[初始化] 首次登录管理员端将强制要求修改初始口令');
    } else if (demo) {
      console.log('[演示] 停止服务后可运行 npm run seed:demo 重建演示数据');
    } else {
      console.log('[启动] 数据库已初始化，本次未写入初始数据（如需重置，请删除 data/library.db* 后重新启动）');
    }
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      await Promise.allSettled([readerApp.close(), adminApp.close()]);
    } finally {
      closeDatabase(db);
    }
  };

  return { readerApp, adminApp, db, config, seed, close };
}

async function main(): Promise<void> {
  if (process.argv.includes('--demo')) {
    process.env.DB_PATH = path.join('data', DEMO_NAME);
    process.env.HOST = '127.0.0.1';
    delete process.env.LIB_FIXED_NOW;
  }
  const started = await startDualSiteServer();
  const shutdown = (signal: string): void => {
    console.log(`[停止] 收到 ${signal}，正在关闭服务…`);
    void started
      .close()
      .then(() => {
        process.exitCode = 0;
      })
      .catch((error: unknown) => {
        console.error('[停止] 关闭失败：', error);
        process.exitCode = 1;
      });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error('[启动失败]', error);
    process.exitCode = 1;
  });
}

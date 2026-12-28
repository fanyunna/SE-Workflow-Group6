/**
 * 双站点部署验收测试：8080 用户端与 8081 管理端共用数据库、会话 Cookie 相互独立、API 按端口隔离。
 *
 * - 通过 `app.inject()` 的 Host 头模拟端口归属（不占用真实端口，不触发 onListen 定时任务）；
 * - 单端口模式与未指定站点端口（如 app.inject() 默认）仍沿用 `lib_sid`，保证既有测试契约不变。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, isApiAllowedForSite, siteSideForPort } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { closeDatabase, openDatabase, type Database } from '../../src/server/db/connection';
import { bootstrapDatabase, hashPassword } from '../../src/server/db/seed';
import {
  ADMIN_SESSION_COOKIE_NAME,
  ADMIN_SITE_PORT,
  READER_SESSION_COOKIE_NAME,
  READER_SITE_PORT,
  SESSION_COOKIE_NAME,
  buildClearSessionCookie,
  buildSessionCookie,
} from '../../src/server/guards/session';

const READER_HOST = `127.0.0.1:${READER_SITE_PORT}`;
const ADMIN_HOST = `127.0.0.1:${ADMIN_SITE_PORT}`;
const READER_PASSWORD = 'Reader@2026';

function extractCookieToken(setCookie: string | string[] | undefined, name: string): string | null {
  const header = Array.isArray(setCookie) ? setCookie.join('; ') : (setCookie ?? '');
  const prefix = `${name}=`;
  for (const part of header.split(/[,\n]/)) {
    const segment = part.trim();
    if (!segment.startsWith(prefix)) continue;
    return decodeURIComponent(segment.slice(prefix.length).split(';')[0]);
  }
  return null;
}

describe('双站点端口隔离与独立会话', () => {
  let db: Database;
  let app: FastifyInstance;
  let initialPassword: string;

  beforeEach(() => {
    const config = loadConfig({}, { projectRoot: process.cwd() });
    db = openDatabase(':memory:', { projectRoot: config.projectRoot });
    const seed = bootstrapDatabase(db, { projectRoot: config.projectRoot });
    initialPassword = seed.initialPassword;
    db.prepare(
      `INSERT INTO reader (name, card_no_norm, card_no_display, reader_type, status, password_hash, cred_version, must_change_pwd, created_at)
       VALUES ('测试读者', '20260001', '20260001', '学生', '正常', ?, 0, 0, '2026-01-01T00:00:00.000Z')`,
    ).run(hashPassword(READER_PASSWORD));
    app = buildApp({ db, config });
  });

  afterEach(async () => {
    if (app) await app.close();
    if (db) closeDatabase(db);
  });

  it('按端口判定站点侧别，非双站点端口返回 null', () => {
    expect(siteSideForPort(READER_SITE_PORT)).toBe('reader');
    expect(siteSideForPort(ADMIN_SITE_PORT)).toBe('admin');
    expect(siteSideForPort(5173)).toBeNull();
    expect(siteSideForPort(null)).toBeNull();
  });

  it('API 白名单：图书检索两端共用，管理/读者接口各限本站', () => {
    expect(isApiAllowedForSite('/api/books?page=1', 'reader')).toBe(true);
    expect(isApiAllowedForSite('/api/books/1', 'admin')).toBe(true);
    expect(isApiAllowedForSite('/api/auth/me', 'reader')).toBe(true);
    expect(isApiAllowedForSite('/api/admin/categories', 'reader')).toBe(false);
    expect(isApiAllowedForSite('/api/reader/loans', 'admin')).toBe(false);
    expect(isApiAllowedForSite('/api/admin/categories', 'admin')).toBe(true);
    expect(isApiAllowedForSite('/api/reader/loans', 'reader')).toBe(true);
  });

  it('Cookie 构造器支持按站点命名，默认仍为 lib_sid', () => {
    expect(buildSessionCookie('tok', READER_SESSION_COOKIE_NAME)).toContain(`${READER_SESSION_COOKIE_NAME}=tok`);
    expect(buildSessionCookie('tok')).toContain(`${SESSION_COOKIE_NAME}=tok`);
    expect(buildClearSessionCookie(ADMIN_SESSION_COOKIE_NAME)).toContain(`${ADMIN_SESSION_COOKIE_NAME}=;`);
  });

  it('8080 读者登录写 lib_reader_sid，8081 管理员登录写 lib_admin_sid', async () => {
    const readerLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/reader/login',
      headers: { host: READER_HOST },
      payload: { cardNo: '20260001', password: READER_PASSWORD },
    });
    expect(readerLogin.statusCode).toBe(200);
    const readerToken = extractCookieToken(readerLogin.headers['set-cookie'], READER_SESSION_COOKIE_NAME);
    expect(readerToken).toBeTruthy();
    expect(readerLogin.headers['set-cookie']).not.toContain(SESSION_COOKIE_NAME);

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/admin/login',
      headers: { host: ADMIN_HOST },
      payload: { username: 'admin', password: initialPassword },
    });
    expect(adminLogin.statusCode).toBe(200);
    const adminToken = extractCookieToken(adminLogin.headers['set-cookie'], ADMIN_SESSION_COOKIE_NAME);
    expect(adminToken).toBeTruthy();
    expect(adminToken).not.toBe(readerToken);
  });

  it('两端会话同时有效且互不覆盖，跨端接口被 403 拦截', async () => {
    const readerLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/reader/login',
      headers: { host: READER_HOST },
      payload: { cardNo: '20260001', password: READER_PASSWORD },
    });
    const readerToken = extractCookieToken(readerLogin.headers['set-cookie'], READER_SESSION_COOKIE_NAME)!;

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/admin/login',
      headers: { host: ADMIN_HOST },
      payload: { username: 'admin', password: initialPassword },
    });
    const adminToken = extractCookieToken(adminLogin.headers['set-cookie'], ADMIN_SESSION_COOKIE_NAME)!;

    // 两端各自读取自己的 Cookie 时，身份与接口均正常
    const readerMe = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { host: READER_HOST, cookie: `${READER_SESSION_COOKIE_NAME}=${readerToken}` },
    });
    expect(readerMe.statusCode).toBe(200);
    expect(readerMe.json().data.subjectType).toBe('reader');

    const adminMe = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { host: ADMIN_HOST, cookie: `${ADMIN_SESSION_COOKIE_NAME}=${adminToken}` },
    });
    expect(adminMe.statusCode).toBe(200);
    expect(adminMe.json().data.subjectType).toBe('admin');

    // Cookie 名不互通：8080 不认 lib_admin_sid，8081 不认 lib_reader_sid
    const wrongOnReader = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { host: READER_HOST, cookie: `${ADMIN_SESSION_COOKIE_NAME}=${adminToken}` },
    });
    expect(wrongOnReader.statusCode).toBe(401);

    // 端口级 API 隔离：跨端命名空间直接 403
    const adminApiOnReader = await app.inject({
      method: 'GET',
      url: '/api/admin/categories',
      headers: { host: READER_HOST, cookie: `${READER_SESSION_COOKIE_NAME}=${readerToken}` },
    });
    expect(adminApiOnReader.statusCode).toBe(403);
    expect(adminApiOnReader.json().code).toBe('E_FORBIDDEN');

    const readerApiOnAdmin = await app.inject({
      method: 'GET',
      url: '/api/reader/loans',
      headers: { host: ADMIN_HOST, cookie: `${ADMIN_SESSION_COOKIE_NAME}=${adminToken}` },
    });
    expect(readerApiOnAdmin.statusCode).toBe(403);
    expect(readerApiOnAdmin.json().code).toBe('E_FORBIDDEN');

    // 公共检索接口两端均可用
    const booksOnReader = await app.inject({ method: 'GET', url: '/api/books', headers: { host: READER_HOST } });
    const booksOnAdmin = await app.inject({ method: 'GET', url: '/api/books', headers: { host: ADMIN_HOST } });
    expect(booksOnReader.statusCode).toBe(200);
    expect(booksOnAdmin.statusCode).toBe(200);
  });

  it('单端口/未指定站点端口模式沿用 lib_sid 且不做端口隔离', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/admin/login',
      payload: { username: 'admin', password: initialPassword },
    });
    expect(login.statusCode).toBe(200);
    const token = extractCookieToken(login.headers['set-cookie'], SESSION_COOKIE_NAME);
    expect(token).toBeTruthy();

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.subjectType).toBe('admin');
  });
});

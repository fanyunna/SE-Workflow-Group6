/// <reference types="vite/client" />
/**
 * 哈希路由（DES-20、DES-21、DES-22、NFR-11）。
 *
 * 15 页路由表（页面编号 ↔ 哈希路径），两种端点互不出现对方入口：
 *   A-1 #/admin/login          管理员登录（含强制改密步骤）
 *   A-2 #/admin/books          图书检索与借阅
 *   A-3 #/admin/catalog        书目与馆藏（书目、副本、分类字典）
 *   A-4 #/admin/readers        读者管理
 *   A-5 #/admin/circulation    流通操作
 *   A-6 #/admin/reservations   预约管理
 *   A-7 #/admin/fines          罚款管理
 *   A-8 #/admin/rule-params    规则参数
 *   A-9 #/admin/reports        统计报表
 *   R-1 #/login                读者登录
 *   R-2 #/books                图书检索（匿名可访问）
 *   R-3 #/my/loans             我的借阅
 *   R-4 #/my/reservations      我的预约
 *   R-5 #/my/notifications     我的通知
 *   R-6 #/my/change-password   修改口令（强制改密入口）
 *
 * 页面自动接入约定（已同步 T-12/T-13）：
 * - 页面文件放在 `src/web/pages/admin/*.tsx` 或 `src/web/pages/reader/*.tsx`；
 * - 文件名以页面编号开头：`A1Login.tsx` … `A9Reports.tsx`、`R1Login.tsx` … `R6Password.tsx`；
 * - 默认导出 `ComponentType<PageProps>`；本文件用 `import.meta.glob` 懒加载并按文件名前缀
 *   （`A1..A9` / `R1..R6`）映射到页面编号；
 * - 缺失对应模块时渲染「缺页占位」（`MissingPage`）；**真实模块的加载/渲染错误不吞**，
 *   由 App 中的 ErrorBoundary 呈现（与占位页严格区分）。
 */
import { lazy, useEffect, useMemo, useState, type ComponentType, type LazyExoticComponent, type ReactElement } from 'react';

// ---------------------------------------------------------------------------
// 页面编号与路由表
// ---------------------------------------------------------------------------

export type PageId =
  | 'A-1'
  | 'A-2'
  | 'A-3'
  | 'A-4'
  | 'A-5'
  | 'A-6'
  | 'A-7'
  | 'A-8'
  | 'A-9'
  | 'R-1'
  | 'R-2'
  | 'R-3'
  | 'R-4'
  | 'R-5'
  | 'R-6';

export type Side = 'admin' | 'reader';

export interface PageRoute {
  pageId: PageId;
  /** 规范化后的路径（不含 `#`、不含 query），如 `/admin/books`。 */
  path: string;
  /** 完整哈希（含 `#`），如 `#/admin/books`。 */
  hash: string;
  label: string;
  side: Side;
  /** 是否允许匿名访问（仅 A-1 登录表单与 R-2 图书检索）。 */
  anonymousAllowed: boolean;
}

export const PAGE_ROUTES: Readonly<Record<PageId, PageRoute>> = Object.freeze({
  'A-1': { pageId: 'A-1', path: '/admin/login', hash: '#/admin/login', label: '管理员登录', side: 'admin', anonymousAllowed: true },
  'A-2': { pageId: 'A-2', path: '/admin/books', hash: '#/admin/books', label: '图书检索与借阅', side: 'admin', anonymousAllowed: false },
  'A-3': { pageId: 'A-3', path: '/admin/catalog', hash: '#/admin/catalog', label: '书目与馆藏', side: 'admin', anonymousAllowed: false },
  'A-4': { pageId: 'A-4', path: '/admin/readers', hash: '#/admin/readers', label: '读者管理', side: 'admin', anonymousAllowed: false },
  'A-5': { pageId: 'A-5', path: '/admin/circulation', hash: '#/admin/circulation', label: '流通操作', side: 'admin', anonymousAllowed: false },
  'A-6': { pageId: 'A-6', path: '/admin/reservations', hash: '#/admin/reservations', label: '预约管理', side: 'admin', anonymousAllowed: false },
  'A-7': { pageId: 'A-7', path: '/admin/fines', hash: '#/admin/fines', label: '罚款管理', side: 'admin', anonymousAllowed: false },
  'A-8': { pageId: 'A-8', path: '/admin/rule-params', hash: '#/admin/rule-params', label: '规则参数', side: 'admin', anonymousAllowed: false },
  'A-9': { pageId: 'A-9', path: '/admin/reports', hash: '#/admin/reports', label: '统计报表', side: 'admin', anonymousAllowed: false },
  'R-1': { pageId: 'R-1', path: '/login', hash: '#/login', label: '读者登录', side: 'reader', anonymousAllowed: true },
  'R-2': { pageId: 'R-2', path: '/books', hash: '#/books', label: '图书检索', side: 'reader', anonymousAllowed: true },
  'R-3': { pageId: 'R-3', path: '/my/loans', hash: '#/my/loans', label: '我的借阅', side: 'reader', anonymousAllowed: false },
  'R-4': { pageId: 'R-4', path: '/my/reservations', hash: '#/my/reservations', label: '我的预约', side: 'reader', anonymousAllowed: false },
  'R-5': { pageId: 'R-5', path: '/my/notifications', hash: '#/my/notifications', label: '我的通知', side: 'reader', anonymousAllowed: false },
  'R-6': { pageId: 'R-6', path: '/my/change-password', hash: '#/my/change-password', label: '修改口令', side: 'reader', anonymousAllowed: false },
});

export const PAGE_IDS: readonly PageId[] = Object.freeze(Object.keys(PAGE_ROUTES) as PageId[]);

export const ADMIN_LOGIN_HASH = PAGE_ROUTES['A-1'].hash;
export const READER_LOGIN_HASH = PAGE_ROUTES['R-1'].hash;
export const ADMIN_HOME_HASH = PAGE_ROUTES['A-2'].hash;
export const READER_HOME_HASH = PAGE_ROUTES['R-2'].hash;
export const READER_CHANGE_PASSWORD_HASH = PAGE_ROUTES['R-6'].hash;

/**
 * 按浏览器端口判定当前站点侧别（双站点部署：8080 用户端、8081 管理端）。
 * 其他端口（如 Vite 开发模式 5173）返回 null，沿用按登录身份区分两端的行为。
 */
export function siteSideForPort(port: string): Side | null {
  if (port === '8080') return 'reader';
  if (port === '8081') return 'admin';
  return null;
}

/** 读取浏览器当前所在站点侧别（SSR/非浏览器环境返回 null）。 */
export function currentSiteSide(): Side | null {
  if (typeof window === 'undefined') return null;
  return siteSideForPort(window.location.port);
}

export interface NavItem {
  pageId: PageId;
  label: string;
  hash: string;
}

/** 管理员端导航（不含登录页 A-1）。 */
export const ADMIN_NAV: readonly NavItem[] = Object.freeze(
  (['A-2', 'A-3', 'A-4', 'A-5', 'A-6', 'A-7', 'A-8', 'A-9'] as PageId[]).map((pageId) => ({
    pageId,
    label: PAGE_ROUTES[pageId].label,
    hash: PAGE_ROUTES[pageId].hash,
  })),
);

/** 读者端导航（含强制改密入口 R-6；未改初始口令时除 R-6 外均不可用并跳 R-6）。 */
export const READER_NAV: readonly NavItem[] = Object.freeze(
  (['R-2', 'R-3', 'R-4', 'R-5', 'R-6'] as PageId[]).map((pageId) => ({
    pageId,
    label: PAGE_ROUTES[pageId].label,
    hash: PAGE_ROUTES[pageId].hash,
  })),
);

const PATH_TO_PAGE_ID = new Map<string, PageId>(
  (Object.values(PAGE_ROUTES) as PageRoute[]).map((route) => [route.path, route.pageId]),
);

// ---------------------------------------------------------------------------
// 页面契约
// ---------------------------------------------------------------------------

/** 页面组件入参：所有页面都接收同一份 PageProps（默认导出 `ComponentType<PageProps>`）。 */
export interface PageProps {
  /** 当前页面编号（A-1..A-9 / R-1..R-6）。 */
  pageId: PageId;
  /** 当前哈希 query（如 `?id=3&page=2`；详情/分页等状态建议放在 query 里，便于刷新保留）。 */
  query: URLSearchParams;
  /** 跳转到指定哈希（`navigate('#/my/loans')`）。 */
  navigate: (hash: string, options?: { replace?: boolean }) => void;
}

// ---------------------------------------------------------------------------
// 哈希解析与跳转
// ---------------------------------------------------------------------------

export interface HashLocation {
  /** 规范化路径（不含 `#`、不含 query、无末尾斜杠），如 `/books`；根路径为 `/`。 */
  path: string;
  /** 匹配到的页面编号；未匹配为 null。 */
  pageId: PageId | null;
  query: URLSearchParams;
  /** 原始哈希（含 `#`）。 */
  hash: string;
}

const EMPTY_QUERY = new URLSearchParams();

/** 解析哈希：#/books?keyword=a → { path: '/books', query: { keyword: 'a' } }。 */
export function parseHash(hash: string): { path: string; query: URLSearchParams } {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const queryIndex = raw.indexOf('?');
  let path = queryIndex >= 0 ? raw.slice(0, queryIndex) : raw;
  const query = new URLSearchParams(queryIndex >= 0 ? raw.slice(queryIndex + 1) : '');
  if (path === '') path = '/';
  if (!path.startsWith('/')) path = `/${path}`;
  if (path.length > 1 && path.endsWith('/')) path = path.replace(/\/+$/, '');
  if (path === '') path = '/';
  return { path, query };
}

/** 解析哈希为完整位置信息（含页面编号匹配）。 */
export function resolveHash(hash: string): HashLocation {
  const { path, query } = parseHash(hash);
  const pageId = PATH_TO_PAGE_ID.get(path) ?? null;
  return { path, pageId, query, hash };
}

/** 由路径查页面编号（未匹配返回 null）。 */
export function pageIdOfPath(path: string): PageId | null {
  return PATH_TO_PAGE_ID.get(path) ?? null;
}

/** 构造带 query 的哈希：`buildHash('/my/loans', { page: 2 }) → '#/my/loans?page=2'`。 */
export function buildHash(
  pathOrHash: string,
  query?: Record<string, string | number | boolean | null | undefined> | URLSearchParams,
): string {
  const path = pathOrHash.startsWith('#') ? pathOrHash.slice(1) : pathOrHash;
  const search = new URLSearchParams();
  if (query instanceof URLSearchParams) {
    query.forEach((value, key) => search.append(key, value));
  } else if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      search.append(key, String(value));
    }
  }
  const text = search.toString();
  return `#${path}${text ? `?${text}` : ''}`;
}

/** 规范化哈希入参为 `#/...` 形式。 */
export function normalizeHash(hash: string): string {
  const raw = hash.startsWith('#') ? hash : `#${hash}`;
  const body = raw.slice(1);
  if (body === '' || body === '/') return '#/';
  return body.startsWith('/') ? raw : `#/${body}`;
}

/** 编程式跳转（哈希路由）。`replace: true` 时不新增历史记录（守卫重定向使用）。 */
export function navigate(hash: string, options: { replace?: boolean } = {}): void {
  const target = normalizeHash(hash);
  const current = window.location.hash === '' ? '#/' : window.location.hash;
  if (target === current) return;
  if (options.replace) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${target}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = target;
  }
}

/** 订阅当前哈希位置（App 使用；页面组件通过 props.query / props.navigate 即可，无需直接调用）。 */
export function useHashLocation(): HashLocation {
  const [hash, setHash] = useState<string>(() => window.location.hash);
  useEffect(() => {
    const handleChange = (): void => setHash(window.location.hash);
    window.addEventListener('hashchange', handleChange);
    return () => window.removeEventListener('hashchange', handleChange);
  }, []);
  return useMemo(() => {
    const location = resolveHash(hash);
    // 哈希为空（首次进入）时按根路径处理，由 App 的落地跳转决定去向
    return location.path === '/' ? { ...location, query: EMPTY_QUERY } : location;
  }, [hash]);
}

// ---------------------------------------------------------------------------
// 页面模块自动接入（import.meta.glob 懒加载）
// ---------------------------------------------------------------------------

interface PageModule {
  default: ComponentType<PageProps>;
}

type PageLoader = () => Promise<PageModule>;

const adminPageModules = import.meta.glob('./pages/admin/*.tsx') as Record<string, PageLoader>;
const readerPageModules = import.meta.glob('./pages/reader/*.tsx') as Record<string, PageLoader>;

/** 文件名前缀 → 页面编号：`A1Login.tsx` → `A-1`，`R6Password.tsx` → `R-6`。 */
export function pageIdFromFileName(filePath: string): PageId | null {
  const base = filePath.split('/').pop() ?? '';
  const match = /^([AR])([0-9])/i.exec(base);
  if (!match) return null;
  const candidate = `${match[1].toUpperCase()}-${match[2]}` as PageId;
  return candidate in PAGE_ROUTES ? candidate : null;
}

const pageLoaderByPageId = new Map<PageId, PageLoader>();
for (const [file, loader] of Object.entries({ ...adminPageModules, ...readerPageModules })) {
  const pageId = pageIdFromFileName(file);
  if (pageId && !pageLoaderByPageId.has(pageId)) pageLoaderByPageId.set(pageId, loader);
}

const lazyPageCache = new Map<PageId, LazyExoticComponent<ComponentType<PageProps>>>();

/** 该页面编号是否已有对应页面模块（仅用于占位判断，不影响已存在模块的错误传播）。 */
export function hasPageModule(pageId: PageId): boolean {
  return pageLoaderByPageId.has(pageId);
}

/**
 * 取页面组件（懒加载，按页面编号缓存）：
 * - 没有对应模块 → 返回 null（调用方渲染「缺页占位」）；
 * - 模块存在但默认导出不是组件 → 抛错（不吞错，交给 ErrorBoundary）；
 * - 模块加载失败 → lazy 的 Promise reject（不吞错，交给 ErrorBoundary）。
 */
export function getPageComponent(pageId: PageId): LazyExoticComponent<ComponentType<PageProps>> | null {
  const loader = pageLoaderByPageId.get(pageId);
  if (!loader) return null;
  let component = lazyPageCache.get(pageId);
  if (!component) {
    component = lazy(async () => {
      const mod = await loader();
      const inner = mod?.default;
      if (typeof inner !== 'function') {
        throw new Error(`页面 ${pageId} 的模块未默认导出组件（需 export default ComponentType<PageProps>）`);
      }
      return { default: inner };
    });
    lazyPageCache.set(pageId, component);
  }
  return component;
}

/** 缺页占位（仅当确实没有对应页面模块时使用；不得用于掩盖真实页面模块的加载/渲染错误）。 */
export function MissingPage({ pageId }: { pageId: PageId }): ReactElement {
  const route = PAGE_ROUTES[pageId];
  const dir = route.side === 'admin' ? 'admin' : 'reader';
  const prefix = pageId.replace('-', '');
  return (
    <div className="page page--missing" data-page-id={pageId}>
      <h1 className="page-title">
        {route.label}（{pageId}）
      </h1>
      <p className="muted">
        缺页占位：未找到页面模块 <code>src/web/pages/{dir}/{prefix}*.tsx</code>。
      </p>
      <p className="muted">
        页面文件需以页面编号开头（如 <code>{prefix}Page.tsx</code>）并默认导出 <code>ComponentType&lt;PageProps&gt;</code>。
      </p>
    </div>
  );
}

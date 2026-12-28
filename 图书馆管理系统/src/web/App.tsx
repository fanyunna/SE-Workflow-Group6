/**
 * 应用外壳（DES-20、DES-21、DES-22、REQ-33、NFR-11）：
 * - 顶部栏 + 侧边导航（管理员端与读者端入口互不出现）；
 * - 15 页路由表由 router.tsx 管；本文件只做落地跳转、体验性守卫跳转与按页面编号渲染；
 * - 守卫仅做跳转体验（未登录跳对应登录入口；未改初始口令跳改密入口），**判定以服务端为准**：
 *   服务端返回 E_SESSION_EXPIRED / E_MUST_CHANGE_PWD 时由 api client 触发事件刷新登录态，本文件再据此跳转；
 * - 导航与按钮不置灰提交按钮（C-2）：页面内的提交按钮恒可点，见 components/ActionButton.tsx。
 */
import { Suspense, useEffect, type ReactElement } from 'react';
import { AuthProvider, ErrorBoundary, UnreadBadge, useAuth } from './components';
import type { Me } from './api/client';
import {
  ADMIN_LOGIN_HASH,
  ADMIN_NAV,
  MissingPage,
  PAGE_ROUTES,
  READER_CHANGE_PASSWORD_HASH,
  READER_HOME_HASH,
  READER_LOGIN_HASH,
  READER_NAV,
  currentSiteSide,
  getPageComponent,
  navigate,
  useHashLocation,
  type PageId,
  type PageProps,
  type Side,
} from './router';

// ---------------------------------------------------------------------------
// 体验性路由守卫（纯函数，便于核对与测试）
// ---------------------------------------------------------------------------

export interface RedirectInput {
  /** 规范化路径（`parseHash` 结果）。 */
  path: string;
  /** 路径匹配到的页面编号；未匹配为 null。 */
  pageId: PageId | null;
  /** 当前登录主体；匿名（未登录 / 会话失效）为 null。 */
  me: Me | null;
  /** 首次 `GET /api/auth/me` 是否仍在进行。 */
  loading: boolean;
  /** 双站点部署下当前端口归属的侧别；单端口/开发环境为 null。 */
  siteSide?: Side | null;
}

/**
 * 计算需要重定向到的哈希（不需重定向返回 null）。
 * 规则：
 * - 双站点端口隔离：`siteSide` 非 null 时，访问对侧页面一律跳回本站入口（8080 → `#/books`，8081 → `#/admin/login`）；
 * - `/` 落地：管理员 → A-2（未改密 → A-1）；读者 → R-2（未改密 → R-6）；匿名 → R-2（匿名可访问）；
 *   在 8080 站点一律落 R-2，在 8081 站点管理员落 A-2、未登录落 A-1；
 * - 匿名：仅 A-1 与 R-2 可访问，其余跳对应登录入口；
 * - 读者：不出现管理端页面（跳读者入口）；未改初始口令时除 R-6 外一律跳 R-6；已登录访问 R-1 跳读者入口；
 * - 管理员：不出现读者端页面（跳管理员入口）；未改初始口令时除 A-1 外一律跳 A-1；已改密访问 A-1 跳 A-2；
 * - 未匹配路径（pageId === null）不做重定向，由页面显示「页面不存在」。
 */
export function computeRedirect({ path, pageId, me, loading, siteSide = null }: RedirectInput): string | null {
  if (loading) return null;

  if (siteSide !== null && pageId !== null && PAGE_ROUTES[pageId].side !== siteSide) {
    return siteSide === 'reader' ? READER_HOME_HASH : ADMIN_LOGIN_HASH;
  }

  if (path === '/') {
    if (siteSide === 'reader') return READER_HOME_HASH;
    if (siteSide === 'admin') {
      if (me?.subjectType === 'admin') return me.mustChangePassword ? ADMIN_LOGIN_HASH : PAGE_ROUTES['A-2'].hash;
      return ADMIN_LOGIN_HASH;
    }
    if (me?.subjectType === 'admin') {
      return me.mustChangePassword ? ADMIN_LOGIN_HASH : PAGE_ROUTES['A-2'].hash;
    }
    if (me?.subjectType === 'reader') {
      return me.mustChangePassword ? READER_CHANGE_PASSWORD_HASH : READER_HOME_HASH;
    }
    return READER_HOME_HASH;
  }

  if (pageId === null) return null;
  const route = PAGE_ROUTES[pageId];

  if (me === null) {
    if (route.anonymousAllowed) return null;
    return route.side === 'admin' ? ADMIN_LOGIN_HASH : READER_LOGIN_HASH;
  }

  if (me.subjectType === 'reader') {
    const home = me.mustChangePassword ? READER_CHANGE_PASSWORD_HASH : READER_HOME_HASH;
    if (route.side === 'admin') return home;
    if (me.mustChangePassword && pageId !== 'R-6') return READER_CHANGE_PASSWORD_HASH;
    if (pageId === 'R-1') return home;
    return null;
  }

  // 管理员
  const adminHome = me.mustChangePassword ? ADMIN_LOGIN_HASH : PAGE_ROUTES['A-2'].hash;
  if (route.side === 'reader') return adminHome;
  if (me.mustChangePassword) return pageId === 'A-1' ? null : ADMIN_LOGIN_HASH;
  if (pageId === 'A-1') return PAGE_ROUTES['A-2'].hash;
  return null;
}

// ---------------------------------------------------------------------------
// 应用根
// ---------------------------------------------------------------------------

export default function App(): ReactElement {
  return (
    <ErrorBoundary title="系统界面出现异常">
      <AuthProvider>
        <Shell />
      </AuthProvider>
    </ErrorBoundary>
  );
}

function Shell(): ReactElement {
  const location = useHashLocation();
  const { me, loading, logout } = useAuth();
  const { path, pageId, query } = location;
  const siteSide = currentSiteSide();
  const redirect = computeRedirect({ path, pageId, me, loading, siteSide });

  useEffect(() => {
    if (redirect) navigate(redirect, { replace: true });
  }, [redirect]);

  if (loading) {
    return <div className="app-loading">加载中…</div>;
  }
  if (redirect) {
    return <div className="app-loading">正在跳转…</div>;
  }

  // 未匹配路径：页面不存在（匿名也可看到，不跳转，避免死循环）
  if (pageId === null) {
    const side: Side = siteSide ?? (me?.subjectType === 'admin' ? 'admin' : 'reader');
    const homeHash = side === 'admin' ? PAGE_ROUTES['A-2'].hash : READER_HOME_HASH;
    return (
      <div className="app-shell">
        <TopBar side={side} me={me} pageLabel="页面不存在" onLogout={logout} />
        <div className="app-body">
          <main className="app-main">
            <div className="page">
              <h1 className="page-title">页面不存在</h1>
              <p className="muted">
                未找到路径 <code>{path}</code> 对应的页面。
              </p>
              <button type="button" className="btn btn-primary" onClick={() => navigate(homeHash)}>
                返回首页
              </button>
            </div>
          </main>
        </div>
      </div>
    );
  }

  const side: Side = siteSide ?? PAGE_ROUTES[pageId].side;
  const routeLabel = PAGE_ROUTES[pageId].label;
  const showNav = side === 'admin' ? me?.subjectType === 'admin' : me?.subjectType === 'reader';
  const navItems = side === 'admin' ? ADMIN_NAV : READER_NAV;
  const mustChange = me?.mustChangePassword === true;
  const unread = me?.unreadNotificationCount ?? 0;
  const showReaderLoginEntry = me === null && pageId === 'R-2';

  const handleLogout = async (): Promise<void> => {
    await logout();
    navigate(side === 'admin' ? ADMIN_LOGIN_HASH : READER_LOGIN_HASH, { replace: true });
  };

  return (
    <div className={`app-shell app-shell--${side}`}>
      <TopBar
        side={side}
        me={me}
        pageLabel={routeLabel}
        onLogout={handleLogout}
        showReaderLoginEntry={showReaderLoginEntry}
      />
      <div className="app-body">
        {showNav ? (
          <nav className="app-nav" aria-label={side === 'admin' ? '管理员导航' : '读者导航'}>
            {navItems.map((item) => {
              const active = item.pageId === pageId;
              // 未改初始口令：除 R-6（读者）/ A-1（管理员，改密步骤内嵌）外其余导航不可用并跳转改密入口
              const locked = mustChange && item.pageId !== (side === 'admin' ? 'A-1' : 'R-6');
              const targetHash = locked
                ? side === 'admin'
                  ? ADMIN_LOGIN_HASH
                  : READER_CHANGE_PASSWORD_HASH
                : item.hash;
              const classes = ['nav-item', active ? 'is-active' : '', locked ? 'is-locked' : '']
                .filter(Boolean)
                .join(' ');
              return (
                <button
                  key={item.pageId}
                  type="button"
                  className={classes}
                  aria-current={active ? 'page' : undefined}
                  aria-disabled={locked ? 'true' : undefined}
                  title={locked ? '请先完成修改口令' : undefined}
                  onClick={() => navigate(targetHash)}
                >
                  <span className="nav-item-label">{item.label}</span>
                  {item.pageId === 'R-5' ? <UnreadBadge count={unread} /> : null}
                </button>
              );
            })}
          </nav>
        ) : null}
        <main className="app-main">
          <ErrorBoundary key={`${pageId}:${path}`} title={`${routeLabel}（${pageId}）加载失败`}>
            <Suspense fallback={<div className="page-loading">加载中…</div>}>
              <PageView pageId={pageId} query={query} />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 顶部栏与页面渲染
// ---------------------------------------------------------------------------

interface TopBarProps {
  side: Side;
  me: Me | null;
  pageLabel: string;
  onLogout: () => Promise<void>;
  showReaderLoginEntry?: boolean;
}

function TopBar({ side, me, pageLabel, onLogout, showReaderLoginEntry = false }: TopBarProps): ReactElement {
  return (
    <header className="app-header">
      <div className="app-brand">
        <span className="app-brand-name">图书馆管理系统</span>
        <span className="app-brand-side">{side === 'admin' ? '管理员端' : '读者端'}</span>
        <span className="app-breadcrumb">{pageLabel}</span>
      </div>
      <div className="app-header-actions">
        {me ? (
          <>
            <span className="app-identity">
              {me.subjectType === 'admin' ? `管理员：${me.username ?? ''}` : `读者：${me.name ?? ''}`}
            </span>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => {
                void onLogout();
              }}
            >
              退出
            </button>
          </>
        ) : null}
        {me === null && showReaderLoginEntry ? (
          <button type="button" className="btn btn-small btn-primary" onClick={() => navigate(READER_LOGIN_HASH)}>
            读者登录
          </button>
        ) : null}
      </div>
    </header>
  );
}

function PageView({ pageId, query }: { pageId: PageId; query: URLSearchParams }): ReactElement {
  const Component = getPageComponent(pageId);
  if (!Component) return <MissingPage pageId={pageId} />;
  const props: PageProps = { pageId, query, navigate };
  return <Component {...props} />;
}

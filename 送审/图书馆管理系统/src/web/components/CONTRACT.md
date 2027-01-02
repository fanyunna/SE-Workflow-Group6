# T-11 前端骨架交接契约（router.tsx / App.tsx / api/client.ts / components）

> 供 T-12（pages/admin）与 T-13（pages/reader）参考。页面任务只写各自 `pages/` 目录，
> 不改本任务文件；如需新增公共组件请走改派或放入各自页面目录。

## 1. router.tsx

页面编号与哈希路径（`PAGE_ROUTES`，字段 `{pageId,path,hash,label,side,anonymousAllowed}`）：

| 编号 | 路径 | 名称 | 端 |
| --- | --- | --- | --- |
| A-1 | `#/admin/login` | 管理员登录 | admin（匿名可访问） |
| A-2 | `#/admin/books` | 图书检索与借阅 | admin |
| A-3 | `#/admin/catalog` | 书目与馆藏 | admin |
| A-4 | `#/admin/readers` | 读者管理 | admin |
| A-5 | `#/admin/circulation` | 流通操作 | admin |
| A-6 | `#/admin/reservations` | 预约管理 | admin |
| A-7 | `#/admin/fines` | 罚款管理 | admin |
| A-8 | `#/admin/rule-params` | 规则参数 | admin |
| A-9 | `#/admin/reports` | 统计报表 | admin |
| R-1 | `#/login` | 读者登录 | reader（匿名可访问） |
| R-2 | `#/books` | 图书检索 | reader（匿名可访问） |
| R-3 | `#/my/loans` | 我的借阅 | reader |
| R-4 | `#/my/reservations` | 我的预约 | reader |
| R-5 | `#/my/notifications` | 我的通知 | reader |
| R-6 | `#/my/change-password` | 修改口令 | reader |

其他导出：

- `PAGE_IDS: readonly PageId[]`
- `ADMIN_NAV` / `READER_NAV`：`{pageId,label,hash}[]`（管理员导航不含 A-1；读者导航含 R-6）
- `ADMIN_LOGIN_HASH='#/admin/login'`、`READER_LOGIN_HASH='#/login'`
- `ADMIN_HOME_HASH='#/admin/books'`、`READER_HOME_HASH='#/books'`、`READER_CHANGE_PASSWORD_HASH='#/my/change-password'`
- 类型：`PageId`、`Side = 'admin' | 'reader'`、`PageRoute`、`NavItem`、`HashLocation`
- `PageProps = { pageId: PageId; query: URLSearchParams; navigate: (hash: string, options?: { replace?: boolean }) => void }`
  - 页面组件默认导出 `ComponentType<PageProps>`；详情/分页/筛选等状态放哈希 query（`buildHash` 生成、`props.query.get(...)` 读取）。
- 函数：`parseHash(hash)`、`resolveHash(hash)`、`pageIdOfPath(path)`、`buildHash(pathOrHash, query?)`、
  `normalizeHash(hash)`、`navigate(hash, options?)`、`useHashLocation()`、`pageIdFromFileName(filePath)`、
  `getPageComponent(pageId)`、`hasPageModule(pageId)`、`MissingPage`。
- 页面接入：`import.meta.glob('./pages/admin/*.tsx')` 与 `import.meta.glob('./pages/reader/*.tsx')` 懒加载，
  按文件名前缀 `A1..A9` / `R1..R6` 映射页面编号（如 `pages/admin/A1Login.tsx`、`pages/reader/R6Password.tsx`）。
  - 没有对应模块 → 渲染 `MissingPage`（缺页占位，不是错误）；
  - 模块存在但加载失败或默认导出不是组件 → 抛错，不吞错，交 `ErrorBoundary` 呈现。

## 2. App.tsx

- `computeRedirect({ path, pageId, me, loading }): string | null`（纯函数守卫，仅体验性，判定以服务端为准）：
  - 匿名：仅 A-1 与 R-2 可留；其余管理端页 → `#/admin/login`，读者端页 → `#/login`；
  - 读者：访问管理端页 → `#/books`（未改密 → `#/my/change-password`）；未改密时除 R-6 外一律跳 R-6；已登录访问 R-1 回读者入口；
  - 管理员：访问读者端页 → `#/admin/books`（未改密 → `#/admin/login`）；未改密时除 A-1 外一律跳 A-1；已改密访问 A-1 跳 A-2；
  - `/` 落地：匿名 → `#/books`；管理员 → `#/admin/books`；读者 → `#/books`；
  - 未匹配路径（`pageId === null`）不跳转，显示「页面不存在」+ 返回首页按钮。
- 布局：顶部栏（端标识、面包屑、身份、退出）+ 侧边导航（仅本端登录主体可见，两端导航互不出现；读者导航 R-5 带 `UnreadBadge`）+ 主区。
- 主体渲染：`ErrorBoundary key=pageId+path` 包 `Suspense` 包页面组件；退出登录 = `api.auth.logout()` + 跳本端登录页。

## 3. api/client.ts

- 请求：`/api/*` 同源、`credentials: 'same-origin'`、`cache: 'no-store'`；成功体 `{ data, pagination? }`，失败体 `{ code, message, field?, details? }`。
- `request<T>(path, options)` → `ApiSuccess<T>`；`http.get/post/put/patch/del/page`；`http.page<T>()` → `PageResult<T> = { items: T[]; pagination: { total, page, pageSize } }`。
- 错误：`ApiError { code, message, field?, details?, status }`；`errorMessage(err)`、`errorCode(err)`、`isApiError(err)`；`NETWORK_FAILURE_MESSAGE`、`BAD_RESPONSE_MESSAGE`（仅无服务端响应时兜底）。页面只展示 `message`，不拼接、不自造业务文案。
- 鉴权事件：`subscribeAuthEvents(listener)` 返回取消订阅函数；事件 `'session-expired'`（服务端 `E_SESSION_EXPIRED`）与 `'must-change-password'`（`E_MUST_CHANGE_PWD`）。`AuthProvider` 已订阅：前者清空 me → 守卫跳登录入口；后者重拉 `me` → 守卫跳改密入口。
- `DEFAULT_PAGE_SIZE = 20`；列表 `page`/`pageSize` 由页面传入。
- `api.auth`：`adminLogin({username,password})`、`readerLogin({cardNo,password})`、`logout()`、`me()`、`changePassword({newPassword,confirmPassword})`。
- `api.books`：`list(query?, signal?)`、`get(id)`。
- `api.reader.loans`：`list(query?, signal?)`、`get(id)`、`renew(id)`；
  `api.reader.reservations`：`list(query?, signal?)`、`create(biblioId)`、`cancel(id)`；
  `api.reader.fines.list(query?, signal?)`；
  `api.reader.notifications`：`list(query?, signal?)`、`markRead(id)`、`markAllRead()`。
- `api.admin.readers`：`list/get/create/update/resetPassword/setStatus`；
  `api.admin.biblio`：`create/update/deregister/restore/addCopy/updateCopy/setCopyStatus/registerDamage/resolveDamage/registerLost/registerFound`；
  `api.admin.categories`：`list/create/update`；
  `api.admin.loans`：`list/get/create/returnBook/renew`；
  `api.admin.reservations`：`list/create/cancel`；
  `api.admin.pickups.create`；
  `api.admin.fines`：`list/listEnvelope/payoff`；
  `api.admin.ruleParams`：`get/update`；
  `api.admin.reports`：`loanRank/collection/readerActivity`。
- 管理端返回类型统一 `AdminRecord = Record<string, unknown>`（字段以 T-04..T-09 实际为准）；读者侧实体类型以 camelCase 预设并带索引签名。

## 4. components（统一 `import { ... } from '../components'`）

- `ActionButton`：`button` 封装，**不接受 `disabled`、永不置灰**（提示出现后仍可点），`busy` 仅影响 `aria-busy`/样式；`useBusyAction()` → `{busy, run(async fn)}` 做并发去重（不靠 disabled）。
- `NoticeBar` / `useNotice()` → `{notice, show, showError, clear}`；`noticeFromError(err)`、`successNotice(msg)`、`infoNotice(msg)`；`NoticeState = { tone: 'error'|'success'|'info', message: string }`。
- `ConfirmDialog` / `useConfirm()` → `{confirm(options): Promise<boolean>, dialog}`；`ConfirmOptions = { title, message, confirmLabel?, cancelLabel?, tone?: 'danger'|'primary' }`。用法：`const ok = await confirm({...}); if (!ok) return;`，并把 `dialog` 渲染进 JSX。
- `Pagination({ pagination, onPageChange, unit? })`：展示 `共 N 条 · 第 x / y 页` 与上/下一页（导航按钮，边界时 disabled）。
- `EmptyState({ text, hint? })`。
- `Money({ fen, unit? })` 与 `formatYuan(fen)`：整数分 → 元、两位小数（如 `12.30 元`）。
- `UnreadBadge({ count, max? })`：`count<=0` 不渲染，超过 max 显示 `N+`；`unreadNotificationCount` 来自 `me` 或通知列表。
- `ErrorBoundary({ children, title? })`：不吞错，展示错误信息 + 重试。
- `AuthProvider` / `useAuth()` → `{ me, loading, isAdmin, isReader, isAnonymous, refresh, setMe, logout }`；R-5 标记已读后可用 `setMe({...me, unreadNotificationCount})` 同步导航角标。
- `data.ts`：`isRecord/asRecord/fieldRaw/fieldText/fieldNumber/fieldBool/fieldArray/pickFirstText/formatDateTime/formatDate`（空值占位「—」，只做展示格式化，不做业务判定）。

## 5. styles/app.css

全局类：`.app-shell/.app-header/.app-body/.app-nav/.nav-item/.app-main/.page/.page-title/.page-subtitle/.page-section`、
`.btn/.btn-primary/.btn-danger/.btn-ghost/.btn-small/.btn-link/.btn-row`、`.form/.form--inline/.form-grid/.form-row/.form-label/.input/.select/.textarea/.field-error/.form-actions`、
`.notice/.notice--info|success|error|warning`、`.table-wrap/.table/.num/.actions`、`.tag/.tag--info|success|warning|danger|muted`、`.unread-badge`、
`.empty-state/.empty-state-text/.empty-state-hint`、`.pagination/.pagination-info`、`.modal-overlay|.modal-backdrop/.modal/.modal-title/.modal-body/.modal-actions`、
`.stack/.row/.row--between/.card/.kv/.stats/.stat/.money/.mono/.nowrap/.text-*`、`.checkbox-group/.checkbox`。
未写移动端适配与 IE 兼容（NFR-11 范围外）。

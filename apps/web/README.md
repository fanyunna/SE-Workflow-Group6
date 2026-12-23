---
title: "Web 应用入口"
kind: application
status: decided
summary: "承载工作区、实时运行、历史回放、审批、文档阅读和设置。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　application

# Web 应用入口

承载工作区、实时运行、历史回放、审批、文档阅读和设置。

## 实现位置与公开出口

- 实现位于 `apps/web/src/`：`main.tsx`（挂载 React 应用）、`app/`（`App.tsx` 路由/布局、`router.tsx`、`shell.tsx`、`format.ts`）、`transport/`（`api.ts` 请求与 CSRF/幂等头、`sse.ts` 续读与去重、`queries.ts`、`mutations.ts`、`store.ts`、`queryParams.ts`）、`features/`（`workspaces`、`runs`、`flow`、`timeline`、`discussion`、`execution`、`approvals`、`artifacts`、`settings`、`history`）、`components/`（通用控件）、`styles.css`。
- 构建入口：`apps/web/index.html` → `src/main.tsx`；Vite 配置 `apps/web/vite.config.ts`（开发端口 `5173`，`/api` 代理到 `http://127.0.0.1:3088`；构建输出 `apps/web/dist`，由本机服务托管）。
- 依赖边界：只导入 `@se-workflow/contracts`、`react`/`react-dom`、`@xyflow/react`、`@tanstack/react-query`、`zustand`、`react-markdown`、`remark-gfm` 与 `src` 内相对路径；不导入 Node 内置、其他 `@se-workflow/*` 或 `packages/*/src`（`scripts/check-boundaries.ts` 强制）。
- 调用方：浏览器用户；本机服务在 `pnpm build` 后托管 `apps/web/dist`；开发模式由 `pnpm dev` 同时启动服务端与 Vite。

## 页面状态

- `/`（工作台）：工作区绑定/解绑、活动运行卡片与全局待办、新建运行（模型默认值来自设置接口）。
- `/runs/:runId` 连接当前运行快照和 SSE。节点选择、滚动位置、输入草稿保留在当前视图。审批面板必须校验运行 ID 和请求有效性；只有当前有效且有权限的请求可提交。
- `/history` 与 `/history/:runId` 只请求历史接口。查询缓存键包含 runId、asOfSeq、节点尝试及筛选条件，防止旧记录和实时数据互相污染；历史页不渲染审批/回答/恢复控件。
- `/settings` 管理模型、供应商与角色模板。历史查看不因当前设置改变而重写版本。浏览器不持有服务器凭据（只展示 `credentialRef` 与“已配置”状态）。

## 失败与限制

- 前端只依赖 `@se-workflow/contracts` 与 HTTP/SSE；不直接访问 SQLite、文件系统或模型供应商。所有业务判断以服务端返回的快照/事件为准。
- SSE 断线按 `after=已见最大 seq` 续读并指数退避；重复/倒序事件忽略，缺号触发快照重建；`message.delta` 按 `messageId+offset` 拼接，重复 offset 不重复。
- 审批、表单在历史回放/只读状态下不渲染提交控件；提交失败展示服务端错误，不伪造成功。
- 真实浏览器目测/窄屏键盘 E2E 尚未自动化；当前以 Vitest + Testing Library 的组件/交互与纯函数用例，以及 `tests/e2e/smoke.spec.ts` 的真实监听端口冒烟（静态首页/SPA 回退、无会话 401、会话+CSRF、跨源 403、幂等重放、未知 API 404、安全头）为主。Web 测试当前 11 个 spec、25 用例（2026-12-23 通过）。

## 测试入口

- 测试位于 `apps/web/tests/`：`run-page.spec.tsx`（运行页渲染/待办/SSE/审批模式与暂停）、`approvals.spec.tsx`（批准/拒绝/全部批准队列、历史审批只读）、`home.spec.tsx`（工作台互斥/新建运行）、`settings.spec.tsx`（角色模板与供应商/模型展示）、`forms-proposal.spec.tsx`/`forms-review.spec.tsx`（方案与审查表单互斥、只读）、`history-list.spec.tsx`/`history-detail.spec.tsx`/`history-query.spec.ts`（历史筛选/翻页/只读回放/查询参数）、`flow-layout.spec.ts`（节点布局/阶段标签/返工边）、`sse.spec.ts`（去重/缺号/续读/`message.delta` 拼接）。
- 运行：`./node_modules/.bin/vitest run apps/web`（环境为 jsdom，见 `vitest.config.ts`）；当前 11 个 spec、25 用例通过（2026-12-23）。
- 真实监听端口冒烟：`tests/e2e/smoke.spec.ts`（真实监听端口上的静态首页与 SPA 回退、无会话 401、会话 Cookie+CSRF、跨源写请求 403、绑定工作区幂等重放、未知 API 404 envelope、响应安全头）。
- 构建与启动：`pnpm build:web`（Vite 输出 `apps/web/dist`）；`pnpm build`（边界检查 + web + server）成功，`pnpm start` 以构建产物与临时数据目录在 3199 端口验证（`/` 返回构建后 HTML 200、`/api/v1/health` 200、`/api/v1/session` 设置 `sew_session` Cookie、SIGTERM 干净退出）。
- 验收映射：A06～A08、A15、A19、A20、A25～A29（A19/A21 另有 `tests/e2e/smoke.spec.ts`）；真实浏览器目测/窄屏键盘 E2E 仍为人工项（缺口见验收页）。

## 恢复与验证

切离活动页不取消工作。事件缺号先补齐再显示，切回实时页重新校验待办。对照 A19、A20、A26～A29 测试同名项目、窄屏切换、断线和只读回放。

[页面规范](../../docs/frontend.md) · [历史操作](../../docs/user/history.md) · [应用索引](../README.md)

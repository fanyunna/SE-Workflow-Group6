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

- 实现位于 `apps/web/src/`：`main.tsx`（挂载 React 应用）、`app/`（`App.tsx` 路由/布局、`router.tsx`、`shell.tsx`、`format.ts`）、`transport/`（`api.ts` 请求与 CSRF/幂等头、`sse.ts` 续读与去重、`queries.ts`、`mutations.ts`、`store.ts`、`queryParams.ts`）、`features/`（`workspaces`、`runs`、`flow`、`timeline`、`discussion`、`execution`、`approvals`、`artifacts`、`settings`、`history`、`commands`、`delivery`、`files`、`reviews`）、`components/`（通用控件）、`styles.css`。
- 构建入口：`apps/web/index.html` → `src/main.tsx`；Vite 配置 `apps/web/vite.config.ts`（开发端口 `5173`，`/api` 默认代理到 `http://127.0.0.1:3088`，使用 `SE_WORKFLOW_PORT` 可修改后端端口。联合启动 `pnpm dev` 会读取项目根目录的 `.env`，单独启动 `pnpm dev:web` 时请在终端设置该变量；构建输出 `apps/web/dist`，由本机服务托管）。
- 依赖边界：只导入 `@se-workflow/contracts`、`react`/`react-dom`、`@xyflow/react`、`@tanstack/react-query`、`zustand`、`react-markdown`、`remark-gfm`、`lucide-react` 与 `src` 内相对路径；不导入 Node 内置、其他 `@se-workflow/*` 或 `packages/*/src`（`scripts/check-boundaries.ts` 强制）。
- 通用图标由 `src/components/icons.tsx` 静态命名导入并映射。Web 构建会将安装包的完整 Lucide（ISC）和 Feather（MIT）授权及版权声明复制到 `dist/licenses/lucide-react.txt`。新增图标时维护映射和[图标规范](../../docs/frontend.md#图标)。
- 调用方：浏览器用户；本机服务在 `pnpm build` 后托管 `apps/web/dist`；开发模式由 `pnpm dev` 同时启动服务端与 Vite。

## 页面状态

- `/`（工作台）：工作区绑定/解绑、活动运行卡片与全局待办、新建运行（模型默认值来自设置接口）；全局单运行互斥与“继续运行/查看历史”入口；表单输入即时清除校验错误。
- `/runs/:runId` 连接当前运行快照和 SSE。逐条校验事件序号，每 100ms 批量合并正文片段，正文增量不触发全局查询刷新。生成中的 Markdown 按 200ms 窗口更新，超过 5000 个字符后改为 400ms，完成时直接显示最后一版并通过节点详情校正。节点选择按 runId 保留（不同运行互不覆盖）、详情滚动位置在内存中记录并恢复、输入草稿保留；对话仅在用户接近底部时自动跟随，上滚后停止并出现“返回最新”。审批面板必须校验运行 ID 和请求有效性；只有当前有效且有权限的请求可提交。待批审批命令使用 `GET /approvals?runId=` 的原始 command，已处理/历史记录只用快照脱敏文本；命令记录区展示 `snapshot.commands`（缺失时用已结束审批兜底），运行中的命令可“停止命令”。节点详情含“交付”标签（交付记录、产物版本、任务状态、审查轮次、忽略项汇总、命令记录）。Markdown 中的工作区文件引用在 live 运行页打开只读预览（行号/目标行高亮/截断提示）。
- `/history` 支持在运行列表和回收站间移动已结束的记录。`/history/:runId` 只请求历史接口。查询缓存键包含 runId、asOfSeq、节点尝试及筛选条件，防止旧记录和实时数据互相污染；历史页不渲染审批/回答/恢复控件。默认最新视图以目标序号（`atSeq` 或最新 `asOfSeq`）回看 40 个序号作为首批窗口（`afterSeq=max(0,目标-40)`，最多 50 条），目标事件始终高亮并滚入可视区；深 `atSeq` 同样落在首批内并可选中其节点/尝试；时间线提供上一条/下一条步进与“裁决”快捷筛选，更早事件通过“加载更早事件”按 `beforeSeq` 向前分页（每页 50 条，按 `nextBeforeSeq` 续取）；存在筛选条件时从最早事件开始向后检索（不带初始 `afterSeq`），避免“默认最新窗口 + 筛选”误报空态。时间线默认排除 `message.delta` 与零值 `usage.updated`。窄屏（≤1270）时间线上置并保证可浏览高度；390/760 下点击事件自动切详情。历史列表提示为“默认跟随活动运行的工作区；无活动运行时为全部。同名记录看短 ID 与开始时间。”，成功交付不显示结束原因。历史回放不读取当前工作区文件：Markdown 文件引用只提示不可用；方案正文通过 `GET /proposals?atSeq=` 取当时内容，已解决审查用 `snapshot.reviews` 显示受审版本与问题明细。
- `/settings` 管理模型、供应商与角色模板。角色模板表单支持“模型覆盖（可选）”（供应商/模型/思考强度），保存后卡片显示 `模型：provider/model · 思考强度 ...`，清空供应商即清除覆盖（`PATCH /roles/:id` 传 `modelRef: null`）；思考强度统一以中文展示（DeepSeek 低/高/最高，其他低/中/高，缺省“默认”）。供应商凭据引用只接受 `env:VAR`，前端表单校验并拒绝明文，历史非 `env:` 引用在服务端视图隐藏；浏览器不持有服务器凭据（只展示 `credentialRef` 与“已配置”状态）。历史查看不因当前设置改变而重写版本。页面说明压缩为一行，三类表单输入时即时清除校验错误。

## 失败与限制

- 前端只依赖 `@se-workflow/contracts` 与 HTTP/SSE；不直接访问 SQLite、文件系统或模型供应商。所有业务判断以服务端返回的快照/事件为准。
- SSE 断线按 `after=已见最大 seq` 续读并指数退避；重复/倒序事件忽略，缺号触发快照重建；`message.delta` 按 `messageId+offset` 拼接，重复 offset 不重复。
- 审批、表单在历史回放/只读状态下不渲染提交控件；提交失败展示服务端错误，不伪造成功。
- 历史回放与终态运行页不读取当前工作区文件（`/files/preview` 仅在 live 运行可用）；历史状态以 as-of 快照/事件为准。命令记录优先使用 `snapshot.commands`，该字段缺失或旧快照没有命令时退化为已结束审批（不含输出摘要/退出码）。
- 浏览器 E2E 由 Playwright + Chromium 覆盖（`tests/e2e/browser/`，8 个 spec / 25 条用例）：五档视口布局审计、真实 UI 主流程、Git 初始化与互斥、审批生命周期（含暂停中开启全部批准恢复自动放行）、裁决与审查、历史只读/筛选/分页、设置（凭据仅 `env:`、角色模型覆盖）、键盘与焦点；真实浏览器人工目测与截图敏感检查仍未自动化。Web 组件/交互/纯函数用例当前 20 个 spec、66 用例（2026-12-24 通过）；`tests/e2e/smoke.spec.ts` 覆盖真实监听端口冒烟（静态首页/SPA 回退、无会话 401、会话+CSRF、跨源 403、幂等重放、未知 API 404、安全头）。

## 测试入口

- 测试位于 `apps/web/tests/`：`run-page.spec.tsx`（运行页渲染/待办/SSE/审批模式与暂停）、`approvals.spec.tsx`（批准/拒绝/全部批准队列、历史审批只读）、`approvals-raw.spec.tsx`（pending 原始命令覆盖、resolved/历史脱敏与零动作）、`commands.spec.tsx`（命令记录/停止命令参数校验与 POST、历史只读、被拒/失效审批生成“命令未执行”兜底记录）、`delivery.spec.tsx`（交付清单/审查明细/忽略项/未执行测试/命令输出折叠/审批兜底）、`conversation-follow.spec.tsx`（自动跟随、上滚停止、“返回最新”、流式增量）、`markdown-preview.spec.tsx`（文件引用解析/回调、行号与高亮、截断、历史不请求）、`history-fixes.spec.tsx`（默认最新窗口、深 atSeq 定位、节点/尝试选中、上一条/下一条、裁决筛选、加载更早事件、筛选从最早事件检索、per-run 选中、滚动恢复、等待/停止原因）、`history-proposal.spec.tsx`（此前批次折叠/feedback 来源/历史方案正文/已解决审查明细）、`discussion.spec.tsx`（公开 analysis、议题/轮次/席位、流式高亮、私有内容隐藏）、`run-fixes.spec.tsx`（pausing 可取消、尝试默认策略、窄屏工作区可见）、`home.spec.tsx`（工作台互斥/新建运行）、`settings.spec.tsx`（角色模板与供应商/模型展示）、`forms-proposal.spec.tsx`/`forms-review.spec.tsx`（方案与审查表单互斥、只读）、`history-list.spec.tsx`/`history-detail.spec.tsx`/`history-query.spec.ts`（历史筛选/翻页/只读回放/查询参数）、`flow-layout.spec.ts`（节点布局/阶段标签/返工边）、`sse.spec.ts`（去重/缺号/续读/`message.delta` 拼接）。
- 运行：`./node_modules/.bin/vitest run apps/web`（环境为 jsdom，见 `vitest.config.ts`）；当前 20 个 spec、66 用例通过（2026-12-24）。
- 浏览器 E2E：`pnpm run test:browser`（先 `build:web` 再运行；首次 `pnpm exec playwright install chromium`）与 `pnpm run test:browser:headed`；配置 `playwright.config.ts`、`tsconfig.browser.json`，用例位于 `tests/e2e/browser/layout.spec.ts`、`tests/e2e/browser/main-flow.spec.ts`、`tests/e2e/browser/home-git.spec.ts`、`tests/e2e/browser/approval-lifecycle.spec.ts`、`tests/e2e/browser/review-decision.spec.ts`、`tests/e2e/browser/history.spec.ts`、`tests/e2e/browser/settings.spec.ts`、`tests/e2e/browser/accessibility.spec.ts` 与辅助模块 `audit.ts`/`harness.ts`/`ui.ts`；产物写入 `test-results/e2e-artifacts/`（gitignored），并行运行时可用 `SEW_E2E_OUTPUT_DIR`/`SEW_E2E_REPORT` 隔离。`_` 开头临时脚本不纳入套件。交互与视觉规范见[前端交互与视觉规范](../../docs/frontend.md)。
- 真实监听端口冒烟：`tests/e2e/smoke.spec.ts`（真实监听端口上的静态首页与 SPA 回退、无会话 401、会话 Cookie+CSRF、跨源写请求 403、绑定工作区幂等重放、未知 API 404 envelope、响应安全头）。
- 构建与启动：`pnpm build:web`（Vite 输出 `apps/web/dist`）；`pnpm build`（边界检查 + web + server）成功，`pnpm start` 以构建产物与临时数据目录在 3199 端口验证（`/` 返回构建后 HTML 200、`/api/v1/health` 200、`/api/v1/session` 设置 `sew_session` Cookie、SIGTERM 干净退出）。
- 验收映射：A01～A03、A06、A08、A15、A19、A20、A25～A29 有浏览器 E2E 证据（另有 `apps/web/tests/` 组件/交互用例与 `tests/e2e/smoke.spec.ts` 真实端口冒烟）；真实浏览器人工目测/截图敏感检查、断网重连的真实浏览器复现仍为人工或非浏览器项（缺口见本 README 测试小节）。

## 恢复与验证

切离活动页不取消工作。事件缺号先补齐再显示，切回实时页重新校验待办。对照 A19、A20、A26～A29 测试同名项目、窄屏切换、断线和只读回放。

[页面规范](../../docs/frontend.md) · [历史与回放](../../docs/subsystems/history.md) · [应用索引](../README.md)

并行执行和任务编排的对话可切换编排器与执行者，画布和列表同步选中。任务默认显示当前尝试。各阶段共用工具过程摘要，文件引用和命令输出沿用只读及脱敏限制。浏览器用例见 `tests/e2e/browser/parallel-output.spec.ts`。

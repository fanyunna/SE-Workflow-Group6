---
title: "本机服务入口"
kind: application
status: decided
summary: "负责依赖装配、本机身份验证、命令处理、持久化事件推送和故障恢复。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　application

# 本机服务入口

负责依赖装配、本机身份验证、命令处理、持久化事件推送和故障恢复。

## 实现位置与公开出口

- 实现：`apps/server/src/`——`app.ts`（`createApp(options)` 装配 store/runtime/security/SSE/history、`defaultDataDir()`、`AppHandle`）、`index.ts`（可执行入口：`createApp()` + `listen()` + 信号关闭）、`routes.ts`（`/api/v1` 路由、会话/CSRF/幂等、历史/设置/工作区/运行/交互/审批 API）、`runtime.ts`（回合执行、上下文压缩、调度、审批/命令、恢复与事件发布）、`tool-exec.ts`（工具执行、权限二次校验、路径/审批/命令消费）、`answers.ts`（回答/裁决落库）、`history-source.ts`（只读历史端口实现）、`turn-context.ts`（模型上下文装配）、`security.ts`（会话 Cookie、CSRF、来源校验）、`sse.ts`（事件中心/续读）、`errors.ts`。
- 公开出口：可执行入口为 `apps/server/src/index.ts`；装配函数与类型从 `apps/server/src/app.ts` 导出（`createApp`、`defaultDataDir`、`AppHandle`、`CreateAppOptions`）；测试通过 `tests/integration/helpers.ts` 的 `startTestApp` 调用 `createApp({ silent:true, webDist:null, acquireLock:false, pollIntervalMs, retryDelayMs, llmFactory })`。
- 监听与数据目录：默认 `http://127.0.0.1:3088`（`SE_WORKFLOW_PORT` 覆盖，始终回环）；数据目录默认系统应用数据目录下 `se-workflow`（`SE_WORKFLOW_DATA_DIR` 覆盖），含 `workflow.sqlite`、`objects/`、`logs/`、`backups/` 与实例锁。`webDist` 缺省为 `apps/web/dist`（存在时托管静态页面），`null` 禁用。
- 调用方：根脚本 `pnpm dev:server`/`pnpm start`/`pnpm dev`；`apps/web` 通过 `/api/v1` 与 SSE 访问；`tests/integration`、`tests/recovery` 通过 `createApp` 启动临时服务。
- 依赖：全部 `@se-workflow/*` 公开出口、`fastify`、`@fastify/static` 与 Node 内置；不导入 `react`/`react-dom`（边界检查强制）。

## 启动与停止

先取得单实例锁，再打开 SQLite、执行可回退迁移、恢复活动运行并重新核对未决副作用。装配 history 时只传查询端口。启动成功后开放回环监听。关闭时停止接受写入并保存运行游标，未知命令不自动重放。实现中 `createApp` 默认 `acquireLock:true`（测试可关闭），`index.ts` 在 `SIGINT`/`SIGTERM` 时调用 `handle.close()`；启动横幅只打印服务地址、数据目录与日志目录，不打印密钥。

## 边界与验证

HTTP 适配层只做身份和结构校验、命令分发、查询及错误映射。工具由执行服务控制，历史读取不走业务命令入口。运行日志只记录定位信息。用 A02、A16、A21、A25～A29 验证重启、互斥和读取隔离。

## 失败与限制

- 仅本机单用户：会话 Cookie + CSRF + 同源校验；始终绑定 `127.0.0.1`，不做多用户/远程协同。
- 全应用单活动运行（`runs.slot=1` 部分唯一索引），等待/暂停/恢复均占名额；`RUN_BUSY` 返回当前运行定位信息。
- 命令结果未知（如进程被杀）时进入 `unknown`，不自动重跑；需人工核对后继续（恢复用例见 `tests/recovery/restart.spec.ts`）。
- 凭据只解析 `env:VAR` 环境变量引用；不读取系统凭据库。设置/连接检查不发起真实计费请求。
- 当前 `apps/server/tests/` 为空；HTTP/安全/恢复场景由 `tests/integration`（golden-path、approvals、history、rework、meeting-context、tasks、security、docs-ci）、`tests/recovery/restart.spec.ts` 与 `tests/e2e/smoke.spec.ts`（真实监听端口）覆盖。`pnpm build`（边界检查 + `build:web` + `build:server`）与 `pnpm start`（构建产物 + 临时数据目录 3199 端口：`/api/v1/health` 200、`/` 200、`/api/v1/session` 设置 `sew_session`、SIGTERM 干净退出）已在本机验证（2026-12-23）。

## 测试入口

- 主线：`tests/integration/golden-path.spec.ts`（澄清→方案→群聊→需求/审查/复议→设计→编排→并行执行→总结→代码审查→交付）。
- 审批/互斥/全部批准/凭据失效：`tests/integration/approvals.spec.ts`（A01/A02/A14/A15/A24）；历史/只读：`tests/integration/history.spec.ts`（A25～A29）；复议返工：`tests/integration/rework.spec.ts`（A06/A07/A13）；临时角色/断流/上下文压缩：`tests/integration/meeting-context.spec.ts`（A04/A05/A14/A18）；任务沟通/冲突/外部修改/全部忽略：`tests/integration/tasks.spec.ts`（A08/A10/A11/A23）；会话/CSRF/幂等/数据库写失败：`tests/integration/security.spec.ts`（A21）；文档与边界夹具：`tests/integration/docs-ci.spec.ts`（A22/A30）。
- 恢复：`tests/recovery/restart.spec.ts`（A16/A02/A20）；真实监听端口冒烟：`tests/e2e/smoke.spec.ts`（A19/A21）；日志脱敏与轮转：`packages/observability/tests/logger.spec.ts`（A21/A28）。
- 运行：`./node_modules/.bin/vitest run tests/integration tests/recovery tests/e2e`；文档/边界：`tsx scripts/docs-check.ts`、`tsx scripts/check-boundaries.ts`。
- 验收映射：A01、A02、A05、A10、A14～A21、A24～A29（证据与真实缺口见验收页；2026-12-23 全量 48 文件 / 454 用例通过）。

[接口约定](../../docs/reference/api.md) · [恢复规则](../../docs/reference/persistence.md) · [应用索引](../README.md)

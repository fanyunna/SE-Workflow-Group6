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

- 实现：`apps/server/src/`——`app.ts`（`createApp(options)` 装配 store/runtime/security/SSE/history、`defaultDataDir()`、`AppHandle`；存储错误→503 `UNAVAILABLE` 映射；启动时读取 `logging.*` 传入 logger）、`index.ts`（可执行入口：`createApp()` + `listen()` + 信号关闭）、`routes.ts`（`/api/v1` 路由、会话/CSRF/`METHOD+实际路径` 幂等、`Last-Event-ID` 优先、`directories?path=` 白名单、历史/设置/工作区/运行/交互/审批/命令/文件预览 API；历史时间线 `beforeSeq` 透传；角色 `modelRef` 可置 `null` 清除；provider 凭据引用仅 `env:VAR` 校验、历史非 `env:` 引用在视图隐藏）、`runtime.ts`（回合执行、上下文压缩、调度、审批/命令、恢复与事件发布；路由快照、`B ≤ 0` 暂停、越界/`DOC_DRIFT`、命令前后签名归因、轻量历史检查点、重启恢复、关闭全部批准、恢复时按 `allow_all` 自动放行待审 Shell 审批、审批原文/历史脱敏、等待原因中文化）、`tool-exec.ts`（工具执行、权限二次校验、负责人/任务版本校验、`ask_user`/`recommendation`/`sourceRefs`/`send_message` 限制、`computeDocPath` 发布路径、路径/审批/命令消费）、`answers.ts`、`history-source.ts`、`turn-context.ts`、`security.ts`、`sse.ts`、`errors.ts`。
- 公开出口：可执行入口为 `apps/server/src/index.ts`；装配函数与类型从 `apps/server/src/app.ts` 导出（`createApp`、`defaultDataDir`、`AppHandle`、`CreateAppOptions`）；测试通过 `tests/integration/helpers.ts` 的 `startTestApp` 调用 `createApp({ silent:true, webDist:null, acquireLock:false, pollIntervalMs, retryDelayMs, llmFactory })`。
- 监听与数据目录：默认 `http://127.0.0.1:3088`（`SE_WORKFLOW_PORT` 覆盖，始终回环）；数据目录默认系统应用数据目录下 `se-workflow`（`SE_WORKFLOW_DATA_DIR` 覆盖），含 `workflow.sqlite`、`objects/`、`logs/`、`backups/` 与实例锁。`webDist` 缺省为 `apps/web/dist`（存在时托管静态页面），`null` 禁用。根脚本 `pnpm dev`/`pnpm dev:server`/`pnpm start` 会通过 Node 的 `--env-file-if-exists=.env` 加载项目根目录 `.env`（shell 中已存在的同名变量优先；模板见仓库根的 `.env.example`）。
- 调用方：根脚本 `pnpm dev:server`/`pnpm start`/`pnpm dev`；`apps/web` 通过 `/api/v1` 与 SSE 访问；`tests/integration`、`tests/recovery` 通过 `createApp` 启动临时服务。
- 依赖：全部 `@se-workflow/*` 公开出口、`fastify`、`@fastify/static` 与 Node 内置；不导入 `react`/`react-dom`（边界检查强制）。

## 启动与停止

先取得单实例锁，再打开 SQLite：校验已应用迁移 checksum（不一致拒绝启动）；需要升级旧库时先 `VACUUM INTO` 备份到 `backups/` 并写对象清单 `.manifest.json`（备份失败中止启动）；迁移失败关闭连接、恢复原库、清理 `-wal`/`-shm` 后拒绝启动（不继续写入）；随后恢复活动运行并核对未决副作用：已批准但未启动的审批退回 `pending` 重新审批，已启动且无结束证据的命令标 `unknown` 并暂停、保留差异现场，`allow_all` 复位 `ask`。装配 history 时只传查询端口。启动成功后开放回环监听。关闭时停止接受写入并保存运行游标，未知命令不自动重放。实现中 `createApp` 默认 `acquireLock:true`（测试可关闭），`index.ts` 在 `SIGINT`/`SIGTERM` 时调用 `handle.close()`；启动横幅只打印服务地址、数据目录与日志目录，不打印密钥。

## 边界与验证

HTTP 适配层只做身份和结构校验、命令分发、查询及错误映射。工具由执行服务控制，历史读取不走业务命令入口。运行日志只记录定位信息。用 A02、A16、A21、A25～A29 验证重启、互斥和读取隔离。

## 失败与限制

Agent 回合跟随工具结果和业务状态继续。每次请求仍检查上下文预算，等待用户或审批时挂起回合，暂停和取消通过中止信号传入。

- 仅本机单用户：会话 Cookie + CSRF + 同源校验；始终绑定 `127.0.0.1`，不做多用户/远程协同。
- 全应用单活动运行（`runs.slot=1` 部分唯一索引），等待/暂停/恢复均占名额；`RUN_BUSY` 返回当前运行定位信息。
- 命令结果未知（如进程被杀）时进入 `unknown`，不自动重跑；需人工核对后继续（恢复用例见 `tests/recovery/restart.spec.ts`）。`POST /runs/:r/commands/:c/stop` 可停止 `running` 命令（`stopping`）或立即取消已批准未启动的 `pending` 命令；快照与 `GET /runs/:r/commands` 提供命令读模型。
- 审批与任务版本/负责人/指纹绑定：`revise_task`/改派使旧审批 stale、取消未启动命令/outbox 并回传 `TASK_REVISION_CHANGED`；关闭 `allow_all` 撤回未启动的自动批准并停止已启动的自动批准命令；暂停中开启 `allow_all` 后恢复时自动放行待审 Shell 审批并执行；待批原文只在 `GET /approvals?state=pending`，其余一律脱敏。
- 凭据与角色覆盖：供应商 `credentialRef` 仅接受 `env:[A-Za-z_][A-Za-z0-9_]*`（创建/更新均校验，明文或其它形式 422），历史非 `env:` 引用在 provider 视图显示“（已隐藏：仅支持 env: 引用）”；`PATCH /roles/:id` 的 `modelRef: null` 清除角色模型覆盖，缺省保持不变。
- 等待/停止原因：等待表单时 `stopReason` 为中文等待原因（如 `等待用户处理：需求澄清`、`等待用户审批命令`）；成功交付虽写入 `交付完成`，运行页与历史列表/详情不展示结束原因，暂停/取消/失败才展示暂停原因/停止原因。`status`/`phase` 等枚举仍为英文代码。
- SQLite 只读/满/忙/IO 错误统一 503 `UNAVAILABLE`（`retryable:true`），失败不写入幂等结果；500 `INTERNAL` 仅用于未预期异常。幂等作用域为 `METHOD + 实际请求路径`（含资源 ID）。
- 凭据只解析 `env:VAR` 环境变量引用；不读取系统凭据库。自动化测试不发起真实模型请求；正式运行与 `POST /providers/:id/check`（文本 ping + 模型支持工具时的无副作用 `noop_ping` 工具回合，可能两次请求）会按配置发起真实请求并可能计费。
- 当前 `apps/server/tests/` 为空；HTTP/安全/恢复场景由 `tests/integration`（golden-path、approvals、approval-auth、history、rework、meeting-context、tasks、runtime-guards、security、docs-ci）、`tests/recovery/restart.spec.ts`、`tests/e2e/smoke.spec.ts`（真实监听端口）与 `tests/e2e/browser/`（真实服务 + 构建后的 Web + Chromium）覆盖。`pnpm build`（边界检查 + `build:web` + `build:server`）于 2026-12-24 复核成功；`pnpm start`（构建产物 + 临时数据目录 3199 端口：`/api/v1/health` 200、`/` 200、`/api/v1/session` 设置 `sew_session`、SIGTERM 干净退出）于 2026-12-24 复核。

## 测试入口

- 主线：`tests/integration/golden-path.spec.ts`（澄清→方案→群聊→需求/审查/复议→设计→编排→并行执行→总结→代码审查→交付）。
- 审批/互斥/全部批准/凭据失效：`tests/integration/approvals.spec.ts`（A01/A02/A14/A15/A24）；审批授权与改派：`tests/integration/approval-auth.spec.ts`（旧审批 stale、旧授权不能执行、执行者不能挂他人 taskId）；运行保护：`tests/integration/runtime-guards.spec.ts`（预算 `B ≤ 0`、路由冻结/角色 `modelRef`、Shell 越界 blocked、关闭全部批准、`DOC_DRIFT`、provider check 工具回合）；历史/只读：`tests/integration/history.spec.ts`（A25～A29）；复议返工：`tests/integration/rework.spec.ts`（A06/A07/A13）；临时角色/断流/上下文压缩：`tests/integration/meeting-context.spec.ts`（A04/A05/A14/A18）；任务沟通/冲突/外部修改/全部忽略：`tests/integration/tasks.spec.ts`（A08/A10/A11/A23）；会话/CSRF/幂等/脱敏/503：`tests/integration/security.spec.ts`（A21，5 用例）；文档与边界夹具：`tests/integration/docs-ci.spec.ts`（A22/A30）。
- 恢复：`tests/recovery/restart.spec.ts`（A16/A02/A20）；真实监听端口冒烟：`tests/e2e/smoke.spec.ts`（A19/A21）；浏览器 E2E：`tests/e2e/browser/`（A01～A03、A06、A08、A15、A19、A20、A25～A29 的主要浏览器路径）；迁移备份/失败恢复/checksum：`packages/storage/tests/migration-recovery.spec.ts`；日志脱敏与轮转：`packages/observability/tests/logger.spec.ts`（A21/A28）；T02 兼容、时间线 `beforeSeq` 分页与审批投影去重：`packages/history/tests/history.spec.ts`。
- 运行：`./node_modules/.bin/vitest run tests/integration tests/recovery tests/e2e`；文档/边界：`tsx scripts/docs-check.ts`、`tsx scripts/check-boundaries.ts`。
- 验收映射：A01、A02、A05、A10、A14～A21、A24～A29（证据与真实缺口见本 README 测试小节；截至 2026-12-24 全量 Vitest 60 文件 / 522 用例通过，浏览器 E2E 8 文件 / 25 用例通过；`tests/integration` 41 + `tests/recovery` 2 + `tests/e2e` 1 合计 44 用例，不含浏览器套件；`vitest run tests/integration tests/recovery tests/e2e` 的路径过滤会额外匹配 `packages/core/tests/integration-adapters.spec.ts` 的 2 用例，见本 README 测试小节说明）。

`/assets/` 下的构建文件按请求从磁盘读取。服务启动后重新构建前端，刷新页面即可加载新文件。缺失的资源返回 404，前端页面路由仍回退到 `index.html`。

[接口约定](../../docs/reference/api.md) · [恢复规则](../../docs/reference/persistence.md) · [应用索引](../README.md)

---
title: "contracts · 协议契约"
kind: package-reference
status: decided
summary: "Command、Event 和查询返回值统一带运行标识和版本，公开结构仅暴露浏览器所需字段。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# contracts · 协议契约

Command、Event 和查询返回值统一带运行标识和版本，公开结构仅暴露浏览器所需字段。

## 实现位置与公开出口

- 实现：`packages/contracts/src/`——`domain/status.ts`（状态/阶段/岗位等枚举与标题）、`domain/common.ts`（值对象）、`domain/events.ts`（`EVENT_DEFS`/`EVENT_DEF_MAP`/`parseEventPayload`）、`domain/actions.ts`（`TOOL_NAMES`、`TOOL_INPUT_SCHEMAS`、`TOOL_TITLES`、`ToolResult`）、`domain/views.ts`、`domain/errors.ts`、`domain/redact.ts`、`domain/ports.ts`、`domain/api.ts`、`llm.ts`。
- 公开出口：`@se-workflow/contracts`（`src/index.ts` 统一重导出上述模块）；服务端、全部能力包与 `apps/web` 都只从这里导入类型与 Schema。近期新增：`routeSnapshotSchema`/`RunConfig.routeSnapshot`（运行冻结路由与能力）、`commandViewSchema`/`RunSnapshot.commands`、`filePreviewSchema`、`proposalItemView.recommendation`、节点查询 `messageLimit`、`ProviderCheckResult.toolRound` 等。
- 依赖：仅 `zod` 与包内相对导入；`scripts/check-boundaries.ts` 禁止 Node 内置、react、fastify、better-sqlite3、drizzle-orm 与其他 `@se-workflow/*`。
- 调用方：14 个能力包、`apps/server`、`apps/web`（浏览器允许清单中唯一的 `@se-workflow/*` 包）。

## 依赖与可见范围

服务端校验、客户端解码和测试夹具共用纯 Schema，严禁导入数据库模型和文件系统。契约字段只能追加可选字段或新增事件，不修改已有字段名与语义；扩契约时同步更新 API/事件文档、生成目录、夹具与测试。

## 失败与限制

版本不兼容时只读显示受支持字段，未知动作一律拒绝。本包不做 I/O，Schema 校验失败由调用方映射为 `TOOL_INVALID_ARGS`、`INVALID_OPTION`、`STALE_INTERACTION` 等结构化错误；`parseEventPayload` 对不符合声明的事件载荷抛错，历史投影据此标记缺口。

## 测试入口

- 本包没有独立 `tests/`；契约约束由下游单测与夹具锁定：`packages/interaction/tests/forms.spec.ts`（回答校验/一次消费）、`packages/tools/tests/registry.spec.ts`（参数 Schema/权限矩阵）、`packages/workflow/tests/workflow.spec.ts`（文档/审查/轮次契约）、`packages/storage/tests/storage.spec.ts`（Drizzle 声明与迁移列一致）、`tests/integration/golden-path.spec.ts`（真实 HTTP/SSE 契约往返）、`tests/integration/security.spec.ts`（错误 envelope、503 与幂等作用域）。**T02 兼容版本夹具**已补齐：`packages/history/tests/history.spec.ts` 的 `T02 兼容版本夹具` 分节验证事件 schema 高于当前支持版本/未知事件族时投影停止在最后可信位置并返回缺口（不猜测未来字段）；`packages/storage/tests/migration-recovery.spec.ts` 验证迁移 checksum 不一致拒绝启动。
- 运行：`./node_modules/.bin/vitest run packages/interaction packages/tools packages/workflow packages/storage`。
- 生成与检查：`docs/reference/generated/tools.md`、`events.md` 由本包声明生成；改动后运行 `pnpm docs:generate` 与 `pnpm docs:check`。

## 验证

A03、A22；T02 兼容夹具（`packages/history/tests/history.spec.ts`）验证旧版本事件/未知事件族停在最后可信位置并报缺口；字段错误由下游单测断言不会生成业务请求。

[能力包索引](../README.md) · [相关规范](../../docs/reference/api.md) · [验收矩阵](../../docs/development/acceptance.md)

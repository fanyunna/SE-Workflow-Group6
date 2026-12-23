# 应用入口

[返回文档目录](../docs/README.md)

- [Web 界面](web/README.md)　Vite + React 19 + React Flow 前端；实现位于 `apps/web/src/`，测试位于 `apps/web/tests/`（`vitest run apps/web`）；展示活动运行、历史记录与操作。
- [本机服务](server/README.md)　Fastify + SQLite 装配；实现位于 `apps/server/src/`（入口 `index.ts`，装配 `app.ts` 的 `createApp`）；保存记录并受控执行工具；HTTP/恢复场景由 `tests/integration`、`tests/recovery` 覆盖。

共享领域逻辑属于[能力包](../packages/README.md)。应用通过 `@se-workflow/*` 公开出口依赖能力包；`apps/web` 只允许依赖 `@se-workflow/contracts`，`apps/server` 是唯一具体装配点。分层与公开出口由 `scripts/check-boundaries.ts` 检查。

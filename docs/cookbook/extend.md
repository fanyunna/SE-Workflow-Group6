---
title: "扩展角色、工具和供应商"
kind: cookbook
status: decided
summary: "三个开发示例说明从修改位置到验证结果的最短路径；目录、命令与生成/检查步骤按当前仓库实际结构给出。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　cookbook

# 扩展角色、工具和供应商

三个开发示例说明从修改位置到验证结果的最短路径。目录、命令与生成/检查步骤按当前仓库实际结构给出；修改契约或表结构后记得运行 `pnpm docs:generate` 与 `pnpm docs:check`。

## 新增讨论角色

1. 在 `packages/agents/src/roles.ts` 的内置角色库添加稳定 ID、角色名称、任务视角和提问重点。只描述职责，不夹带新的工具权限；提示词文本同样不得声明工具权限。
2. 模板修订通过 `templates` 表（`packages/storage`）与 `list_roles` 工具读取；会话快照携带模板版本，临时角色只属于当前运行。
3. 运行一个该角色应被邀请的议题和一个无关议题，检查选人结果及公开发言顺序；可先跑 `./node_modules/.bin/vitest run packages/agents packages/workflow packages/team`。
4. 尝试触发写入和 Shell，确认 `TOOL_REGISTRY` 中该岗位不可见且服务端拒绝（见 `packages/tools/tests/registry.spec.ts` 权限矩阵与 `docs/reference/generated/tools.md`）。核对旧会话仍能按原修订回放。

## 新增只读工具

1. 在 `packages/contracts/src/domain/actions.ts` 定义参数 Schema 并加入 `TOOL_NAMES`/`TOOL_INPUT_SCHEMAS`；返回结构沿用 `ToolResult`（`ok`/`errorCode`/`errorMessage`），在契约或注册表中说明取消、输出上限与投影策略。
2. 在 `packages/tools/src/registry.ts` 的 `TOOL_REGISTRY` 注册允许角色/阶段、类别、标题、模型可读描述与补充说明；`getModelToolDefs`、`parseToolArguments`、`summarizeToolArguments` 会自动生效。执行实现复用 `packages/workspace/src/path.ts` 与 `files.ts` 的路径解析与受保护文件检查（如为文件工具），不直接开放宿主进程。
3. 在 `apps/server/src/tool-exec.ts` 接执行、审批/交互与事件记录；Shell 类工具必须进入审批通道。
4. 补测试（`packages/tools/tests/registry.spec.ts` 权限矩阵与参数校验、`packages/core/tests` 回合行为、必要时 `tests/integration` 场景），覆盖长结果、越界链接、断线重放、取消与压缩；运行 `./node_modules/.bin/vitest run packages/tools packages/core`。
5. 运行 `pnpm docs:generate` 重新生成 `docs/reference/generated/tools.md`（与 `events.md` 如涉及事件），再运行 `pnpm docs:check`；同步更新 `docs/reference/tools.md`、包 README 与验收证据。

## 新增 OpenAI 兼容供应商

1. 先复用现有协议适配器（`packages/llm/src/chat.ts` 的 `ChatCompletionsAdapter` 与 `packages/llm/src/responses.ts` 的 `ResponsesAdapter`，由 `factory.ts` 按协议选择）；在设置/`providers` 与 `models` 表登记基础地址、凭据引用（如 `env:VAR`）和能力。确有不同的传输语义时再新增适配器并更新 `factory.ts`。
2. 用脱敏的本地流事件夹具测试正文、工具参数、用量与终止状态（参考 `packages/llm/tests/{chat,responses,sse}.spec.ts`），不访问外网、不发真实计费请求。
3. 验证请求中没有其他供应商凭据或历史私有字段（`redactSecret`/`redactSecrets`）；分别测试模型缺少工具、缺少图片和强度不支持的提示。
4. 运行 `./node_modules/.bin/vitest run packages/llm packages/core packages/storage` 与 `pnpm docs:generate`（`config.md` 会反映种子默认供应商/模型），再运行 `pnpm docs:check`；更新 `docs/reference/providers.md`、配置说明与迁移/回退说明。连接测试失败时保持原来的已验证配置。

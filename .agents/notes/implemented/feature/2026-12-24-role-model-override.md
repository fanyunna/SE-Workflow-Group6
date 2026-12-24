# Agent Note: 角色模板可配置并清除模型覆盖

Status: implemented

## Problem

角色模板在视图与运行解析中已可携带 `modelRef`，讨论者实例化时按角色覆盖解析路由；但设置页只展示“模型：provider/model”，表单无法配置或清除覆盖，用户想为某个讨论角色指定不同供应商/模型/思考强度时没有入口。已有 `PATCH /roles/:id` 的 `modelRef` 是可选字段，缺省表示保持不变，无法表达“清除覆盖”；编辑角色时若只更新名称，旧覆盖也被静默保留。

## Decision

- 契约：`PATCH /roles/:id` 的 `modelRef` 改为 `modelRefSchema.nullable().optional()`——`null` 表示清除覆盖，缺省表示保持不变；创建角色时 `modelRef` 仍为可选。见 [api.ts](../../../../packages/contracts/src/domain/api.ts)。
- 服务端：更新模板时 `input.modelRef` 为 `null` 则不写入 `modelRef`，缺省沿用 `latest.modelRef`；新修订不影响进行中运行，角色 `modelRef` 仍在讨论者实例化时解析。见 [routes.ts](../../../../apps/server/src/routes.ts) 与 [runtime.ts](../../../../apps/server/src/runtime.ts)。
- 前端：角色模板表单新增“模型覆盖（可选）”（供应商、模型、思考强度；留空沿用运行默认/全局默认）；编辑时回填现有覆盖，保存时若供应商或模型任一为空则提交 `modelRef: null`；卡片显示覆盖的供应商/模型与中文思考强度（低/中/高，缺省“默认”）。见 [RolesSection.tsx](../../../../apps/web/src/features/settings/RolesSection.tsx)。
- 文档与证据：更新 [本机 API 与 SSE 事件目录](../../../../docs/reference/api.md)、[设置与默认行为](../../../../docs/reference/configuration.md) 与 [Agent 运行时与上下文压缩](../../../../docs/subsystems/runtime.md)；原验收页随后续文档精简移除（见[文档精简为当前设计文档](../simplification/2026-12-24-slim-docs-to-current-design.md)）；单元/组件测试 [settings.spec.tsx](../../../../apps/web/tests/settings.spec.tsx) 与浏览器用例 [settings.spec.ts](../../../../tests/e2e/browser/settings.spec.ts) 覆盖配置、清空与持久化。

## Alternatives considered

- **只在新建运行时选择模型，不提供角色级覆盖** — 配置最简单、单一模型入口；但不同讨论角色（如审查者与主持人）可能适合不同模型/思考强度，且运行时已有角色 `modelRef` 解析能力。选择把已有能力暴露到角色模板设置。
- **更新角色时缺省沿用旧覆盖，只允许用新值覆盖** — 兼容旧客户端且不会误删配置；但没有清除入口，用户无法回到运行默认。选择区分 `null`（清除）与缺省（保持），并让前端在表单留空时显式传 `null`。
- **把思考强度直接显示为 `low`/`medium`/`high`** — 与接口字段一致；但界面其余位置已用中文标签，直接显示原始值会增加灰字噪声与不一致。选择界面统一中文展示，存储仍用枚举值。
- **允许只填供应商或只填模型** — 表单更宽松；但无法解析成完整路由，会产生无效覆盖。选择两者都填才构成覆盖，任一为空即按清除处理。

## DeepSeek 思考配置

[决策记录](../../../../docs/decisions/README.md)规定运行显式值优先，其次为所选模型。全局默认值容易统一管理，但会掩盖模型上的低档设置。角色覆盖继续优先。DeepSeek 独立映射旧中档至高档，增加最高档，明确发送关闭状态。按请求是否提供工具回传同会话历史推理，代价是上下文变长。公开事件只记模型标识、开关与有效档位，避免历史回放依赖当前设置。

## Consequences

- **收益**：用户可在设置中为角色模板指定或清除模型覆盖，编辑不会静默保留旧覆盖；接口语义（`null` 清除、缺省保持）明确，旧客户端不受影响；角色模型覆盖的解析时机与运行隔离（新修订不影响进行中运行）不变。
- **代价**：前端需维护三字段联动与“任一为空则清除”的规则；`PATCH` 的 `null` 语义需要在 API 文档与测试中保持；思考强度的中文标签需与设置其他位置同步。
- **边界**：覆盖只对讨论者实例化时生效，其他角色仍使用运行默认/冻结快照；修改模板产生新修订不影响既有运行；不改变运行开始冻结供应商/模型路由与能力快照的语义。

## Verification

- 用模拟请求检查双协议开关、历史回传和角色强度。真实供应商计费请求未验证。

- `apps/web/tests/settings.spec.tsx`：角色表单配置/清空覆盖与卡片展示。
- `tests/e2e/browser/settings.spec.ts`：设置页为角色模板设置 `deepseek/deepseek-chat/high`，卡片显示覆盖，再编辑清空后 `role.modelRef` 为空并刷新持久化。
- `pnpm run test` 与 `pnpm run test:browser` 通过；`pnpm run docs:check` 8 项 PASS。

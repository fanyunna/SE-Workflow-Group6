# Agent Note: 恢复运行按全部批准自动放行，并收紧等待原因与凭据引用视图

Status: implemented

## Problem

功能/安全审计发现四个一致性问题：

1. 暂停期间把审批策略切到“本次运行全部批准”再恢复，先前已退回待审的 Shell 审批仍停在 `pending`，用户开启全部批准后仍需逐条点，和“放行当前待批及后续调用”的语义矛盾。
2. 等待原因把内部交互 `kind` 直接拼进用户可见文本（如 `等待用户处理：requirements` 类内部值），界面与历史回放出现开发字段名。
3. 供应商 `credentialRef` 契约只要求非空字符串，创建/更新可写入明文密钥；provider 视图原样回显，尽管运行解析只支持 `env:VAR`。明文可能落库并经接口/界面泄露。
4. 同一审批被重新发出（如暂停中全部批准退回待审后恢复/重发 `approval.requested`）时，投影重复登记 `approvalId`，快照与待办计数出现重复项。

## Decision

- **恢复自动放行**：`resumeRun` 在运行策略仍为 `allow_all` 时，遍历 `pending` 的 Shell 审批；先用 `approvalIsCurrent` 复核，仍有效则该事务内置为 `granted`（`decision: auto`、`auto: true`）、追加 `approval.resolved` 事件并 `enqueueApprovedCommand`；已失效则转 `stale` 并回传 `TASK_REVISION_CHANGED`。实现见 [runtime.ts](../../../../apps/server/src/runtime.ts)。`allow_all` 仍只作用于本次运行，重启复位；逐条 `once` 与已启动命令的停止逻辑不变。
- **等待原因中文化**：服务端用 `WAITING_INTERACTION_LABELS` 把 `clarification`/`proposal`/`topic_decision`/`requirement_review`/`code_review` 映射为需求澄清/方案选择/议题裁决/需求审查/代码审查，未知值回退原值；快照、历史与 SSE 读到同一份文字。成功交付的运行页不再显示黄色结束原因横幅。
- **凭据引用只接受 `env:VAR`**：契约新增 `credentialRefSchema`（`^env:[A-Za-z_][A-Za-z0-9_]*$`），provider 创建/更新校验，明文与其他引用形式返回 422；provider 视图只回显合法 `env:` 引用，历史行若含其他形式显示“（已隐藏：仅支持 env: 引用）”，不删除数据库旧行、不做破坏性迁移。前端表单同样校验并提示。见 [api.ts](../../../../packages/contracts/src/domain/api.ts)、[routes.ts](../../../../apps/server/src/routes.ts) 与 [ProvidersSection.tsx](../../../../apps/web/src/features/settings/ProvidersSection.tsx)。
- **审批投影去重**：`projectRun` 收到重复 `approval.requested` 时覆盖视图，仅在 `approvalOrder` 未包含时登记，保证快照与待办计数不重复。见 [project.ts](../../../../packages/history/src/project.ts)。

## Alternatives considered

- **暂停/恢复时把 `allow_all` 复位为逐条审批** — 更保守，恢复后不会自动执行任何待批命令；但会违背用户在当前运行里已明确开启的“本次全部批准”，与“关闭全部批准或重启才复位”的约定不一致，也会让恢复后的运行突然回到逐条确认。选择只在恢复时补齐 `allow_all` 下仍有效的待批 Shell 审批，并在放行前复核授权是否仍有效。
- **恢复后继续逐条审批，让用户重新确认** — 不改变恢复逻辑、审计面最小；但审计发现的正是“恢复后仍需逐条批准”与策略矛盾，而且用户开启全部批准的预期是当前待批也放行。选择自动放行并记录 `approval.resolved` 事件保证可追溯。
- **凭据引用保持宽松，仅在界面提示或脱敏显示** — 兼容历史配置、不会让已有供应商更新失败；但服务端从不读取明文或系统凭据库，存明文没有运行价值且会进入数据库与 API，属于安全缺陷。选择校验拒绝并隐藏历史非法值；需要系统凭据库或更多引用形式时另行设计。
- **等待原因由前端或调用方映射** — 不动服务端与契约；但 API、历史回放与外部读模型仍会返回内部 `kind`，无法保证所有消费者一致。选择服务端统一映射，未知值回退原值以兼容未来新类型。
- **对重复 `approval.requested` 直接忽略后续事件** — 能避免重复计数；但审批被重新发出时视图需要反映新的待批状态/版本，忽略会让快照停在旧内容。选择覆盖视图、只对顺序列表去重。

## Consequences

- **收益**：恢复后的 `allow_all` 行为与用户策略一致且授权失效时不会执行；等待原因在各读模型统一为中文，不再泄露内部枚举；明文凭据不再能写入或经接口回显；快照/待办不再出现重复审批。
- **代价**：凭据引用只接受 `env:VAR`，用户必须配置环境变量，历史非法引用会被隐藏且 `credentialConfigured` 可能为 false；恢复时自动放行需依赖 `approvalIsCurrent` 的最终校验，不能跳过授权复核；等待原因映射需随新增交互类型同步。
- **边界与缺口**：`allow_all` 仍限于当前运行并在重启时复位；已批准但未启动的审批在重启后回退 `pending` 的独立断言仍列为验收缺口（原验收矩阵 A16，该页随后续文档精简移除，见[文档精简为当前设计文档](../simplification/2026-12-24-slim-docs-to-current-design.md)）；关闭全部批准→未启动自动批准退回待审的浏览器 UI 路径未独立覆盖（集成覆盖）；历史凭据行只隐藏不迁移；不提供系统凭据库或明文引用支持。

## Verification

- `packages/history/tests/history.spec.ts`：重复 `approval.requested` 投影去重；`tests/integration/security.spec.ts`：明文/非 `env:` 凭据被拒、待批原文与历史脱敏、503 语义。
- `tests/e2e/browser/approval-lifecycle.spec.ts`：暂停中开启“本次运行全部批准”后恢复，待批 Shell 审批自动放行并完成交付、快照审批不重复；拒绝/全部批准/停止命令路径。
- `pnpm run test` 与 `pnpm run test:browser` 通过；文档同步到 [本机 API 与 SSE 事件目录](../../../../docs/reference/api.md)、[设置与默认行为](../../../../docs/reference/configuration.md) 与 [供应商、模型与协议兼容](../../../../docs/reference/providers.md)；原验收页随后续文档精简移除（见[文档精简为当前设计文档](../simplification/2026-12-24-slim-docs-to-current-design.md)）。

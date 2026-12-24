---
title: "interaction · 表单与审批"
kind: package-reference
status: decided
summary: "createQuestion 打开业务表单，resolve 消费一次性回答，requestApproval 固化命令指纹。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# interaction · 表单与审批

createQuestion 打开业务表单，resolve 消费一次性回答，requestApproval 固化命令指纹。

## 实现位置与公开出口

- 实现：`packages/interaction/src/forms.ts`（`createInteractionState`、`canAnswer`、`transitionInteraction`、`validateClarificationAnswer`/`validateProposalAnswer`/`validateTopicDecisionAnswer`/`validateReviewAnswer`）、`approvals.ts`（`approvalFingerprint`、`verifyApprovalFingerprint`、`applyApprovalDecision`、`grantPolicyChange`、`revokePolicyChange`、`markConsumed`、`staleApprovalsOnRestart`）、`index.ts`。
- 公开出口：`@se-workflow/interaction`；设计中的 `createQuestion`/`resolve`/`requestApproval` 对应上述状态机与校验函数（纯逻辑，不落库）；持久化、事件与 HTTP 映射由 `apps/server/src/answers.ts`、`tool-exec.ts`、`routes.ts` 完成。
- 依赖：`@se-workflow/contracts` 与 `node:crypto`（指纹/摘要）；不访问 SQLite、HTTP、文件或进程。
- 调用方：`apps/server/src/answers.ts`（表单回答与裁决）、`tool-exec.ts`（审批决定与命令消费）、`runtime.ts`（审批策略/重启清理）。

## 依赖与可见范围

运行中最多一个业务表单与多条命令审批。用户输入绑定当前对象版本，模型只收到处置结果。实现中业务表单 `open` 时同运行只允许一个（`interactions` 的部分唯一索引 `interaction_one_open` 排除 `approval`）；命令审批可多条并存；`applied` 决定 `once`/`deny`/`all_for_run` 与 `approvalFingerprint`（命令、目录、工作区、任务版本、agent、envDigest）绑定。

## 失败与限制

失效和断线均不可默认批准。撤销全部批准时复核未开始的命令，暂停不能释放运行名额。实现细节：非 `open`/旧版本/对象过期返回 `STALE_INTERACTION`（`NOT_OPEN`/`VERSION_MISMATCH`/`SUBJECT_STALE`/`EXPIRED`）；回答内容非法返回 `INVALID_OPTION`；只有 `granted` 可被 `markConsumed` 消费一次；`all_for_run` 不影响 `kind:'init'`（降级为 `once`）且只作用于当前运行；`revokePolicyChange` 把未启动的自动批准退回 `pending`、已启动的标 `stale`；`staleApprovalsOnRestart` 是“granted 未消费→stale、pending 保持、策略复位 `ask`”的纯状态 helper（取消/结束或旧接线使用）。**server 重启路径**由 `apps/server/src/runtime.ts` 的 `cleanupApprovalsOnRecovery` 实现：已批准但未启动的 shell 审批退回 `pending` 并重新发出待批（保留原待批审批、不标 `unknown`），仅已启动且无结束证据的命令标 `unknown` 并暂停；`allow_all` 重启复位。服务端在决定审批与命令启动前（含等锁后）用任务版本/负责人/指纹复核，失效则转 `stale` 并回传 `TASK_REVISION_CHANGED`；对已失效/已处理审批再次决定返回 409。`APPROVAL_NOT_GRANTED` 为交互层错误码，不在 contracts 的 `ERROR_CODES` 中，由 server 映射。

## 测试入口

- `packages/interaction/tests/forms.spec.ts`（表单创建/一次性消费/版本与过期、四类回答校验）、`approvals.spec.ts`（指纹、once/deny/all_for_run、grant/revoke、消费一次、重启复位、init 降级、幂等/已决定）。
- 运行：`./node_modules/.bin/vitest run packages/interaction`；集成场景：`tests/integration/{approvals,approval-auth,runtime-guards,security,history}.spec.ts`；验收映射：A02、A03、A06～A08、A15、A16、A21、A24、A29。

## 验证

A02、A15、A29。双标签页竞争同一审批，历史界面不得消费请求。

[能力包索引](../README.md) · [相关规范](../../docs/reference/tools.md) · [验收矩阵](../../docs/development/acceptance.md)

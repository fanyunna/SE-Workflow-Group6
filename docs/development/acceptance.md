---
title: "验收矩阵与故障演练"
kind: testing
status: implemented
summary: "A01～A30 验收场景、R/T 追踪、自动化证据与真实缺口索引；截至 2026-12-24 后端/存储/流程加固后的证据已更新，真实浏览器 E2E 与真实模型请求等仍为人工/未自动化项。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　testing

# 验收矩阵与故障演练

本页记录验收执行方式与证据：每个场景写明对应需求（R）、关联实施任务（T）与自动化证据（现有测试文件/用例主题，或明确标注缺口）。截至 2026-12-24，`tests/integration` 含 golden-path、approvals、approval-auth、history、rework、meeting-context、tasks、runtime-guards、security、docs-ci；`tests/recovery` 含 restart；`tests/e2e` 含 smoke（真实监听端口）；`packages/observability/tests/logger.spec.ts`、`packages/storage/tests/migration-recovery.spec.ts` 与 `packages/history/tests/history.spec.ts`（T02 兼容夹具）已补齐。下表证据只引用现有测试文件与实际运行过的命令；未自动化项在“自动化证据”中以“缺口：…”显式列出，不把计划、旧版结论或未实现能力写成通过。

## 追踪规则

`pnpm docs:check` 强制以下追踪规则（与 `scripts/docs-check.ts` 的说明一致）：

- 矩阵固定 5 列：`用例 | 对应需求 | 关联任务 | 操作与预期结果 | 自动化证据`。每个 `Axx` 行恰好出现一次；A 编号集合为 A01～A30。
- 每个 A 行的“对应需求”列至少引用 1 个 R，“关联任务”列至少引用 1 个 T；R01～R28 与 T01～T18 必须全部被至少一个 A 行引用。
- `docs/requirements.md` 定义 R01～R28（各一次）；`task.md` 定义 T01～T18（各一次）且“状态与完成证据”列非空。
- “自动化证据”列非空；缺口必须显式写“缺口：…”，不能写“通过”或编造不存在的测试文件。
- `docs:check` **只**校验本页列出的 8 类规则（front matter、链接/锚点、索引覆盖、编号与追踪、生成目录漂移、持久化表覆盖、JSON 与 README 测试路径、README 最低要求）；浏览器截图敏感信息、示例目标版本、真实浏览器 E2E、设计是否已实现等不在自动检查范围，发布前人工核对。

## 场景矩阵

| 用例 | 对应需求 | 关联任务 | 操作与预期结果 | 自动化证据（测试位置 / 用例主题 / 缺口） |
|---|---|---|---|---|
| A01 | R01 | T04、T18 | 绑定普通目录，拒绝初始化则不能启动。再次授权后生成无提交的有效 Git 根并进入澄清 | `tests/integration/approvals.spec.ts`（A01：普通目录绑定→未初始化不可启动→拒绝初始化保持原状→批准一次 `git init`→可启动）；`packages/workspace/tests/git-baseline.spec.ts`（空仓库 ready、`git init` 经 Shell 执行）；`packages/test-support/tests/fixtures.spec.ts`（无提交仓库夹具）；`tests/integration/golden-path.spec.ts`（绑定临时 Git 仓库并进入澄清） |
| A02 | R02 | T03、T09 | 两个浏览器分别为不同目录同时创建运行，仅一个成功。等待、暂停、服务重启时第二个请求仍返回 RUN_BUSY | `tests/integration/approvals.spec.ts`（A02：第二工作区同时创建返回 RUN_BUSY）；`tests/recovery/restart.spec.ts`（A02：暂停运行仍占名额；重启后仍占用）；`tests/integration/history.spec.ts`（A25：重启后最后一条仍占名额）；`packages/storage/tests/storage.spec.ts`（等待/暂停也占名额，终态后可新建）；`packages/team/tests/schedule.spec.ts`（并发上限） |
| A03 | R03、R04 | T10 | 输入“做个预约系统”，主持人先提问。退回首批方案补充限制，再选新版。0 个、4 个、旧版选择与重复提交均不能启动第二个讨论 | `tests/integration/golden-path.spec.ts`（澄清必答缺项 422、重复回答 409 STALE_INTERACTION、非法方案选择/空反馈 422、两方案→选择）；`tests/recovery/restart.spec.ts`（A20：方案反馈→新批次 interaction.opened batchNo=2）；`packages/workflow/tests/workflow.spec.ts`（方案 1～3 个、正文块引用唯一）；`packages/interaction/tests/forms.spec.ts`（澄清与方案回答校验）；`packages/core/tests/run-agent-turn.spec.ts`（`ask_user` 工具回合）。缺口：0 个/4 个方案、选择旧版批次与“反馈后新批次再选新版”的 HTTP 级断言未自动化（1～3 数量与批次状态由 workflow/forms 单测覆盖；反馈→新批次由 restart.spec A20 覆盖） |
| A04 | R05 | T07、T10 | 缺少设备管理员，主持人创建临时角色并点名。新运行不自动继承。尝试授予执行工具被拒 | `tests/integration/meeting-context.spec.ts`（A04：主持人写入被拒、创建临时设备管理员并点名、临时角色不进入新运行）；`packages/agents/tests/agents.spec.ts`（内置角色库、角色复用与提示词边界）；`packages/tools/tests/registry.spec.ts`（角色权限矩阵；临时角色不可升级执行工具）；`packages/workflow/tests/workflow.spec.ts`（参会者/议题校验） |
| A05 | R06 | T10 | A、B、C 发言中 B 断流，恢复后同一席位重试。C 只读取公开完成的 A、B，私有工具消息不外泄 | `tests/integration/meeting-context.spec.ts`（A05：A 发言断流后同席位重试；B 只看到公开完整发言、写入被拒）；`packages/core/tests/run-agent-turn-errors.spec.ts`（流中断保留 partial、退避重试）；`packages/core/tests/run-agent-turn.spec.ts`（恢复未完成调用、复用已有结果）；`packages/test-support/tests/fake-adapter.spec.ts`（`fail`/`afterText` 夹具）；`tests/integration/golden-path.spec.ts`（群聊发言主线） |
| A06 | R07、R08 | T10 | 模拟三轮未收敛，禁止第四轮，等待用户裁决。旁听阶段无聊天框，伪造提交无效。改上限为 1 后首轮即可裁决 | `tests/integration/rework.spec.ts`（A06：三轮未收敛强制用户裁决，用户自定义裁决生成 DEC-01）；`packages/workflow/tests/workflow.spec.ts`（轮次：收敛/继续/达上限强制裁决、下一轮可换人、用户裁决）；`packages/interaction/tests/forms.spec.ts`（`topic_decision` 二选一与一次消费）；`apps/web/tests/run-page.spec.tsx`（旁听节点不出现通用聊天输入框）。缺口：`maxRounds=1` 时首轮即裁决的集成断言待补（轮次上限/强制裁决规则由 `packages/workflow/tests/workflow.spec.ts` 覆盖） |
| A07 | R09、R10 | T11 | 阅读需求全文，前端无编辑按钮。勾选一项并补充问题，threadId 不变，新 cycle 可换成员，v2 保留原编号并再次审查 | `tests/integration/rework.spec.ts`（A07：需求审查复议 v2、共享原 thread、新 cycle 可换成员、v2 保留原编号并再次审查）；`tests/integration/golden-path.spec.ts`（需求→审查→复议→新版）；`packages/workflow/tests/workflow.spec.ts`（需求文档校验、按章节读取、审查绑定 `subjectVersion`）；`packages/interaction/tests/forms.spec.ts`（review 回答 resolve/ignore_all）；`packages/history/tests/history.spec.ts`（A27 v1/v2 回放）；`apps/web/tests/forms-review.spec.tsx`（只读回放不渲染勾选/处置控件） |
| A08 | R10、R11 | T11 | 审查空数组自动进入设计。非空情况下显式全部忽略可继续。设计稿只读可下载，完成自动进入计划 | `tests/integration/golden-path.spec.ts`（审查提交 `issues: []` 空数组后自动进入设计/计划）；`tests/integration/tasks.spec.ts`（A08：需求审查问题被显式全部忽略→保留忽略记录并放行→进入设计并最终交付）；`packages/workflow/tests/workflow.spec.ts`（审查空数组合法、处置互斥）；`packages/interaction/tests/forms.spec.ts`（review resolve/ignore_all）；`apps/web/tests/forms-review.spec.tsx`（全部忽略二次确认、只读不渲染） |
| A09 | R12 | T12 | 提交自环、未知依赖、循环图都被拒。有效图发布 task.md 后直接派工，无用户确认请求 | `packages/team/tests/plan.spec.ts`（自环/未知依赖/环、fix/revise、拓扑序）；`packages/workflow/tests/workflow.spec.ts`（task.md 渲染与范围冲突）；`tests/integration/golden-path.spec.ts`（任务图发布后直接派工）；`tests/integration/approvals.spec.ts`（`submit_task_plan` 后并行派工）。缺口：无效任务图经 `submit_task_plan` 工具通道被拒并返回可定位错误的 HTTP 级断言待补（纯函数校验由 `packages/team/tests/plan.spec.ts` 覆盖） |
| A10 | R13 | T12 | 子 Agent 主动询问字段归属，编排器答复并改派。重启后未读信件仍在，旧版本确认与写入失效 | `tests/integration/tasks.spec.ts`（A10：子任务向编排器提问并等待→改派并发布新版任务→旧 ack 失效、新 ack 生效→继续并交付）；`tests/integration/approval-auth.spec.ts`（改派/修订使旧审批失效、旧负责人不能执行）；`tests/integration/golden-path.spec.ts`（父子消息/改派）；`packages/team/tests/messages.spec.ts`（路由、冻结/解冻、ack/revise、完整协作时序）；`packages/team/tests/schedule.spec.ts`（旧确认不可启动、改派后重新确认）。缺口：重启后未读信件仍在的恢复用例待补 |
| A11 | R14 | T12 | 两个无依赖、范围不交叠的任务并行。相同路径写操作排队。外部改动与越界符号链接无法被旧凭据覆盖 | `tests/integration/tasks.spec.ts`（A11：同写范围任务不并发；外部修改使旧读取凭据失效；符号链接越界写入被拒）；`tests/integration/runtime-guards.spec.ts`（Shell 改写任务写入范围外文件：任务冻结 blocked、`outOfScope`、通知编排器、变更保留）；`packages/team/tests/schedule.spec.ts`（无依赖/范围不交叠并行、写写与写读排队、owner 独占）；`packages/team/tests/scopes.spec.ts`；`packages/workspace/tests/credentials.spec.ts`、`packages/workspace/tests/git-baseline.spec.ts`（A11/A24 工作区侧）；`packages/workspace/tests/path.spec.ts`（越界符号链接拒绝） |
| A12 | R15 | T13 | 一项任务失败阻塞其下游，全部成功后只总结。观察工具记录，汇总节点没有 Shell、测试或验证动作 | `packages/team/tests/schedule.spec.ts`（`blockedTasks`：失败/取消依赖传递阻塞下游）；`packages/tools/tests/registry.spec.ts`（汇总阶段收回编辑与 Shell 能力）；`tests/integration/golden-path.spec.ts`（执行总结→代码审查；执行总结注入审查上下文）。缺口：汇总节点无 Shell/测试动作的轨迹断言待补（权限矩阵保证汇总阶段无编辑/命令工具，但没有专门断言汇总节点的工具调用记录为空） |
| A13 | R16、R17 | T13 | 基线含已有修改和未跟踪文件。新增、删改、重命名均展示。勾选问题后只追加修复任务并对累计变更重审，交付不自动提交 | `tests/integration/rework.spec.ts`（A13：代码审查追加 FIX-01→累计变更重审→交付；不自动提交，用户原有改动仍在工作树）；`tests/integration/golden-path.spec.ts`（代码审查→修复→交付）；`tests/integration/tasks.spec.ts`（A23 外部修改后重审）；`packages/workspace/tests/git-baseline.spec.ts`（已有修改/未跟踪、新增/修改/删除/重命名/二进制/敏感/超限、扫描与凭据失效）；`packages/workspace/tests/diff.spec.ts`（unified diff）；`packages/team/tests/plan.spec.ts`（fix 轮只追加新任务） |
| A14 | R18 | T08 | 讨论者、主持人、设计和审查者尝试写文件、Shell 均拒绝。主持人通过专用服务生成文档，任意目标无效 | `tests/integration/meeting-context.spec.ts`（A14：主持人写入被拒、权限边界）；`tests/integration/approvals.spec.ts`（A14：交付记录保留未执行证据）；`tests/integration/runtime-guards.spec.ts`（Shell 改写已发布规格→暂停并提示 `DOC_DRIFT`）；`packages/tools/tests/registry.spec.ts`（A14：讨论者/主持人/设计/审查者无写入与 Shell；总结阶段收回；主持人有会议与文档工具）；`packages/workflow/tests/workflow.spec.ts`（固定岗位与提交型阶段、产物校验）；`tests/integration/golden-path.spec.ts`（主持人发布文档）。缺口：向 `publish_artifact` 传入任意目标路径的专项断言待补（工具 Schema 不含目标路径字段，发布路径由服务端固定并由规格路径保护约束） |
| A15 | R19 | T08 | 两命令排队，拒绝一个未启动，另一条批准只执行一次。启用全部批准后直接执行，关闭或新运行再次逐条确认 | `tests/integration/approvals.spec.ts`（A15：逐条审批/拒绝不启动/全部批准与策略切换、新运行恢复逐条确认）；`tests/integration/runtime-guards.spec.ts`（A15：关闭全部批准——未启动的自动批准退回待审、已启动的自动批准命令被停止、逐条 once 不受影响）；`tests/integration/approval-auth.spec.ts`（A15/A24：改派/修订使旧审批 stale，批准返回 409、命令未启动）；`packages/interaction/tests/approvals.spec.ts`（指纹、once/deny/all_for_run、grant/revoke、消费一次、重启复位）；`packages/workspace/tests/shell.spec.ts`；`apps/web/tests/approvals.spec.tsx`、`apps/web/tests/approvals-raw.spec.tsx`（待批原文仅弹窗）、`apps/web/tests/commands.spec.tsx`（停止命令 UI）、`apps/web/tests/run-page.spec.tsx` |
| A16 | R19、R23 | T03、T08 | 在命令启动后与结果保存前杀死服务，恢复显示 unknown，不再自动执行。部分写入差异可见 | `tests/recovery/restart.spec.ts`（A16：SIGKILL 子服务后恢复：命令 unknown、不自动重跑、核对后继续并交付；重启后运行暂停并保留差异现场）；`packages/storage/tests/storage.spec.ts`（事件与业务同事务、outbox、对象）；`packages/storage/tests/migration-recovery.spec.ts`（迁移失败恢复备份、清理 `-wal`/`-shm`、拒绝启动；备份失败中止；checksum 不一致拒绝）；`packages/interaction/tests/approvals.spec.ts`；`tests/integration/security.spec.ts`（503 存储不可用不假成功）；`apps/web/tests/commands.spec.tsx`（停止命令 UI）、`apps/web/tests/run-fixes.spec.tsx`（运行页修复）、`tests/integration/runtime-guards.spec.ts`（重启时仍待批的审批保留，重启后可批准并完成交付）。缺口：已批准（granted）但未启动的审批在重启后退回 `pending` 重新审批的分支尚无独立集成断言（实现位于 `apps/server/src/runtime.ts` `cleanupApprovalsOnRecovery`；现有 A16 用例覆盖 running 命令→unknown 分支，runtime-guards 覆盖 pending 保留） |
| A17 | R20 | T05 | 两套流式夹具都完成一次读取和一段 Markdown。模拟分块、截断、429、无用量、错误参数，重复工具不会改变两次文件 | `packages/llm/tests/chat.spec.ts`、`packages/llm/tests/responses.spec.ts`（两套协议流式正文/工具/用量/错误映射）；`packages/llm/tests/sse.spec.ts`（跨帧 UTF-8 与错误脱敏）；`packages/core/tests/run-agent-turn.spec.ts`（A17 主路径：正文流+工具调用+继续请求）；`packages/core/tests/integration-adapters.spec.ts`（真实适配器+core 联合回放）；`tests/integration/runtime-guards.spec.ts`（供应商连接检查：文本 ping + 无副作用工具回合 `toolRound`；路由冻结）；`tests/integration/golden-path.spec.ts` |
| A18 | R21 | T07 | 降低上下文预算，先裁剪长输出，再摘要。用户决定、近端消息和完整调用对保留，历史可回放 | `tests/integration/runtime-guards.spec.ts`（A18：预算 `B ≤ 0` 不发送任何模型请求、以 `MODEL_OVERFLOW` 暂停并提示调整/拆分）；`tests/integration/meeting-context.spec.ts`（A18：降低模型窗口后先裁剪超长工具输出、仍超阈值再生成检查点摘要；关键原始记录与历史回放可访问）；`packages/context/tests/context.spec.ts`（预算公式、裁剪优先于摘要、压缩不拆工具对、摘要请求无工具、注入在摘要之后仍可见）；`packages/core/tests/run-agent-turn.spec.ts`（`MODEL_OVERFLOW` 不重试与工具对） |
| A19 | R22 | T06、T14 | 点击不同节点及过去轮次可看对话、轨迹、产物。历史选择不触发请求模型。窄屏和键盘均可操作 | `tests/e2e/smoke.spec.ts`（真实监听端口：静态首页与 SPA 回退、会话/CSRF、404 分流）；`apps/web/tests/flow-layout.spec.ts`（节点/阶段标签/返工边）、`apps/web/tests/run-page.spec.tsx`（节点渲染、选中不产生聊天输入框、SSE 建连）、`apps/web/tests/delivery.spec.tsx`、`apps/web/tests/discussion.spec.tsx`、`apps/web/tests/history-detail.spec.tsx`（只读回放）、`apps/web/tests/markdown-preview.spec.tsx`；`tests/integration/history.spec.ts`（A27/A28：回放不产生模型/工具/审批/命令调用，历史只读）；`tests/integration/golden-path.spec.ts`（多节点产出）。缺口：真实浏览器目测与窄屏/键盘操作 E2E 未自动化（当前由组件/查询单测、真实端口冒烟与只读回放接口覆盖）；任务 revision 图展开、阶段 group node 等前端展示项尚未实现 |
| A20 | R23、R24 | T04、T09 | 断网重连、丢失事件、重复事件、暂停、取消。只恢复缺失数据，已写文件仍在，结束后可启动下一运行 | `tests/recovery/restart.spec.ts`（A20：SSE 先回补再实时、after 续读不重复、after 超前触发 snapshot.required、取消保留已生效文件且释放名额）；`apps/web/tests/sse.spec.ts`（重复/倒序去重、缺号检测、after 续读、退避重连）；`apps/web/tests/run-page.spec.tsx`、`apps/web/tests/run-fixes.spec.tsx`（暂停与审批模式切换）；`packages/core/tests/run-agent-turn.spec.ts`（取消保存 incomplete、退避中止）。缺口：真实浏览器断网/重连/丢事件 E2E 未自动化（接口与纯函数层已覆盖） |
| A21 | R23 | T03 | 模拟 SQLite 写入失败停止调度。输入测试凭据后检查 tslog、事件和错误导出，无明文密钥 | `tests/integration/security.spec.ts`（A21，5 用例：会话/CSRF/Host/Origin/幂等键/非法 JSON/404 分流；幂等键同键同体重放、同键异体 409、异键同体重新执行、失败不缓存；幂等作用域跨资源不重放；待批原文仅在 `GET /approvals?state=pending`，快照/历史/时间线/事件/命令输出脱敏；SQLite `query_only` 写失败→503 `UNAVAILABLE` envelope、状态不变、调度保留 pending 并在恢复后继续、恢复后重试成功）；`packages/observability/tests/logger.spec.ts`（A21/A28，4 用例：按日日志文件与上下文字段、敏感键/密钥模式脱敏、级别过滤、按保留天数清理、目录不可写降级不抛异常）；`packages/llm/tests/sse.spec.ts`（`redactSecret`/`redactSecrets`、错误消息脱敏）；`packages/tools/tests/registry.spec.ts`（工具摘要/参数预览脱敏限长）；`packages/core/tests/run-agent-turn.spec.ts`（reasoning 不进入公开事件）；`packages/test-support/tests/fixtures.spec.ts`（sanitize）；`packages/storage/tests/storage.spec.ts`（数据目录与对象边界） |
| A22 | R25 | T01、T02、T17 | 更改工具或事件定义但不更新生成目录，文档检查应失败。索引、包归属、迁移与本文需求编号均完整 | `tests/integration/docs-ci.spec.ts`（生成目录漂移夹具：改写 `docs/reference/generated/tools.md` 触发 `generated-drift`，含首个差异行与修复命令；生成器每次从 `TOOL_REGISTRY`/`EVENT_DEFS` 等源码重新计算后与已提交生成目录比较，等价于“改工具/事件声明但不重新生成”；同时覆盖缺文件、多余生成文件、缺页/断链/坏锚点、删 R、删 A）；`scripts/docs-check.ts`、`scripts/docs-generate.ts --check`、`scripts/check-links.ts`、`scripts/check-boundaries.ts`；`.github/workflows/ci.yml`（重新生成 + 无漂移检查 + docs:check + check:boundaries）。说明：A22 的夹具以“改写生成文件”等价模拟声明变更，未在测试内直接改 `packages/tools` 源声明；`docs:check` 不校验浏览器截图敏感信息或示例目标版本，这些为发布前人工项 |
| A23 | R09、R11、R17 | T11、T13 | 目标已有同名文件，发布时保留原文并显示实际新路径。审查后外部修改文件触发新差异，不能套用旧审查 | `tests/integration/runtime-guards.spec.ts`（A23：目标已有同名用户文件时发布保留原文、requirements/task 改用 `docs/workflow/<runId>/` 的 relocated 路径、未占用路径仍发布原位）；`tests/integration/tasks.spec.ts`（A23：代码审查后文件被外部修改→忽略旧审查也不能交付，生成新差异重新审查后才可交付）；`packages/workspace/tests/git-baseline.spec.ts`（基线含已有修改/未跟踪；外部修改后重扫生成新 diff；旧凭据失效）；`packages/history/tests/history.spec.ts`（按版本读取、不读当前磁盘）；`packages/workflow/tests/workflow.spec.ts`（审查绑定受审版本）；实现侧 `apps/server/src/tool-exec.ts` `computeDocPath` 已按 `published`/`relocated`/`versioned` 选择路径。缺口：上次发布文件被外部修改时 `versioned`（带版本名新文件）分支的端到端自动化断言待补 |
| A24 | R13、R14、R19 | T08、T12 | T2 命令待批，T3 继续独立工作。审批后命令独占，结束重新扫描。T3 受影响读取凭据失效 | `tests/integration/approvals.spec.ts`（A24：T-02 命令待批时 T-03 独立完成；批准一次执行命令并重新扫描；旧读取凭据失效；拒绝的命令不启动）；`tests/integration/approval-auth.spec.ts`（改派/修订使旧审批失效、旧负责人不能执行；旧审批返回 409 且命令未启动）；`packages/team/tests/schedule.spec.ts`（`waiting_approval` 不占资源，无关任务可继续被选中）；`packages/workspace/tests/git-baseline.spec.ts`（A11/A24 工作区侧）；`packages/interaction/tests/approvals.spec.ts`（审批消费一次、指纹绑定命令/目录/任务版本） |
| A25 | R26 | T15、T16 | 同名运行分别交付、取消和失败，再暂停一次运行。退出并重启服务后查到四个独立 ID，最后一条仍占名额 | `tests/integration/history.spec.ts`（A25：同名运行交付/取消/失败+暂停，重启后 4 个独立 ID，最后一条仍占名额）；`packages/history/tests/history.spec.ts`；`packages/storage/tests/storage.spec.ts`（终态后可新建、活动/等待/暂停仍占名额）；`apps/web/tests/history-list.spec.tsx`、`apps/web/tests/history-detail.spec.tsx` |
| A26 | R26 | T15、T16 | 构造两个工作区共 41 条记录，含相同时间。按工作区、标题、状态和日期过滤，按 20 条翻页无重复，清空条件可重新查到全部 | `tests/integration/history.spec.ts`（A26：跨工作区 41 条记录按工作区/标题/状态/日期筛选，20 条游标翻页无重复，清空条件重新查到全部）；`packages/history/tests/history.spec.ts`（A26）；`apps/web/tests/history-query.spec.ts`（查询参数与本地日期转 UTC 区间）；`apps/web/tests/history-list.spec.tsx`（筛选、翻页、清空）；`apps/web/tests/history-fixes.spec.tsx` |
| A27 | R27 | T15、T16 | 在需求 v1 与 v2 间的裁决点回放，须显示当时的 v1 和原会议，不能提前显示 v2。按事件查看改派、审批和审查对应版本 | `tests/integration/history.spec.ts`（A27：v1 与 v2 之间裁决点回放只显示当时版本与原会议；按事件查看改派 `task.message`、审批 `approval.*` 与审查对应版本；时间线/节点/产物/变更/任务消息按序号过滤；回放不产生模型/工具/审批/命令调用）；`packages/history/tests/history.spec.ts`（A27：纯投影与版本读取；**T02 兼容**：事件 schema 高于当前支持版本/未知事件族→停止在最后可信位置、`integrity=partial` + `missingRanges`）；`apps/web/tests/history-detail.spec.tsx`（atSeq 驱动历史查询、只读）、`apps/web/tests/history-proposal.spec.tsx`；`packages/workflow/tests/workflow.spec.ts`（版本/审查绑定） |
| A28 | R27 | T15 | 解绑并移走项目，轮转日志后打开历史。历史差异仍可查，缺失对象显示缺口。检查模型、Shell、写入与新 outbox 的调用数均为零 | `tests/integration/history.spec.ts`（A28：解绑并移走项目、清空日志后仍能回放产物与差异；缺失对象给出原因；不触发任何执行；回放前后 outbox/工具/命令计数不变）；`packages/history/tests/history.spec.ts`（事件缺号停在最后可信位置、投影不依赖外部读取、产物按版本读取）；`packages/history/src/reader.ts`（只读端口；边界检查禁止导入 tools/llm/workspace）；`packages/observability/tests/logger.spec.ts`（日志轮转/清理后仍可读历史）；`packages/workspace/tests/git-baseline.spec.ts` |
| A29 | R26、R27 | T09、T16 | 活动运行正待批时，切换到已结束记录。旧页面无法审批、恢复或重发工具，返回活动运行后原请求仍有效 | `tests/integration/history.spec.ts`（A29：历史页只读，旧记录表单/审批/恢复被拒；活动运行待批在查阅历史后仍可批准一次并完成交付）；`apps/web/tests/approvals.spec.tsx`（历史审批记录只读、不渲染批准/拒绝/复制按钮）、`apps/web/tests/approvals-raw.spec.tsx`、`apps/web/tests/history-detail.spec.tsx`（历史详情无审批/回答/恢复动作按钮）；`packages/interaction/tests/forms.spec.ts`、`packages/interaction/tests/approvals.spec.ts`（旧表单/已消费请求失效） |
| A30 | R25、R28 | T01、T17、T18 | 删除测试夹具中一个能力包 README，或制造索引断链、生成目录漂移、孤立需求编号。CI 逐项报错，补齐后通过 | `tests/integration/docs-ci.spec.ts`（删除包 README、制造索引断链/坏锚点、改写生成目录/多余文件、删除 R、删除 A 五类夹具断言 `docs:check` 失败并包含对应文件/错误，恢复后通过；边界夹具断言跨层/深路径/测试资源/循环依赖报错；CLI `--root`）；`scripts/docs-check.ts`、`scripts/check-boundaries.ts`、`.github/workflows/ci.yml`（CI 步骤） |

## 验收执行方式与证据

### 命令

```bash
# 单元与包级测试（确定性假模型/临时 Git 仓库）
./node_modules/.bin/vitest run packages

# 端到端主线（真实 SQLite + createApp + 假适配器脚本）
./node_modules/.bin/vitest run tests/integration/golden-path.spec.ts

# 跨包集成 / 恢复 / 真实监听端口冒烟
./node_modules/.bin/vitest run tests/integration tests/recovery tests/e2e

# 文档与边界门禁（A22/A30）
./node_modules/.bin/tsx scripts/docs-generate.ts --check
./node_modules/.bin/tsx scripts/docs-check.ts
./node_modules/.bin/tsx scripts/check-boundaries.ts
./node_modules/.bin/vitest run tests/integration/docs-ci.spec.ts

# 旧 Python 归档快速回归（仅作历史参照，不代表新系统验收）
cd legacy && python3 -X utf8 run_tests.py --quick
```

### 证据索引（按测试位置）

| 测试位置 | 主要覆盖场景 | 说明 |
|---|---|---|
| `packages/workspace/tests/`（path/git-baseline/files/credentials/shell/diff） | A01、A11、A13、A14、A16、A23、A24 | 路径安全、Git 元数据与基线、变更扫描/差异、读取凭据、原子写、Shell 执行器 |
| `packages/team/tests/`（plan/schedule/messages/scopes） | A09、A10、A11、A12、A24 | 任务图校验、DAG 调度、资源范围与租约、消息路由/冻结/确认/改派 |
| `packages/interaction/tests/`（forms/approvals） | A03、A06、A07、A08、A15、A29 | 表单一次消费、回答校验、审批状态机、指纹、`allow_all` 与撤销 |
| `packages/workflow/tests/workflow.spec.ts` | A03、A04、A06～A09、A11、A23 | 阶段状态机、文档/任务渲染校验、会议与审查规则 |
| `packages/core/tests/`（run-agent-turn*、integration-adapters） | A05、A14、A16、A17、A18、A20 | Agent 回合、工具执行、重试/取消/恢复、重复调用保护、双协议联合回放 |
| `packages/llm/tests/`（chat/responses/sse） | A17、A21 | 两套协议流式解析、工具参数拼接、用量、错误映射与脱敏 |
| `packages/context/tests/context.spec.ts` | A18 | token 估算、预算、裁剪、压缩计划与上下文装配 |
| `packages/agents/tests/agents.spec.ts` | A04、A14 | 角色库、固定岗位/阶段提示词；角色不含工具权限 |
| `packages/history/tests/history.spec.ts` | A07、A23、A25～A28、T02 | 纯投影、版本定位、筛选/分页、时间线、只读查询；T02 兼容（schema 不支持/未知事件族→partial + missingRanges） |
| `packages/tools/tests/registry.spec.ts` | A12、A14、A21 | 工具注册表、角色/阶段权限矩阵、参数校验与脱敏摘要 |
| `packages/storage/tests/storage.spec.ts` | A02、A16、A21、A25 | 迁移与列一致、唯一活动运行、对象/事件/outbox、单实例锁、数据目录边界 |
| `packages/storage/tests/migration-recovery.spec.ts` | T02、A16、A21 | v1→v2 备份与对象清单、迁移失败关闭连接/恢复原库/清理 `-wal`/`-shm`、checksum 不一致拒绝启动、备份失败中止启动（4 用例） |
| `packages/observability/tests/logger.spec.ts` | A21、A28 | 按日日志文件与上下文、敏感键/密钥脱敏、级别过滤、按保留天数清理、目录不可写降级（4 用例） |
| `packages/test-support/tests/` | A01、A05、A10、A17、A21 | 假模型夹具、文档夹具、临时 Git 仓库、脱敏辅助 |
| `apps/web/tests/`（20 个 spec：run-page、run-fixes、approvals、approvals-raw、commands、delivery、discussion、flow-layout、forms-*、history-*、home、markdown-preview、settings、sse 等） | A06～A08、A15、A16、A19、A20、A25～A29 | 前端只读回放、审批/表单交互、待批原文、停止命令、SSE 去重与续读、历史筛选；当前 64 用例通过 |
| `tests/integration/golden-path.spec.ts` | A01、A03、A05、A07～A10、A12、A13、A17 | 单条端到端主线：澄清→方案→群聊→需求/审查/复议→设计→编排→并行执行→总结→代码审查→交付 |
| `tests/integration/approvals.spec.ts` | A01、A02、A14、A15、A24 | Git 初始化审批/拒绝、全局唯一运行、Shell 逐条审批与全部批准、命令后重扫与读取凭据失效 |
| `tests/integration/approval-auth.spec.ts` | A10、A15、A24 | 改派/修订使旧命令审批失效（批准 409、命令未启动、`TASK_REVISION_CHANGED`）；执行者不能挂他人 taskId（`TOOL_FORBIDDEN`） |
| `tests/integration/history.spec.ts` | A25、A26、A27、A28、A29 | 历史索引/跨重启、41 条记录筛选与翻页、v1/v2 回放、解绑移走与缺失对象、活动/历史切换、回放零调用 |
| `tests/integration/rework.spec.ts` | A06、A07、A13 | 三轮未收敛强制裁决→需求复议 v2→代码审查追加 FIX-01→累计变更重审→交付（不自动提交） |
| `tests/integration/meeting-context.spec.ts` | A04、A05、A14、A18 | 临时角色、断流重试与权限边界；上下文预算/长输出裁剪/摘要压缩 |
| `tests/integration/tasks.spec.ts` | A08、A10、A11、A23 | 父子双向通信/冻结/改派与旧确认失效；写范围冲突排队、外部修改与越界符号链接；审查后对象变化重审、需求审查全部忽略放行 |
| `tests/integration/runtime-guards.spec.ts` | A11、A14、A15、A17、A18、T05/T10 | 预算 `B ≤ 0` 不请求并暂停；运行开始冻结路由/能力（改 provider 不影响既有运行；角色模板 `modelRef` 覆盖）；Shell 越界→blocked/`outOfScope`/通知；关闭全部批准；`DOC_DRIFT` 暂停；供应商连接检查工具回合（9 用例） |
| `tests/integration/security.spec.ts` | A21 | 会话/CSRF/Host/Origin/幂等键/非法 JSON/404 分流；幂等重放/冲突/不缓存/跨资源作用域；待批原文 vs 历史脱敏与事件无明文密钥；SQLite 写失败 503 `UNAVAILABLE`、状态不变、调度恢复（5 用例） |
| `tests/integration/docs-ci.spec.ts` | A22、A30 | 文档系统与边界检查夹具（缺 README/断链/坏锚点/生成目录漂移/多余文件/删 R/删 A 均失败并可恢复；边界跨层/深路径/环检测；CLI `--root`） |
| `tests/recovery/restart.spec.ts` | A16、A02、A20 | SIGKILL 子服务后命令 unknown 不自动重放；暂停仍占名额；SSE 续读/去重/缺口重建；取消保留已写文件 |
| `tests/e2e/smoke.spec.ts` | A19、A21 | 真实监听端口：静态首页与 SPA 回退、无会话 401、会话 Cookie+CSRF、跨源写请求 403、绑定工作区幂等重放、未知 API 404 envelope、响应安全头 |
| `apps/server/tests/` | 暂无 | 当前目录为空；HTTP/安全/恢复场景由 `tests/integration`、`tests/recovery`、`tests/e2e` 覆盖 |

### 当前已运行记录（截至 2026-12-24 本次文档更新）

| 命令 | 结果 |
|---|---|
| `pnpm run typecheck`（host + client） | 0 错误 |
| `pnpm run check:boundaries` | 156 个文件、0 错误；无循环依赖 |
| `pnpm run build`（`check:boundaries` + Vite + tsup） | 成功：`apps/web/dist` 与 `apps/server/dist/index.js` |
| `vitest run packages` | 28 个文件 / 407 用例通过 |
| `vitest run apps/web` | 20 个文件 / 64 用例通过（2026-12-24 全量复跑） |
| `vitest run tests/integration` / `tests/recovery` / `tests/e2e` | 10 文件 / 41 用例、1 文件 / 2 用例、1 文件 / 1 用例通过（含 `approval-auth`、`runtime-guards`、`security` 5 例、`docs-ci` 9 例、`restart`、`smoke`）；注：`vitest run tests/integration tests/recovery tests/e2e` 的路径过滤还会匹配 `packages/core/tests/integration-adapters.spec.ts`（2 用例，已计入 `packages`），该命令会显示 13 文件 / 46 用例 |
| 全量 `vitest run`（2026-12-24） | **60 文件 / 515 用例全部通过**； |
| `pnpm docs:check` | 8 项检查全部 PASS（包/应用 README 声明的 58 处测试文件路径均存在） |
| `pnpm docs:generate --check` | 生成目录一致（4 个文件；lead 已按迁移 v2 与新增声明重新生成） |
| `tsx scripts/check-links.ts` | 67 个活动文档、403 个相对链接、0 错误 |
| `vitest run tests/integration/docs-ci.spec.ts` | 9 个用例通过（A30 夹具） |
| `pnpm start` 冒烟（构建产物 + 临时数据目录，3199 端口） | `/api/v1/health` 200、`/` 200（`<title>序流 · SE Workflow</title>`）、`/api/v1/session` 设置 HttpOnly/SameSite=Strict 的 `sew_session` Cookie、SIGTERM 干净退出码 0（2026-12-24 复核） |
| `cd legacy && python3 -X utf8 run_tests.py --quick` | 732 条通过、0 失败（4.72s；旧归档，仅回归参照，不代表新系统验收） |

以上为本次文档更新时实际运行/核对的结果（全量 `test` 60 文件 / 515 用例、`tests/integration` 41 + `tests/recovery` 2 + `tests/e2e` 1 的去重口径）；提交前已运行 `pnpm run verify`（typecheck + build + test + docs:check）通过，并单独复核 `check:boundaries`、`docs:generate --check`、`check-links`、`pnpm start` 冒烟与 `legacy --quick`。后续改动源码、测试或文档后请重新运行并同步本表、`task.md`、README 与发布快照中的数字；不要把未运行的检查写入记录。

**未自动化/未声明通过的内容**：

- 真实浏览器目测与窄屏/键盘操作 E2E（Playwright 等）：依赖本机浏览器环境，属人工项；`tests/e2e/smoke.spec.ts` 不依赖浏览器，仅覆盖真实监听端口的静态页/会话/幂等/404/安全头。
- 真实模型付费请求：自动化测试不使用真实 API Key；`POST /providers/:id/check`（文本 ping + 可选工具回合，可能两次请求）与正式运行由用户配置后发起真实请求并可能计费。
- 浏览器截图敏感信息检查：尚未自动化，发布前人工核对；`docs:check` 不包含此项。
- 历史检查点折叠：当前仅写入轻量 `history_checkpoints`，回放仍从事件流重放。
- `read_image` 像素传输：当前只返回图片元数据（路径/大小/MIME），不向模型传输原始像素。
- 前端展示项：任务 revision 图展开、阶段 group node 等尚未实现（frontend 协作者）；停止命令已提供读模型、停止接口与界面测试（`apps/web/tests/commands.spec.tsx`）。
- `legacy` 全量：Windows 口径；Linux 存在 4 条旧路径兼容失败，CI 只跑 `--quick`。
- 矩阵“缺口”列出的 A03/A06/A09/A10/A12/A14/A16/A19/A20/A23 具体细节。

## 分层策略

单元测试采用确定性 model adapter 与虚拟时钟验证状态机、上下文投影和工具鉴权。集成测试采用真实 SQLite、受控临时 Git 仓库及可记录调用的命令执行器。端到端以真实监听端口冒烟（`tests/e2e/smoke.spec.ts`）与 `tests/integration` 主线覆盖主路径、审批、复议返工与恢复；真实浏览器目测/窄屏键盘 E2E（Playwright 等）尚未自动化。真实模型冒烟测试单独标注实际模型、费用与日期，不作为未配置密钥时的替代结果。

一次基准运行至少保留初始工作树摘要、裁决 ID、版本关系、派工消息和授权、变更集与最终状态。任何测试不应指向用户正在工作的真实项目目录。产品自身的交付流程没有额外强制验证，这里的用例专门检验平台实现。

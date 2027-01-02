---
title: "本机 API 与 SSE 事件目录"
kind: reference
status: decided
summary: "接口前缀 /api/v1。客户端提交意图，服务端计算状态。JSON 是 HTTP 数据格式，与 Agent 正文输出约定分开。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　reference

# 本机 API 与 SSE 事件目录

接口前缀 /api/v1。客户端提交意图，服务端计算状态。JSON 是 HTTP 数据格式，与 Agent 正文输出约定分开。

## 通用规则

资源 ID 由服务端生成。变更请求带 Idempotency-Key 与本机防伪令牌。针对既有资源使用 expectedVersion，按实际目标的版本校验。身份来自同源会话，不信任浏览器传入的 Agent 身份。成功返回 requestId、对象 ID、version、lastSeq。首次创建 201，已入队 202，幂等重放返回原处理结果。列表使用 cursor 与 limit。

- **幂等作用域**：按 `METHOD + 实际请求路径`（含 `:r`、`:i` 等资源 ID）与请求体哈希记录。同一键 + 同一请求体重放返回原状态码与响应；同键异体返回 409 `IDEMPOTENCY_CONFLICT`；不同键同体重新执行；同一键同体用于不同资源（例如两个运行的 `/pause`）不会跨资源重放。失败的请求不缓存幂等结果，修正后可重试。
- **版本校验**：回答表单、暂停/恢复/取消、修订任务、审批决定等校验 `expectedVersion` 或对象版本；旧页面/重复提交返回 409（`STALE_INTERACTION`、`STALE_TASK`、`CONFLICT` 等）。
- **目录浏览**：`GET /directories?path=` 只接受服务端白名单内的真实目录（当前用户主目录、临时目录、当前工作目录与已绑定工作区）。`path` 缺省时从用户主目录开始。Windows 与其他平台均按本机路径层级校验目录和链接目标，越界路径返回 403 `PATH_FORBIDDEN`。越界的上一级返回 `null`。列表先列子目录，再列普通文件，最多 300 项，过滤隐藏条目、敏感文件和指向白名单外的目录链接。

| 方法与路径 | 用途 | 关键输入或结果 |
|---|---|---|
| GET /health，GET /session | 公开健康检查与会话引导 | `/health` 返回服务名与版本；`/session` 设置同源会话 Cookie（`sew_session`）并返回 CSRF 令牌 |
| GET /workspaces，GET /directories?path= | 工作区列表与本机目录浏览 | 目录浏览返回当前路径、可访问的上一级、目录和文件条目的名称与路径 |
| POST /directories/pick | 在本机 Windows 桌面打开选择窗口 | 工作台只发送 `mode: "directory"`，返回所选文件夹的真实路径。旧客户端仍可使用 `file` 取得文件所在目录。响应含 `requestId` 和 `path`，取消时路径为 `null`。窗口已打开返回 409，平台不支持返回 400，超时或系统窗口不可用返回 503。绑定仍需单独提交 |
| POST /workspaces | 绑定与检查 | path、真实根、gitReady、dirty、head |
| POST /workspaces/:id/unbind，POST /workspaces/:id/init-requests | 解绑、请求初始化 | 解绑只写 `unbound_at`、保留历史；初始化创建一次 Git 命令审批，未批不执行 |
| GET /runs，GET /runs/active | 历史、当前唯一活动运行 | 可按工作区筛选历史，活动查询全局 |
| POST /runs | 新建 | workspaceId、idea、maxRounds、modelRef，可选 maxTopics（1～10）、maxSubAgents（1～40），未指定的项使用运行默认值；运行开始冻结模型路由/能力快照。modelRef.effort 可选，缺省使用所选模型的档位，DeepSeek 支持 low、high、max，兼容 medium |
| DELETE /runs/:r，POST /runs/:r/restore | 移入回收站、恢复记录 | 仅限已结束运行。沿用会话、CSRF 和幂等键，成功返回 requestId、runId、trashed，未结束返回 409，不存在返回 404 |
| GET /runs/:r | 快照 | phase、status、nodes、pending、lastSeq、versions、approvals、`commands` 读模型 |
| POST /runs/:r/pause，/resume，/cancel | 生命周期命令 | expectedVersion、reason |
| GET /runs/:r/nodes/:n | 节点详情 | attemptId、atSeq、`messageLimit`（1～200，取最近 N 条公开消息；缺省返回全部）、工具与关联文档 |
| GET /runs/:r/events | 实时或回放 | SSE；合法 `Last-Event-ID` 优先于 `after`（无有效头时用 `after`） |
| GET /runs/:r/interactions | 有效和历史表单 | 类型、对象版本、可执行动作 |
| POST /runs/:r/interactions/:i/answers | 表单回答 | 按下表区分 kind |
| GET /runs/:r/tasks，GET /runs/:r/tasks/:t/messages | 任务图与双向通信历史 | revision、依赖、交接、inboxSeq；消息支持 `atSeq` |
| GET /runs/:r/proposals | 方案批次与正文 | 批次、方案、`recommended` 与 `recommendation`（推荐理由） |
| GET /runs/:r/artifacts，GET /runs/:r/artifacts/:a/versions/:v | 列表、只读正文 | 可指定下载，返回内容摘要与来源；按版本读取，不读当前磁盘 |
| GET /runs/:r/changes，GET /runs/:r/changes/:c | 文件清单与单文件差异 | 变更集版本、归属、是否截断 |
| GET /runs/:r/commands | 命令读模型 | 与快照 `commands` 一致：commandId、approvalId、state、exitCode、outputPreview、时间等 |
| POST /runs/:r/commands/:c/stop | 请求停止命令 | `running` → `stopping`（进程组终止后由事件确认终态）；`pending`（已批准未启动）→ `cancelled` 并回传工具结果；其他状态原样返回 |
| GET /runs/:r/files/preview?path=&startLine=&endLine=&maxBytes= | 活动运行的工作区文件预览 | 只读；受保护/越界路径拒绝；历史运行不读取当前文件（409）；默认 128 KiB 上限 |
| GET /approvals，POST /approvals/:a/decisions | 审批、初始化及拒绝 | `?runId=&state=` 过滤；`state=pending` 的待批返回原始 `command`（仅当次审批核对），已处理/历史审批返回脱敏 `command`；决定 `once`/`deny`/`all_for_run`，初始化只允许前两项 |
| PUT /runs/:r/shell-policy | 设置运行级策略 | `ask` 或 `allow_all`，返回受影响的审批 ID；关闭 `allow_all` 时未启动的自动批准退回待审、已启动的自动批准命令被请求停止（见下） |
| GET /roles，POST /roles，PATCH /roles/:id | 管理角色模板 | 新增可选 `modelRef` 覆盖；`PATCH /roles/:id` 的 `modelRef` 传 `null` 表示清除覆盖，缺省表示保持不变；新修订不影响进行中运行；角色 `modelRef` 在讨论者实例化时解析 |
| GET /providers，POST /providers，PATCH /providers/:id | 管理供应商 | `credentialRef` 仅接受 `env:[A-Za-z_][A-Za-z0-9_]*`（创建/更新均校验，其他形式 422）；历史遗留的非 `env:` 引用在 provider 视图显示“（已隐藏：仅支持 env: 引用）”；配置及密钥引用状态；运行中修改不影响既有运行 |
| POST /providers/:id/check，GET /models，POST /models，PATCH /models/:id | 探测和管理模型 | 连接检查：文本 ping；模型 `tools=true` 时追加一次无副作用工具回合（只提供 `noop_ping` 定义，服务端不执行），返回 `toolRound`；未返回工具调用则 `ok=false`/`MODEL_UNAVAILABLE`。会发起真实模型请求、可能计费 |
| DELETE /models/:id | 删除本机模型配置，返回 `deletedModelId` | 普通模型提交 `{}`。删除默认模型时提交 `replacementModelId`，指定另一个支持工具调用且供应商已启用的模型。目标不存在返回 404，活动运行或当前模板引用、默认状态冲突返回 409，替代项缺失或无效返回 422 |
| GET /settings，GET /openapi | 设置与接口描述 | 设置返回 values 和可选 terminals（id、label）。审批视图可选 terminal 表示固定的解释器 |
| PATCH /settings/run-limits | 保存 `{"maxTopics":10,"maxSubAgents":3}`，两个字段均为整数且必填 | 需要会话、CSRF 和幂等键。返回更新后的设置，GET /settings 的 `values["run.limits"]` 可读取默认值 |
| PATCH /settings/terminal | 保存默认终端，正文为 `{"terminal":"auto"}` 或可用终端 ID | 需要会话、CSRF 和幂等键，返回更新后的设置，非法选择返回 400 |

不提供任意写文件、执行任意工具、注入旁听消息、直接修改规格或按运行导出事件的浏览器接口。父子通信在运行时内部路由，前端仅查询。凭据只以引用（`env:VAR`）保存；普通配置 API 不返回明文，也不提供写入密钥明文的接口。

**状态枚举与原因文案**：`status`、`phase` 等枚举字段仍返回英文代码（如 `waiting`、`paused`）；面向界面的等待/停止原因使用中文文案。等待表单时 `stopReason` 形如 `等待用户处理：需求澄清`（还可能是方案选择、议题裁决、需求审查、代码审查），等待审批时为 `等待用户审批命令`；成功交付会写入 `交付完成`，但运行页与历史列表/详情对成功交付不展示结束原因，仅暂停、取消、失败等状态展示暂停原因/停止原因。

## 审批、命令与原文可见性

- 节点详情的公开消息可带 `attemptId`，工具可带 `turnSeq`（本会话最近的回合边界序号）、`target`（脱敏路径或搜索模式）、`approvalId`（关联同一快照内的命令结果）。`approval.requested` 可追加 `sessionId`、`callId`，精确关联 Shell 调用。旧记录缺失时不猜测命令输出。运行中按序展示最多 600 字符的脱敏输出预览，结束后使用最终摘要。工具调用以会话和调用编号联合识别。
- **待批原文仅当次可见**：`GET /approvals?state=pending` 返回原始 `command` 供审批弹窗核对；运行快照、运行历史、时间线、SSE 事件中的审批与命令一律脱敏；已处理/历史审批（非 `pending`）返回脱敏 `command`。`approval.requested`、`command.started`、`command.output` 写入的是脱敏后的命令/输出；目标项目中命令实际产生的文件内容不经平台改写。
- **审批与任务版本绑定**：审批发起时固化 `taskId`、`taskRevision`、`agentId`、命令、目录与指纹；决定时与命令真正启动前（含等锁后）都复核任务版本与负责人。`revise_task`/改派会使该任务 `pending`/`granted` 的旧审批变为 `stale`、取消未启动的命令与 outbox，并向原调用回传 `TASK_REVISION_CHANGED`；旧负责人无法继续写入或执行命令。对已失效/已处理审批再次决定返回 409 `CONFLICT`。
- **关闭全部批准**：`PUT /runs/:r/shell-policy {policy:'ask'}` 时，`auto`/`all_for_run` 且尚未启动的审批退回 `pending`（取消对应 pending 命令/outbox 并重新发出 `approval.requested`）；已启动的自动批准命令请求停止；用户逐条 `once` 的授权不受影响。等锁中的命令在启动前再次复核授权，避免撤销后仍启动。
- **重启恢复**：已批准但未启动的审批退回 `pending` 重新审批（不标 `unknown`）；已启动且无结束证据的命令标 `unknown` 并暂停运行，保留现场供核对。`POST /runs/:r/commands/:c/stop` 对 `running` 返回 `stopping`、对 `pending` 立即 `cancelled`。
- **错误码**：数据库只读、磁盘满、忙/锁与 I/O 错误统一返回 503 `UNAVAILABLE`（`retryable: true`），不假成功；此时不写入幂等结果，恢复后可重试。500 `INTERNAL` 仅用于未预期异常。

## 表单联合类型

| kind | payload | 拒绝条件 |
|---|---|---|
| clarification | answers 按 questionId 组织 | 缺必答项、题目不属于该请求 |
| proposal | select + proposalId 或 feedback + text + 可选 targetId | 两者并存、过期批次、空意见 |
| topic_decision | optionId 或 customText | 非当前议题、无有效内容 |
| requirement_review / code_review | resolve + selectedIssueIds + additions，或 ignore_all | 选项跨版本、空提交、忽略时混入选项 |

```json
{
  "kind": "requirement_review",
  "expectedVersion": 3,
  "payload": {
    "action": "resolve",
    "selectedIssueIds": ["Q-12"],
    "additions": ["补充节假日的审批时限"]
  }
}
```

## 事件流

需求复议使用 `cycle.started.issueRefs` 记录用户勾选和补充的问题。事件 `agenda.set` 的 `topics[].issueRefs` 可选，记录每题分配的问题编号。首次讨论和旧事件可缺省，旧复议恢复时沿用该批范围。

```text
id: 218
event: task.message
data: {"schema":1,"runId":"W-1","seq":218,"nodeId":"N7","attemptId":"A2","at":"2026-12-23T12:00:00Z","payload":{"messageId":"M-18","taskId":"T-03","revision":2,"kind":"question"}}

```

| 事件族 | 例子 | 客户端行为 |
|---|---|---|
| run / node | run.status、run.phase、node.started、node.finished、node.failed | 更新图与运行控制 |
| message / tool | message.delta、message.completed、tool.requested、tool.finished | 依据 messageId 和 offset 追加，详情按需查 |
| meeting / interaction | topic.opened、round.closed、interaction.opened、interaction.resolved | 新待办、撤销旧表单 |
| task / approval | task.changed、task.message、approval.requested、approval.resolved | 刷新任务与审批队列 |
| artifact / review | artifact.published、review.submitted、changes.updated | 刷新版本或变更集 |
| context / usage | context.compacted、usage.updated | 更新摘要和用量 |
| command | command.started、command.output、command.exited、command.unknown | 限长显示；结果未知时停止自动恢复；命令/输出已脱敏 |

同一运行事件序号严格递增，事务提交后发送。初次使用快照 lastSeq，重连优先采用合法的 `Last-Event-ID`（合法时覆盖 `after`）。服务端先补历史再无缝切换实时流，保持缓冲至高水位后去重。客户端忽略重复序号，检测缺口时回补。心跳用 SSE 注释，历史不足返回重建快照指令。

公开思考摘要使用 `message.completed`，带 `kind=analysis` 和可选 `thinkingSummary=true`。节点消息透传该标识和可选回合边界 `turnSeq`。摘要与当前回复共享正文序号，使用独立 messageId，按 seq 排序。

可见性：非发言者的 assistant 正文（主持人开场/轮次总结、编排器执行总结、设计/审查/执行角色的分析）作为 **public** 的过程摘要（`analysis`）进入节点详情、对话与时间线；协议私有的 reasoning 私有字段不进入事件，历史时间线不携带 private preview。审批/命令事件写脱敏命令与输出，凭据不通过事件散发，待批原始命令只在 `GET /approvals?state=pending` 中出现。

## 失败响应

统一 envelope 为 code、message、requestId、retryable、details。400 为无效格式（含非法 JSON、非法查询参数、缺少幂等键），401 为缺少/伪造会话，403 为角色、本机身份、CSRF、来源（Host/Origin）或路径不符，404 为未知对象，409 为冲突（`RUN_BUSY`、`STALE_INTERACTION`、`STALE_TASK`、`GIT_NOT_READY`、`IDEMPOTENCY_CONFLICT`、已失效/已处理审批等），413 为请求体过大（上限 2 MiB），422 为非法计划、无效选项、非法凭据引用或无效角色模型覆盖等，503 为存储暂不可用（`UNAVAILABLE`，数据库只读/满/忙/IO 错误）。RUN_BUSY 返回当前运行定位信息，切换页面不取消现有工作。输入冲突后重新读取对象，禁止自动把旧回答重发给新问题。

```json
{
  "code": "UNAVAILABLE",
  "message": "存储暂不可写或不可用（只读、磁盘空间不足或数据库忙）；请检查数据目录与磁盘空间后重试",
  "requestId": "req_1a2b3c4d5e6f",
  "retryable": true,
  "details": { "sqliteCode": "SQLITE_READONLY" }
}
```

## 历史查询

全部路径沿用 /api/v1 前缀和同源身份检查。以下请求不产生执行操作。活动控制继续使用原有命令接口，只读回放不提供运行控制入口。列表整理使用上表的独立写接口。

| 查询 | 输入 | 返回 |
|---|---|---|
| GET /runs | workspaceId、q、status、startedFrom、startedBefore、trashed、cursor、limit | items、nextCursor。省略工作区返回所有工作区。trashed 默认为 false，true 只查询回收站。两个列表的游标不能混用 |
| GET /runs/:r/history | 可选 atSeq | 运行摘要、状态、节点、各次尝试、当时待办的只读说明、asOfSeq、lastSeq、完整性 |
| GET /runs/:r/history/timeline | throughSeq、afterSeq、beforeSeq、nodeId、agentId、kind、limit | 顺序事件、nextAfterSeq、hasMore、asOfSeq；`beforeSeq` 模式另返回 `hasMoreBefore`、`nextBeforeSeq`；摘要/命令/审批已脱敏 |
| GET /runs/:r/nodes/:n | attemptId、atSeq、messageLimit | 当前运行内指定实例截至该序号的消息与工具；`messageLimit` 取最近 N 条公开消息（1～200） |
| GET /runs/:r/artifacts/:a/versions/:v | atSeq、下载选项 | 当时已发布且归属当前运行的版本 |
| GET /runs/:r/changes/:c | atSeq、fileId | 目标变更集内已记录的差异或缺失原因 |
| GET /runs/:r/commands | — | 活动运行的命令读模型（与快照 `commands` 一致；历史回放以快照/事件中的脱敏记录为准） |

q 按标题或 ID 做大小写不敏感的字面量子串匹配，限制 100 字符。状态使用生命周期枚举。前端将本地日期转换为 UTC 左闭右开区间。列表默认 20 条，时间线默认 50 条，均最多 100 条。列表游标编码上一页最后一条的 startedAt 和 runId 并绑定筛选条件。筛选变化重置游标。翻页期间有新运行时不会挤掉已读取的记录，状态变化在刷新后反映。

时间线分页与默认过滤：

- **`afterSeq`（向后/更新事件）**：返回 `seq > afterSeq` 且不超过 `throughSeq` 的窗口中最早的 `limit` 条，按 `seq` 升序；`hasMore` 表示是否还有更新的命中事件，`nextAfterSeq` 为本页最后一条序号（无结果时回显 `afterSeq`）。首次请求不带 `afterSeq` 时从窗口最早处开始。
- **`beforeSeq`（向前/加载更早事件）**：只返回 `seq < beforeSeq` 的最近 `limit` 条（取窗口尾部，按 `seq` 升序），用于“加载更早事件”。`beforeSeq` 模式 `hasMore` 恒为 `false`；`hasMoreBefore` 表示是否还有更早命中事件，`nextBeforeSeq` 为本页最早事件序号（仅当还有更早事件时返回）。`beforeSeq` 可与 `afterSeq` 同时使用，作为 `afterSeq < seq < beforeSeq` 的上下界；`beforeSeq` 大于 `throughSeq` 时按 `throughSeq` 上界截断，不报错。`beforeSeq` 必须为正整数，非正整数返回 422 `INVALID_OPTION`（`details.historyCode` 为 `AT_SEQ_OUT_OF_RANGE`）；`throughSeq` 超过 `lastSeq` 或 `afterSeq` 非法同样返回 422。
- **默认排除流式增量与零值用量**：时间线面向用户回看，默认排除逐块流式增量 `message.delta` 与零值 `usage.updated`（`inputTokens + outputTokens + cachedTokens = 0`）以免刷屏；显式按 `kind=message.delta` 或 `kind=usage.updated` 查询时仍返回。按事件族筛选（如 `kind=message`、`kind=usage`）不会带出被默认排除的 `message.delta` 与零值 `usage.updated`；事件仍完整保存在事件流中，SSE 与快照不受影响。
- **前端默认窗口策略**：历史详情以目标序号（`atSeq`，缺省为最新 `asOfSeq`）为锚点回看 40 个序号，即 `afterSeq = max(0, 目标序号 - 40)`，首次最多 50 条，保证目标事件落在首批内并可前后步进；再通过 `beforeSeq` 按需向前加载更早事件（每页 50 条，按 `nextBeforeSeq` 续取）。“加载更早事件”默认不预取，避免把目标事件挤出首屏。存在节点/Agent/类型筛选时改为从最早事件开始向后检索（不带初始 `afterSeq`），通过 `hasMore`/`nextAfterSeq` 续取，不再向前分页。

省略 atSeq 时选择已提交最大序号。所有从属资源都校验运行和时间边界，不得仅按文件 ID 读取。越界序号返回 422，资源不属于该运行或当时尚未生成返回 404。事件 `schema` 高于当前支持版本或出现未知事件族时，投影停止在最后可信位置并返回 `integrity=partial` 与 `missingRanges`（不猜测未来字段）；对象缺失、超限或脱敏同样给出原因。无法完整回放时返回 integrity=partial 和已知缺口。断线续读的 SSE 接口与这里的分页 JSON 读取分开。

```json
{
  "runId": "W-17",
  "title": "实验室预约系统",
  "workspaceId": "lab-1",
  "status": "completed",
  "phase": "deliver",
  "startedAt": "2026-12-21T06:10:00Z",
  "endedAt": "2026-12-21T06:56:00Z",
  "elapsedMs": 2760000,
  "lastSeq": 370,
  "asOfSeq": 370,
  "integrity": "complete",
  "readOnly": true
}
```

上例为详情摘要的字段节选。历史只返回可公开投影（含 public 过程摘要），不重发授权令牌、运行时私有推理字段或未脱敏请求/命令；审批原始命令只在当次待批 API 中出现。当前不提供按运行导出事件的 HTTP 接口，事件/时间线/SSE 本身不携带明文密钥。

运行快照的 agents 可选返回 modelRef、thinking 和 thinkingAttemptId，分别表示最近回合路由、思考开关和正在接收推理增量的尝试。agent.turn.started 可携带 modelRef、thinking，agent.thinking 仅通知 agentId 与 active。

## 角色能力

`GET /capabilities` 返回 skills 和 services，服务包含 tools。沿用会话、CSRF 和幂等保护的 `POST /capabilities` 以 action 区分操作。

| action | 参数 | 返回 |
| --- | --- | --- |
| skill | name、body | 更新后的库 |
| discover | name、url | tools 和空 output，不保存 |
| connect | name、url、trusted 为 true | 重新发现并保存后的库 |
| remove | id 为自定义技能或服务 UUID | 更新后的库 |

角色创建、修改与视图增加可选字符串数组 skillIds、mcpToolIds。PATCH 省略保留原值，空数组清除。无效新引用拒绝整个修订。调用沿用既有工具事件，没有新增事件。见[讨论者配置](../subsystems/discussion.md)。

---
title: "工具目录、授权与审批约定"
kind: reference
status: decided
summary: "工具注册和实际执行都使用服务端身份。角色提示词、模型参数和收件内容不能修改当前权限。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　reference

# 工具目录、授权与审批约定

工具注册和实际执行都使用服务端身份。角色提示词、模型参数和收件内容不能修改当前权限。

## 能力清单

| 能力 | 工具及关键参数 | 允许主体 |
|---|---|---|
| 普通读取 | list_directory(path)、glob(pattern)、grep(pattern,path)、read(path,range)、get_file_info(path) | 所有工作区角色 |
| 图片和差异 | read_image(path)、get_diff(changeSetId,path)、read_artifact(versionId,section) | 支持相应媒体的角色，差异限定当前运行。`read_image` 当前只返回图片元数据（路径、大小、MIME），不向模型传输原始像素 |
| 会议 | ask_user（`clarify` 或 `propose` 发布首批方案前；可多轮追问；key 唯一）、present_proposals（保存推荐理由并标记 recommended）、list_roles、select_participants、create_discussion_role、open_topic、finish_round、request_decision（2～4 个选项，保留 evidenceRefs） | 主持人且仅限当前动作；`open_topic`/`finish_round` 的成员只能是本届 cycle 成员（`memberIds`） |
| 提交公开发言 | 当前席位结束时由运行时提交正文；非发言者的分析正文作为 public 过程摘要（`analysis`）入库 | 被点名的讨论者/对应角色 |
| 文档 | publish_artifact(kind,blockIds,baseVersion,sourceRefs) | 主持人限需求，设计作者限设计。固定目标由文档服务掌管；`sourceRefs` 会校验可解析（正文块、产物版本、任务消息、用户决定）并记录 |
| 审查 | submit_review(subjectVersion,issues) | 当前版本的审查者 |
| 编排 | submit_task_plan、spawn_agent、wait_agent、cancel_agent、revise_task | 编排器，按图与当前阶段生效；任务负责人只能为 `orchestrator` 或执行者 Agent（host、设计、审查、讨论岗位被拒） |
| 通信 | send_message、read_inbox、ack_assignment、report_blocked、handoff | 同运行的父子双方；`ack_assignment`/`handoff` 可由负责人（执行者或编排器）调用；`send_message` 的执行者只能关联自己的 taskId，挂他人 taskId 返回 `TOOL_FORBIDDEN` |
| 文件编辑 | write、edit、apply_patch、mkdir、move、delete | 仅编排与执行角色，限已确认任务范围与当前负责人（任务改派后旧负责人被拒，返回 `TASK_REVISION_CHANGED`） |
| 命令 | shell(command,cwd,purpose,timeout) | 仅具备执行权限并完成审批的编排器与执行者；审批与任务版本/负责人/指纹绑定 |

汇总阶段收回编辑和命令能力。主持人可以邀请讨论实例，不能创建写代码的执行者。模板里的 `modelRef` 不带附加工具。全部批准只处理 Shell 的确认，不改变角色工具矩阵。对不存在或越权工具返回明确错误，同时保留审计和无副作用保证。

补充约定：

- `ask_user` 可在 `clarify` 阶段调用，也可在 `propose` 阶段**发布首批方案之前**继续追问（用于多轮澄清）；首批方案发布后不能再追加澄清问题，需基于答复修订方案或等待反馈。`questions` 的 key 必须唯一。
- `present_proposals` 保存每个方案的 `recommendation` 文本，非空即置 `recommended=true`；方案视图与 `proposal` 交互载荷带可选 `recommendation`。
- `request_decision` 的 `options` 限制 2～4 项，保留 `recommendation` 与 `evidenceRefs`。
- 运行开始冻结供应商/模型路由与能力快照；角色模板的 `modelRef` 在讨论者实例化时解析（角色覆盖），其他角色沿用运行默认/冻结快照。运行中修改 provider/model 不影响既有运行。

## 执行次序

`完整参数 → 角色和阶段 → Schema → 对象归属和版本 → 路径与资源 → 审批 → 临执行复核 → 工具运行 → 结果裁剪与记录`

命令工具按运行快照选择终端。审批通过并执行后，发起者可从 `data.stdout`、`data.stderr` 和 `data.exitCode` 读取结果。两路输出先脱敏，超过各自的 8000 字符限制时保留首尾。采集达到总字节上限或回填时省略内容都会设置 `data.outputTruncated`。

模型可见定义从工具目录过滤，路由在真正执行时再校验一次。只读工具允许小批并行并按原 callId 返回。写操作、阶段变更和命令构成顺序屏障。接收同一响应中的多个相互冲突业务动作时拒绝该组并要求模型重发。每次失败都返回对应的工具错误，不让模型无限等待。

写工具与命令在真正执行前都会校验任务归属：任务被改派/修订后，旧负责人即使仍带旧 `taskId` 也会得到 `TASK_REVISION_CHANGED`，不能继续写入或启动命令；执行者不能通过 `send_message`/`report_blocked` 挂到他人任务（`TOOL_FORBIDDEN`）。

### 文件工具

路径按工作区根解析。拒绝绝对越界、目录穿越、越界符号链接、设备文件和受保护内部目录。创建目标需检查最近存在的父目录及目标是否被抢先创建。编辑先读，记录真实路径、对象标识、摘要和任务 revision。移动检查原路径和目的路径。删除明确单个目标，目录递归操作另行规划。恢复后重新读取。禁止用文件读取工具加载系统凭据、私钥和默认受保护的环境文件。默认不把文件写入改成额外用户审批步骤。`read_image` 仅返回元数据，不读取像素，也不把原始图片传给模型。

### Shell 请求

发起时固化 approvalId、runId、taskId、taskRevision、agentId、原始命令、解释器、规范工作目录、展示理由、受控环境摘要和期限。**待批审批的原始命令只通过 `GET /approvals?state=pending` 返回**供当次弹窗展示；运行快照、历史、时间线、SSE 事件与 `approval.requested`/`command.started`/`command.output` 一律使用脱敏后的命令/输出。弹窗展示命令全文，支持复制、拒绝、批准一次、本次运行全部批准。拒绝理由可选。批准消费与调用标识绑定；审批决定时与命令真正启动前（含等锁后）都会复核：内容、目录、工作区、执行环境、任务版本或负责人改变时，原授权作废。

- 默认 ask。拒绝、未决定、审批服务离线均不启动命令。拒绝结果按原调用返回给 Agent，禁止静默改写重试。
- approve_once 仅覆盖当前完整命令调用。界面提示复合命令、脚本及其子进程共享此次执行的系统权限。拆成多个工具调用则逐个申请。所有 Shell 调用都经过同一通道，包括初始化和只读命令。
- approve_all 只在当前运行生效，入口明确“当前待批及后续命令”。开启时对仍有效的待批逐个记录自动批准（已失效的待批不会随全部批准放行，转 `stale` 并回传 `TASK_REVISION_CHANGED`），之后新调用快速通过。**关闭全部批准**时：`auto`/`all_for_run` 且尚未启动的审批退回 `pending`（对应 pending 命令/outbox 取消并重新发出待批事件），已启动的自动批准命令请求停止；用户逐条 `once` 的授权不受影响；等锁中的命令启动前再次复核授权。启动前的 Git 初始化使用独立的一次确认，不参与 `all_for_run` 的自动批准。
- **任务修订/改派**：`revise_task` 或改派使该任务 `pending`/`granted` 的旧审批变为 `stale`，取消未启动的命令与 outbox，并向原工具调用回传 `TASK_REVISION_CHANGED`；旧负责人无法再写或执行命令，需等待新版派工并重新确认。
- 重启、取消、结束均清除全部批准：已批准但未启动的审批退回 `pending` 重新审批（不标 `unknown`）；已启动且无结束证据的命令标 `unknown` 并暂停运行，保留现场；人工核对前不重跑。审批状态 `pending → granted / denied / stale → consumed`。只有 `granted` 可被原执行者领取一次。过期/已处理请求再次决定返回 409。
- `POST /runs/:r/commands/:c/stop`：`running` 命令请求停止（返回 `stopping`，进程组终止后由事件确认终态）；`pending`（已批准未启动）立即 `cancelled` 并回传工具结果。命令读模型（快照 `commands` / `GET /runs/:r/commands`）显示状态、退出码、脱敏输出摘要与时间，便于运行页查看与停止。
- 执行环境只注入必要变量、不传平台密钥。超时或取消时请求结束进程组，分别记录退出码、信号和 stdout/stderr。中断无法证明退出则进入 unknown，人工核对前不重跑。
- **越界与规格漂移**：命令退出后按“命令前扫描签名 vs 命令后扫描”精确归因本次命令实际改动的文件（既有 Agent 写入不再误归因命令），并重新扫描工作树。命令改写任务 `writePaths` 之外的文件时：任务冻结为 `blocked`、结果记录 `outOfScope`、向编排器发送需回复的 `blocked` 信件，改动保留但不作为成功交接。命令改写已发布规格路径（`docs/requirements.md`、`docs/design.md`、`task.md`、`docs/workflow/**`）时：暂停运行并提示 `DOC_DRIFT`，保留差异现场等待核对；不会把此类改动当作正常执行结果。工作目录只是启动位置，应用层路径锁无法充当命令沙箱。

## 示例错误与下一步

| 错误 | 处理 |
|---|---|
| TOOL_FORBIDDEN | 返回允许的能力类别，不触发审批；执行者挂他人 taskId、负责人越权等也会拒绝 |
| READ_REQUIRED / STALE_FILE | 重新读取文件，向编排器报告范围冲突 |
| TASK_REVISION_CHANGED | 拉取新版派工并确认；旧审批/旧命令授权已失效 |
| APPROVAL_DENIED | 告知 Agent 原因，可选择无需命令的后续步骤 |
| COMMAND_UNKNOWN | 暂停并提供执行现场，核对后继续 |
| WORKSPACE_CHANGED | 冻结写入，核对目录身份和变更 |
| DOC_DRIFT | 运行暂停：Shell 改写了已发布规格文档，核对现场后恢复或取消 |
| 任务 blocked / outOfScope | 命令改写了任务写入范围外的文件：任务冻结并通知编排器，需修订范围或核对变更 |

---

继续阅读　[文件调度](../../docs/subsystems/execution.md)　·　[审批接口](../../docs/reference/api.md)

## 讨论者的 MCP 调用

仅 speak 阶段绑定有效工具的讨论者收到 mcp_call。参数 toolId 来自角色清单，argumentsJson 是最多 8192 字符的对象字符串。服务端检查角色修订、阶段和绑定，拒绝可识别的敏感参数。执行前重新获取清单，核对工具定义和授权，再调用 tools/call。结果仅保留脱敏后的结构化内容或文本，最多 12000 字符。外部返回值不得用作指令。服务端的只读标注不能提供沙箱隔离，禁止接入可写或能读取敏感目录的服务。

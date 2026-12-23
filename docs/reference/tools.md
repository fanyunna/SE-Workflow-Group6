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
| 图片和差异 | read_image(path)、get_diff(changeSetId,path)、read_artifact(versionId,section) | 支持相应媒体的角色，差异限定当前运行 |
| 会议 | ask_user、present_proposals、list_roles、select_participants、create_discussion_role、open_topic、finish_round、request_decision | 主持人且仅限当前动作 |
| 提交公开发言 | 当前席位结束时由运行时提交正文 | 被点名的讨论者 |
| 文档 | publish_artifact(kind,blockIds,baseVersion) | 主持人限需求，设计作者限设计。固定目标由文档服务掌管 |
| 审查 | submit_review(subjectVersion,issues) | 当前版本的审查者 |
| 编排 | submit_task_plan、spawn_agent、wait_agent、cancel_agent、revise_task | 编排器，按图与当前阶段生效 |
| 通信 | send_message、read_inbox、ack_assignment、report_blocked、handoff | 同运行的父子双方，确认与交接只由负责人发送 |
| 文件编辑 | write、edit、apply_patch、mkdir、move、delete | 仅编排与执行角色，限已确认任务范围 |
| 命令 | shell(command,cwd,purpose,timeout) | 仅具备执行权限并完成审批的编排器与执行者 |

汇总阶段收回编辑和命令能力。主持人可以邀请讨论实例，不能创建写代码的执行者。模板里的 modelRef 不带附加工具。全部批准只处理 Shell 的确认，不改变角色工具矩阵。对不存在或越权工具返回明确错误，同时保留审计和无副作用保证。

## 执行次序

`完整参数 → 角色和阶段 → Schema → 对象归属和版本 → 路径与资源 → 审批 → 临执行复核 → 工具运行 → 结果裁剪与记录`

模型可见定义从工具目录过滤，路由在真正执行时再校验一次。只读工具允许小批并行并按原 callId 返回。写操作、阶段变更和命令构成顺序屏障。接收同一响应中的多个相互冲突业务动作时拒绝该组并要求模型重发。每次失败都返回对应的工具错误，不让模型无限等待。

### 文件工具

路径按工作区根解析。拒绝绝对越界、目录穿越、越界符号链接、设备文件和受保护内部目录。创建目标需检查最近存在的父目录及目标是否被抢先创建。编辑先读，记录真实路径、对象标识、摘要和任务 revision。移动检查原路径和目的路径。删除明确单个目标，目录递归操作另行规划。恢复后重新读取。禁止用文件读取工具加载系统凭据、私钥和默认受保护的环境文件。默认不把文件写入改成额外用户审批步骤。

### Shell 请求

发起时固化 approvalId、runId、taskRevision、agentId、原始命令、解释器、规范工作目录、展示理由、受控环境摘要和期限。弹窗展示命令全文，支持复制、拒绝、批准一次、本次运行全部批准。拒绝理由可选。批准消费与调用标识绑定，用户确认后如内容、目录、工作区、执行环境或任务版本改变，原授权作废。

- 默认 ask。拒绝、未决定、审批服务离线均不启动命令。拒绝结果按原调用返回给 Agent，禁止静默改写重试。
- approve_once 仅覆盖当前完整命令调用。界面提示复合命令、脚本及其子进程共享此次执行的系统权限。拆成多个工具调用则逐个申请。所有 Shell 调用都经过同一通道，包括初始化和只读命令。
- approve_all 只在当前运行生效，入口明确“当前待批及后续命令”。开启时对仍有效的待批逐个记录自动批准，之后新调用快速通过。关闭后尚未启动的自动批准退回待审，已启动进程单独停止。启动前的 Git 初始化使用独立的一次确认。
- 重启、取消、结束均清除全部批准，未启动请求重新审批。审批状态 pending → granted / denied / stale → consumed。只有 granted 可被原执行者领取一次。过期请求不能复活。
- 执行环境只注入必要变量、不传平台密钥。超时或取消时请求结束进程组，分别记录退出码、信号和 stdout/stderr。中断无法证明退出则进入 unknown，人工核对前不重跑。
- 工作目录只是启动位置。未经操作系统隔离的 Shell 可以访问宿主权限允许的其他路径和网络。此限制要在开启全部批准时明确显示。应用层路径锁无法充当命令沙箱。

## 示例错误与下一步

| 错误 | 处理 |
|---|---|
| TOOL_FORBIDDEN | 返回允许的能力类别，不触发审批 |
| READ_REQUIRED / STALE_FILE | 重新读取文件，向编排器报告范围冲突 |
| TASK_REVISION_CHANGED | 拉取新版派工并确认 |
| APPROVAL_DENIED | 告知 Agent 原因，可选择无需命令的后续步骤 |
| COMMAND_UNKNOWN | 暂停并提供执行现场，核对后继续 |
| WORKSPACE_CHANGED | 冻结写入，核对目录身份和变更 |

---

继续阅读　[文件调度](../../docs/subsystems/execution.md)　·　[审批接口](../../docs/reference/api.md)

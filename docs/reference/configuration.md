---
title: "设置与默认行为"
kind: reference
status: decided
summary: "设置项区分用户已经确认的约束和初版默认值。运行开始后冻结模型路由/能力快照、议题上限与角色快照；角色模板的 modelRef 在讨论者实例化时解析；Shell 授权可实时撤销。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　reference

# 设置与默认行为

设置项区分用户已经确认的约束和初版默认值。运行开始后冻结模型路由/能力快照、议题上限与角色快照；角色模板的 `modelRef` 在讨论者实例化时解析；Shell 授权可实时撤销。

| 配置 | 默认 | 调整范围与生效时机 |
|---|---|---|
| workflow.activeLimit | 1 | 全应用固定，包含等待和暂停 |
| workflow.workspaceMode | shared | 直接写入已绑定 Git 根，固定 |
| run.limits | {"maxTopics":10,"maxSubAgents":3} | 每次议程 1～10 题，每次运行累计 1～40 个执行子 Agent，创建时可逐项覆盖 |
| discussion.maxRounds | 1 | 工作台默认填入 1，启动前可改为 1～10 的整数，按题计数。请求省略轮数时沿用已保存的设置 |
| discussion.allowInterruption | false | 固定，限主持人提交的裁决 |
| proposals.count | 1～3 | 每版由主持人决定 |
| documents.editable | false | 需求和设计均固定只读 |
| plan.requireConfirmation | false | 固定，生成 task.md 后自动排程 |
| scheduler.maxWorkers | 3 | 默认值，受依赖和冲突影响 |
| scheduler.replyReminderSec | 90 | 默认值随运行配置冻结；当前版本未实现超时自动提醒（不会自动授权） |
| shell.policy | ask | 当前运行可改 allow_all；关闭时未启动的自动批准退回待审、已启动的自动批准命令停止；重启复位 |
| shell.terminal | auto | Windows 默认 cmd，可选系统 Windows PowerShell 和标准安装的 PowerShell 7。其他系统默认 sh，可选 /bin 下的 bash、zsh。仅列出可用程序 |
| shell.timeoutSec | 120 | 普通命令默认值，审批前显示实际值 |
| model.provider | deepseek | 用户可添加供应商；运行开始时冻结路由/能力快照，运行中修改不影响既有运行 |
| model.protocol | chat_completions | 另支持 responses |
| model.id / effort | deepseek-flash / high | 优先使用运行显式档位或所选模型的档位，运行开始冻结 |
| context.triggerRatio / retainRatio | 0.80 / 0.16 | 每个模型按独立窗口计算，保留比例小于触发比例 |
| logging.level | info | 启动时读取并传给 logger；debug 仍脱敏 |
| logging.retentionDays | 14 | 启动时读取；按日日志文件清理旧日志，与运行历史分开 |
| history.retention | permanent | 运行记录长期保留，首版不提供自动清除 |
| history.pageSize | 20 | 列表每页条数，上限 100；当前为接口/前端默认常量，不从 settings 动态读取 |
| history.timelinePageSize | 50 | 按事件序号分页，上限 100；当前为接口/前端默认常量，不从 settings 动态读取 |
| history.checkpointInterval | 200 | 阶段切换与每 N 条事件写入轻量 `history_checkpoints`（`hash` 为截至该序号事件摘要）；回放仍从事件流重放，未实现从检查点折叠 |
| history.diffMaxBytes | 2097152 | 每个文本文件每版的差异材料上限 |
| ui.autoFollow | true | 界面默认跟随偏好；当前前端以页面状态实现自动跟随，未读取该设置键 |

### 生效方式

首次建库时，`deepseek-flash` 的上下文窗口为 1,000,000 tokens，最大输出为 65,536 tokens，默认开启返回缓存用量。`deepseek-chat` 的窗口和最大输出仍为 128,000 和 8,192 tokens。升级后保留本机已保存的设置。

删除模型时，服务端在同一事务中检查活动运行、其 Agent 和角色模板最新版本的引用。删除默认模型还会同时更新 `model.provider` 和 `model.id`。预置模型只在首次初始化时写入，重启后保留删除结果。供应商、凭据和历史快照保持不变。

- **随运行冻结**：`discussion.maxRounds`、`run.limits`、`scheduler.maxWorkers`、`shell.timeoutSec`、`shell.terminal`、`model.*`、`context.*`、`history.diffMaxBytes` 与 `RunConfig` 一起在运行创建时冻结，运行中修改设置不影响既有运行。`RunConfig.routeSnapshot` 冻结供应商/模型路由与能力（protocol、baseUrl、credentialRef、timeout、thinking/effort、tools/images/cacheUsage）；运行中 PATCH 供应商或模型只影响之后新建的运行。角色模板的 `modelRef` 在讨论者实例化时动态解析（角色覆盖），其他角色使用运行默认/冻结快照。
- **启动时读取**：`logging.level`、`logging.retentionDays` 由服务启动时的 logger 使用；修改后需重启服务生效。
- **固定行为（不写入 settings）**：`workflow.activeLimit`（固定 1）、`workflow.workspaceMode`（shared）、`discussion.allowInterruption`（false）、`proposals.count`（1～3 由主持人按批决定）、`documents.editable`（false）、`plan.requireConfirmation`（false）、`history.retention`（permanent）。生成目录 [设置与默认值（生成）](generated/config.md) 会对照列出这些固定项。
- **默认常量/偏好**：`history.pageSize`、`history.timelinePageSize` 当前以接口/前端默认常量体现（20/50，上限 100）；`ui.autoFollow` 尚未被前端读取；`scheduler.replyReminderSec` 随运行保存但尚未实现超时提醒。

## 变更规则

设置变更先校验再保存。工作区真实路径、模板和供应商配置的改变不得静默替换活动运行的依赖（运行开始后已冻结快照）。供应商 `credentialRef` 只接受 `env:[A-Za-z_][A-Za-z0-9_]*`，明文或其他形式在创建/更新时被拒绝（422）；历史非 `env:` 引用在 provider 视图显示“已隐藏”。角色模板的模型覆盖（供应商/模型/思考强度）可在设置中配置，`PATCH /roles/:id` 传 `modelRef: null` 即清除覆盖，缺省保持不变。凭据失效时允许更新同一引用后继续。模型不可用时显示原路由和失败原因，需明确切换并建立新会话边界，保留原有上下文摘要和业务决定；切换模型/供应商后新运行使用新配置，既有运行继续使用冻结快照。缺失必需能力时不允许切换。

“全部批准”在运行顶部持续显示，并可通过同一位置关闭：开启时对仍有效的待批逐个自动批准；关闭后尚未启动的自动批准退回待审（对应 pending 命令取消），已启动的自动批准命令被请求停止；逐条 `once` 授权不受影响；等锁中的命令启动前再次复核授权。处于暂停或等待中的运行不释放全局运行名额。用户可切换查看其他工作区，但创建新运行时应提示返回活动运行。

## 环境变量与项目 `.env`

`pnpm dev`、`pnpm dev:server` 与 `pnpm start` 通过 Node 的 `--env-file-if-exists=.env` 读取项目根目录的 `.env`；shell 中已存在的同名环境变量优先于 `.env`。`.env` 已被 `.gitignore` 忽略，模板见 [`.env.example`](../../.env.example)，不要提交真实密钥。

- `DEEPSEEK_API_KEY`：默认 DeepSeek 供应商的凭据引用 `env:DEEPSEEK_API_KEY` 从服务端进程环境读取；也可在设置中改用其他 `env:VAR` 引用（当前仅解析环境变量引用，不读取系统凭据库）。
- `SE_WORKFLOW_PORT`：本机服务监听端口，默认 `3088`，始终只绑定 `127.0.0.1`。
- `SE_WORKFLOW_DATA_DIR`：数据目录覆盖；未设置时使用系统应用数据目录下的 `se-workflow`。

## 角色技能和 MCP

设置表按 `role.library` 保存自定义技能与服务，按 `role.binding.<模板编号>.<修订>` 保存技能快照和工具标识。只接受本机 Streamable HTTP 地址 `http://127.0.0.1:端口/mcp`，端口为 1024 至 65535，不跟随重定向，不启动进程或保存凭据。仅接纳 readOnlyHint 为 true 且未显式声明破坏性的工具。每次连接限时 12 秒，单个响应最多 256 KiB，清单最多 8 页、64 个合格工具，每个输入结构最多 4096 字符。见[配置步骤](../subsystems/discussion.md)。

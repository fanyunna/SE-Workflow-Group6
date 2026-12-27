---
title: "设置与默认值（生成）"
kind: reference
status: implemented
summary: "由全新数据目录的种子默认值与默认供应商/模型生成的配置参考；请勿手工编辑。"
generated: true
---

[文档首页](../../../README.md)　/　[完整目录](../../README.md)　/　reference

# 设置与默认值（生成）

> 本文件由 `pnpm docs:generate` 从运行默认设置与默认供应商/模型声明生成，请勿手工编辑。

生成方式：在 `node:os` 临时数据目录执行 `openStore({ dataDir })` 后读取 `listSettings()`、`listProviders()`、`listModels()`，生成结束即关闭并清理临时目录；不写入仓库，不解析或展开 `credentialRef`。

手写的设置说明与变更规则见 [设置与默认行为](../configuration.md)。

## 设置默认值

共 24 项，按设置键排序。

| 设置项 | 默认值 | 说明 |
|---|---|---|
| `context.retainRatio` | `0.16` | 压缩时保留的近端上下文预算占比（必须小于触发比例） |
| `context.triggerRatio` | `0.8` | 触发摘要压缩的上下文预算占比 |
| `discussion.allowInterruption` | `false` | 是否允许用户主动打断常规讨论；固定为 `false`，仅主持人提交裁决 |
| `discussion.maxRounds` | `1` | 每个议题默认最大讨论轮数；启动前可调整，按题计数 |
| `history.checkpointInterval` | `200` | 每多少条事件（及阶段切换）建立历史视图检查点 |
| `history.diffMaxBytes` | `2097152` | 每个可审查文本文件每版保存的差异材料上限（字节） |
| `history.pageSize` | `20` | 运行历史列表每页条数（上限 100） |
| `history.retention` | `"permanent"` | 运行历史保留策略；首版长期保留，不自动清除 |
| `history.timelinePageSize` | `50` | 时间线按事件序号分页大小（上限 100） |
| `logging.level` | `"info"` | 诊断日志级别；`debug` 仍需脱敏 |
| `logging.retentionDays` | `14` | 诊断日志默认保留天数（与运行历史分开） |
| `model.effort` | `"high"` | 旧版全局默认推理强度，新运行优先使用所选模型的档位（DeepSeek 为 low / high / max） |
| `model.id` | `"deepseek-flash"` | 默认模型 ID |
| `model.protocol` | `"chat_completions"` | 默认模型协议（`chat_completions` 或 `responses`） |
| `model.provider` | `"deepseek"` | 默认模型供应商 ID |
| `run.limits` | `{"maxTopics":10,"maxSubAgents":3}` | 新运行默认限制，maxTopics 按每次议程计数，maxSubAgents 按整次运行累计的不同执行者计数 |
| `scheduler.maxWorkers` | `3` | 执行阶段默认并发槽上限；实际并发还受依赖、负责人与写入范围冲突约束 |
| `scheduler.replyReminderSec` | `90` | 等待回复的提醒秒数；超时只提示协调者，不自动授权 |
| `shell.policy` | `"ask"` | Shell 命令审批策略；默认 `ask` 逐条审批，`allow_all` 仅当前运行有效，重启/取消/结束复位 |
| `shell.terminal` | `"auto"` | 默认命令解释器，auto 按平台选择 cmd 或 sh，新运行创建时固定 |
| `shell.timeoutSec` | `120` | 普通命令默认超时秒数；审批前显示实际值 |
| `ui.autoFollow` | `true` | 实时页是否自动跟随最新事件；用户回看历史或手动选择节点时暂停跟随 |
| `workflow.activeLimit` | `1` | 全应用活动运行名额上限；固定为 1，等待/暂停/恢复中的运行也占名额 |
| `workflow.workspaceMode` | `"shared"` | 工作区写入模式；`shared` 表示执行者直接写入已绑定的 Git 根目录 |

## 默认供应商

`credentialRef` 仅显示引用字符串（不读取环境变量，不展开密钥）。

| providerId | 名称 | baseUrl | 协议 | 凭据引用（不展开） | 超时（秒） | 启用 |
|---|---|---|---|---|---|---|
| `deepseek` | DeepSeek | https://api.deepseek.com | `chat_completions` | `env:DEEPSEEK_API_KEY` | 120 | 是 |

## 默认模型能力

| modelId | providerId | 上下文窗口 | 最大输出 | thinking | 默认 effort | 工具调用 | 图片 | 缓存用量 |
|---|---|---|---|---|---|---|---|---|
| `deepseek-chat` | `deepseek` | 128000 | 8192 | 否 | `high` | 是 | 否 | 是 |
| `deepseek-flash` | `deepseek` | 1000000 | 65536 | 是 | `high` | 是 | 否 | 是 |

## 与手写配置文档的覆盖对照

`docs/reference/configuration.md` 的配置表共解析出 27 个配置键：24 个由 `settings` 默认值覆盖，3 个为固定行为/由请求决定的约定（未持久化为 `settings` 表项）。

| 配置键 | 文档默认 | 是否在 `settings` 中 | 说明 |
|---|---|---|---|
| `workflow.activeLimit` | 1 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：1 |
| `workflow.workspaceMode` | shared | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：shared |
| `run.limits` | {"maxTopics":10,"maxSubAgents":3} | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：{"maxTopics":10,"maxSubAgents":3} |
| `discussion.maxRounds` | 1 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：1 |
| `discussion.allowInterruption` | false | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：false |
| `proposals.count` | 1～3 | 否 | 每批 1～3 个方案，由主持人按批决定，不作为持久化设置项 |
| `documents.editable` | false | 否 | 需求与设计全文固定只读（`false`），无编辑入口 |
| `plan.requireConfirmation` | false | 否 | 有效任务图生成 `task.md` 后直接派工（`false`），无用户确认步骤 |
| `scheduler.maxWorkers` | 3 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：3 |
| `scheduler.replyReminderSec` | 90 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：90 |
| `shell.policy` | ask | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：ask |
| `shell.terminal` | auto | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：auto |
| `shell.timeoutSec` | 120 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：120 |
| `model.provider` | deepseek | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：deepseek |
| `model.protocol` | chat_completions | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：chat_completions |
| `model.id` | deepseek-flash / high | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：deepseek-flash / high |
| `model.effort` | deepseek-flash / high | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：deepseek-flash / high |
| `context.triggerRatio` | 0.80 / 0.16 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：0.80 / 0.16 |
| `context.retainRatio` | 0.80 / 0.16 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：0.80 / 0.16 |
| `logging.level` | info | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：info |
| `logging.retentionDays` | 14 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：14 |
| `history.retention` | permanent | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：permanent |
| `history.pageSize` | 20 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：20 |
| `history.timelinePageSize` | 50 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：50 |
| `history.checkpointInterval` | 200 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：200 |
| `history.diffMaxBytes` | 2097152 | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：2097152 |
| `ui.autoFollow` | true | 是 | 默认值取自全新数据目录的 `listSettings()`；文档默认：true |

> `settings` 表中的全部键均已在 `docs/reference/configuration.md` 的配置表中出现。

---

来源：`packages/storage/src/store.ts`（`Store.seedDefaults` 种子默认值）与 `docs/reference/configuration.md`（配置项对照）；再生成命令：pnpm docs:generate；请勿手工编辑。

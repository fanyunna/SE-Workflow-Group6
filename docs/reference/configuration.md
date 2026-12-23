---
title: "设置与默认行为"
kind: reference
status: decided
summary: "设置项区分用户已经确认的约束和初版默认值。运行开始后固定模型、议题上限和角色快照，Shell 授权可实时撤销。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　reference

# 设置与默认行为

设置项区分用户已经确认的约束和初版默认值。运行开始后固定模型、议题上限和角色快照，Shell 授权可实时撤销。

| 配置 | 默认 | 调整范围与生效时机 |
|---|---|---|
| workflow.activeLimit | 1 | 全应用固定，包含等待和暂停 |
| workflow.workspaceMode | shared | 直接写入已绑定 Git 根，固定 |
| discussion.maxRounds | 3 | 启动前输入正整数，按题计数 |
| discussion.allowInterruption | false | 固定，限主持人提交的裁决 |
| proposals.count | 1～3 | 每版由主持人决定 |
| documents.editable | false | 需求和设计均固定只读 |
| plan.requireConfirmation | false | 固定，生成 task.md 后自动排程 |
| scheduler.maxWorkers | 3 | 默认值，受依赖和冲突影响 |
| scheduler.replyReminderSec | 90 | 默认值，超时提示协调者，不自动授权 |
| shell.policy | ask | 当前运行可改 allow_all，重启复位 |
| shell.timeoutSec | 120 | 普通命令默认值，审批前显示实际值 |
| model.provider | deepseek | 用户可添加供应商，角色可覆盖 |
| model.protocol | chat_completions | 另支持 responses |
| model.id / effort | deepseek-flash / high | 按模型能力调整 |
| context.triggerRatio / retainRatio | 0.80 / 0.16 | 每个模型按独立窗口计算，保留比例小于触发比例 |
| logging.level | info | debug 仍脱敏 |
| logging.retentionDays | 14 | 默认值，与运行历史分开 |
| history.retention | permanent | 运行记录长期保留，首版不提供自动清除 |
| history.pageSize | 20 | 列表每页条数，上限 100 |
| history.timelinePageSize | 50 | 按事件序号分页，上限 100 |
| history.checkpointInterval | 200 | 每 200 条事件及阶段切换时建立视图检查点 |
| history.diffMaxBytes | 2097152 | 每个文本文件每版的差异材料上限 |
| ui.autoFollow | true | 用户回看历史或手动选择节点时暂停跟随 |

## 变更规则

设置变更先校验再保存。工作区真实路径、模板和供应商配置的改变不得静默替换活动运行的依赖。凭据失效时允许更新同一引用后继续。模型不可用时显示原路由和失败原因，需明确切换并建立新会话边界，保留原有上下文摘要和业务决定。缺失必需能力时不允许切换。

“全部批准”在运行顶部持续显示，并可通过同一位置关闭。处于暂停或等待中的运行不释放全局运行名额。用户可切换查看其他工作区，但创建新运行时应提示返回活动运行。

---
title: "工作流状态与人工交互"
kind: subsystem
status: decided
summary: "主状态描述运行生命周期，阶段标记决定下一项业务工作，节点实例保留历次循环。三个维度独立保存。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　subsystem

# 工作流状态与人工交互

主状态描述运行生命周期，阶段标记决定下一项业务工作，节点实例保留历次循环。三个维度独立保存。

## 生命周期

`active` 有可执行步骤。`waiting` 所有剩余步骤都在等用户输入、审批或外部恢复。`pausing` 拒绝新副作用并等待已有动作停止。`paused` 已保存游标。`recovering` 正在核对中断现场。`cancelling` 正在收尾。六种状态都占据全局唯一名额。`completed`、`cancelled`、`failed` 为终态。可重试故障置 paused 并附 reason，failed 只用于不可恢复且已收尾的情形。终态只能新建运行，不能将旧审查答案注入新运行。

一个任务等审批时，其他不冲突任务可继续。此时运行仍为 active，待办数量由 pendingInteractions 派生。无任务可继续才转 waiting。一个运行只能有一个业务表单，可以并存多个 Shell 审批请求。

## 业务状态表

| 当前阶段 | 通过条件或输入 | 后继与写入 |
|---|---|---|
| preflight | Git 有效、全局名额可得、配置可用 | 事务创建运行，完成基线后进入 clarify |
| clarify | 主持人 ask_user（key 唯一；clarify 与 propose 发布首批方案前均可多轮追问），用户按 questionId 回答 | 至少一条有效答复后可进入 propose；发布首批方案后不能再追加澄清问题 |
| propose | 主持人发布 1～3 个方案（可带 `recommendation` 推荐理由） | 保存批次、推荐理由（`recommended=true`）与对应正文，进入 choose |
| choose | feedback 或 select，仅限开放批次 | 前者关闭批次并回到 propose，后者锁定方案进入 roster |
| roster | 选择或新建角色并提交议题列表 | 初次建 thread，再次沿用原 threadId，进入 open_topic |
| open_topic | 主持人指定本题成员和顺序（仅限本届 cycle 成员 `memberIds`） | 冻结当轮名单、round=1、cursor=0，进入 speak |
| speak | 当前席位完整提交公开发言 | cursor 加一，尚有成员则继续，全员完成进入 summarize_round |
| summarize_round | 主持人提交共识、分歧、收敛结果 | 收敛进入 next_topic，未收敛且 round 小于上限则加一并进入 speak，否则进入 decide |
| decide | 用户提交当前议题选项或文本 | 保存不可变决定，进入 next_topic |
| next_topic | 检查待议题列表 | 有题进入 open_topic，无题进入 requirements |
| requirements | 主持人完成完整正文并发布 | 绑定版本进入 review_req |
| review_req | 审查者提交问题数组 | 空数组放行至 design，否则进入 resolve_req |
| resolve_req | 用户提交选中项、补充项或显式全部忽略 | 有处理项则回 roster，原 thread 新增复议批次。全部忽略则放行至 design |
| design | 设计 Agent 完成并发布全文 | 记录上游版本，直接 plan |
| plan | 编排器提交可执行图，task.md 发布成功 | 自动进入 execute，无人工确认 |
| execute | 处理派工、澄清、审批、执行与交接；审批与任务版本/负责人绑定；Shell 越界写入冻结任务并通知编排器，改写规格路径以 `DOC_DRIFT` 暂停核对 | 全部任务成功后进入 summarize_execution，阻塞或失败则保留在本阶段处置 |
| summarize_execution | 编排器只读汇总（执行总结注入代码审查上下文） | 计算本次变更集版本，进入 review_code |
| review_code | 审查者提交与变更集匹配的意见 | 无问题进入 deliver，有问题进入 resolve_code |
| resolve_code | 提交问题或显式全部忽略 | 需修复回 plan 创建增量图，否则 deliver |
| deliver | 审查对象仍对应最新文件，所有副作用已结束 | 输出清单，标记 completed，释放全局名额 |

命名以表内英文为准。UI 可将相邻阶段聚合成一个画布节点。流程图里绕回的边创建新 attempt，保留旧节点输出。任何模板、工具或自由文本均无权任意设置下一个阶段。

## 请求消费规则

1. 所有交互有 requestId、runId、kind、subjectId、version、openedAt、state。回答时校验该对象版本和归属，不用无关 SSE 的序号判定失效。
2. 决策文本去除首尾空白后必须非空。方案必须明确 select 或 feedback，两种动作不能合并。审查中空选择加空补充不等价于忽略，需显式 ignore_all。
3. 同一请求的第一次有效回答落事务并追加事件。幂等按 `METHOD + 实际请求路径` 与请求体哈希记录：同键同体重放前次结果，同键异体返回 409 `IDEMPOTENCY_CONFLICT`，不同键同体重新执行，同键同体用于不同资源不会跨资源重放；失败（如存储不可用 503）不缓存结果，恢复后可重试。其他页面同步禁用表单。
4. 待办不因断开浏览器自动通过。暂停时可查看，恢复后按对象版本重开。取消后全部待办失效。
5. 禁止常规讨论插话。用户可暂停或取消，不存在可将随意文本注入讨论的通用路由。

## 恢复游标

保存 phase、nodeId、attemptId、threadId、topicId、round、speakerCursor、最新输入序号、待办、任务版本、未确认操作和最近检查点。正常刷新只恢复视图。进程异常退出后先恢复唯一运行：已批准但未启动的审批退回 `pending` 重新审批（不标 `unknown`）；已启动且无结束证据的命令标 `unknown` 并暂停运行，保留差异现场；再检查工作区身份、文件漂移和未完成命令。发言只在消息完整落库后推进席位，残缺文本保留标记再从当前席位重试。命令执行结果未知时不得自动重发。

## 审批与任务版本

- 审批发起时固化 `taskId`、`taskRevision`、`agentId`、命令、目录与环境指纹；用户决定时与命令真正启动前（含等锁后）都复核任务版本与负责人。
- `revise_task` 或改派使该任务 `pending`/`granted` 的旧审批变为 `stale`，取消未启动的命令与 outbox，并向原工具调用回传 `TASK_REVISION_CHANGED`；旧负责人无法继续写文件或执行命令。
- 关闭全部批准（`ask`）：`auto`/`all_for_run` 且尚未启动的审批退回 `pending`（取消对应 pending 命令/outbox 并重新发出待批），已启动的自动批准命令请求停止；逐条 `once` 授权不受影响；等锁中的命令启动前再次复核授权。
- 当前运行只能有一个业务表单，可并存多个 Shell 审批；存储只读/满/忙/IO 错误统一返回 503 `UNAVAILABLE`，不假成功，也不缓存幂等失败。
- 运行保护：上下文预算 `B ≤ 0` 时不发送模型请求，以 `MODEL_OVERFLOW` 暂停；Shell 改写任务写入范围外文件时任务冻结 `blocked` 并通知编排器；改写已发布规格路径时暂停并提示 `DOC_DRIFT`，保留现场供核对。

暂停先冻结新模型请求与工具，取消未完成模型流。已有文件操作到边界后记录结果，长命令可等待或请求停止。取消运行停止调度、撤销审批，等已知子进程退出或把未确认进程置于待核对状态。不得把仍有未知写入的目录立即移交给下一次自动运行。

## 状态与历史之间的约束

每次生命周期变更都要在事务内关闭旧时间区间、写入新状态和事件。完成、失败或取消要记录最后阶段、停止原因、最终序号和可用的变更集。只读历史请求不走命令处理器，切换记录不能抢占名额。等待、暂停和恢复状态只可通过活动运行入口继续。具体行为见[历史与回放](history.md)。

---

继续阅读　[命令与事件](../../docs/reference/api.md)　·　[讨论细则](../../docs/subsystems/discussion.md)

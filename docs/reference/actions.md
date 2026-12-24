---
title: "工作流工具参数与事件示例"
kind: reference
status: decided
summary: "普通对话与长篇文档保留在文本块中。工具参数承载有类型的动作与引用。下列为约束和样例；工具定义从同一份 Schema 导出，完整目录见生成的工具目录。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　reference

# 工作流工具参数与事件示例

普通对话与长篇文档保留在文本块中。工具参数承载有类型的动作与引用。下列为约束和样例；实现已从同一份 `TOOL_INPUT_SCHEMAS`/`TOOL_REGISTRY` 导出两种模型协议的工具定义，完整目录见[生成的工具目录](generated/tools.md)，权限与审批约定见[工具目录](tools.md)。

## 通用封装

调用上下文由服务端补齐 runId、sessionId、actorId、role、phase、attemptId、callId、taskRevision 和 resourceVersion。模型不允许替换这些字段。每条调用成功后返回业务 ID、版本、状态及简短提示。动作挂起时持久化调用和等待对象，直到用户提交再回传匹配结果。任何请求必须属于当前会话、开放的阶段与仍有效的对象版本。

| 工具名 | 模型提交的字段 | 核对及输出 |
|---|---|---|
| ask_user | questions，每项含 key、prompt、kind、options、required | key 唯一，选项适配题型；可在 `clarify` 或 `propose` **发布首批方案前**调用，支持多轮追问。返回用户答复与 decisionId |
| present_proposals | items，每项含 id、title、blockId、可选 recommendation（推荐理由） | 1～3 项，正文已完成；保存推荐理由并置 `recommended=true`，返回批次选择或反馈 |
| create_discussion_role | name、responsibility、focus、reason | 生成运行内只读角色，限制同名与长度 |
| select_participants | roleRefs、agenda。复议单题默认绑定本批全部问题，多题逐项填写 issueRefs，完整覆盖且不重复。可选顶层 issueRefs 须与本批一致 | 模板和临时角色解析为稳定实例，返回 threadId、cycleId |
| open_topic | agendaItem、question、orderedAgentIds | 名单非空、无重复、属于本届成员。引擎创建席位 |
| finish_round | consensus、openIssues、outcome、nextOrder | 必须全席位完成，数值轮次由引擎维护。达到上限不可继续 |
| request_decision | question、options（2～4 项）、recommendation、evidenceRefs | 保留自由裁决入口，仅能在主持人的待裁决步骤调用；evidenceRefs 可选保留 |
| publish_artifact | kind、blockIds、baseVersion、sourceRefs | 后端核对作者、顺序和来源：`sourceRefs` 必须能解析为正文块、产物版本、任务消息或用户决定，并随版本记录；返回不可变版本 |
| submit_review | subjectVersion、issues | 每项包含位置、问题、影响、依据、建议和等级。合法空数组才自动放行 |
| submit_task_plan | tasks、dependencies、explanationBlockId | 校验任务身份、负责人（仅 orchestrator 或执行者）与 DAG，原子更新图版本与发布意图 |
| revise_task | taskId、expectedRevision、changes、reason | 权限/范围/负责人变更先终止旧租约与旧审批，产生待确认新版 |
| send_message | to、kind、body、replyTo、requiresReply、refs、可选 taskId | 同运行父子关系；执行者只能关联自己的任务（省略 taskId 按当前任务处理，填他人 taskId 返回 `TOOL_FORBIDDEN`），返回 messageId 和收件序号 |
| ack_assignment | assignmentMessageId、understoodScope、handoff | 当前修订匹配；负责人（执行者或编排器）可确认，业务确认与阅读回执分开 |
| handoff | changedPaths、summary、remaining、refs | 写入实际清单另由服务端采集，未结束的命令阻止成功交接；负责人可为执行者或编排器 |
| read_image | path | 仅返回图片元数据（路径、大小、MIME），不向模型传输原始像素；扩展名限 png/jpg/jpeg/webp/gif |

### 例一　第三轮未收敛

```json
{
  "name": "finish_round",
  "arguments": {
    "consensus": ["同一时段只允许一条获批记录"],
    "openIssues": ["待审批是否暂时锁定时段"],
    "outcome": "continue",
    "nextOrder": ["manager", "student"]
  }
}
```

即使主持人建议继续，第三轮达到限制后返回 DECISION_REQUIRED，状态进入 decide。系统只允许主持人提交争议说明和 request_decision。用户回答后在同一事务保存决定、关闭交互并进入 next_topic。

### 例二　审查问题

```json
{
  "name": "submit_review",
  "arguments": {
    "subjectVersion": "requirements-v1",
    "issues": [{
      "location": "REQ-02",
      "title": "没有界定超时后的通知对象",
      "impact": "申请人无法安排后续实验",
      "evidence": "REQ-02 仅定义管理员处理期限",
      "suggestion": "明确是否同时通知申请人和管理员",
      "severity": "medium"
    }]
  }
}
```

后端为每项生成 issueId。回答以 issueId 为准，不能依赖用户排序后的位置。

> 可见性：非发言者的 assistant 正文（主持人开场/轮次总结、编排器执行总结、设计/审查/执行角色的分析）作为 **public** 过程摘要（`analysis`）进入节点详情、对话与时间线；协议私有的 reasoning 只留在会话私有字段，不进入事件或公开轨迹。`open_topic` 的 `orderedAgentIds` 与 `finish_round` 的 `nextOrder` 只允许本届 cycle 成员（`cycles.member_ids_json`）。

### 例三　执行者请求变更范围

```json
{
  "name": "send_message",
  "arguments": {
    "to": "orchestrator",
    "kind": "blocked",
    "body": "T3 需要新的状态字段，当前只允许编辑日历组件，请指派共享类型维护者。",
    "replyTo": "M-12",
    "requiresReply": true,
    "refs": ["src/shared/booking.ts"]
  }
}
```

执行者进入待回复，编排器收到任务事件后可答复、增派或改派。普通答复不改变写入范围。引用文件也须经过相同权限检查。执行者发送消息时只能关联自己的任务（上例省略 `taskId` 时按当前活动任务处理）；挂到其他负责人的 taskId 会被拒绝（`TOOL_FORBIDDEN`），不能借此冻结或干预他人任务。

## 模型提示词装配示例

主持人使用的阶段指引可写为“你负责把用户决定落实为清晰条款。本轮先复述未决问题，只点名有直接证据或受影响的成员。引用已确定的决定编号。公开总结写清共识、分歧和影响，达到上限时请求用户决定。”

执行者使用的阶段指引可写为“先核对任务版本、可写路径和交接目标。发现共享接口缺失时向编排器发信。没有新的任务确认前保持原范围。完成后区分真实改动、命令结果和未验证事项。”

提示词只帮助模型选择正确动作。授权、轮次、提交与恢复仍由后端规则执行。

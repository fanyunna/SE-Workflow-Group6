---
title: "workflow · 业务流程"
kind: package-reference
status: decided
summary: "根据阶段、对象版本和输入计算下一状态、持久化事件及待执行意图，保留复议和修复批次。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# workflow · 业务流程

根据阶段、对象版本和输入计算下一状态、持久化事件及待执行意图，保留复议和修复批次。

## 依赖与可见范围

依赖领域端口而非 HTTP 或进程 API。主动提问、方案反馈、审查和裁决必须走不同动作。

## 失败与限制

过期表单返回冲突，非法跨阶段调用不能改变状态。发布文档失败保留原版本。

## 验证

A03、A06～A09、A13。模拟不收敛和两类返工，检查唯一运行身份。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/workflow.md) · [验收矩阵](../../docs/development/acceptance.md)

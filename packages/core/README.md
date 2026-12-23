---
title: "core · Agent 循环"
kind: package-reference
status: decided
summary: "createSession 初始化身份快照，runTurn 接收有序消息并生成文本和工具请求，cancel 阻止新步骤。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# core · Agent 循环

createSession 初始化身份快照，runTurn 接收有序消息并生成文本和工具请求，cancel 阻止新步骤。

## 依赖与可见范围

依赖注入模型、工具、上下文、时钟及会话端口。每个 Agent 有独立的调用计数。

## 失败与限制

流式中断保留部分文字而不推进发言游标，调用已执行时从持久化结果恢复。

## 验证

A05、A17。重放中途断流的工具组，校验没有重复调用。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/runtime.md) · [验收矩阵](../../docs/development/acceptance.md)

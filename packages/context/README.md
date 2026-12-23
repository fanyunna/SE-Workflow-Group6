---
title: "context · 上下文与压缩"
kind: package-reference
status: decided
summary: "buildContext 装配固定决策、公开发言、定向收件和当前角色可见历史。compact 生成压缩检查点。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# context · 上下文与压缩

buildContext 装配固定决策、公开发言、定向收件和当前角色可见历史。compact 生成压缩检查点。

## 依赖与可见范围

读取会话和预算端口，默认阈值 0.80，近期保留目标 0.16。模型检查点与用户历史分开。

## 失败与限制

预算不足先裁剪再摘要，失败沿用原检查点。禁止删除用户决定和拆开工具调用对。

## 验证

A18、A27。压缩后核对原始公开发言和历史版本仍能访问。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/runtime.md) · [验收矩阵](../../docs/development/acceptance.md)

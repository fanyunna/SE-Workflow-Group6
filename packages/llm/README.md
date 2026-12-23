---
title: "llm · 模型适配"
kind: package-reference
status: decided
summary: "按运行冻结的路由把 Chat Completions 和 Responses 归一成正文增量、工具参数、用量及结束事件。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# llm · 模型适配

按运行冻结的路由把 Chat Completions 和 Responses 归一成正文增量、工具参数、用量及结束事件。

## 依赖与可见范围

输入来自 context，凭据按供应商引用取用，私有回传字段只供本会话。

## 失败与限制

截断或未闭合调用不下发。鉴权失败提示设置，不能自动切换供应商。

## 验证

A17。用两组录制的脱敏流对照相同的工具调用和正文。

[能力包索引](../README.md) · [相关规范](../../docs/reference/providers.md) · [验收矩阵](../../docs/development/acceptance.md)

---
title: "tools · 受控工具"
kind: package-reference
status: decided
summary: "根据 Agent 身份与阶段暴露读取、编辑、Shell 和协作工具。执行前二次校验权限及参数。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# tools · 受控工具

根据 Agent 身份与阶段暴露读取、编辑、Shell 和协作工具。执行前二次校验权限及参数。

## 依赖与可见范围

通过 workspace 访问路径，通过 interaction 取得授权，通过 team 投递定向消息。

## 失败与限制

每项工具结果与调用 ID 对应。Shell 结果未知时禁止自动重发，读取错误不能升级成命令权限。

## 验证

A14～A16、A24。覆盖拒绝、改派、互斥和中断。

[能力包索引](../README.md) · [相关规范](../../docs/reference/tools.md) · [验收矩阵](../../docs/development/acceptance.md)

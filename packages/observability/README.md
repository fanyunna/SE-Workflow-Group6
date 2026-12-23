---
title: "observability · 诊断记录"
kind: package-reference
status: decided
summary: "将 runId、nodeId、taskId 和调用 ID 注入 tslog，统一处理级别、脱敏和轮转。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# observability · 诊断记录

将 runId、nodeId、taskId 和调用 ID 注入 tslog，统一处理级别、脱敏和轮转。

## 依赖与可见范围

接收业务事件的受限副本，不持有业务事实或运行生命周期。调试级别仍屏蔽密钥。

## 失败与限制

日志写入故障标明诊断降级，不能清除业务记录。日志默认保留 14 天。

## 验证

A21、A28。轮转日志后仍能查看命令结果与旧产物。

[能力包索引](../README.md) · [相关规范](../../docs/reference/persistence.md) · [验收矩阵](../../docs/development/acceptance.md)

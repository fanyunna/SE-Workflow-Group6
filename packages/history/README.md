---
title: "history · 运行历史"
kind: package-reference
status: decided
summary: "listRuns 按工作区与时间分页，readAt 在目标序号构建只读视图，timeline 返回有序事件。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# history · 运行历史

listRuns 按工作区与时间分页，readAt 在目标序号构建只读视图，timeline 返回有序事件。

## 依赖与可见范围

只持有只读数据库和对象读取端口。使用检查点与不可变版本，不装配工具注册表、文件写入、凭据或调度器。

## 失败与限制

找不到原目录仍能回看。事件断档返回可定位的缺失范围，不能使用后续版本代替。

## 验证

A25～A29。回放旧运行前后对比 outbox 和工具执行计数，应完全相同。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/history.md) · [验收矩阵](../../docs/development/acceptance.md)

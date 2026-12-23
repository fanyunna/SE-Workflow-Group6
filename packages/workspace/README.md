---
title: "workspace · 工作区与基线"
kind: package-reference
status: decided
summary: "bind 校验 Git 根，baseline 记录工作树，lockPaths 申请范围，scanChanges 固定变更集。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# workspace · 工作区与基线

bind 校验 Git 根，baseline 记录工作树，lockPaths 申请范围，scanChanges 固定变更集。

## 依赖与可见范围

使用真实路径、文件版本和任务租约。用户改动以运行前工作树为基准，不创建执行副本。

## 失败与限制

外部写入令读取凭据失效。取消不覆盖文件，终态扫描失败明确保留上次检查点。

## 验证

A01、A11、A23、A28。检查空仓库、已有修改和移走后的历史。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/execution.md) · [验收矩阵](../../docs/development/acceptance.md)

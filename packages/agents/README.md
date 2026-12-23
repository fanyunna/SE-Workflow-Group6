---
title: "agents · 岗位和角色库"
kind: package-reference
status: decided
summary: "内置主持、审查、设计、编排和执行策略，按模板修订实例化讨论成员。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# agents · 岗位和角色库

内置主持、审查、设计、编排和执行策略，按模板修订实例化讨论成员。

## 依赖与可见范围

模型覆盖通过配置端口解析。临时角色只在当前运行可见，模板文本无授权能力。

## 失败与限制

重复角色引用合并。模板更新不追溯改变已开会的成员或历史身份。

## 验证

A04、A14。创建缺失岗位并尝试越权，确认仍为只读。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/discussion.md) · [验收矩阵](../../docs/development/acceptance.md)

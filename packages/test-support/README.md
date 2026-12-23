---
title: "test-support · 测试支持"
kind: package-reference
status: decided
summary: "提供可控时钟、临时工作树、协议夹具和失败注入，覆盖恢复、审批和历史查询。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# test-support · 测试支持

提供可控时钟、临时工作树、协议夹具和失败注入，覆盖恢复、审批和历史查询。

## 依赖与可见范围

仅被测试入口加载。夹具使用合成数据，不注入真实用户目录、真实凭据或可执行模型后备。

## 失败与限制

测试结束只清理由夹具创建的临时资源。构造失败中止用例，不回退到真实供应商。

## 验证

A16、A17、A26、A30。验证夹具可重复运行、时间确定和导入边界。

[能力包索引](../README.md) · [相关规范](../../docs/development/acceptance.md) · [验收矩阵](../../docs/development/acceptance.md)

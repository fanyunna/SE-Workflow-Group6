---
title: "storage · 本机数据"
kind: package-reference
status: decided
summary: "提供事务、运行版本、事件排序、内容寻址、迁移及凭据引用。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# storage · 本机数据

提供事务、运行版本、事件排序、内容寻址、迁移及凭据引用。

## 依赖与可见范围

工作区数据与平台 SQLite 分离。每次提交事件与业务行共享事务，副作用在事务结束后启动。

## 失败与限制

磁盘不可写停止派工，迁移前保留一致备份。不可对仍有历史引用的对象做清理。

## 验证

A02、A16、A21、A25。并发创建、异常重启及缺对象时核对恢复行为。

[能力包索引](../README.md) · [相关规范](../../docs/reference/persistence.md) · [验收矩阵](../../docs/development/acceptance.md)

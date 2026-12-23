---
title: "interaction · 表单与审批"
kind: package-reference
status: decided
summary: "createQuestion 打开业务表单，resolve 消费一次性回答，requestApproval 固化命令指纹。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# interaction · 表单与审批

createQuestion 打开业务表单，resolve 消费一次性回答，requestApproval 固化命令指纹。

## 依赖与可见范围

运行中最多一个业务表单与多条命令审批。用户输入绑定当前对象版本，模型只收到处置结果。

## 失败与限制

失效和断线均不可默认批准。撤销全部批准时复核未开始的命令，暂停不能释放运行名额。

## 验证

A02、A15、A29。双标签页竞争同一审批，历史界面不得消费请求。

[能力包索引](../README.md) · [相关规范](../../docs/reference/tools.md) · [验收矩阵](../../docs/development/acceptance.md)

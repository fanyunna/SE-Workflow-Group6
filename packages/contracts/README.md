---
title: "contracts · 协议契约"
kind: package-reference
status: decided
summary: "Command、Event 和查询返回值统一带运行标识和版本，公开结构仅暴露浏览器所需字段。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# contracts · 协议契约

Command、Event 和查询返回值统一带运行标识和版本，公开结构仅暴露浏览器所需字段。

## 依赖与可见范围

服务端校验、客户端解码和测试夹具共用纯 Schema，严禁导入数据库模型和文件系统。

## 失败与限制

版本不兼容时只读显示受支持字段，未知动作一律拒绝。

## 验证

A03、A22。构造旧版本事件和字段错误，断言不会生成业务请求。

[能力包索引](../README.md) · [相关规范](../../docs/reference/api.md) · [验收矩阵](../../docs/development/acceptance.md)

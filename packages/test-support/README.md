---
title: "test-support · 测试支持"
kind: package-reference
status: decided
summary: "提供可控时钟、临时工作树、协议夹具和失败注入，覆盖恢复、审批和历史查询。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# test-support · 测试支持

提供可控时钟、临时工作树、协议夹具和失败注入，覆盖恢复、审批和历史查询。

## 实现位置与公开出口

- 实现：`src/fake-adapter.ts`（`FakeLlmAdapter`/`createFakeProvider`/`trailingToolName`，按脚本回放文本分块、工具调用、失败/重试、usage、中止）、`src/fixtures.ts`（`validRequirementsMarkdown`/`validDesignMarkdown`/`validTaskMarkdown`）、`src/fs.ts`（`makeTempDir`/`removeTempDir`/`makeTempGitRepo`）、`src/sanitize.ts`（`sanitize`/`sanitizePreview`，复用 `@se-workflow/llm` 脱敏规则）、`src/index.ts`。
- 公开出口：`@se-workflow/test-support`（`src/index.ts`）；仅用于测试与本地演练，不进入生产服务端路径。
- 依赖：`@se-workflow/contracts`、`@se-workflow/llm`、`isomorphic-git` 与 Node 内置；不导入 `@se-workflow/agents`，避免业务耦合/环。
- 调用方：`tests/integration/helpers.ts`（`FakeLlmAdapter` + `startTestApp`）、`tests/integration/*.spec.ts`、`tests/recovery/*.spec.ts`、各包测试。
- 设计契约差异：设计中的“可控时钟”由 `openStore({ clock })`/测试注入的 `Clock` 或真实短超时实现，本包不单独导出时钟类；`FakeLlmAdapter` 额外支持 `reasoning`、`response` 可省略（fail-only step）、`fallback` 可为 `FakeStep`、`requests` 详细记录与 `snapshotRemaining()`。

## 依赖与可见范围

仅被测试入口加载。夹具使用合成数据，不注入真实用户目录、真实凭据或可执行模型后备。`makeTempDir`/`makeTempGitRepo` 只写 `os.tmpdir()`（或调用方传入目录），结束由 `removeTempDir`/测试清理；`makeTempGitRepo` 默认初始提交，`{commit:false}` 用于空仓库场景（A01）；不依赖系统 git 读取元数据（读元数据用 isomorphic-git；`git init` 场景经 Shell 执行）。

## 失败与限制

测试结束只清理由夹具创建的临时资源。构造失败中止用例，不回退到真实供应商。实现细节：无匹配 step 且无 `fallback` 抛/发 `FAKE_SCRIPT_EXHAUSTED`（含 role/phase/请求 id 等定位信息）；`when.index` 是适配器生命周期内 `stream` 调用序号（失败/重试也计数）；`fail` 先发 `afterText` 再发 error，且不消耗正常响应次数；`FakeLlmAdapter` 不访问网络；`makeTempGitRepo` 拒绝绝对路径或含 `..` 的文件路径。

## 测试入口

- `packages/test-support/tests/fake-adapter.spec.ts`（when 匹配、times/fail/fallback、响应事件形状与请求记录、signal、reset）、`fixtures.spec.ts`（三份文档夹具的章节/编号/映射自洽、确定性、临时目录与 Git 仓库、sanitize）。
- 端到端使用：`tests/integration/golden-path.spec.ts`、`tests/integration/{approvals,history,rework}.spec.ts`、`tests/recovery/restart.spec.ts`。
- 运行：`./node_modules/.bin/vitest run packages/test-support`；验收映射：A01、A05、A10、A16、A17、A21、A26。

## 验证

A16、A17、A26、A30。验证夹具可重复运行、时间确定和导入边界。

[能力包索引](../README.md) · [相关规范](../../docs/development/acceptance.md) · [验收矩阵](../../docs/development/acceptance.md)

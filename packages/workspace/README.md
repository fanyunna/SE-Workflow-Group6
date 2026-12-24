---
title: "workspace · 工作区与基线"
kind: package-reference
status: decided
summary: "bind 校验 Git 根，baseline 记录工作树，lockPaths 申请范围，scanChanges 固定变更集。"
---

[文档首页](../../README.md)　/　[完整目录](../../docs/README.md)　/　package-reference

# workspace · 工作区与基线

bind 校验 Git 根，baseline 记录工作树，lockPaths 申请范围，scanChanges 固定变更集。

## 实现位置与公开出口

- 实现：`src/path.ts`（`resolveWorkspacePath`/`requireWorkspacePath`、保护/敏感/规格规则、`pathsOverlap`/`scopesConflict`/`canGrantLeases`）、`src/git.ts`（`findGitRoot`/`inspectGit`/`readGitStatus`/`buildInitCommand`）、`src/baseline.ts`（`captureBaseline`/`scanChanges`/`computeWorktreeHash`）、`src/files.ts`（读取/列目录/搜索、原子写、`editFile`/`createFile`/`overwriteFile`、`previewEdits`/`commitEdits`/`applyEdits`、`createDirectory`/`movePath`/`deletePath`）、`src/credentials.ts`、`src/shell.ts`（`runShellCommand`/`buildShellEnv`/`isForbiddenEnvName`/`shellEnvDigest`）、`src/diff.ts`、`src/fsutil.ts`、`src/glob.ts`、`src/errors.ts`。
- 公开出口：`@se-workflow/workspace`（`src/index.ts` 重导出全部模块）；设计中的 `bind`/`baseline`/`lockPaths`/`scanChanges` 对应 `inspectGit`、`captureBaseline`、`scopesConflict`/`canGrantLeases`（team 同规则）与 `scanChanges`。
- 依赖：`@se-workflow/contracts`、`isomorphic-git`、Node 内置（`fs`/`path`/`crypto`/`child_process`）；不访问 SQLite、HTTP、React 或模型。
- 调用方：`apps/server/src/tool-exec.ts`（文件/命令工具执行、基线/扫描、凭据与租约）、`routes.ts`（绑定/解绑/Git 检查）、`runtime.ts`、`packages/tools`（工具元数据描述，不直接调用）。

## 依赖与可见范围

使用真实路径、文件版本和任务租约。用户改动以运行前工作树为基准，不创建执行副本。实现中所有路径读取/写入先做真实路径与越界校验（拒绝 `..`、绝对路径、悬空/越界符号链接、FIFO 等特殊文件）；受保护路径（忽略目录 ∪ 敏感文件）默认拒绝；规格路径（`docs/requirements.md`、`docs/design.md`、`task.md`、`docs/workflow/**`）默认拒绝普通写入，仅 `allowSpec:true` 的发布流程可写；敏感文件内容不进基线/差异/模型输入，仅保留路径与摘要。

## 失败与限制

外部写入令读取凭据失效。取消不覆盖文件，终态扫描失败明确保留上次检查点。实现细节：`resolveWorkspacePath` 返回结果对象，其余路径/文件/Shell 失败抛 `WorkspaceError`（`err.code` 为 contracts 的 `ErrorCode` 子集，中文消息可展示）；`atomicWriteFile` 写临时文件后 rename，`expectedHash` 不符返回 `STALE_FILE`；`editFile` 旧文本 0 次匹配 → `STALE_FILE`、多次 → `TOOL_INVALID_ARGS`；`applyEdits` 预检失败不写任何文件，提交中途失败保留已完成且不回滚；`scanChanges` 仅同摘要识别重命名，内容同时变化表现为删除+新增；仅权限位变化不单列 modified；超限/二进制/敏感标记 `truncated`/`binary`/`sensitive` 并使 `complete:false`（策略性不可审查除外）；Shell 以进程组运行，超时/取消先 SIGTERM 后 SIGKILL，无法约束 `setsid` 脱离进程组的守护进程；`backgroundProcesses` 提示 shell 退出但后台仍占用管道；Windows 通过隐藏的 cmd.exe 执行，保留命令内引号，取消和超时先用 taskkill /T /F 清理整棵进程树；工具侧审批/未知命令重放策略由 server 与 interaction 负责，本包只执行命令。命令改动归因与越界/规格漂移由 server 处理：server 在命令前后用 `scanChanges` 的签名快照比较，只把命令实际改动的文件记 `command`（既有 Agent 写入不误归因）；Shell 改写任务 `writePaths` 外文件→任务 `blocked`、记录 `outOfScope` 并通知编排器；改写已发布规格路径→暂停并提示 `DOC_DRIFT`（见 `tests/integration/runtime-guards.spec.ts`）。

## 测试入口

- `packages/workspace/tests/path.spec.ts`（路径安全、保护/敏感/规格、scope 与租约）、`packages/workspace/tests/git-baseline.spec.ts`（仓库状态、基线、变更扫描、A11/A24 凭据失效）、`packages/workspace/tests/files.spec.ts`（读取/列目录/搜索、原子写、编辑与多文件补丁、目录/移动/删除）、`packages/workspace/tests/credentials.spec.ts`、`packages/workspace/tests/shell.spec.ts`（环境过滤、超时/取消/进程组）、`packages/workspace/tests/diff.spec.ts`。
- 运行：`./node_modules/.bin/vitest run packages/workspace`；验收映射：A01、A11、A13、A14、A16、A23、A24。

## 验证

A01、A11、A23、A28。检查空仓库、已有修改和移走后的历史。

[能力包索引](../README.md) · [相关规范](../../docs/subsystems/execution.md) · [设计规格](../../docs/design.md)

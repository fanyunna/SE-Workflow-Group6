/**
 * @se-workflow/workspace 公开出口。
 *
 * 包职责：路径安全解析、受保护/敏感路径规则、Git 元数据、基线采集与变更扫描（含 diff）、
 * 原子写与编辑预检/提交、读取凭据、任务范围（scope）与锁冲突、Shell 执行器。
 * 不做 SQLite、HTTP、审批状态机或模型调用；这些由 server / tools / interaction 负责。
 *
 * 错误约定：除 `resolveWorkspacePath` 返回结果对象外，路径/文件/Shell 参数类失败抛 `WorkspaceError`
 * （`code` 为 contracts 的 ErrorCode 子集：PATH_FORBIDDEN / NOT_FOUND / STALE_FILE / TOOL_INVALID_ARGS /
 * UNSUPPORTED / WORKSPACE_CHANGED / READ_REQUIRED / INTERNAL），中文 message 可直接展示。
 */
export * from './errors.js'
export * from './path.js'
export * from './glob.js'
export * from './git.js'
export * from './diff.js'
export * from './fsutil.js'
export * from './baseline.js'
export * from './files.js'
export * from './credentials.js'
export * from './shell.js'

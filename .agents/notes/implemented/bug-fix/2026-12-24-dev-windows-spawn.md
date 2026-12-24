# Agent Note: Windows 开发服务通过 Node 直接启动

Status: implemented

## Problem

在 Windows 的 Node.js 24.24.0 上，直接对 tsx.cmd 和 vite.cmd 调用 spawn 均同步抛出 EINVAL（-4071）。第一个进程尚未启动，端口也未监听。Vite 还固定向 3088 转发请求，与[环境变量配置](../feature/2026-12-24-dotenv-project-config.md)约定不符。

## Decision

使用当前 Node 可执行文件加载 tsx 和 Vite 的包入口。启动失败时让启动器回收同伴并返回非零状态。代理只接受回环地址和数字端口。见[开发启动决定](../../../../docs/decisions/README.md)。

## Alternatives considered

启用 shell 可以直接运行已有批处理文件，但会使含空格和特殊字符的路径再次经过命令行解析，还增加需要管理的进程。直接启动 Node 避免这些问题。

## Consequences

Windows 终端会将 Ctrl+C 同时发给子进程。启动器留出 3 秒退出时间，超时后只终止尚未退出的子进程。端口冲突及其他启动错误立即触发清理。

在 Windows Node.js 24.24.0 上使用临时数据目录，pnpm dev 的 3308 直连和 5173 代理健康检查均成功。两个端口分别冲突时退出码为 1。含中文和空格的测试目录中直接调用 tsx 启动同一脚本，使用 3311 和 5187 验证代理及环境变量优先级。通过模拟 SIGINT 验证端口释放，未手动按键。

### 后续验证

依赖 Vite 包公开的可执行入口。升级依赖或改变进程模型时须复查启动和清理行为。

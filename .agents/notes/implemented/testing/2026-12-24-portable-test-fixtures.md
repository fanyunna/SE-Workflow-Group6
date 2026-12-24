# Agent Note: 精简跨平台测试夹具

Status: implemented

## Problem

工作区测试在共享初始化中创建符号链接。Windows 缺少创建文件符号链接的权限时，普通读写和路径用例也会在初始化阶段失败。Shell 用例还混用了通用行为和 POSIX 专属命令。

## Decision

链接只由需要它的用例创建。目录链接在 Windows 使用 junction，文件符号链接用例仅在 Windows 返回 `EPERM` 时跳过。通用 Shell 用例用 Node 子进程覆盖取消、超时和进程树清理，保留 POSIX 特有的信号与后台进程用例。Windows 清理规则见[重构决策记录](../../../../docs/decisions/README.md)的 D23。

## Alternatives considered

要求开发者开启 Windows 开发者模式可以运行原有文件链接夹具，但会把普通测试也绑定到系统设置。

仅保留通用 Shell 用例可以进一步减少平台分支，但会失去 POSIX 子进程忽略终止信号和 Shell 退出后后台进程仍占用输出管道的回归覆盖。

## Consequences

普通读写和越界目录检查可在未提权的 Windows 账户运行。文件符号链接检查仍需创建权限，POSIX 信号、FIFO 与执行权限位需在支持的平台验证。若平台的链接类型或终端进程模型变化，应重新验证这些用例。

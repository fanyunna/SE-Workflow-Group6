#!/usr/bin/env tsx
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

/**
 * 本地开发入口：同时启动本机服务（3088）与 Vite 开发服务器（5173，代理 /api → 3088）。
 * Ctrl+C 同时停止两个子进程。
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const bin = (name: string): string => join(root, 'node_modules', '.bin', process.platform === 'win32' ? `${name}.cmd` : name)
const children: ChildProcess[] = []
let shuttingDown = false

function shutdown(code = 0): void {
  if (shuttingDown) return
  shuttingDown = true
  for (const child of children) {
    if (!child.killed) {
      try {
        child.kill('SIGTERM')
      } catch {
        // ignore
      }
    }
  }
  setTimeout(() => process.exit(code), 300).unref()
}

function run(name: string, cmd: string, args: string[], env: NodeJS.ProcessEnv = {}): ChildProcess {
  const child = spawn(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } })
  children.push(child)
  child.on('exit', (code, signal) => {
    if (signal) return
    if (code !== 0 && !shuttingDown) {
      console.error(`[dev] ${name} 退出（code=${code}）`)
      shutdown(code ?? 1)
    }
  })
  return child
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

const port = process.env.SE_WORKFLOW_PORT ?? '3088'
console.log(`[dev] 启动本机服务（http://127.0.0.1:${port}）与 Vite（http://127.0.0.1:5173）…`)
run('server', bin('tsx'), ['apps/server/src/index.ts'], { SE_WORKFLOW_PORT: port })
if (existsSync(join(root, 'apps', 'web', 'vite.config.ts'))) {
  run('web', bin('vite'), ['--config', 'apps/web/vite.config.ts', '--host', '127.0.0.1'])
} else {
  console.warn('[dev] 未找到 apps/web/vite.config.ts，仅启动服务端')
}

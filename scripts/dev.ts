#!/usr/bin/env tsx
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { devServerPort } from './dev-port.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function viteEntry(): string {
  const require = createRequire(import.meta.url)
  const manifest = require.resolve('vite/package.json')
  const { bin } = require(manifest) as { bin: string | { vite: string } }
  return resolve(dirname(manifest), typeof bin === 'string' ? bin : bin.vite)
}

/** 同时管理两个直接启动的 Node 进程，避免 Windows 直接 spawn .cmd 抛出 EINVAL。 */
export function startDev(): void {
  const children = new Set<ChildProcess>()
  let shuttingDown = false

  function shutdown(code: number): void {
    if (shuttingDown) return
    shuttingDown = true
    process.exitCode = code
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    const stop = (signal: NodeJS.Signals) => {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill(signal)
      }
    }
    // Windows 终端会把 Ctrl+C 同时发给子进程，先让服务端自行保存游标并关闭。
    if (process.platform !== 'win32' || code !== 0) stop('SIGTERM')
    setTimeout(() => stop('SIGKILL'), 3000).unref()
  }

  const interrupt = () => shutdown(0)
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)

  function fail(name: string, error: unknown): void {
    if (shuttingDown) return
    console.error(`[dev] ${name} 启动失败：${error instanceof Error ? error.message : String(error)}`)
    shutdown(1)
  }

  function run(name: string, args: string[]): void {
    const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit' })
    children.add(child)
    child.on('error', (error) => {
      if (child.pid == null) children.delete(child)
      fail(name, error)
    })
    child.once('exit', (code, signal) => {
      children.delete(child)
      if (shuttingDown) return
      if (signal === 'SIGINT' || signal === 'SIGTERM') return shutdown(0)
      console.error(`[dev] ${name} 已退出（${signal ?? `code=${code}`}），停止开发服务`)
      shutdown(code ?? 1)
    })
  }

  let stage = '开发配置'
  try {
    const port = devServerPort()
    console.log(`[dev] 启动本机服务（http://127.0.0.1:${port}）与 Vite（http://127.0.0.1:5173）…`)
    stage = 'server'
    run(stage, ['--import', 'tsx', 'apps/server/src/index.ts'])
    stage = 'web'
    const config = 'apps/web/vite.config.ts'
    if (existsSync(join(root, config))) {
      run(stage, [viteEntry(), '--config', config, '--host', '127.0.0.1'])
    } else {
      console.warn('[dev] 未找到 apps/web/vite.config.ts，仅启动服务端')
    }
  } catch (error) {
    fail(stage, error)
  }
}

if (import.meta.main) startDev()

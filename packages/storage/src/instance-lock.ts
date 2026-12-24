import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface InstanceLock {
  path: string
  pid: number
  release(): void
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'EPERM'
  }
}

/**
 * 单实例锁：同一数据根只允许一个服务进程取得调度权。PID 已不存活的陈旧锁会被回收；
 * 无法确认时拒绝启动，禁止两个进程各自调度同一数据。
 */
export function acquireInstanceLock(dataDir: string): InstanceLock {
  mkdirSync(dataDir, { recursive: true })
  const path = join(dataDir, 'instance.lock')
  const existing = existsSync(path) ? readFileSync(path, 'utf8').trim() : ''
  if (existing) {
    const pid = Number(existing.split('\n')[0])
    if (Number.isInteger(pid) && pid !== process.pid && isAlive(pid)) {
      throw new Error(`数据目录已被进程 ${pid} 占用：${dataDir}`)
    }
  }
  const pid = process.pid
  writeFileSync(path, `${pid}\n${new Date().toISOString()}\n`, { encoding: 'utf8' })
  let released = false
  return {
    path,
    pid,
    release() {
      if (released) return
      released = true
      try {
        if (existsSync(path)) {
          const current = readFileSync(path, 'utf8').trim().split('\n')[0]
          if (Number(current) === pid) rmSync(path, { force: true })
        }
      } catch {
        // 释放失败不掩盖主流程
      }
    },
  }
}

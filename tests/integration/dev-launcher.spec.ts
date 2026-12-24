import { EventEmitter } from 'node:events'
import { isAbsolute } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { devServerPort } from '../../scripts/dev-port.js'
import { startDev } from '../../scripts/dev.js'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn }))

function fakeChild() {
  return Object.assign(new EventEmitter(), { pid: 123 as number | undefined, exitCode: null, signalCode: null, kill: vi.fn() })
}

const originalCode = process.exitCode

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('SE_WORKFLOW_PORT', undefined)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  process.exitCode = originalCode
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  spawn.mockReset()
})

it('直接启动 Node，保留独立参数、项目根目录和环境变量继承', () => {
  const server = fakeChild()
  const web = fakeChild()
  spawn.mockReturnValueOnce(server).mockReturnValueOnce(web)
  startDev()
  web.emit('exit', 1, null)
  expect(spawn).toHaveBeenCalledTimes(2)
  const [[serverExe, serverArgs, opts], [webExe, webArgs, webOpts]] = spawn.mock.calls
  expect(serverExe).toBe(process.execPath)
  expect(webExe).toBe(process.execPath)
  expect(serverArgs).toEqual(['--import', 'tsx', 'apps/server/src/index.ts'])
  expect(isAbsolute(webArgs[0])).toBe(true)
  expect(webArgs[0]).toMatch(/[/\\]vite\.js$/)
  expect(webArgs.slice(1)).toEqual(['--config', 'apps/web/vite.config.ts', '--host', '127.0.0.1'])
  expect(opts).toEqual({ cwd: process.cwd(), stdio: 'inherit' })
  expect(webOpts).toEqual(opts)
  expect(server.kill).toHaveBeenCalledWith('SIGTERM')
  expect(web.kill).not.toHaveBeenCalled()
  expect(process.exitCode).toBe(1)
})

it('第二次 spawn 同步异常时停止已启动的服务，保留错误原因', () => {
  const server = fakeChild()
  spawn.mockReturnValueOnce(server).mockImplementationOnce(() => { throw new Error('spawn EINVAL') })
  startDev()
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('web 启动失败：spawn EINVAL'))
  expect(server.kill).toHaveBeenCalledWith('SIGTERM')
  expect(process.exitCode).toBe(1)
})

it('异步启动失败后只回收实际创建的子进程，超时后强制退出', () => {
  const server = fakeChild()
  const web = fakeChild()
  server.pid = undefined
  spawn.mockReturnValueOnce(server).mockReturnValueOnce(web)
  startDev()
  server.emit('error', new Error('ENOENT'))
  expect(server.kill).not.toHaveBeenCalled()
  expect(web.kill).toHaveBeenCalledWith('SIGTERM')
  vi.advanceTimersByTime(3000)
  expect(web.kill).toHaveBeenLastCalledWith('SIGKILL')
  expect(process.exitCode).toBe(1)
})

it('Ctrl+C 正常退出，已经自行退出的子进程不会收到强制终止信号', () => {
  const server = fakeChild()
  const web = fakeChild()
  const listeners = new Set(process.listeners('SIGINT'))
  spawn.mockReturnValueOnce(server).mockReturnValueOnce(web)
  startDev()
  const interrupt = process.listeners('SIGINT').find((fn) => !listeners.has(fn))
  expect(interrupt).toBeDefined()
  interrupt!('SIGINT')
  server.emit('exit', 0, null)
  web.emit('exit', 0, null)
  vi.advanceTimersByTime(3000)
  expect(process.exitCode).toBe(0)
  expect(server.kill).not.toHaveBeenCalledWith('SIGKILL')
  expect(web.kill).not.toHaveBeenCalledWith('SIGKILL')
  expect(process.listeners('SIGINT')).not.toContain(interrupt)
})

it('开发端口默认 3088，允许指定其他端口，拒绝与 Vite 冲突或改变代理地址', () => {
  expect(devServerPort()).toBe(3088)
  vi.stubEnv('SE_WORKFLOW_PORT', '3308')
  expect(devServerPort()).toBe(3308)
  for (const port of ['0', '5173', '65536', '3088@example.org']) {
    vi.stubEnv('SE_WORKFLOW_PORT', port)
    expect(devServerPort).toThrow('SE_WORKFLOW_PORT')
  }
})

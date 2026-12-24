import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  WorkspaceError,
  buildShellEnv,
  isForbiddenEnvName,
  runShellCommand,
  shellEnvDigest,
  type ShellResult,
} from '@se-workflow/workspace'

let base: string
let root: string

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function errCode(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    if (error instanceof WorkspaceError) return error.code
    throw error
  }
  throw new Error('预期抛出 WorkspaceError，但函数正常返回')
}

function isAlive(pid: number): boolean {
  if (pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function waitDead(pid: number, timeoutMs = 2000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true
    await sleep(25)
  }
  return !isAlive(pid)
}

/** 用 `node -e` 输出内容（依赖受控环境中的 PATH）。 */
function nodeWrite(stream: 'stdout' | 'stderr', count: number, char = 'x'): string {
  return `node -e "process.${stream}.write('${char}'.repeat(${count}))"`
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'sew-ws-shell-'))
  root = path.join(base, 'root')
  fs.mkdirSync(root)
  fs.mkdirSync(path.join(root, 'sub'))
  fs.writeFileSync(path.join(root, 'src'), 'not a dir')
})

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true })
})

describe('Shell 环境构造与过滤', () => {
  it('isForbiddenEnvName 过滤 API_KEY / SECRET / TOKEN / PASSWORD / DEEPSEEK_* 等', () => {
    for (const name of [
      'DEEPSEEK_API_KEY',
      'DEEPSEEK_BASE_URL',
      'MY_API_KEY',
      'APP_SECRET_X',
      'CUSTOM_TOKEN',
      'DB_PASSWORD',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_ACCESS_KEY_ID',
      'PRIVATE_KEY',
    ]) {
      expect(isForbiddenEnvName(name), name).toBe(true)
    }
    for (const name of ['PATH', 'HOME', 'LANG', 'TERM', 'SEW_TEST_VAR', 'NODE_ENV', 'TZ', 'USER']) {
      expect(isForbiddenEnvName(name), name).toBe(false)
    }
  })

  it('buildShellEnv 只保留白名单 + 显式 env（过滤密钥）+ extraEnv（不过滤）', () => {
    const env = buildShellEnv({
      baseEnv: {
        PATH: '/usr/bin:/bin',
        HOME: '/home/tester',
        LANG: 'C.UTF-8',
        DEEPSEEK_API_KEY: 'sk-deepseek',
        NODE_OPTIONS: '--max-old-space-size=1',
        SEW_PARENT_ONLY: 'leak',
        SOME_TOKEN: 'leak-token',
      },
      env: { SEW_TEST_VAR: 'ok', MY_API_KEY: 'drop', CUSTOM_TOKEN: 'drop', APP_SECRET_X: 'drop', SAFE_EXTRA: 'keep' },
      extraEnv: { SEW_EXTRA: 'yes', SEW_EXTRA_API_KEY: 'kept-for-test' },
    })
    expect(env.PATH).toBe('/usr/bin:/bin')
    expect(env.HOME).toBe('/home/tester')
    expect(env.LANG).toBe('C.UTF-8')
    expect(env.SEW_TEST_VAR).toBe('ok')
    expect(env.SAFE_EXTRA).toBe('keep')
    expect(env.SEW_EXTRA).toBe('yes')
    expect(env.SEW_EXTRA_API_KEY).toBe('kept-for-test')
    expect(env.DEEPSEEK_API_KEY).toBeUndefined()
    expect(env.NODE_OPTIONS).toBeUndefined()
    expect(env.SEW_PARENT_ONLY).toBeUndefined()
    expect(env.SOME_TOKEN).toBeUndefined()
    expect(env.MY_API_KEY).toBeUndefined()
    expect(env.CUSTOM_TOKEN).toBeUndefined()
    expect(env.APP_SECRET_X).toBeUndefined()
  })

  it('shellEnvDigest 对变量顺序不敏感、对值敏感', () => {
    const d1 = shellEnvDigest({ PATH: '/bin', HOME: '/h', A: '1' })
    const d2 = shellEnvDigest({ A: '1', HOME: '/h', PATH: '/bin' })
    const d3 = shellEnvDigest({ PATH: '/bin', HOME: '/h', A: '2' })
    expect(d1).toMatch(/^[0-9a-f]{64}$/)
    expect(d1).toBe(d2)
    expect(d1).not.toBe(d3)
  })
})

describe('runShellCommand', () => {
  it('正常执行：exit 0 → exited；采集 stdout/stderr、pid、耗时、onStart/onOutput', async () => {
    const chunks: Array<{ stream: string; chunk: string; truncated: boolean }> = []
    const starts: number[] = []
    const res = await runShellCommand({
      root,
      command: "node -e \"process.stdout.write('hello\\n');process.stderr.write('oops\\n')\"",
      onOutput: (stream, chunk, meta) => chunks.push({ stream, chunk, truncated: meta.truncated }),
      onStart: (pid) => starts.push(pid),
    })
    expect(res.state).toBe('exited')
    expect(res.exitCode).toBe(0)
    expect(res.signal).toBeNull()
    expect(res.stdout).toBe('hello\n')
    expect(res.stderr).toBe('oops\n')
    expect(res.outputTruncated).toBe(false)
    expect(res.pid).toBeGreaterThan(0)
    expect(starts).toEqual([res.pid])
    expect(res.durationMs).toBeGreaterThanOrEqual(0)
    expect(chunks.some((c) => c.stream === 'stdout' && c.chunk.includes('hello'))).toBe(true)
    expect(chunks.some((c) => c.stream === 'stderr' && c.chunk.includes('oops'))).toBe(true)
    expect(chunks.every((c) => !c.truncated)).toBe(true)
    expect(isAlive(res.pid)).toBe(false)
  })

  it('非零退出 → failed 且保留退出码与已产生输出；被信号终止 → failed/signal', async () => {
    const failed = await runShellCommand({ root, command: "node -e \"process.stdout.write('before\\n');process.exitCode=3\"" })
    expect(failed.state).toBe('failed')
    expect(failed.exitCode).toBe(3)
    expect(failed.stdout).toBe('before\n')

    const signaled = await runShellCommand({ root, command: 'kill -TERM $$' })
    expect(signaled.state).toBe('failed')
    expect(signaled.exitCode).toBeNull()
    expect(signaled.signal).toBe('SIGTERM')

    // 命令不存在由 shell 报 127
    const missing = await runShellCommand({ root, command: 'definitely-not-a-real-command-sew 2>/dev/null' })
    expect(missing.state).toBe('failed')
    expect(missing.exitCode).toBe(127)
  })

  it('cwd 必须是 root 内真实目录；越界/缺失/文件/绝对路径直接拒绝', async () => {
    const sub = await runShellCommand({ root, command: 'node -p "process.cwd()"', cwd: 'sub' })
    expect(sub.state).toBe('exited')
    expect(sub.stdout.trim()).toBe(fs.realpathSync(path.join(root, 'sub')))

    const dot = await runShellCommand({ root, command: 'node -p "process.cwd()"', cwd: '.' })
    expect(dot.stdout.trim()).toBe(fs.realpathSync(root))

    await expect(runShellCommand({ root, command: 'node -p "process.cwd()"', cwd: '..' })).rejects.toMatchObject({ code: 'PATH_FORBIDDEN' })
    await expect(runShellCommand({ root, command: 'node -p "process.cwd()"', cwd: path.dirname(root) })).rejects.toMatchObject({ code: 'PATH_FORBIDDEN' })
    await expect(runShellCommand({ root, command: 'node -p "process.cwd()"', cwd: 'missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(runShellCommand({ root, command: 'node -p "process.cwd()"', cwd: 'src' })).rejects.toMatchObject({ code: 'TOOL_INVALID_ARGS' })
    await expect(runShellCommand({ root, command: 'node -p "process.cwd()"', cwd: '.git' })).rejects.toMatchObject({ code: 'PATH_FORBIDDEN' })
  })

  it('环境过滤：不继承父进程任意变量，密钥被过滤，extraEnv 保留', async () => {
    process.env.SEW_PARENT_ONLY = 'leak'
    try {
      const res = await runShellCommand({
        root,
        command: process.platform === 'win32' ? 'set' : 'env',
        env: {
          SEW_TEST_VAR: 'ok',
          DEEPSEEK_API_KEY: 'sk-deepseek',
          MY_API_KEY: 'x',
          APP_SECRET_X: 's',
          CUSTOM_TOKEN: 't',
          MY_PASSWORD: 'p',
        },
        extraEnv: { SEW_EXTRA: 'yes', SEW_EXTRA_API_KEY: 'kept-for-test' },
      })
      expect(res.state).toBe('exited')
      const envMap = new Map<string, string>()
      for (const line of res.stdout.split(/\r?\n/)) {
        const idx = line.indexOf('=')
        if (idx > 0) envMap.set(line.slice(0, idx), line.slice(idx + 1))
      }
      expect(envMap.get('SEW_TEST_VAR')).toBe('ok')
      expect(envMap.get('SEW_EXTRA')).toBe('yes')
      expect(envMap.get('SEW_EXTRA_API_KEY')).toBe('kept-for-test')
      for (const secret of ['DEEPSEEK_API_KEY', 'MY_API_KEY', 'APP_SECRET_X', 'CUSTOM_TOKEN', 'MY_PASSWORD', 'SEW_PARENT_ONLY']) {
        expect(envMap.has(secret), secret).toBe(false)
      }
      // 必要变量存在（PATH 至少能让 env 被找到）
      expect(envMap.has('PATH')).toBe(true)
    } finally {
      delete process.env.SEW_PARENT_ONLY
    }
  })

  it('输出上限：总输出超过 maxOutputBytes 时截断并标记，onOutput 仍收到原始块', async () => {
    const chunks: Array<{ stream: string; chunk: string; truncated: boolean }> = []
    const res = await runShellCommand({
      root,
      command: nodeWrite('stdout', 20000),
      maxOutputBytes: 500,
      onOutput: (stream, chunk, meta) => chunks.push({ stream, chunk, truncated: meta.truncated }),
    })
    expect(res.state).toBe('exited')
    expect(res.outputTruncated).toBe(true)
    expect(Buffer.byteLength(res.stdout, 'utf8')).toBeLessThanOrEqual(500)
    expect(res.stdout.length).toBeGreaterThan(0)
    expect(chunks.some((c) => c.truncated)).toBe(true)
    expect(chunks.map((c) => c.chunk).join('')).toHaveLength(20000)

    // stdout + stderr 共享上限
    const both = await runShellCommand({
      root,
      command: `node -e "process.stdout.write('a'.repeat(400)); process.stderr.write('b'.repeat(400))"`,
      maxOutputBytes: 500,
    })
    expect(both.state).toBe('exited')
    expect(both.outputTruncated).toBe(true)
    expect(Buffer.byteLength(both.stdout, 'utf8') + Buffer.byteLength(both.stderr, 'utf8')).toBeLessThanOrEqual(500)
  })

  it('超时：state=timed_out，杀进程组，进程不残留', async () => {
    const started = Date.now()
    const res = await runShellCommand({ root, command: 'sleep 5', timeoutSec: 0.3, killGraceMs: 100 })
    const elapsed = Date.now() - started
    expect(res.state).toBe('timed_out')
    expect(res.exitCode).toBeNull()
    expect(res.signal).toBeTruthy()
    expect(elapsed).toBeLessThan(3000)
    expect(res.pid).toBeGreaterThan(0)
    expect(await waitDead(res.pid)).toBe(true)
  })

  it('超时：子孙进程（背景子进程）随进程组一起被杀，不残留', async () => {
    const res = await runShellCommand({
      root,
      command: 'sleep 30 & echo $!; wait',
      timeoutSec: 0.35,
      killGraceMs: 100,
    })
    expect(res.state).toBe('timed_out')
    const pidLine = res.stdout.trim().split('\n')[0] ?? ''
    const childPid = Number.parseInt(pidLine, 10)
    expect(Number.isInteger(childPid) && childPid > 0, `stdout=${JSON.stringify(res.stdout)}`).toBe(true)
    expect(await waitDead(res.pid)).toBe(true)
    expect(await waitDead(childPid)).toBe(true)
  })

  it('取消：AbortSignal 中止后 state=cancelled，进程不残留；启动前已取消则直接 cancelled', async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 150)
    const started = Date.now()
    try {
      const res = await runShellCommand({ root, command: 'sleep 10', signal: controller.signal, killGraceMs: 100 })
      expect(res.state).toBe('cancelled')
      expect(res.exitCode).toBeNull()
      expect(res.signal).toBeTruthy()
      expect(Date.now() - started).toBeLessThan(3000)
      expect(await waitDead(res.pid)).toBe(true)
      expect(res.pid).toBeGreaterThan(0)
    } finally {
      clearTimeout(timer)
    }

    const pre = new AbortController()
    pre.abort()
    const starts: number[] = []
    const res2 = await runShellCommand({ root, command: 'sleep 10', signal: pre.signal, onStart: (pid) => starts.push(pid) })
    expect(res2).toMatchObject({ state: 'cancelled', exitCode: null, stdout: '', stderr: '', pid: 0, durationMs: 0 })
    expect(starts).toEqual([])
  })

  it('终止后不残留的后台进程：超时后后台子进程也被清理（子进程忽略 SIGTERM 时由 SIGKILL 兜底）', async () => {
    // sh 启动一个忽略 SIGTERM 的子进程并等待；超时后 SIGTERM 无效 → 宽限后 SIGKILL 整个进程组
    const res = await runShellCommand({
      root,
      command: `sh -c 'trap "" TERM; sleep 30' & echo $!; wait`,
      timeoutSec: 0.35,
      killGraceMs: 120,
    })
    const childPid = Number.parseInt(res.stdout.trim().split('\n')[0] ?? '', 10)
    expect(res.state).toBe('timed_out')
    expect(Number.isInteger(childPid) && childPid > 0).toBe(true)
    expect(await waitDead(res.pid, 2500)).toBe(true)
    expect(await waitDead(childPid, 2500)).toBe(true)
  })

  it('shell 退出但后台子进程仍在：短时间后判定 backgroundProcesses 并清理进程组；超时先到则记 timed_out', async () => {
    // `sleep 30 &` 不带 wait：shell 立即退出，但后台 sleep 继承了 stdio → close 不触发
    const lingering = await runShellCommand({
      root,
      command: 'sleep 30 & echo $!',
      exitDrainMs: 150,
      killGraceMs: 100,
      timeoutSec: 5,
    })
    expect(lingering.state).toBe('exited')
    expect(lingering.exitCode).toBe(0)
    expect(lingering.backgroundProcesses).toBe(true)
    expect(lingering.durationMs).toBeLessThan(3000)
    const bgPid = Number.parseInt(lingering.stdout.trim().split('\n')[0] ?? '', 10)
    expect(Number.isInteger(bgPid) && bgPid > 0, `stdout=${JSON.stringify(lingering.stdout)}`).toBe(true)
    expect(await waitDead(bgPid)).toBe(true)
    expect(await waitDead(lingering.pid)).toBe(true)

    // 超时早于 drain 宽限：整棵命令树按超时处理并清理
    const timed = await runShellCommand({
      root,
      command: 'sleep 30 & echo $!',
      exitDrainMs: 5000,
      killGraceMs: 100,
      timeoutSec: 0.3,
    })
    expect(timed.state).toBe('timed_out')
    expect(timed.backgroundProcesses).toBeUndefined()
    expect(timed.durationMs).toBeLessThan(3000)
    const bgPid2 = Number.parseInt(timed.stdout.trim().split('\n')[0] ?? '', 10)
    expect(Number.isInteger(bgPid2) && bgPid2 > 0).toBe(true)
    expect(await waitDead(bgPid2)).toBe(true)
    expect(await waitDead(timed.pid)).toBe(true)
  })

  it('参数校验：空命令/非法超时/非法输出上限/非法宽限期均拒绝', async () => {
    await expect(runShellCommand({ root, command: '   ' })).rejects.toMatchObject({ code: 'TOOL_INVALID_ARGS' })
    await expect(runShellCommand({ root, command: 'echo hi', timeoutSec: 0 })).rejects.toMatchObject({ code: 'TOOL_INVALID_ARGS' })
    await expect(runShellCommand({ root, command: 'echo hi', timeoutSec: Number.NaN })).rejects.toMatchObject({ code: 'TOOL_INVALID_ARGS' })
    await expect(runShellCommand({ root, command: 'echo hi', maxOutputBytes: 0 })).rejects.toMatchObject({ code: 'TOOL_INVALID_ARGS' })
    await expect(runShellCommand({ root, command: 'echo hi', killGraceMs: -1 })).rejects.toMatchObject({ code: 'TOOL_INVALID_ARGS' })
    await expect(runShellCommand({ root, command: 'echo hi', exitDrainMs: 0 })).rejects.toMatchObject({ code: 'TOOL_INVALID_ARGS' })
    // 非 WorkspaceError 之外的 reject 不应发生；结果类型自检
    const res: ShellResult = await runShellCommand({ root, command: 'node -e "process.exit(0)"' })
    expect(res.state).toBe('exited')
    expect(res.exitCode).toBe(0)
  })
})

describe.runIf(process.platform === 'win32')('Windows 后台命令', () => {
  it('cmd 启动的进程没有可见控制台窗口', async () => {
    const script = `
      Add-Type -Name ConsoleProbe -Namespace Test -MemberDefinition '
        [System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow();
        [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr window);
      '
      [Test.ConsoleProbe]::IsWindowVisible([Test.ConsoleProbe]::GetConsoleWindow())
    `
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const result = await runShellCommand({ root, command: 'powershell.exe -NoProfile -NonInteractive -EncodedCommand ' + encoded })
    expect(result.state).toBe('exited')
    expect(result.stdout.trim()).toBe('False')
  })

  it('同一管道保留系统代码页和 UTF-8 输出', async () => {
    const result = await runShellCommand({ root, command: 'echo 中文 & node -e "console.log(123, String.fromCodePoint(20013,25991))"' })
    expect(result.stdout).toContain('123 中文')
    // 非中文代码页可能在 CMD 写入管道前就用问号代替了中文。
    expect(result.stdout).not.toContain('�')
    if (!result.stdout.startsWith('?')) expect(result.stdout).toMatch(/^中文/)
  })

  it('连续执行并捕获标准输出和错误', async () => {
    for (let i = 0; i < 3; i++) {
      const result = await runShellCommand({ root, command: 'echo hello & echo oops 1>&2' })
      expect(result.state).toBe('exited')
      expect(result.stdout.trim()).toBe('hello')
      expect(result.stderr.trim()).toBe('oops')
    }
  })

  it.each(['cancelled', 'timed_out'])('终止整个命令树 %s', async (state) => {
    const controller = new AbortController()
    const result = await runShellCommand({
      root, command: 'node -e "console.log(process.pid);setTimeout(()=>{},30000)"',
      timeoutSec: state === 'timed_out' ? 2 : 10, signal: controller.signal,
      onOutput: () => { if (state === 'cancelled') controller.abort() },
    })
    expect(result.state).toBe(state)
    const child = Number(result.stdout.trim())
    expect(child).toBeGreaterThan(0)
    expect(isAlive(child)).toBe(false)
    expect(isAlive(result.pid)).toBe(false)
  })
})

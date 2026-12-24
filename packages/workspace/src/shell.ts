import { isUtf8 } from 'node:buffer'
import type { Readable } from 'node:stream'
import { spawn, spawnSync } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { join } from 'node:path'
import crypto from 'node:crypto'
import { WorkspaceError } from './errors.js'
import { requireWorkspacePath } from './path.js'

/**
 * Shell 执行器：受控环境、进程组隔离、超时/取消杀进程树、输出封顶。
 *
 * - POSIX：`/bin/sh -c <command>`，`detached:true` 创建进程组；超时/取消先 `kill(-pid, SIGTERM)`，
 *   短暂等待后 `kill(-pid, SIGKILL)`，并在结束时再次清理进程组，确保子进程树不残留。
 * - win32：默认 `cmd.exe /d /s /c <command>`，可选非交互 PowerShell；超时/取消用 `taskkill /pid <pid> /T /F`。
 * - 环境：只注入基础白名单 + 显式传入 `env`（过滤密钥类变量）+ `extraEnv`（不过滤，测试用）。
 * - 状态：exit 0 → exited；非零退出 / 被非超时信号终止 / 启动失败 → failed；
 *   超时 → timed_out；取消 → cancelled。
 */

/** 默认超时（秒）。 */
export const DEFAULT_SHELL_TIMEOUT_SEC = 30
/** 默认输出累计上限（stdout + stderr 合计 1 MiB）。 */
export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024
/** SIGTERM 后等待多久再 SIGKILL（毫秒）。 */
export const DEFAULT_KILL_GRACE_MS = 500
/** shell 进程已退出后，等待输出管道关闭的时间（毫秒）；超时视为仍有后台进程持有管道。 */
export const DEFAULT_EXIT_DRAIN_MS = 1000

/** POSIX 基础环境变量白名单。 */
export const SHELL_ENV_WHITELIST = [
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TEMP',
  'TMP',
  'USER',
  'LOGNAME',
  'SHELL',
] as const

/** Windows 额外需要的系统变量。 */
const WIN_ENV_WHITELIST = [
  'SystemRoot',
  'SYSTEMROOT',
  'ComSpec',
  'COMSPEC',
  'PATHEXT',
  'WINDIR',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'OS',
] as const

const SECRET_NAME_PATTERNS: readonly RegExp[] = [
  /^DEEPSEEK_/i,
  /^(OPENAI|ANTHROPIC|GEMINI|GOOGLE|AZURE|GCP|HUGGINGFACE)_/i,
  /(^|_)(API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|ACCESS_KEY|CREDENTIALS?)/i,
  /(^|_)(AWS_SESSION_TOKEN|AWS_SECRET_ACCESS_KEY|AWS_ACCESS_KEY_ID)/i,
]

/**
 * 判断环境变量名是否属于应过滤的密钥/平台凭据：
 * `*_API_KEY`、`*_SECRET*`、`*_TOKEN*`、`*_PASSWORD*`、`DEEPSEEK_*`、常见供应商凭据前缀等。
 */
export function isForbiddenEnvName(name: string): boolean {
  return SECRET_NAME_PATTERNS.some((re) => re.test(name))
}

export interface ShellEnvInput {
  /** 显式传入的环境变量；密钥类名称会被过滤。 */
  env?: Record<string, string | undefined>
  /** 额外环境变量（不过滤，供测试/受控注入使用）；同名覆盖前两者。 */
  extraEnv?: Record<string, string | undefined>
  /** 基础环境来源，默认 process.env（测试可注入）。 */
  baseEnv?: NodeJS.ProcessEnv
}

/**
 * 构造子进程环境：只保留基础白名单变量 + 显式 `env`（过滤密钥名）+ `extraEnv`（不过滤）。
 * 不继承 process.env 中的其它变量（如 NODE_OPTIONS、npm_config_*、平台密钥等）。
 */
export function buildShellEnv(input: ShellEnvInput = {}): Record<string, string> {
  const base = input.baseEnv ?? process.env
  const out: Record<string, string> = {}
  const whitelist: readonly string[] = process.platform === 'win32' ? [...SHELL_ENV_WHITELIST, ...WIN_ENV_WHITELIST] : SHELL_ENV_WHITELIST
  for (const name of whitelist) {
    const value = base[name]
    if (typeof value === 'string') out[name] = value
  }
  for (const [name, value] of Object.entries(input.env ?? {})) {
    if (typeof value !== 'string') continue
    if (isForbiddenEnvName(name)) continue
    out[name] = value
  }
  for (const [name, value] of Object.entries(input.extraEnv ?? {})) {
    if (typeof value !== 'string') continue
    out[name] = value
  }
  return out
}

/** 计算受控环境摘要（供审批指纹固化）：按变量名排序后的 `KEY=VALUE` 连接再 sha256。 */
export function shellEnvDigest(env: Record<string, string | undefined>): string {
  const hash = crypto.createHash('sha256')
  const names = Object.keys(env)
    .filter((name) => typeof env[name] === 'string')
    .sort()
  for (const name of names) {
    hash.update(`${name}=${env[name]}\0`)
  }
  return hash.digest('hex')
}

export type ShellRunState = 'exited' | 'failed' | 'timed_out' | 'cancelled'

export const defaultTerminal = process.platform === 'win32' ? 'cmd' : 'sh'

/** 只从系统安装位置选择，工作区及请求中的路径均不参与搜索。 */
export function availableTerminals() {
  const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  const candidates = process.platform === 'win32'
    ? [
        { id: 'cmd', label: '命令提示符 (CMD)', file: join(system, 'cmd.exe') },
        { id: 'powershell', label: 'Windows PowerShell', file: join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe') },
        { id: 'pwsh', label: 'PowerShell 7', file: join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe') },
      ]
    : ['sh', 'bash', 'zsh'].map(id => ({ id, label: id, file: '/bin/' + id }))
  return candidates.filter(({ file }) => {
    try {
      accessSync(file, constants.X_OK)
      return true
    } catch {
      return false
    }
  })
}

let fallbackDecoder: TextDecoder | undefined
function consoleDecoder() {
  if (!fallbackDecoder) {
    const file = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'chcp.com')
    const probe = spawnSync(file, [], { windowsHide: true, timeout: 1000, encoding: 'latin1' })
    const page = probe.stdout?.match(/(\d+)\s*$/)?.[1] ?? ''
    const encodings: Record<string, string> = { 936: 'gbk', 950: 'big5', 932: 'shift_jis', 949: 'euc-kr', 65001: 'utf-8' }
    try {
      fallbackDecoder = new TextDecoder(encodings[page] ?? 'windows-' + page)
    } catch {
      fallbackDecoder = new TextDecoder()
    }
  }
  return fallbackDecoder
}

// CMD 内建命令使用控制台代码页，Node 等程序仍可能输出 UTF-8。按行识别，避免多字节字符跨管道分片时误判。
function readOutput(pipe: Readable, cmd: boolean, emit: (text: string) => void) {
  if (!cmd) {
    pipe.setEncoding('utf8').on('data', emit)
    return
  }
  let pending = Buffer.alloc(0)
  const decode = (bytes: Buffer) => isUtf8(bytes) ? bytes.toString('utf8') : consoleDecoder().decode(bytes)
  pipe.on('data', (chunk: Buffer) => {
    const bytes = pending.length ? Buffer.concat([pending, chunk]) : chunk
    const end = bytes.lastIndexOf(10) + 1
    let text = ''
    for (let start = 0; start < end;) {
      const next = bytes.indexOf(10, start) + 1
      text += decode(bytes.subarray(start, next))
      start = next
    }
    const rest = bytes.subarray(end)
    if (rest.length >= 65536 || isUtf8(rest)) {
      text += decode(rest)
      pending = Buffer.alloc(0)
    } else {
      pending = Buffer.from(rest)
    }
    if (text) emit(text)
  })
  pipe.on('end', () => { if (pending.length) emit(decode(pending)) })
}

function terminalArgs(id: string, command: string) {
  if (id === 'cmd') return ['/d', '/s', '/c', `"${command}"`]
  if (id === 'powershell' || id === 'pwsh') {
    const script = [
      '$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
      '$ProgressPreference = "SilentlyContinue"',
      command,
      'if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }',
    ].join('\n')
    return ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script]
  }
  return ['-c', command]
}

export interface RunShellCommandInput {
  terminal?: string
  command: string
  /** 相对工作区根的工作目录（默认 `.`）；必须是 root 内真实目录。 */
  cwd?: string
  /** 工作区根目录。 */
  root: string
  /** 超时秒数（支持小数，便于测试）；默认 30。 */
  timeoutSec?: number
  /** 显式环境变量（过滤密钥类名称）。 */
  env?: Record<string, string | undefined>
  /** 额外环境变量（不过滤；测试与受控注入用）。 */
  extraEnv?: Record<string, string | undefined>
  /** 输出回调：每收到一块就触发；`truncated` 表示该块未完整计入累计输出。 */
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string, meta: { truncated: boolean }) => void
  /** 进程成功启动后回调 pid（用于运行中记录 command.started）。 */
  onStart?: (pid: number) => void
  /** 取消信号：中止后杀掉整个进程组，状态为 cancelled。 */
  signal?: AbortSignal
  /** 累计输出字节上限（stdout+stderr），默认 1 MiB。 */
  maxOutputBytes?: number
  /** SIGTERM 后等待多久再 SIGKILL（毫秒），默认 500。 */
  killGraceMs?: number
  /**
   * shell 进程退出后等待输出管道关闭的宽限（毫秒），默认 1000。
   * 超时仍未关闭视为存在未退出的后台子进程：此时杀掉进程组，返回 `backgroundProcesses:true`
   * （state 仍按 shell 自身退出码记为 exited/failed）；若超时先到则记 timed_out。
   */
  exitDrainMs?: number
}

export interface ShellResult {
  state: ShellRunState
  /** exit 0 时为 0；非零退出为退出码；被信号终止/启动失败为 null。 */
  exitCode: number | null
  /** 终止进程的信号（如 SIGTERM/SIGKILL），否则 null。 */
  signal: string | null
  stdout: string
  stderr: string
  /** 任一输出流超出上限被截断时为 true。 */
  outputTruncated: boolean
  durationMs: number
  /** 子进程 pid；未启动（启动前已取消/启动失败）为 0。 */
  pid: number
  /** 启动失败时的错误信息（如 shell 不可用）。 */
  error?: string
  /** shell 已退出但仍有后台子进程持有输出/未退出；已清理进程组，server 应重新扫描并暂停相关任务。 */
  backgroundProcesses?: boolean
}

function positiveNumber(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new WorkspaceError('TOOL_INVALID_ARGS', `${name} 必须是正数`)
  }
  return value
}

/**
 * 执行 Shell 命令。cwd 非法/不在 root 内/不是目录会直接抛 WorkspaceError（不启动进程）。
 * 其余情况总以 `ShellResult` resolve，不因非零退出或超时而 reject。
 */
export function runShellCommand(input: RunShellCommandInput): Promise<ShellResult> {
  return new Promise<ShellResult>((resolve, reject) => {
    if (typeof input.command !== 'string' || input.command.trim() === '') {
      reject(new WorkspaceError('TOOL_INVALID_ARGS', '命令不能为空'))
      return
    }
    let timeoutSec: number
    let maxOutputBytes: number
    let killGraceMs: number
    let exitDrainMs: number
    try {
      timeoutSec = positiveNumber(input.timeoutSec, DEFAULT_SHELL_TIMEOUT_SEC, 'timeoutSec')
      maxOutputBytes = Math.floor(positiveNumber(input.maxOutputBytes, DEFAULT_MAX_OUTPUT_BYTES, 'maxOutputBytes'))
      killGraceMs = Math.floor(positiveNumber(input.killGraceMs, DEFAULT_KILL_GRACE_MS, 'killGraceMs'))
      exitDrainMs = Math.floor(positiveNumber(input.exitDrainMs, DEFAULT_EXIT_DRAIN_MS, 'exitDrainMs'))
    } catch (error) {
      reject(error)
      return
    }
    let cwdReal: string
    try {
      const resolved = requireWorkspacePath(input.root, input.cwd ?? '.', { intent: 'read' })
      if (!resolved.stat || !resolved.stat.isDirectory()) {
        reject(new WorkspaceError('TOOL_INVALID_ARGS', `cwd 不是目录：${resolved.relativePath}`))
        return
      }
      cwdReal = resolved.realPath
    } catch (error) {
      reject(error)
      return
    }

    const start = Date.now()
    const env = buildShellEnv({ env: input.env, extraEnv: input.extraEnv })
    const isWin = process.platform === 'win32'

    if (input.signal?.aborted) {
      resolve({
        state: 'cancelled',
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: '',
        outputTruncated: false,
        durationMs: 0,
        pid: 0,
      })
      return
    }

    const terminal = input.terminal ?? defaultTerminal

    let child: ReturnType<typeof spawn>
    try {
      const selected = availableTerminals().find(item => item.id === terminal)
      if (!selected) throw new Error(`终端不可用：${terminal}`)
      child = spawn(selected.file, terminalArgs(terminal, input.command), {
        cwd: cwdReal,
        env,
        // Windows 的独立控制台可能闪现，进程树由 taskkill /T 清理。
        detached: !isWin,
        // /s /c 只剥掉外层引号，避免 Node 再用反斜线转义命令中的双引号。
        windowsVerbatimArguments: terminal === 'cmd',
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({
        state: 'failed',
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: '',
        outputTruncated: false,
        durationMs: Math.max(0, Date.now() - start),
        pid: 0,
        error: error instanceof Error ? error.message : String(error),
      })
      return
    }

    let pid = child.pid ?? 0
    let settled = false
    let exited = false
    let exitCode: number | null = null
    let exitSignal: string | null = null
    let timedOut = false
    let cancelled = false
    let killStarted = false
    let backgroundProcesses = false
    let outputTruncated = false
    let spawnError: string | undefined
    let stdout = ''
    let stderr = ''
    let remaining = maxOutputBytes
    let timeoutTimer: NodeJS.Timeout | undefined
    let graceTimer: NodeJS.Timeout | undefined
    let forceTimer: NodeJS.Timeout | undefined
    let drainTimer: NodeJS.Timeout | undefined

    /** shell 自身退出后的状态（后台进程清理后仍按它返回）。 */
    const shellExitState = (): ShellRunState => (exitCode === 0 && exitSignal === null ? 'exited' : 'failed')
    /** 强制结束/迟到 close 时按触发原因决定状态。 */
    const settleState = (): ShellRunState => {
      if (timedOut) return 'timed_out'
      if (cancelled) return 'cancelled'
      if (backgroundProcesses) return shellExitState()
      return 'failed'
    }

    const onAbort = (): void => {
      if (settled) return
      cancelled = true
      // 即使 shell 已退出，只要输出尚未关闭（后台进程持有管道）也一并清理进程组
      beginKill()
    }

    const killTree = (sig: NodeJS.Signals): void => {
      if (pid <= 0) return
      if (isWin) {
        // Windows 的 child.kill 会立即结束 cmd，必须先让 taskkill 沿存活的父进程查找后代。
        try {
          const result = spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
          if (result.status === 0) return
        } catch {
          // 系统工具不可用时仍尝试停止直接子进程。
        }
        try {
          child.kill(sig)
        } catch {
          /* ignore */
        }
        return
      }
      try {
        process.kill(-pid, sig)
      } catch {
        /* 进程组可能已不存在 */
      }
      try {
        process.kill(pid, sig)
      } catch {
        /* 进程可能已退出 */
      }
    }

    const beginKill = (): void => {
      if (killStarted || settled) return
      killStarted = true
      killTree('SIGTERM')
      graceTimer = setTimeout(() => {
        if (settled) return
        killTree('SIGKILL')
        // 兜底：SIGKILL 后仍无法确认 close 时强制结束（结果按已观测的退出信息返回）
        forceTimer = setTimeout(() => {
          if (settled) return
          finish(settleState())
        }, 1500)
      }, killGraceMs)
    }

    const append = (stream: 'stdout' | 'stderr', chunk: string): void => {
      const bytes = Buffer.byteLength(chunk, 'utf8')
      let metaTruncated = false
      if (remaining <= 0) {
        outputTruncated = true
        metaTruncated = true
      } else if (bytes <= remaining) {
        if (stream === 'stdout') stdout += chunk
        else stderr += chunk
        remaining -= bytes
      } else {
        // 只保留能放入上限的前缀（可能在 UTF-8 字符中间截断，尾部替换字符可接受）
        const prefix = Buffer.from(chunk, 'utf8').subarray(0, remaining).toString('utf8')
        if (stream === 'stdout') stdout += prefix
        else stderr += prefix
        remaining = 0
        outputTruncated = true
        metaTruncated = true
      }
      try {
        input.onOutput?.(stream, chunk, { truncated: metaTruncated })
      } catch {
        // 回调异常不应影响命令执行
      }
    }

    if (child.stdout) readOutput(child.stdout, terminal === 'cmd', text => append('stdout', text))
    if (child.stderr) readOutput(child.stderr, terminal === 'cmd', text => append('stderr', text))

    const cleanup = (): void => {
      if (timeoutTimer) clearTimeout(timeoutTimer)
      if (graceTimer) clearTimeout(graceTimer)
      if (forceTimer) clearTimeout(forceTimer)
      if (drainTimer) clearTimeout(drainTimer)
      input.signal?.removeEventListener('abort', onAbort)
    }

    const finish = (state: ShellRunState): void => {
      if (settled) return
      settled = true
      cleanup()
      // POSIX 的进程组可能仍存在。Windows 已在结束父进程前清理，避免再次按过期 PID 终止。
      if (killStarted && !isWin && pid > 0) {
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {
          /* 进程组已退出 */
        }
      }
      const result: ShellResult = {
        state,
        exitCode,
        signal: exitSignal,
        stdout,
        stderr,
        outputTruncated,
        durationMs: Math.max(0, Date.now() - start),
        pid,
      }
      if (spawnError !== undefined) result.error = spawnError
      if (backgroundProcesses) result.backgroundProcesses = true
      resolve(result)
    }

    child.on('spawn', () => {
      pid = child.pid ?? pid
      try {
        input.onStart?.(pid)
      } catch {
        // 回调异常不影响执行
      }
    })

    child.on('exit', (code, signal) => {
      exited = true
      exitCode = code
      exitSignal = signal
      // shell 自身已退出；若输出管道迟迟不关闭，说明有后台子进程继承了 stdio 或仍在运行。
      // 注意：此时不清理 timeoutTimer，超时仍按整棵命令树判定。
      if (drainTimer) clearTimeout(drainTimer)
      drainTimer = setTimeout(() => {
        if (settled || backgroundProcesses) return
        backgroundProcesses = true
        beginKill()
      }, exitDrainMs)
    })

    child.on('close', (code, signal) => {
      exited = true
      if (exitCode === null && code !== null) exitCode = code
      if (exitSignal === null && signal !== null) exitSignal = signal
      if (timedOut) finish('timed_out')
      else if (cancelled) finish('cancelled')
      else if (backgroundProcesses) finish(shellExitState())
      else if (spawnError !== undefined && code === null && signal === null) finish('failed')
      else finish(code === 0 && exitSignal === null ? 'exited' : 'failed')
    })

    child.on('error', (error) => {
      spawnError = error.message
      if (pid === 0) {
        // 启动失败（无子进程），直接结束
        exited = true
        finish('failed')
      }
    })

    try {
      child.stdin?.end()
    } catch {
      /* ignore */
    }

    timeoutTimer = setTimeout(() => {
      if (settled) return
      // 到超时仍未结束（含 shell 已退出但后台子进程/管道未清理）→ 按超时处理并杀进程组
      timedOut = true
      beginKill()
    }, Math.max(1, Math.round(timeoutSec * 1000)))

    if (input.signal) input.signal.addEventListener('abort', onAbort, { once: true })
  })
}

import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppLogger, readLatestLog, silentLogger } from '../src/index.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sew-log-'))
  dirs.push(dir)
  return dir
}

describe('A21 诊断日志：脱敏、字段、级别与轮转', () => {
  it('写入按日日志文件：包含 run/node/task 上下文，敏感键与密钥模式不落明文', () => {
    const dir = tempDir()
    const now = new Date()
    const logger = createAppLogger({ logsDir: dir, now: () => now })
    const child = logger.child({ component: 'runtime', runId: 'W-1', nodeId: 'N-task-T-01', agentId: 'worker-dev', requestId: 'req_abc' })
    child.error(
      '命令失败',
      {
        apiKey: 'plain-api-key-value',
        command: 'curl -H "Authorization: Bearer sk-abcdefgh12345678" https://example.test',
        note: 'TOKEN=supersecret999',
        header: 'x-api-key: my-secret-header',
        nested: { password: 'p@ssw0rd', safe: 'ok' },
      },
      { taskId: 'T-01', callId: 'call-1' },
    )
    const text = readLatestLog(dir)
    expect(text.length).toBeGreaterThan(0)
    // 文件名为按日轮转格式
    const files = readdirSync(dir).filter((f) => f.endsWith('.log'))
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/^se-workflow-\d{4}-\d{2}-\d{2}\.log$/)
    const lines = text.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(lines).toHaveLength(1)
    const rec = lines[0]!
    expect(rec.component).toBe('runtime')
    expect(rec.runId).toBe('W-1')
    expect(rec.nodeId).toBe('N-task-T-01')
    expect(rec.agentId).toBe('worker-dev')
    expect(rec.requestId).toBe('req_abc')
    expect(rec.taskId).toBe('T-01')
    expect(rec.callId).toBe('call-1')
    // 明文密钥全部被替换
    for (const secret of ['plain-api-key-value', 'sk-abcdefgh12345678', 'supersecret999', 'my-secret-header', 'p@ssw0rd']) {
      expect(text).not.toContain(secret)
    }
    expect(text).toContain('[REDACTED]')
    expect(text).toContain('[REDACTED_KEY]')
  })

  it('级别过滤：低于 minLevel 的日志不落盘', () => {
    const dir = tempDir()
    const logger = createAppLogger({ logsDir: dir, level: 'warn' })
    logger.info('INFO-SHOULD-NOT-APPEAR')
    logger.warn('WARN-APPEARS')
    const text = readLatestLog(dir)
    expect(text).toContain('WARN-APPEARS')
    expect(text).not.toContain('INFO-SHOULD-NOT-APPEAR')
  })

  it('按保留天数清理旧日志文件，不影响当次写入', () => {
    const dir = tempDir()
    const oldFile = join(dir, 'se-workflow-2020-01-01.log')
    writeFileSync(oldFile, '{"old":true}\n', 'utf8')
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    utimesSync(oldFile, thirtyDaysAgo, thirtyDaysAgo)
    const keepFile = join(dir, 'unrelated.txt')
    writeFileSync(keepFile, 'keep', 'utf8')
    const logger = createAppLogger({ logsDir: dir, retentionDays: 14 })
    logger.info('轮转清理检查')
    expect(readdirSync(dir)).not.toContain('se-workflow-2020-01-01.log')
    expect(readdirSync(dir)).toContain('unrelated.txt')
    expect(readLatestLog(dir)).toContain('轮转清理检查')
  })

  it('日志目录不可写时降级标记且不抛异常，silentLogger 不产生文件', () => {
    const dir = tempDir()
    const blocker = join(dir, 'not-a-dir')
    writeFileSync(blocker, 'x', 'utf8')
    const degraded = createAppLogger({ logsDir: blocker, silent: true })
    expect(degraded.degraded).toBe(true)
    expect(() => degraded.error('不应抛异常', { token: 'x' })).not.toThrow()
    expect(readLatestLog(blocker)).toBe('')
    const silent = silentLogger()
    expect(() => silent.warn('静默')).not.toThrow()
    expect(silent.file).toBeNull()
    // 静默 logger 不写文件、也不打印
    expect(readFileSync(blocker, 'utf8')).toBe('x')
  })
})

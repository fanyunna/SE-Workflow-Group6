import { describe, expect, it } from 'vitest'
import { makeReadCredential, sha256Hex, verifyReadCredential } from '@se-workflow/workspace'

const base = {
  agentId: 'worker-ui',
  taskId: 'T-02',
  relativePath: 'src/a.ts',
  realPath: '/tmp/ws/src/a.ts',
  hash: sha256Hex('content'),
  epoch: 3,
}

describe('读取凭据', () => {
  it('makeReadCredential 构造凭据并带签发时间；缺少必填字段抛错', () => {
    const cred = makeReadCredential({ ...base, now: () => new Date('2026-01-02T03:04:05.000Z') })
    expect(cred).toMatchObject(base)
    expect(cred.issuedAt).toBe('2026-01-02T03:04:05.000Z')
    expect(() => makeReadCredential({ ...base, agentId: '' })).toThrow()
    expect(() => makeReadCredential({ ...base, relativePath: '' })).toThrow()
    expect(() => makeReadCredential({ ...base, realPath: '' })).toThrow()
    expect(() => makeReadCredential({ ...base, hash: '' })).toThrow()
    expect(() => makeReadCredential({ ...base, epoch: Number.NaN })).toThrow()
  })

  it('凭据有效：hash、epoch、realPath 全部一致', () => {
    const cred = makeReadCredential(base)
    expect(
      verifyReadCredential({
        credential: cred,
        currentHash: base.hash,
        currentRealPath: base.realPath,
        epoch: base.epoch,
        currentRelativePath: base.relativePath,
        agentId: base.agentId,
        taskId: base.taskId,
      }),
    ).toEqual({ ok: true })
  })

  it('缺凭据 → READ_REQUIRED', () => {
    for (const credential of [undefined, null]) {
      const res = verifyReadCredential({ credential, currentHash: base.hash, currentRealPath: base.realPath, epoch: 3 })
      expect(res).toMatchObject({ ok: false, errorCode: 'READ_REQUIRED', reason: 'MISSING_CREDENTIAL' })
    }
  })

  it('hash 不符 → STALE_FILE（外部修改）', () => {
    const cred = makeReadCredential(base)
    const res = verifyReadCredential({ credential: cred, currentHash: sha256Hex('changed'), currentRealPath: base.realPath, epoch: 3 })
    expect(res).toMatchObject({ ok: false, errorCode: 'STALE_FILE', reason: 'HASH_MISMATCH' })
    if (!res.ok) expect(res.message).toContain('重新读取')
  })

  it('epoch 不符 → STALE_FILE（重启/改派/新运行）', () => {
    const cred = makeReadCredential(base)
    const res = verifyReadCredential({ credential: cred, currentHash: base.hash, currentRealPath: base.realPath, epoch: 4 })
    expect(res).toMatchObject({ ok: false, errorCode: 'STALE_FILE', reason: 'EPOCH_MISMATCH' })
  })

  it('realPath 不符 → STALE_FILE（符号链接变化/路径重定向）', () => {
    const cred = makeReadCredential(base)
    const res = verifyReadCredential({ credential: cred, currentHash: base.hash, currentRealPath: '/tmp/ws/src/other.ts', epoch: 3 })
    expect(res).toMatchObject({ ok: false, errorCode: 'STALE_FILE', reason: 'REAL_PATH_MISMATCH' })
  })

  it('可选校验：relativePath / agentId / taskId 不符 → STALE_FILE', () => {
    const cred = makeReadCredential(base)
    expect(
      verifyReadCredential({ credential: cred, currentHash: base.hash, currentRealPath: base.realPath, epoch: 3, currentRelativePath: 'src/b.ts' }),
    ).toMatchObject({ ok: false, errorCode: 'STALE_FILE', reason: 'RELATIVE_PATH_MISMATCH' })
    expect(
      verifyReadCredential({ credential: cred, currentHash: base.hash, currentRealPath: base.realPath, epoch: 3, agentId: 'worker-api' }),
    ).toMatchObject({ ok: false, errorCode: 'STALE_FILE', reason: 'AGENT_MISMATCH' })
    expect(
      verifyReadCredential({ credential: cred, currentHash: base.hash, currentRealPath: base.realPath, epoch: 3, taskId: 'T-03' }),
    ).toMatchObject({ ok: false, errorCode: 'STALE_FILE', reason: 'TASK_MISMATCH' })
  })
})

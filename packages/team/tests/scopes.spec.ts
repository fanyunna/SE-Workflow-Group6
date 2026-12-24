import { describe, expect, it } from 'vitest'
import {
  ScopePathError,
  canGrantLeases,
  normalizeScopePath,
  pathsOverlap,
  scopesConflict,
  splitTaskScopes,
} from '@se-workflow/team'

describe('team scope 规则（与 workspace 一致）', () => {
  it('normalizeScopePath：去 ./、末尾 /、统一 /，拒绝绝对与 ..', () => {
    expect(normalizeScopePath('./src/server/')).toBe('src/server')
    expect(normalizeScopePath('src\\server\\')).toBe('src/server')
    expect(normalizeScopePath('src//a.ts')).toBe('src/a.ts')
    expect(normalizeScopePath('./')).toBe('.')
    expect(normalizeScopePath('.')).toBe('.')
    for (const bad of ['', '   ', '..', '../x', 'src/../x', '/abs', 'C:/x', '\\share', 'a\0b']) {
      expect(() => normalizeScopePath(bad), bad).toThrow(ScopePathError)
      try {
        normalizeScopePath(bad)
      } catch (error) {
        expect((error as ScopePathError).code).toBe('INVALID_SCOPE')
      }
    }
  })

  it('pathsOverlap：按路径组件前缀比较（含组件边界）', () => {
    expect(pathsOverlap('src/server', 'src/server/a.ts')).toBe(true)
    expect(pathsOverlap('src/server/', 'src/server/a.ts')).toBe(true)
    expect(pathsOverlap('src/server/a.ts', 'src/server/b.ts')).toBe(false)
    expect(pathsOverlap('src/server/a.ts', 'src/server')).toBe(true)
    expect(pathsOverlap('src/server', 'src/server2/x')).toBe(false)
    expect(pathsOverlap('src/server/a.ts', 'src/server/a.ts.bak')).toBe(false)
    expect(pathsOverlap('.', 'src/a.ts')).toBe(true)
    expect(pathsOverlap('src/a', 'src/a')).toBe(true)
  })

  it('scopesConflict：读读并行、写写排队、写读排队、不同目录并行、空 writePaths 独占', () => {
    // 读读（各自写不同文件）不冲突
    expect(scopesConflict({ readPaths: ['src/a'], writePaths: ['src/x'] }, { readPaths: ['src/a'], writePaths: ['src/y'] })).toBe(false)
    // 写写同路径冲突
    expect(scopesConflict({ readPaths: [], writePaths: ['src/a.ts'] }, { readPaths: [], writePaths: ['src/a.ts'] })).toBe(true)
    // 写读相交冲突（两个方向）
    expect(scopesConflict({ readPaths: [], writePaths: ['src/a.ts'] }, { readPaths: ['src/a.ts'], writePaths: ['src/b.ts'] })).toBe(true)
    expect(scopesConflict({ readPaths: ['src/a.ts'], writePaths: ['src/x'] }, { readPaths: [], writePaths: ['src/a.ts'] })).toBe(true)
    // 不同目录并行
    expect(scopesConflict({ readPaths: [], writePaths: ['src/a'] }, { readPaths: [], writePaths: ['src/b'] })).toBe(false)
    // 组件边界：src/server 与 src/server2/x 不重叠；与 src/server/a.ts 重叠
    expect(scopesConflict({ readPaths: [], writePaths: ['src/server'] }, { readPaths: [], writePaths: ['src/server2/x'] })).toBe(false)
    expect(scopesConflict({ readPaths: [], writePaths: ['src/server'] }, { readPaths: [], writePaths: ['src/server/a.ts'] })).toBe(true)
    // 空 writePaths 视为独占
    expect(scopesConflict({ readPaths: [], writePaths: [] }, { readPaths: [], writePaths: ['src/a'] })).toBe(true)
    expect(scopesConflict({ readPaths: [], writePaths: [] }, { readPaths: ['src/a'], writePaths: ['src/b'] })).toBe(true)
    expect(scopesConflict({ readPaths: ['src/a'], writePaths: ['src/b'] }, { readPaths: [], writePaths: [] })).toBe(true)
    expect(scopesConflict({ readPaths: [], writePaths: [] }, { readPaths: [], writePaths: [] })).toBe(true)
  })

  it('splitTaskScopes：规范化、去重、保序', () => {
    expect(splitTaskScopes({ readPaths: ['./src/a/', 'src/a', 'src/b'], writePaths: ['src\\c\\'] })).toEqual({
      readPaths: ['src/a', 'src/b'],
      writePaths: ['src/c'],
    })
    expect(splitTaskScopes({})).toEqual({ readPaths: [], writePaths: [] })
  })

  it('canGrantLeases：全量一次性判定；同 taskId 续租；批量候选任一冲突即整体拒绝', () => {
    const active = [{ taskId: 'T-01', readPaths: ['src/read'], writePaths: ['src/a'] }]
    expect(canGrantLeases(active, { taskId: 'T-02', readPaths: [], writePaths: ['src/a'] })).toBe(false)
    expect(canGrantLeases(active, { taskId: 'T-02', readPaths: ['src/a'], writePaths: ['src/b'] })).toBe(false)
    expect(canGrantLeases(active, { taskId: 'T-02', readPaths: ['src/read'], writePaths: ['src/b'] })).toBe(true)
    expect(canGrantLeases(active, { taskId: 'T-02', readPaths: [], writePaths: ['src/b'] })).toBe(true)
    // 批量：都通过 → true；其中一个冲突 → 整体 false（不持有部分锁）
    expect(
      canGrantLeases(active, [
        { taskId: 'T-02', readPaths: [], writePaths: ['src/b'] },
        { taskId: 'T-03', readPaths: [], writePaths: ['src/c'] },
      ]),
    ).toBe(true)
    expect(
      canGrantLeases(active, [
        { taskId: 'T-02', readPaths: [], writePaths: ['src/b'] },
        { taskId: 'T-03', readPaths: [], writePaths: ['src/a'] },
      ]),
    ).toBe(false)
    // 候选之间互相冲突
    expect(
      canGrantLeases([], [
        { taskId: 'T-02', readPaths: [], writePaths: ['src/b'] },
        { taskId: 'T-03', readPaths: [], writePaths: ['src/b'] },
      ]),
    ).toBe(false)
    // 续租
    expect(canGrantLeases(active, { taskId: 'T-01', readPaths: [], writePaths: ['src/a'] })).toBe(true)
    // 独占
    expect(canGrantLeases(active, { taskId: 'T-02', readPaths: [], writePaths: [] })).toBe(false)
    expect(canGrantLeases([{ taskId: 'T-01', readPaths: [], writePaths: [] }], { taskId: 'T-02', readPaths: [], writePaths: ['src/b'] })).toBe(false)
    expect(canGrantLeases(active, [])).toBe(true)
  })
})

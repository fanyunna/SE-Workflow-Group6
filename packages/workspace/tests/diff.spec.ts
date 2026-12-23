import { describe, expect, it } from 'vitest'
import { createUnifiedDiff, diffLines, splitDiffLines } from '@se-workflow/workspace'

describe('行级 unified diff', () => {
  it('相同文本返回空串；新增/删除/修改格式正确', () => {
    expect(createUnifiedDiff({ oldText: 'a\n', newText: 'a\n' })).toBe('')

    const added = createUnifiedDiff({ oldText: '', newText: 'a\nb\n', newPath: 'new.txt' })
    expect(added).toContain('--- /dev/null')
    expect(added).toContain('+++ b/new.txt')
    expect(added).toContain('@@ -0,0 +1,2 @@')
    expect(added).toContain('+a')
    expect(added).toContain('+b')

    const deleted = createUnifiedDiff({ oldText: 'bye\n', newText: '', oldPath: 'del.txt' })
    expect(deleted).toContain('--- a/del.txt')
    expect(deleted).toContain('+++ /dev/null')
    expect(deleted).toContain('@@ -1 +0,0 @@')
    expect(deleted).toContain('-bye')

    const modified = createUnifiedDiff({ oldText: 'a\nb\nc\n', newText: 'a\nB\nc\n', oldPath: 'm.txt', newPath: 'm.txt' })
    expect(modified).toContain('--- a/m.txt')
    expect(modified).toContain('+++ b/m.txt')
    expect(modified).toContain('@@ -1,3 +1,3 @@')
    expect(modified).toContain(' a\n-b\n+B\n c')
    expect(modified.startsWith('--- a/m.txt\n+++ b/m.txt\n@@ ')).toBe(true)

    const rename = createUnifiedDiff({ oldText: 'same\n', newText: 'same2\n', oldPath: 'old.txt', newPath: 'new.txt' })
    expect(rename).toContain('--- a/old.txt')
    expect(rename).toContain('+++ b/new.txt')
    expect(rename).toContain('-same')
    expect(rename).toContain('+same2')
  })

  it('纯插入/纯删除的 hunk 起始行符合 unified 约定', () => {
    // 在第 2 行后插入
    const inserted = createUnifiedDiff({ oldText: 'a\nb\nc\n', newText: 'a\nb\nx\nc\n', oldPath: 'f', newPath: 'f' })
    expect(inserted).toContain('@@ -1,3 +1,4 @@')
    expect(inserted).toContain('+x')
    const insertNoCtx = createUnifiedDiff({ oldText: 'a\nb\nc\n', newText: 'a\nb\nx\nc\n', oldPath: 'f', newPath: 'f', contextLines: 0 })
    expect(insertNoCtx).toContain('@@ -2,0 +3 @@')
    // 在文件开头插入
    const atStart = createUnifiedDiff({ oldText: 'a\n', newText: 'x\na\n', oldPath: 'f', newPath: 'f', contextLines: 0 })
    expect(atStart).toContain('@@ -0,0 +1 @@')
    // 删除第 2 行
    const removed = createUnifiedDiff({ oldText: 'a\nb\nc\n', newText: 'a\nc\n', oldPath: 'f', newPath: 'f', contextLines: 0 })
    expect(removed).toContain('@@ -2 +1,0 @@')
  })

  it('相距较远的变化拆成多个 hunk；3 行上下文合并相邻变化', () => {
    const oldLines = Array.from({ length: 20 }, (_, i) => `line-${i}`).join('\n') + '\n'
    const newLines = oldLines.replace('line-1\n', 'LINE-1\n').replace('line-18\n', 'LINE-18\n')
    const diff = createUnifiedDiff({ oldText: oldLines, newText: newLines, oldPath: 'f', newPath: 'f' })
    const hunks = diff.split('\n').filter((l) => l.startsWith('@@'))
    expect(hunks).toHaveLength(2)
    expect(diff).toContain('-line-1')
    expect(diff).toContain('+LINE-1')
    expect(diff).toContain('-line-18')
    expect(diff).toContain('+LINE-18')
    expect(diff).not.toContain(' line-9')

    // 相邻两处变化（间隔 <= 2*context+1）合并为一个 hunk
    const old2 = 'a\nb\nc\nd\ne\nf\ng\nh\n'
    const new2 = 'a\nB\nc\nd\ne\nF\ng\nh\n'
    const merged = createUnifiedDiff({ oldText: old2, newText: new2, oldPath: 'f', newPath: 'f' })
    expect(merged.split('\n').filter((l) => l.startsWith('@@'))).toHaveLength(1)
  })

  it('无末尾换行时标注 \\ No newline at end of file', () => {
    const diff = createUnifiedDiff({ oldText: 'a', newText: 'b', oldPath: 'f', newPath: 'f' })
    expect(diff).toContain('-a')
    expect(diff).toContain('+b')
    expect(diff).toContain('\\ No newline at end of file')
    // 仅删除末尾无换行的行
    const del = createUnifiedDiff({ oldText: 'a', newText: '', oldPath: 'f' })
    expect(del).toContain('-a')
    expect(del).toContain('\\ No newline at end of file')
  })

  it('较大的随机行改动仍产出可解析的 hunk（不丢行）', () => {
    const oldLines = Array.from({ length: 120 }, (_, i) => `v${i}`)
    const newLines = oldLines.map((line, i) => (i % 7 === 0 ? `${line}-changed` : line))
    const ops = diffLines(oldLines, newLines)
    // 操作序列还原 old/new
    expect(ops.filter((o) => o.type !== 'insert').map((o) => o.line)).toEqual(oldLines)
    expect(ops.filter((o) => o.type !== 'delete').map((o) => o.line)).toEqual(newLines)
    const diff = createUnifiedDiff({ oldText: oldLines.join('\n') + '\n', newText: newLines.join('\n') + '\n', oldPath: 'f', newPath: 'f' })
    expect(diff).toContain('-v0')
    expect(diff).toContain('+v0-changed')
    expect(diff).toContain('-v119')
    expect(diff).toContain('+v119-changed')
    // 每个 hunk 头都合法
    for (const hunk of diff.split('\n').filter((l) => l.startsWith('@@'))) {
      expect(hunk).toMatch(/^@@ -\d+(,\d+)? \+\d+(,\d+)? @@$/)
    }
  })

  it('splitDiffLines：去除行尾 CR、末尾换行不产生额外空行', () => {
    expect(splitDiffLines('a\r\nb\r\n')).toEqual(['a', 'b'])
    expect(splitDiffLines('a\nb')).toEqual(['a', 'b'])
    expect(splitDiffLines('')).toEqual([])
    expect(splitDiffLines('\n')).toEqual([''])
  })
})

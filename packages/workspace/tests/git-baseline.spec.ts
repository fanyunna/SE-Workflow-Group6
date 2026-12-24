import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  GIT_INIT_COMMAND,
  buildInitCommand,
  captureBaseline,
  computeWorktreeHash,
  findGitRoot,
  inspectGit,
  makeReadCredential,
  preexistingChanges,
  readTextFile,
  resolveWorkspacePath,
  runShellCommand,
  scanChanges,
  sha256Hex,
  verifyReadCredential,
  type BaselineFile,
  type BaselineSnapshot,
  type PutObject,
} from '@se-workflow/workspace'

let base: string
let root: string

const git = (args: string[], cwd = root): string =>
  execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Tester', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

function initRepo(files: Record<string, string | Buffer>, commit = true): void {
  fs.mkdirSync(root, { recursive: true })
  git(['init', '-q', '.'])
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content)
  }
  if (commit) {
    git(['add', '-A'])
    git(['commit', '-q', '-m', 'init'])
  }
}

function makePutObject(): { putObject: PutObject; objects: Map<string, string>; calls: Array<{ kind: string; relativePath?: string; content: string }> } {
  const objects = new Map<string, string>()
  const calls: Array<{ kind: string; relativePath?: string; content: string }> = []
  const putObject: PutObject = (content, info) => {
    const hash = sha256Hex(content)
    const ref = `${info?.kind === 'diff' ? 'diff' : 'obj'}:${hash}`
    objects.set(ref, content)
    calls.push({ kind: info?.kind ?? 'baseline', relativePath: info?.relativePath, content })
    return ref
  }
  return { putObject, objects, calls }
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'sew-ws-git-'))
  root = path.join(base, 'repo')
  fs.mkdirSync(root, { recursive: true })
})

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true })
})

describe('Git 元数据（isomorphic-git）', () => {
  it('非仓库 → not_repo；目录不存在 → missing', async () => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'a')
    const notRepo = await inspectGit(root)
    expect(notRepo).toMatchObject({ gitState: 'not_repo', gitReady: false, head: null, dirty: false })
    expect(notRepo.root).toBeUndefined()
    expect(await findGitRoot(root)).toBeNull()
    const missing = await inspectGit(path.join(base, 'nope'))
    expect(missing).toMatchObject({ gitState: 'missing', gitReady: false, head: null, dirty: false })
  })

  it('buildInitCommand 返回 git init；经 Shell 执行后空仓库为 ready 且 head=null', async () => {
    expect(GIT_INIT_COMMAND).toBe('git init')
    expect(buildInitCommand()).toBe('git init')
    fs.writeFileSync(path.join(root, 'a.txt'), 'a')
    // 初始化前不可用
    expect((await inspectGit(root)).gitState).toBe('not_repo')
    const init = await runShellCommand({ root, command: buildInitCommand(), cwd: '.' })
    expect(init.state).toBe('exited')
    expect(init.exitCode).toBe(0)
    const info = await inspectGit(root)
    expect(info.gitState).toBe('ready')
    expect(info.gitReady).toBe(true)
    expect(info.head).toBeNull()
    expect(info.dirty).toBe(true) // a.txt 为未跟踪文件
    expect(info.root).toBe(fs.realpathSync(root))
    // 仓库子目录：返回真实根，但绑定子目录时 gitReady=false
    fs.mkdirSync(path.join(root, 'sub'))
    const subInfo = await inspectGit(path.join(root, 'sub'))
    expect(subInfo.gitState).toBe('ready')
    expect(subInfo.gitReady).toBe(false)
    expect(subInfo.root).toBe(fs.realpathSync(root))
    expect(await findGitRoot(path.join(root, 'sub'))).toBe(fs.realpathSync(root))
    // 无文件空仓库：ready 且不脏
    const empty = path.join(base, 'empty')
    fs.mkdirSync(empty)
    await runShellCommand({ root: empty, command: buildInitCommand() })
    const emptyInfo = await inspectGit(empty)
    expect(emptyInfo).toMatchObject({ gitState: 'ready', gitReady: true, head: null, dirty: false })
  })

  it('干净仓库 head 为 40 位 oid；修改/删除/未跟踪/暂存/忽略判定正确', async () => {
    initRepo({ 'a.txt': 'a\n', 'sub/b.txt': 'b\n', '.gitignore': 'ignored.txt\nignored-dir/\n' })
    const clean = await inspectGit(root)
    expect(clean.gitState).toBe('ready')
    expect(clean.gitReady).toBe(true)
    expect(clean.head).toMatch(/^[0-9a-f]{40}$/)
    expect(clean.dirty).toBe(false)

    // 未跟踪但被 .gitignore 忽略：不算脏
    fs.writeFileSync(path.join(root, 'ignored.txt'), 'ignored')
    fs.mkdirSync(path.join(root, 'ignored-dir'))
    fs.writeFileSync(path.join(root, 'ignored-dir', 'x.txt'), 'x')
    expect((await inspectGit(root)).dirty).toBe(false)

    // node_modules 即使未被 gitignore 也不算脏（平台忽略规则）
    fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
    fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'x')
    expect((await inspectGit(root)).dirty).toBe(false)

    // 未跟踪非忽略文件 → 脏
    fs.writeFileSync(path.join(root, 'new.txt'), 'new')
    expect((await inspectGit(root)).dirty).toBe(true)
    fs.rmSync(path.join(root, 'new.txt'))

    // 修改 → 脏
    fs.writeFileSync(path.join(root, 'a.txt'), 'a2\n')
    expect((await inspectGit(root)).dirty).toBe(true)

    // 暂存修改后仍脏（相对 HEAD 有差异）
    git(['add', 'a.txt'])
    expect((await inspectGit(root)).dirty).toBe(true)

    // 提交后干净
    git(['commit', '-q', '-m', 'update'])
    expect((await inspectGit(root)).dirty).toBe(false)

    // 删除 → 脏
    fs.rmSync(path.join(root, 'sub', 'b.txt'))
    expect((await inspectGit(root)).dirty).toBe(true)
  })
})

describe('基线采集', () => {
  it('记录已有修改、未跟踪、敏感/二进制/符号链接；忽略 Git 内部、依赖与 .gitignore 项', async () => {
    initRepo({
      'a.txt': 'base-a\n',
      'b.txt': 'base-b\n',
      'keep.txt': 'keep\n',
      'old.txt': 'rename-me\n',
      '.gitignore': 'ignored.txt\nignored-dir/\n',
    })
    const head = (await inspectGit(root)).head!
    // 运行前用户已有改动：a.txt 修改、old.txt 重命名为 new.txt、若干未跟踪文件
    fs.writeFileSync(path.join(root, 'a.txt'), 'changed-before\n')
    fs.renameSync(path.join(root, 'old.txt'), path.join(root, 'new.txt'))
    fs.writeFileSync(path.join(root, 'c.txt'), 'untracked\n')
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=1\n')
    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 255]))
    fs.symlinkSync('a.txt', path.join(root, 'link.txt'))
    fs.writeFileSync(path.join(root, 'ignored.txt'), 'ignored\n')
    fs.mkdirSync(path.join(root, 'ignored-dir'))
    fs.writeFileSync(path.join(root, 'ignored-dir', 'x.txt'), 'x')
    fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
    fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'x')
    fs.mkdirSync(path.join(root, 'dist'))
    fs.writeFileSync(path.join(root, 'dist', 'out.js'), 'x')

    const { putObject, objects, calls } = makePutObject()
    const baseline = await captureBaseline(root, { putObject, now: () => new Date('2026-01-02T03:04:05.000Z') })

    expect(baseline.head).toBe(head)
    expect(baseline.dirty).toBe(true)
    expect(baseline.capturedAt).toBe('2026-01-02T03:04:05.000Z')
    expect(baseline.root).toBe(fs.realpathSync(root))
    const paths = baseline.files.map((f) => f.relativePath)
    expect(paths).toEqual(['.env', '.gitignore', 'a.txt', 'b.txt', 'bin.dat', 'c.txt', 'keep.txt', 'link.txt', 'new.txt'])
    // 忽略项不进入基线
    for (const ignored of ['ignored.txt', 'ignored-dir/x.txt', 'node_modules/pkg/index.js', 'dist/out.js', '.git/config']) {
      expect(paths, ignored).not.toContain(ignored)
    }

    const byPath = new Map(baseline.files.map((f) => [f.relativePath, f]))
    // 文本：内容存对象，正文进 textContents
    const a = byPath.get('a.txt')!
    expect(a).toMatchObject({ kind: 'file', text: true, truncated: false, contentRef: `obj:${sha256Hex('changed-before\n')}` })
    expect(a.hash).toBe(sha256Hex('changed-before\n'))
    expect(a.size).toBe(Buffer.byteLength('changed-before\n'))
    expect(baseline.textContents?.['a.txt']).toBe('changed-before\n')
    expect(objects.get(a.contentRef!)).toBe('changed-before\n')
    expect(baseline.textContents?.['c.txt']).toBe('untracked\n')

    // 敏感文件：记录摘要与元数据，不存内容、不生成差异材料
    const env = byPath.get('.env')!
    expect(env).toMatchObject({ kind: 'file', text: false, sensitive: true, truncated: true, reason: 'sensitive', contentRef: null })
    expect(env.hash).toBe(sha256Hex('SECRET=1\n'))
    expect(baseline.textContents?.['.env']).toBeUndefined()
    expect(calls.some((c) => c.content.includes('SECRET'))).toBe(false)

    // 二进制：仅摘要与元数据
    const bin = byPath.get('bin.dat')!
    expect(bin).toMatchObject({ kind: 'file', text: false, sensitive: false, truncated: false, reason: 'binary', contentRef: null })
    expect(bin.hash).toBe(sha256Hex(Buffer.from([0, 1, 2, 255])))

    // 符号链接：记录链接目标摘要，不读目标内容
    const link = byPath.get('link.txt')!
    expect(link).toMatchObject({ kind: 'symlink', text: false, contentRef: null, linkTarget: 'a.txt', reason: 'symlink' })
    expect(link.hash).toBe(sha256Hex('symlink:a.txt'))

    // 工作树摘要稳定且与文件列表一致
    expect(baseline.worktreeHash).toBe(computeWorktreeHash(baseline.files))
    expect(baseline.worktreeHash).toMatch(/^[0-9a-f]{64}$/)
    expect(computeWorktreeHash([...baseline.files].reverse())).toBe(baseline.worktreeHash)

    // HEAD→B 已有改动：a.txt 修改；new.txt 由 old.txt 重命名；.env/bin.dat/c.txt/link.txt 新增；b.txt/keep.txt 无
    const pre = baseline.preexisting
    expect(pre.map((p) => `${p.changeType}:${p.relativePath}`)).toEqual([
      'added:.env',
      'modified:a.txt',
      'added:bin.dat',
      'added:c.txt',
      'added:link.txt',
      'renamed:new.txt',
    ])
    const preA = pre.find((p) => p.relativePath === 'a.txt')!
    expect(preA.oldHash).toBe(sha256Hex('base-a\n'))
    expect(preA.newHash).toBe(sha256Hex('changed-before\n'))
    const preRename = pre.find((p) => p.relativePath === 'new.txt')!
    expect(preRename).toMatchObject({ changeType: 'renamed', oldPath: 'old.txt' })
    expect(preRename.oldHash).toBe(sha256Hex('rename-me\n'))
    expect(preRename.newHash).toBe(sha256Hex('rename-me\n'))
    // 单独查询接口：head 不一致时无法标注
    expect(preexistingChanges(head, baseline)).toEqual(baseline.preexisting)
    expect(preexistingChanges('0'.repeat(40), baseline)).toEqual([])

    // 再次采集（同一工作树）摘要不变；无 putObject 时 contentRef=null 但文本仍可审查
    const noPut = await captureBaseline(root)
    expect(noPut.worktreeHash).toBe(baseline.worktreeHash)
    expect(noPut.files.find((f) => f.relativePath === 'a.txt')?.contentRef).toBeNull()
    expect(noPut.textContents?.['a.txt']).toBe('changed-before\n')
  })

  it('干净仓库：HEAD→B 无已有改动；dirty=false；未跟踪但被忽略/依赖缓存不计入；tracked 且被平台忽略的文件被排除', async () => {
    initRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
    const clean = await captureBaseline(root)
    expect(clean.dirty).toBe(false)
    expect(clean.preexisting).toEqual([])
    expect(clean.files.map((f) => f.relativePath)).toEqual(['a.txt', 'b.txt'])

    // 被 .gitignore 忽略的文件不进入基线
    fs.writeFileSync(path.join(root, '.gitignore'), 'secret.tmp\n')
    git(['add', '.gitignore'])
    git(['commit', '-q', '-m', 'ignore'])
    fs.writeFileSync(path.join(root, 'secret.tmp'), 'x')
    const withIgnore = await captureBaseline(root)
    expect(withIgnore.files.map((f) => f.relativePath)).toEqual(['.gitignore', 'a.txt', 'b.txt'])
    expect(withIgnore.dirty).toBe(false)
    expect(withIgnore.preexisting).toEqual([])
  })

  it('includeText:false 时快照不携带正文（由 server 持久化对象后用 readBaselineText 取回）', async () => {
    initRepo({ 'a.txt': 'hello\n' })
    const { putObject, objects } = makePutObject()
    const baseline = await captureBaseline(root, { includeText: false, putObject })
    expect(baseline.textContents).toBeUndefined()
    const a = baseline.files.find((f) => f.relativePath === 'a.txt')!
    expect(a.contentRef).toBeTruthy()
    expect(objects.get(a.contentRef!)).toBe('hello\n')
    fs.writeFileSync(path.join(root, 'a.txt'), 'hello2\n')
    // 不传 readBaselineText：旧文本不可得 → 不生成 diff，complete=false
    const noReader = await scanChanges({ root, baseline, putObject })
    expect(noReader.files[0]?.truncated).toBe(true)
    expect(noReader.files[0]?.reason).toBe('baseline_text_unavailable')
    expect(noReader.complete).toBe(false)
    // 传 readBaselineText：从对象存储取回旧文本，生成 diff
    const diffs = new Map<string, string>()
    const withReader = await scanChanges({
      root,
      baseline,
      putObject: (content, info) => {
        const ref = `diff:${sha256Hex(content)}`
        diffs.set(ref, content)
        void info
        return ref
      },
      readBaselineText: (file) => (file.contentRef ? objects.get(file.contentRef) : undefined),
    })
    expect(withReader.files[0]?.diffRef).toBeTruthy()
    expect(diffs.get(withReader.files[0]!.diffRef!)).toContain('+hello2')
    expect(withReader.complete).toBe(true)
  })

  it('非 Git 目录也可采集基线（降级为文件系统遍历，无 .gitignore 识别）', async () => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n')
    fs.mkdirSync(path.join(root, 'node_modules'))
    fs.writeFileSync(path.join(root, 'node_modules', 'x.js'), 'x')
    const baseline = await captureBaseline(root)
    expect(baseline.head).toBeNull()
    expect(baseline.dirty).toBe(false)
    expect(baseline.preexisting).toEqual([])
    expect(baseline.files.map((f) => f.relativePath)).toEqual(['a.txt'])
  })
})

describe('变更扫描（B→C）', () => {
  it('新增/修改/删除/重命名/二进制/敏感/来源归因/diff 内容与计数', async () => {
    initRepo({
      '.env': 'SECRET=1\n',
      '.gitignore': 'ignored.txt\n',
      'bin.dat': Buffer.from([0, 1, 2]),
      'del.txt': 'bye\n',
      'keep.txt': 'keep\n',
      'mod.txt': 'old\n',
      'rename-src.txt': 'same\n',
    })
    const baselineObjects = new Map<string, string>()
    const baseline = await captureBaseline(root, {
      putObject: (content) => {
        const ref = `base:${sha256Hex(content)}`
        baselineObjects.set(ref, content)
        return ref
      },
    })
    expect(baseline.preexisting).toEqual([])

    // 运行期间的变化
    fs.writeFileSync(path.join(root, 'mod.txt'), 'new\n')
    fs.rmSync(path.join(root, 'del.txt'))
    fs.renameSync(path.join(root, 'rename-src.txt'), path.join(root, 'rename-dst.txt'))
    fs.writeFileSync(path.join(root, 'added.txt'), 'hello\n')
    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 9, 2]))
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=2\n')
    fs.writeFileSync(path.join(root, 'ignored.txt'), 'ignored but gitignored\n')

    const diffs = new Map<string, string>()
    const scan = await scanChanges({
      root,
      baseline,
      putObject: (content, info) => {
        expect(info?.kind).toBe('diff')
        const ref = `diff:${sha256Hex(content)}`
        diffs.set(ref, content)
        return ref
      },
      sources: {
        'mod.txt': 'agent',
        'added.txt': 'external',
        'rename-dst.txt': 'command',
      },
      now: () => new Date('2026-01-02T03:05:00.000Z'),
    })

    expect(scan.scannedAt).toBe('2026-01-02T03:05:00.000Z')
    expect(scan.baselineHead).toBe(baseline.head)
    expect(scan.files.map((f) => `${f.changeType}:${f.path}`)).toEqual([
      'modified:.env',
      'added:added.txt',
      'modified:bin.dat',
      'deleted:del.txt',
      'modified:mod.txt',
      'renamed:rename-dst.txt',
    ])
    const byPath = new Map(scan.files.map((f) => [f.path, f]))

    // 修改文本：diff 内容 + 来源
    const mod = byPath.get('mod.txt')!
    expect(mod).toMatchObject({ changeType: 'modified', source: 'agent', binary: false, truncated: false })
    expect(mod.oldPath).toBeUndefined()
    expect(mod.oldHash).toBe(sha256Hex('old\n'))
    expect(mod.newHash).toBe(sha256Hex('new\n'))
    expect(mod.oldSize).toBe(4)
    expect(mod.newSize).toBe(4)
    const modDiff = diffs.get(mod.diffRef!)!
    expect(modDiff).toContain('--- a/mod.txt')
    expect(modDiff).toContain('+++ b/mod.txt')
    expect(modDiff).toContain('-old')
    expect(modDiff).toContain('+new')

    // 新增文本：--- /dev/null，全部 + 行
    const added = byPath.get('added.txt')!
    expect(added).toMatchObject({ changeType: 'added', source: 'external', binary: false, truncated: false })
    expect(added.oldHash).toBeNull()
    expect(added.newHash).toBe(sha256Hex('hello\n'))
    const addedDiff = diffs.get(added.diffRef!)!
    expect(addedDiff).toContain('--- /dev/null')
    expect(addedDiff).toContain('+++ b/added.txt')
    expect(addedDiff).toContain('+hello')

    // 删除文本：+++ /dev/null，全部 - 行；无法归因 → unconfirmed
    const del = byPath.get('del.txt')!
    expect(del).toMatchObject({ changeType: 'deleted', source: 'unconfirmed', binary: false, truncated: false })
    expect(del.newHash).toBeNull()
    const delDiff = diffs.get(del.diffRef!)!
    expect(delDiff).toContain('--- a/del.txt')
    expect(delDiff).toContain('+++ /dev/null')
    expect(delDiff).toContain('-bye')

    // 重命名（同摘要）：带 oldPath，不生成 diff
    const renamed = byPath.get('rename-dst.txt')!
    expect(renamed).toMatchObject({ changeType: 'renamed', oldPath: 'rename-src.txt', source: 'command', binary: false, truncated: false })
    expect(renamed.oldHash).toBe(sha256Hex('same\n'))
    expect(renamed.newHash).toBe(sha256Hex('same\n'))
    expect(renamed.diffRef).toBeUndefined()

    // 二进制：仅摘要与元数据，无 diffRef
    const bin = byPath.get('bin.dat')!
    expect(bin).toMatchObject({ changeType: 'modified', binary: true, truncated: false, source: 'unconfirmed' })
    expect(bin.diffRef).toBeUndefined()

    // 敏感文件：清单只提示变化，不含内容与差异
    const env = byPath.get('.env')!
    expect(env).toMatchObject({ changeType: 'modified', sensitive: true, truncated: true, reason: 'sensitive', binary: false, source: 'unconfirmed' })
    expect(env.diffRef).toBeUndefined()
    expect(env.newHash).toBe(sha256Hex('SECRET=2\n'))
    expect([...diffs.values()].some((d) => d.includes('SECRET'))).toBe(false)

    // 被 .gitignore 忽略的文件不进入变更集
    expect(byPath.has('ignored.txt')).toBe(false)

    // 计数
    expect(scan.counts).toEqual({ added: 1, modified: 3, deleted: 1, renamed: 1, binary: 1, unconfirmed: 3 })
    expect(scan.complete).toBe(true)
    expect(scan.errors).toEqual([])
    expect(scan.worktreeHash).not.toBe(baseline.worktreeHash)

    // 无变更扫描：files 为空、摘要与当前基线一致
    const baseline2 = await captureBaseline(root)
    const scan2 = await scanChanges({ root, baseline: baseline2 })
    expect(scan2.files).toEqual([])
    expect(scan2.counts).toEqual({ added: 0, modified: 0, deleted: 0, renamed: 0, binary: 0, unconfirmed: 0 })
    expect(scan2.complete).toBe(true)
    expect(scan2.worktreeHash).toBe(baseline2.worktreeHash)
    expect(scan2.baselineHead).toBe(baseline2.head)
  })

  it('sources 支持函数与 * 默认值；未命中为 unconfirmed', async () => {
    initRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' })
    const baseline = await captureBaseline(root)
    fs.writeFileSync(path.join(root, 'a.txt'), 'a2\n')
    fs.writeFileSync(path.join(root, 'b.txt'), 'b2\n')
    fs.writeFileSync(path.join(root, 'c.txt'), 'c2\n')
    const byFn = await scanChanges({
      root,
      baseline,
      sources: ({ path: p }) => (p === 'a.txt' ? 'agent' : p === 'b.txt' ? 'command' : 'external'),
    })
    expect(Object.fromEntries(byFn.files.map((f) => [f.path, f.source]))).toEqual({ 'a.txt': 'agent', 'b.txt': 'command', 'c.txt': 'external' })
    const byMap = await scanChanges({ root, baseline, sources: { '*': 'command', 'a.txt': 'agent' } })
    expect(Object.fromEntries(byMap.files.map((f) => [f.path, f.source]))).toEqual({ 'a.txt': 'agent', 'b.txt': 'command', 'c.txt': 'command' })
    const byDefault = await scanChanges({ root, baseline })
    expect(byDefault.counts.unconfirmed).toBe(3)
    const single = await scanChanges({ root, baseline, sources: 'agent' })
    expect(Object.fromEntries(single.files.map((f) => [f.path, f.source]))).toEqual({ 'a.txt': 'agent', 'b.txt': 'agent', 'c.txt': 'agent' })
  })

  it('文本差异超过 maxDiffBytes → truncated:true + diff_too_large，不存 diffRef，complete=false', async () => {
    initRepo({ 'big.txt': 'line-0\n' })
    const baseline = await captureBaseline(root)
    const lines = Array.from({ length: 40 }, (_, i) => `changed-line-${i}`).join('\n') + '\n'
    fs.writeFileSync(path.join(root, 'big.txt'), lines)
    const diffs = new Map<string, string>()
    const putObject: PutObject = (content) => {
      const ref = `diff:${sha256Hex(content)}`
      diffs.set(ref, content)
      return ref
    }
    const limited = await scanChanges({ root, baseline, putObject, maxDiffBytes: 100 })
    expect(limited.files).toHaveLength(1)
    expect(limited.files[0]).toMatchObject({ changeType: 'modified', binary: false, truncated: true, reason: 'diff_too_large' })
    expect(limited.files[0]?.diffRef).toBeUndefined()
    expect(limited.complete).toBe(false)
    expect(diffs.size).toBe(0)

    // 放宽上限后可生成 diff；不传 putObject 时仍计算差异但不存 diffRef、truncated=false
    const ok = await scanChanges({ root, baseline, putObject, maxDiffBytes: 2 * 1024 * 1024 })
    expect(ok.files[0]?.truncated).toBe(false)
    expect(ok.files[0]?.diffRef).toBeTruthy()
    expect(ok.complete).toBe(true)
    expect(diffs.get(ok.files[0]!.diffRef!)).toContain('+changed-line-0')
    const noStore = await scanChanges({ root, baseline })
    expect(noStore.files[0]?.truncated).toBe(false)
    expect(noStore.files[0]?.diffRef).toBeUndefined()
    expect(noStore.complete).toBe(true)
  })

  it('重命名仅在同摘要时识别；内容同时变化时表现为删除+新增', async () => {
    initRepo({ 'old.txt': 'same\n', 'move.txt': 'before\n' })
    const baseline = await captureBaseline(root)
    fs.renameSync(path.join(root, 'old.txt'), path.join(root, 'new.txt'))
    fs.renameSync(path.join(root, 'move.txt'), path.join(root, 'moved.txt'))
    fs.writeFileSync(path.join(root, 'moved.txt'), 'after\n')
    const scan = await scanChanges({ root, baseline })
    const byPath = new Map(scan.files.map((f) => [f.path, f]))
    expect(byPath.get('new.txt')).toMatchObject({ changeType: 'renamed', oldPath: 'old.txt' })
    expect(byPath.get('moved.txt')).toMatchObject({ changeType: 'added' })
    expect(byPath.get('moved.txt')!.oldPath).toBeUndefined()
    expect(byPath.get('move.txt')).toMatchObject({ changeType: 'deleted' })
    expect(scan.counts).toMatchObject({ added: 1, deleted: 1, renamed: 1 })
  })

  it('基线中的二进制/符号链接变化：不生成 diff；符号链接改为普通文件标记 truncated', async () => {
    initRepo({ 'bin.dat': Buffer.from([0, 1]), 'real.txt': 'real\n' })
    fs.symlinkSync('real.txt', path.join(root, 'link.txt'))
    git(['add', 'link.txt'])
    git(['commit', '-q', '-m', 'link'])
    const baseline = await captureBaseline(root)
    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 2]))
    fs.rmSync(path.join(root, 'link.txt'))
    fs.writeFileSync(path.join(root, 'link.txt'), 'now text\n')
    const scan = await scanChanges({ root, baseline })
    const byPath = new Map(scan.files.map((f) => [f.path, f]))
    expect(byPath.get('bin.dat')).toMatchObject({ changeType: 'modified', binary: true })
    expect(byPath.get('bin.dat')!.diffRef).toBeUndefined()
    expect(byPath.get('link.txt')).toMatchObject({ changeType: 'modified', binary: false, truncated: true, reason: 'symlink' })
    expect(byPath.get('link.txt')!.diffRef).toBeUndefined()
  })
})

describe('由 server 从数据库重建的基线（丢失扩展字段、mode 为八进制串的十进制误读值）', () => {
  it('不因 mode 误读误报全量修改；删除的敏感文件仍按敏感处理，不冒充二进制', async () => {
    initRepo({
      '.env': 'SECRET=1\n',
      'a.txt': 'a\n',
      'bin.dat': Buffer.from([0, 1]),
      'big.txt': 'x'.repeat(300),
    })
    const objects = new Map<string, string>()
    const baseline = await captureBaseline(root, {
      includeText: false,
      maxTextBytes: 100,
      putObject: (content) => {
        const ref = `obj:${sha256Hex(content)}`
        objects.set(ref, content)
        return ref
      },
    })
    // 模拟 runtime.baselineSnapshotForRun：只保留基础字段；mode 用 Number(八进制字符串) 误读
    const reconstructed: BaselineSnapshot = {
      head: baseline.head,
      dirty: baseline.dirty,
      worktreeHash: baseline.worktreeHash,
      preexisting: baseline.preexisting,
      capturedAt: baseline.capturedAt,
      root: baseline.root,
      files: baseline.files.map((f) => ({
        relativePath: f.relativePath,
        kind: f.kind,
        mode: Number(f.mode.toString(8)), // 420 -> '644' -> 644（十进制误读）
        size: f.size,
        hash: f.hash,
        contentRef: f.contentRef ?? null,
        text: f.text,
      })),
    }
    // 修改 a.txt，删除 .env 与 big.txt，修改 bin.dat；keep 型未变文件不应被误报
    fs.writeFileSync(path.join(root, 'a.txt'), 'a2\n')
    fs.rmSync(path.join(root, '.env'))
    fs.rmSync(path.join(root, 'big.txt'))
    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 2]))
    const diffs = new Map<string, string>()
    const scan = await scanChanges({
      root,
      baseline: reconstructed,
      maxTextBytes: 100,
      putObject: (content) => {
        const ref = `diff:${sha256Hex(content)}`
        diffs.set(ref, content)
        return ref
      },
      readBaselineText: (file) => (file.contentRef ? objects.get(file.contentRef) : null),
    })
    expect(scan.files.map((f) => `${f.changeType}:${f.path}`)).toEqual(['deleted:.env', 'modified:a.txt', 'deleted:big.txt', 'modified:bin.dat'])
    const byPath = new Map(scan.files.map((f) => [f.path, f]))
    const env = byPath.get('.env')!
    expect(env).toMatchObject({ changeType: 'deleted', sensitive: true, truncated: true, reason: 'sensitive', binary: false })
    expect(env.diffRef).toBeUndefined()
    const a = byPath.get('a.txt')!
    expect(a).toMatchObject({ changeType: 'modified', binary: false, truncated: false, source: 'unconfirmed' })
    expect(diffs.get(a.diffRef!)).toContain('+a2')
    expect(byPath.get('bin.dat')).toMatchObject({ changeType: 'modified', binary: true })
  })
})

describe('基线中的文本大小上限', () => {
  it('超过 maxTextBytes 的文本按超限处理：仅摘要与元数据，不存内容', async () => {
    initRepo({ 'huge.txt': 'x'.repeat(300) })
    const { putObject, calls } = makePutObject()
    const baseline = await captureBaseline(root, { putObject, maxTextBytes: 100 })
    const huge = baseline.files.find((f) => f.relativePath === 'huge.txt')!
    expect(huge).toMatchObject({ text: false, truncated: true, reason: 'file_too_large', contentRef: null })
    expect(huge.hash).toBe(sha256Hex('x'.repeat(300)))
    expect(calls).toEqual([])
    expect(baseline.textContents).toEqual({})
    // 改为小文本后：旧内容不可用 → 不生成 diff 且 complete=false
    fs.writeFileSync(path.join(root, 'huge.txt'), 'small\n')
    const scan = await scanChanges({ root, baseline, maxTextBytes: 100 })
    expect(scan.files[0]).toMatchObject({ changeType: 'modified', truncated: true, reason: 'baseline_text_unavailable' })
    expect(scan.complete).toBe(false)
  })
})

describe('A11 / A24：命令后再扫描与读取凭据失效（工作区侧证据）', () => {
  it('外部/命令写入后重新扫描可见；旧读取凭据因摘要变化失效；越界符号链接不会被旧凭据覆盖', async () => {
    initRepo({ 'src/a.ts': 'export const a = 1\n', 'src/b.ts': 'export const b = 2\n' })
    const baseline = await captureBaseline(root)
    // 读取并签发凭据（模拟 read 工具）
    const read = readTextFile(root, 'src/a.ts')
    const credential = makeReadCredential({
      agentId: 'worker-ui',
      taskId: 'T-01',
      relativePath: read.relativePath,
      realPath: read.realPath,
      hash: read.hash,
      epoch: 7,
    })
    expect(verifyReadCredential({ credential, currentHash: read.hash, currentRealPath: read.realPath, epoch: 7 }).ok).toBe(true)

    // Shell 命令修改 src/a.ts（外部进程写入，无法归因时由调用方标 command）
    const run = await runShellCommand({ root, command: "node -e \"process.stdout.write('export const a = 2\\n')\" > src/a.ts", cwd: '.' })
    expect(run.state).toBe('exited')
    // 重新读取得到新摘要，旧凭据失效
    const reread = readTextFile(root, 'src/a.ts')
    expect(reread.hash).not.toBe(read.hash)
    expect(verifyReadCredential({ credential, currentHash: reread.hash, currentRealPath: reread.realPath, epoch: 7 })).toMatchObject({
      ok: false,
      errorCode: 'STALE_FILE',
      reason: 'HASH_MISMATCH',
    })
    // 重新扫描：新增 diff 可见（不能套用旧审查/旧差异）
    const scanned = await scanChanges({ root, baseline, putObject: (c) => `diff:${sha256Hex(c)}`, sources: { 'src/a.ts': 'command' } })
    expect(scanned.files.map((f) => `${f.changeType}:${f.path}:${f.source}`)).toEqual(['modified:src/a.ts:command'])
    expect(scanned.files[0]?.diffRef).toBeTruthy()
    expect(scanned.worktreeHash).not.toBe(baseline.worktreeHash)

    // 越界符号链接替换文件：路径解析拒绝，不能沿用旧凭据写入
    fs.rmSync(path.join(root, 'src', 'b.ts'))
    fs.symlinkSync(path.join(base, 'outside-secret.txt'), path.join(root, 'src', 'b.ts'))
    fs.writeFileSync(path.join(base, 'outside-secret.txt'), 'outside\n')
    const resolved = resolveWorkspacePath(root, 'src/b.ts')
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) expect(resolved.errorCode).toBe('PATH_FORBIDDEN')
  })
})

// 供类型检查使用：确保导出的类型可用于外部（不产生运行时行为）
export type _UsedTypes = { f: BaselineFile; b: BaselineSnapshot }

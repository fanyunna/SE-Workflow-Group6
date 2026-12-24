import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  WorkspaceError,
  applyEdits,
  atomicWriteFile,
  commitEdits,
  createDirectory,
  createFile,
  deletePath,
  editFile,
  getFileInfo,
  globFiles,
  grepFiles,
  listDirectory,
  movePath,
  overwriteFile,
  previewEdits,
  readTextFile,
  sha256Hex,
} from '@se-workflow/workspace'

let base: string
let root: string
let outside: string

function errCode(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    if (error instanceof WorkspaceError) return error.code
    throw error
  }
  throw new Error('预期抛出 WorkspaceError，但函数正常返回')
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'sew-ws-files-'))
  root = path.join(base, 'root')
  outside = path.join(base, 'outside')
  fs.mkdirSync(root)
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, 'outside.txt'), 'outside\n')
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src', 'a.txt'), 'line1\nline2\nline3\n')
  fs.writeFileSync(path.join(root, 'src', 'b.ts'), 'export const b = 2\n')
  fs.mkdirSync(path.join(root, 'src', 'nested'))
  fs.writeFileSync(path.join(root, 'src', 'nested', 'deep.txt'), 'deep\n')
  fs.writeFileSync(path.join(root, 'big.txt'), 'x'.repeat(5000))
  fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 3]))
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=1\n')
  fs.mkdirSync(path.join(root, 'node_modules'))
  fs.writeFileSync(path.join(root, 'node_modules', 'x.js'), 'module.exports = 1\n')
  fs.mkdirSync(path.join(root, '.git'))
  fs.writeFileSync(path.join(root, '.git', 'config'), '[core]\n')
  fs.mkdirSync(path.join(root, 'docs'))
  fs.writeFileSync(path.join(root, 'docs', 'requirements.md'), '# requirements\n')
  fs.writeFileSync(path.join(root, 'docs', 'design.md'), '# design\n')
  fs.writeFileSync(path.join(root, 'task.md'), '# tasks\n')
  fs.mkdirSync(path.join(root, 'docs', 'workflow'))
  fs.writeFileSync(path.join(root, 'docs', 'workflow', 'plan.md'), '# plan\n')
  fs.mkdirSync(path.join(root, 'logs'))
  fs.writeFileSync(path.join(root, 'logs', 'app.log'), 'log line\n')
  fs.writeFileSync(path.join(root, 'lit.txt'), 'a.b\naxb\n')
})

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true })
})

describe('readTextFile', () => {
  it('整文件读取：内容/摘要/大小/行数/不截断', () => {
    const res = readTextFile(root, 'src/a.txt')
    expect(res.content).toBe('line1\nline2\nline3\n')
    expect(res.hash).toBe(sha256Hex('line1\nline2\nline3\n'))
    expect(res.size).toBe(18)
    expect(res.bytes).toBe(18)
    expect(res.lineCount).toBe(3)
    expect(res.truncated).toBe(false)
    expect(res.range).toBeUndefined()
    expect(res.relativePath).toBe('src/a.txt')
    expect(res.realPath).toBe(fs.realpathSync(path.join(root, 'src', 'a.txt')))
  })

  it('行区间读取：1 基闭区间、越界收敛、范围外标记 truncated', () => {
    const single = readTextFile(root, 'src/a.txt', { startLine: 2, endLine: 2 })
    expect(single.content).toBe('line2')
    expect(single.truncated).toBe(true)
    expect(single.range).toEqual({ startLine: 2, endLine: 2, totalLines: 3 })
    expect(single.hash).toBe(sha256Hex('line1\nline2\nline3\n'))

    const tail = readTextFile(root, 'src/a.txt', { startLine: 2 })
    expect(tail.content).toBe('line2\nline3\n')
    expect(tail.truncated).toBe(true)
    expect(tail.range).toEqual({ startLine: 2, endLine: 3, totalLines: 3 })

    const clamped = readTextFile(root, 'src/a.txt', { startLine: 1, endLine: 99 })
    expect(clamped.content).toBe('line1\nline2\nline3\n')
    expect(clamped.truncated).toBe(false)

    const beyond = readTextFile(root, 'src/a.txt', { startLine: 10 })
    expect(beyond.content).toBe('')
    expect(beyond.truncated).toBe(true)

    const all = readTextFile(root, 'src/a.txt', { startLine: 1, endLine: 3 })
    expect(all.content).toBe('line1\nline2\nline3\n')
    expect(all.truncated).toBe(false)
    expect(all.range).toEqual({ startLine: 1, endLine: 3, totalLines: 3 })
  })

  it('CRLF 行区间返回 LF 规范化文本；空文件返回空内容', () => {
    fs.writeFileSync(path.join(root, 'crlf.txt'), 'a\r\nb\r\nc\r\n')
    const res = readTextFile(root, 'crlf.txt', { startLine: 2, endLine: 2 })
    expect(res.content).toBe('b')
    expect(res.lineCount).toBe(3)
    fs.writeFileSync(path.join(root, 'empty.txt'), '')
    const empty = readTextFile(root, 'empty.txt')
    expect(empty.content).toBe('')
    expect(empty.lineCount).toBe(0)
    expect(empty.truncated).toBe(false)
  })

  it('字节上限截断并标记', () => {
    const res = readTextFile(root, 'big.txt', { maxBytes: 10 })
    expect(Buffer.byteLength(res.content, 'utf8')).toBeLessThanOrEqual(10)
    expect(res.truncated).toBe(true)
    expect(res.size).toBe(5000)
    expect(res.hash).toBe(sha256Hex('x'.repeat(5000)))
    expect(res.range).toBeDefined()
  })

  it('受保护/二进制/目录/缺失/非法区间分别报错', () => {
    expect(errCode(() => readTextFile(root, '.env'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => readTextFile(root, '.git/config'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => readTextFile(root, 'node_modules/x.js'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => readTextFile(root, 'bin.dat'))).toBe('UNSUPPORTED')
    expect(errCode(() => readTextFile(root, 'src'))).toBe('TOOL_INVALID_ARGS')
    expect(errCode(() => readTextFile(root, 'src/missing.txt'))).toBe('NOT_FOUND')
    expect(errCode(() => readTextFile(root, '../outside/outside.txt'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => readTextFile(root, 'src/a.txt', { startLine: 0 }))).toBe('TOOL_INVALID_ARGS')
    expect(errCode(() => readTextFile(root, 'src/a.txt', { startLine: 3, endLine: 1 }))).toBe('TOOL_INVALID_ARGS')
    // 规格文档可读
    expect(readTextFile(root, 'docs/requirements.md').content).toBe('# requirements\n')
    // 普通 .log 文件可读
    expect(readTextFile(root, 'logs/app.log').content).toBe('log line\n')
  })
})

describe('getFileInfo / listDirectory', () => {
  it('getFileInfo：文件/目录/符号链接/受保护', () => {
    const info = getFileInfo(root, 'src/a.txt')
    expect(info).toMatchObject({ relativePath: 'src/a.txt', kind: 'file', isSymlink: false, size: 18, text: true, hashAlgorithm: 'sha256' })
    expect(info.hash).toBe(sha256Hex('line1\nline2\nline3\n'))
    const dir = getFileInfo(root, 'src')
    expect(dir.kind).toBe('directory')
    expect(dir.hash).toBeUndefined()
    fs.symlinkSync(path.join(root, 'src'), path.join(root, 'link-in'), 'junction')
    const link = getFileInfo(root, 'link-in')
    expect(link.kind).toBe('directory')
    expect(link.isSymlink).toBe(true)
    expect(link.linkTarget).toBe(path.join(root, 'src'))
    expect(link.realPath).toBe(fs.realpathSync(path.join(root, 'src')))
    expect(errCode(() => getFileInfo(root, '.env'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => getFileInfo(root, 'nope.txt'))).toBe('NOT_FOUND')
    const bin = getFileInfo(root, 'bin.dat')
    expect(bin.text).toBe(false)
  })

  it('listDirectory：默认隐藏忽略目录与敏感文件、目录优先、父路径与符号链接标记', () => {
    fs.symlinkSync(path.join(root, 'src'), path.join(root, 'link-in'), 'junction')
    fs.symlinkSync(outside, path.join(root, 'link-out'), 'junction')
    const res = listDirectory(root)
    expect(res.path).toBe('.')
    expect(res.parent).toBeNull()
    expect(res.truncated).toBe(false)
    const names = res.entries.map((e) => e.name)
    expect(names).not.toContain('.env')
    expect(names).not.toContain('.git')
    expect(names).not.toContain('node_modules')
    expect(names).toContain('src')
    expect(names).toContain('docs')
    expect(names).toContain('logs')
    expect(names).toContain('link-in')
    expect(names).toContain('link-out')
    // 目录在前、符号链接其次、文件最后
    const kinds = res.entries.map((e) => e.kind)
    const firstFile = kinds.indexOf('file')
    const lastDir = kinds.lastIndexOf('directory')
    expect(lastDir).toBeLessThan(firstFile)
    const outLink = res.entries.find((e) => e.name === 'link-out')!
    expect(outLink).toMatchObject({ kind: 'symlink', external: true })
    const inLink = res.entries.find((e) => e.name === 'link-in')!
    expect(inLink).toMatchObject({ kind: 'symlink', external: false })

    const sub = listDirectory(root, 'src')
    expect(sub.path).toBe('src')
    expect(sub.parent).toBe('.')
    expect(sub.entries.map((e) => e.name)).toEqual(['nested', 'a.txt', 'b.ts'])

    const logs = listDirectory(root, 'logs')
    expect(logs.entries.map((e) => e.name)).toEqual(['app.log'])

    const included = listDirectory(root, '.', { includeProtected: true })
    const includedNames = included.entries.map((e) => e.name)
    expect(includedNames).toContain('.env')
    expect(includedNames).toContain('.git')
    expect(includedNames).toContain('node_modules')
    expect(included.entries.find((e) => e.name === '.env')).toMatchObject({ sensitive: true })

    const limited = listDirectory(root, '.', { limit: 2 })
    expect(limited.entries).toHaveLength(2)
    expect(limited.truncated).toBe(true)

    expect(errCode(() => listDirectory(root, 'src/a.txt'))).toBe('TOOL_INVALID_ARGS')
    expect(errCode(() => listDirectory(root, '.env'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => listDirectory(root, 'missing-dir'))).toBe('NOT_FOUND')
  })
})

describe('globFiles / grepFiles', () => {
  it('glob：**、*、?、{a,b}、基准目录、敏感过滤与结果上限', () => {
    const allTxt = globFiles(root, '**/*.txt')
    // 字典序：big.txt, lit.txt, src/a.txt, src/nested/deep.txt
    expect(allTxt.matches.map((m) => m.relativePath)).toEqual(['big.txt', 'lit.txt', 'src/a.txt', 'src/nested/deep.txt'])

    expect(globFiles(root, '*.txt').matches.map((m) => m.relativePath)).toEqual(['big.txt', 'lit.txt'])
    expect(globFiles(root, 'src/*.{txt,ts}').matches.map((m) => m.relativePath)).toEqual(['src/a.txt', 'src/b.ts'])
    expect(globFiles(root, 'src/?.ts').matches.map((m) => m.relativePath)).toEqual(['src/b.ts'])
    expect(globFiles(root, 'src/*.ts').matches.map((m) => m.relativePath)).toEqual(['src/b.ts'])
    expect(globFiles(root, 'src/{a.txt,b.ts}').matches.map((m) => m.relativePath)).toEqual(['src/a.txt', 'src/b.ts'])

    const everything = globFiles(root, '**/*')
    const allNames = everything.matches.map((m) => m.relativePath)
    expect(allNames).toContain('docs/requirements.md')
    expect(allNames).toContain('logs/app.log')
    expect(allNames).toContain('src/nested/deep.txt')
    expect(allNames).not.toContain('.env')
    expect(allNames).not.toContain('node_modules/x.js')
    expect(allNames).not.toContain('.git/config')

    // 基准目录：pattern 相对基准目录匹配，返回相对工作区根路径
    expect(globFiles(root, '*.txt', { path: 'src' }).matches.map((m) => m.relativePath)).toEqual(['src/a.txt'])
    expect(globFiles(root, '**/*.txt', { path: 'src' }).matches.map((m) => m.relativePath)).toEqual(['src/a.txt', 'src/nested/deep.txt'])
    expect(globFiles(root, '*.ts', { path: 'src' }).matches.map((m) => m.relativePath)).toEqual(['src/b.ts'])

    // 敏感文件不进入 glob（即使模式匹配）
    expect(globFiles(root, '**/.env*').matches).toEqual([])
    expect(globFiles(root, '**/*.log').matches.map((m) => m.relativePath)).toEqual(['logs/app.log'])

    const limited = globFiles(root, '**/*', { maxResults: 2 })
    expect(limited.matches).toHaveLength(2)
    expect(limited.truncated).toBe(true)

    expect(errCode(() => globFiles(root, ''))).toBe('TOOL_INVALID_ARGS')
    expect(errCode(() => globFiles(root, '*.txt', { path: 'src/a.txt' }))).toBe('TOOL_INVALID_ARGS')
    expect(errCode(() => globFiles(root, '*.txt', { path: 'missing' }))).toBe('NOT_FOUND')
  })

  it('grep：正则/字面量、大小写、glob 过滤、结果上限、跳过二进制与受保护', () => {
    const m1 = grepFiles(root, 'line2')
    expect(m1.matches).toEqual([{ relativePath: 'src/a.txt', line: 2, column: 1, text: 'line2' }])
    expect(m1.filesScanned).toBeGreaterThan(0)
    expect(m1.skippedFiles).toBeGreaterThanOrEqual(1)

    const allLines = grepFiles(root, '^line\\d$')
    expect(allLines.matches.map((m) => m.line)).toEqual([1, 2, 3])

    // 字面量 vs 正则
    expect(grepFiles(root, 'a.b', { mode: 'literal' }).matches.map((m) => m.relativePath)).toEqual(['lit.txt'])
    const literalLines = grepFiles(root, 'a.b', { mode: 'literal' }).matches
    expect(literalLines).toHaveLength(1)
    expect(literalLines[0]!.line).toBe(1)
    expect(grepFiles(root, 'a\\.b').matches).toHaveLength(1)
    expect(grepFiles(root, 'a.b').matches).toHaveLength(2)

    // 大小写
    expect(grepFiles(root, 'LINE1', { caseSensitive: true }).matches).toEqual([])
    expect(grepFiles(root, 'LINE1', { caseSensitive: false }).matches.map((m) => m.relativePath)).toEqual(['src/a.txt'])

    // glob 过滤（相对基准目录）
    expect(grepFiles(root, 'export', { glob: '*.ts' }).matches.map((m) => m.relativePath)).toEqual(['src/b.ts'])
    expect(grepFiles(root, 'deep', { path: 'src' }).matches.map((m) => m.relativePath)).toEqual(['src/nested/deep.txt'])

    // 结果上限
    const limited = grepFiles(root, 'line\\d', { maxResults: 2 })
    expect(limited.matches).toHaveLength(2)
    expect(limited.truncated).toBe(true)

    // 跳过二进制、敏感文件、node_modules
    expect(grepFiles(root, 'SECRET').matches).toEqual([])
    expect(grepFiles(root, 'module.exports').matches).toEqual([])
    expect(grepFiles(root, '\\x00').matches).toEqual([])

    expect(errCode(() => grepFiles(root, '['))).toBe('TOOL_INVALID_ARGS')
    expect(errCode(() => grepFiles(root, ''))).toBe('TOOL_INVALID_ARGS')
    expect(errCode(() => grepFiles(root, 'x', { path: 'src/a.txt' }))).toBe('TOOL_INVALID_ARGS')
  })
})

describe('原子写与编辑', () => {
  it('atomicWriteFile：创建/覆盖/expectedHash 校验/读回摘要/临时文件清理', () => {
    const created = atomicWriteFile(root, 'src/new.txt', 'hello\n', { expectedHash: null })
    expect(created).toMatchObject({ relativePath: 'src/new.txt', hash: sha256Hex('hello\n'), bytes: 6, created: true })
    expect(fs.readFileSync(path.join(root, 'src', 'new.txt'), 'utf8')).toBe('hello\n')
    expect(fs.readdirSync(path.join(root, 'src')).filter((n) => n.endsWith('.tmp'))).toEqual([])

    // 已存在时要求新建 → STALE_FILE
    expect(errCode(() => atomicWriteFile(root, 'src/new.txt', 'x', { expectedHash: null }))).toBe('STALE_FILE')
    expect(fs.readFileSync(path.join(root, 'src', 'new.txt'), 'utf8')).toBe('hello\n')

    // 错误 expectedHash → STALE_FILE，内容不变
    expect(errCode(() => atomicWriteFile(root, 'src/new.txt', 'x', { expectedHash: 'deadbeef' }))).toBe('STALE_FILE')
    expect(fs.readFileSync(path.join(root, 'src', 'new.txt'), 'utf8')).toBe('hello\n')

    // 正确 expectedHash → 覆盖
    const updated = atomicWriteFile(root, 'src/new.txt', 'hello2\n', { expectedHash: sha256Hex('hello\n') })
    expect(updated.created).toBe(false)
    expect(updated.hash).toBe(sha256Hex('hello2\n'))
    expect(fs.readFileSync(path.join(root, 'src', 'new.txt'), 'utf8')).toBe('hello2\n')
    expect(fs.readdirSync(path.join(root, 'src')).filter((n) => n.endsWith('.tmp'))).toEqual([])

    // 自动创建父目录
    const deep = atomicWriteFile(root, 'deep/a/b/c.txt', 'deep\n')
    expect(deep.created).toBe(true)
    expect(fs.readFileSync(path.join(root, 'deep', 'a', 'b', 'c.txt'), 'utf8')).toBe('deep\n')

    // 二进制内容
    const raw = atomicWriteFile(root, 'raw.bin', Buffer.from([0, 255, 1]))
    expect(raw.bytes).toBe(3)
    expect([...fs.readFileSync(path.join(root, 'raw.bin'))]).toEqual([0, 255, 1])

    // POSIX 文件覆盖时保留执行权限位。
    if (process.platform !== 'win32') {
      const target = path.join(root, 'src', 'new.txt')
      fs.chmodSync(target, 0o755)
      atomicWriteFile(root, 'src/new.txt', 'hello3\n')
      expect(fs.statSync(target).mode & 0o111).toBe(0o111)
    }

    // 受保护路径拒绝
    expect(errCode(() => atomicWriteFile(root, '.env', 'x'))).toBe('PATH_FORBIDDEN')
    expect(fs.readFileSync(path.join(root, '.env'), 'utf8')).toBe('SECRET=1\n')
    expect(errCode(() => atomicWriteFile(root, '.git/config', 'x'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => atomicWriteFile(root, 'node_modules/new.js', 'x'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => atomicWriteFile(root, 'secrets/server.pem', 'x'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => atomicWriteFile(root, '../outside/x.txt', 'x'))).toBe('PATH_FORBIDDEN')
    fs.symlinkSync(outside, path.join(root, 'link-out'), 'junction')
    expect(errCode(() => atomicWriteFile(root, 'link-out/x.txt', 'x'))).toBe('PATH_FORBIDDEN')
  })

  it('规格路径默认拒绝写入，allowSpec:true 可写（文档发布服务）', () => {
    for (const specPath of ['docs/requirements.md', 'docs/design.md', 'task.md', 'docs/workflow/plan.md']) {
      expect(errCode(() => atomicWriteFile(root, specPath, 'hacked\n')), specPath).toBe('PATH_FORBIDDEN')
    }
    expect(fs.readFileSync(path.join(root, 'docs', 'requirements.md'), 'utf8')).toBe('# requirements\n')
    const ok = atomicWriteFile(root, 'docs/requirements.md', '# new requirements\n', { allowSpec: true })
    expect(ok.hash).toBe(sha256Hex('# new requirements\n'))
    expect(fs.readFileSync(path.join(root, 'docs', 'requirements.md'), 'utf8')).toBe('# new requirements\n')
  })

  it('createFile / overwriteFile', () => {
    const created = createFile(root, { path: 'c1.txt', content: 'c1\n' })
    expect(created).toMatchObject({ relativePath: 'c1.txt', created: true, hash: sha256Hex('c1\n') })
    expect(errCode(() => createFile(root, { path: 'c1.txt', content: 'again' }))).toBe('STALE_FILE')
    expect(fs.readFileSync(path.join(root, 'c1.txt'), 'utf8')).toBe('c1\n')
    expect(errCode(() => createFile(root, { path: '.env', content: 'x' }))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => createFile(root, { path: 'task.md', content: 'x' }))).toBe('PATH_FORBIDDEN')

    // overwriteFile：带 expectedHash 必须匹配
    expect(errCode(() => overwriteFile(root, { path: 'c1.txt', content: 'x', expectedHash: sha256Hex('other') }))).toBe('STALE_FILE')
    const updated = overwriteFile(root, { path: 'c1.txt', content: 'c2\n', expectedHash: sha256Hex('c1\n') })
    expect(updated.created).toBe(false)
    expect(fs.readFileSync(path.join(root, 'c1.txt'), 'utf8')).toBe('c2\n')
    // 不带 expectedHash：存在则覆盖
    overwriteFile(root, { path: 'c1.txt', content: 'c3\n' })
    expect(fs.readFileSync(path.join(root, 'c1.txt'), 'utf8')).toBe('c3\n')
    // 不存在 + expectedHash → STALE_FILE
    expect(errCode(() => overwriteFile(root, { path: 'missing.txt', content: 'x', expectedHash: sha256Hex('x') }))).toBe('STALE_FILE')
    // 不存在且不带 expectedHash → 创建
    const upsert = overwriteFile(root, { path: 'src/upsert.txt', content: 'up\n' })
    expect(upsert.created).toBe(true)
    expect(fs.readFileSync(path.join(root, 'src', 'upsert.txt'), 'utf8')).toBe('up\n')
  })

  it('editFile：唯一匹配成功；0 次/多次匹配/摘要不符/二进制/受保护均失败', () => {
    fs.writeFileSync(path.join(root, 'edit.txt'), 'alpha beta gamma\nalpha\n')
    const res = editFile(root, { path: 'edit.txt', oldText: 'beta', newText: 'BETA' })
    expect(res.changed).toBe(true)
    expect(res.oldHash).toBe(sha256Hex('alpha beta gamma\nalpha\n'))
    expect(res.hash).toBe(sha256Hex('alpha BETA gamma\nalpha\n'))
    expect(fs.readFileSync(path.join(root, 'edit.txt'), 'utf8')).toBe('alpha BETA gamma\nalpha\n')

    // oldText 出现多次 → TOOL_INVALID_ARGS
    expect(errCode(() => editFile(root, { path: 'edit.txt', oldText: 'alpha', newText: 'A' }))).toBe('TOOL_INVALID_ARGS')
    // oldText 未找到 → STALE_FILE
    expect(errCode(() => editFile(root, { path: 'edit.txt', oldText: 'zzz', newText: 'A' }))).toBe('STALE_FILE')
    // expectedHash 不符 → STALE_FILE
    expect(errCode(() => editFile(root, { path: 'edit.txt', oldText: 'BETA', newText: 'b', expectedHash: 'deadbeef' }))).toBe('STALE_FILE')
    // expectedHash 正确
    const ok = editFile(root, { path: 'edit.txt', oldText: 'BETA', newText: 'beta', expectedHash: sha256Hex('alpha BETA gamma\nalpha\n') })
    expect(ok.changed).toBe(true)
    expect(fs.readFileSync(path.join(root, 'edit.txt'), 'utf8')).toBe('alpha beta gamma\nalpha\n')
    // 相同替换 → changed=false，不写盘
    const same = editFile(root, { path: 'edit.txt', oldText: 'beta', newText: 'beta' })
    expect(same.changed).toBe(false)
    // 空 oldText / 缺失 / 二进制 / 目录 / 保护路径
    expect(errCode(() => editFile(root, { path: 'edit.txt', oldText: '', newText: 'x' }))).toBe('TOOL_INVALID_ARGS')
    expect(errCode(() => editFile(root, { path: 'missing.txt', oldText: 'a', newText: 'b' }))).toBe('NOT_FOUND')
    expect(errCode(() => editFile(root, { path: 'bin.dat', oldText: 'a', newText: 'b' }))).toBe('TOOL_INVALID_ARGS')
    expect(errCode(() => editFile(root, { path: 'src', oldText: 'a', newText: 'b' }))).toBe('TOOL_INVALID_ARGS')
    expect(errCode(() => editFile(root, { path: '.env', oldText: 'SECRET', newText: 'x' }))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => editFile(root, { path: 'docs/requirements.md', oldText: '# requirements', newText: '# x' }))).toBe('PATH_FORBIDDEN')
    // 专用发布流程可放行规格路径
    const spec = editFile(root, { path: 'docs/design.md', oldText: '# design', newText: '# design v2' }, { allowSpec: true })
    expect(spec.changed).toBe(true)
  })
})

describe('多文件编辑：previewEdits / commitEdits / applyEdits', () => {
  beforeEach(() => {
    fs.writeFileSync(path.join(root, 'e1.txt'), 'one\ntwo\n')
    fs.writeFileSync(path.join(root, 'e2.txt'), 'x\n')
    fs.writeFileSync(path.join(root, 'e3.txt'), 'three\n')
    fs.writeFileSync(path.join(root, 'dup.txt'), 'aa\naa\n')
  })

  it('多文件预检通过后逐文件原子写（含同文件多次编辑与新文件 write）', () => {
    const edits = [
      { path: 'e1.txt', oldText: 'two', newText: '2' },
      { path: 'e2.txt', content: 'y\n' },
      { path: 'new/deep.txt', content: 'fresh\n', create: true },
      { path: 'e1.txt', oldText: 'one', newText: '1' },
    ]
    const preview = previewEdits(root, edits)
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.files.map((f) => [f.relativePath, f.action])).toEqual([
      ['e1.txt', 'update'],
      ['e2.txt', 'update'],
      ['new/deep.txt', 'create'],
    ])
    const e1 = preview.files[0]!
    expect(e1.content).toBe('1\n2\n')
    expect(e1.beforeHash).toBe(sha256Hex('one\ntwo\n'))
    expect(e1.afterHash).toBe(sha256Hex('1\n2\n'))
    expect(preview.files[2]!.beforeHash).toBeNull()
    // 预检不写盘
    expect(fs.readFileSync(path.join(root, 'e1.txt'), 'utf8')).toBe('one\ntwo\n')
    expect(fs.existsSync(path.join(root, 'new', 'deep.txt'))).toBe(false)

    const result = applyEdits(root, edits)
    expect(result.ok).toBe(true)
    expect(result.completed).toEqual(['e1.txt', 'e2.txt', 'new/deep.txt'])
    expect(fs.readFileSync(path.join(root, 'e1.txt'), 'utf8')).toBe('1\n2\n')
    expect(fs.readFileSync(path.join(root, 'e2.txt'), 'utf8')).toBe('y\n')
    expect(fs.readFileSync(path.join(root, 'new', 'deep.txt'), 'utf8')).toBe('fresh\n')
  })

  it('预检失败不写任何文件：返回错误与失败路径', () => {
    const edits = [
      { path: 'valid.txt', content: 'v\n', create: true },
      { path: 'e2.txt', oldText: 'not-there', newText: 'z' },
      { path: 'dup.txt', oldText: 'aa', newText: 'bb' },
    ]
    const preview = previewEdits(root, edits)
    expect(preview.ok).toBe(false)
    if (preview.ok) return
    expect(preview.errors).toHaveLength(2)
    expect(preview.errors[0]).toMatchObject({ path: 'e2.txt', errorCode: 'STALE_FILE' })
    expect(preview.errors[1]).toMatchObject({ path: 'dup.txt', errorCode: 'TOOL_INVALID_ARGS' })

    const result = applyEdits(root, edits)
    expect(result.ok).toBe(false)
    expect(result.completed).toEqual([])
    expect(result.failed).toBe('e2.txt')
    expect(result.errorCode).toBe('STALE_FILE')
    expect(result.errors).toHaveLength(2)
    // 全部未写入
    expect(fs.existsSync(path.join(root, 'valid.txt'))).toBe(false)
    expect(fs.readFileSync(path.join(root, 'e2.txt'), 'utf8')).toBe('x\n')
    expect(fs.readFileSync(path.join(root, 'dup.txt'), 'utf8')).toBe('aa\naa\n')
  })

  it('预期摘要（expectedHashes / edit.expectedHash）、create 冲突、缺失文件、规格路径与空编辑', () => {
    // expectedHashes 不匹配 → 预检失败
    const bad = applyEdits(root, [{ path: 'e2.txt', content: 'y\n' }], { expectedHashes: { 'e2.txt': 'deadbeef' } })
    expect(bad.ok).toBe(false)
    expect(bad.errorCode).toBe('STALE_FILE')
    // edit.expectedHash 匹配才通过
    const okEdit = applyEdits(root, [{ path: 'e2.txt', oldText: 'x', newText: 'y', expectedHash: sha256Hex('x\n') }])
    expect(okEdit.ok).toBe(true)
    expect(fs.readFileSync(path.join(root, 'e2.txt'), 'utf8')).toBe('y\n')
    // create:true 目标已存在 → STALE_FILE
    const conflict = applyEdits(root, [{ path: 'e2.txt', content: 'z', create: true }])
    expect(conflict.ok).toBe(false)
    expect(conflict.errorCode).toBe('STALE_FILE')
    // 缺失文件上的 patch → NOT_FOUND
    const missing = applyEdits(root, [{ path: 'nope.txt', oldText: 'a', newText: 'b' }])
    expect(missing).toMatchObject({ ok: false, errorCode: 'NOT_FOUND', failed: 'nope.txt', completed: [] })
    // 写不存在文件且带 expectedHash → STALE_FILE
    const expectMissing = applyEdits(root, [{ path: 'nope.txt', content: 'a', expectedHash: sha256Hex('a') }])
    expect(expectMissing).toMatchObject({ ok: false, errorCode: 'STALE_FILE' })
    // 规格路径默认拒绝；allowSpec 放行
    expect(applyEdits(root, [{ path: 'docs/design.md', content: 'x' }])).toMatchObject({ ok: false, errorCode: 'PATH_FORBIDDEN' })
    expect(applyEdits(root, [{ path: 'docs/design.md', content: '# d2\n' }], { allowSpec: true }).ok).toBe(true)
    // 受保护路径
    expect(applyEdits(root, [{ path: '.env', content: 'x' }])).toMatchObject({ ok: false, errorCode: 'PATH_FORBIDDEN' })
    // 空编辑
    expect(applyEdits(root, [])).toMatchObject({ ok: false, errorCode: 'TOOL_INVALID_ARGS' })
  })

  it('提交阶段外部修改：已完成路径保留、失败路径返回 STALE_FILE、不静默回滚', () => {
    const edits = [
      { path: 'e1.txt', oldText: 'one', newText: 'ONE' },
      { path: 'e2.txt', content: 'z\n' },
    ]
    const preview = previewEdits(root, edits)
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    // 预检后外部修改第二个文件
    fs.writeFileSync(path.join(root, 'e2.txt'), 'external\n')
    const committed = commitEdits(root, preview)
    expect(committed.ok).toBe(false)
    expect(committed.failed).toBe('e2.txt')
    expect(committed.errorCode).toBe('STALE_FILE')
    expect(committed.completed).toEqual(['e1.txt'])
    // 第一个文件保持已写，第二个文件保留外部内容（不覆盖、不回滚第一个）
    expect(fs.readFileSync(path.join(root, 'e1.txt'), 'utf8')).toBe('ONE\ntwo\n')
    expect(fs.readFileSync(path.join(root, 'e2.txt'), 'utf8')).toBe('external\n')
  })

  it('净效果未变化时标记 unchanged 且不重写文件；提交前外部修改仍会被发现（STALE_FILE）', () => {
    const preview = previewEdits(root, [{ path: 'e1.txt', oldText: 'one', newText: 'one' }])
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.files[0]).toMatchObject({ action: 'unchanged', isNew: false })
    const result = commitEdits(root, preview)
    expect(result.ok).toBe(true)
    expect(result.completed).toEqual(['e1.txt'])
    expect(result.files[0]!.action).toBe('unchanged')

    // 预检后外部修改：unchanged 也要发现变化
    const preview2 = previewEdits(root, [{ path: 'e1.txt', oldText: 'one', newText: 'one' }])
    expect(preview2.ok).toBe(true)
    if (!preview2.ok) return
    fs.writeFileSync(path.join(root, 'e1.txt'), 'external\n')
    const stale = commitEdits(root, preview2)
    expect(stale).toMatchObject({ ok: false, failed: 'e1.txt', errorCode: 'STALE_FILE', completed: [] })
  })
})

describe('目录 / 移动 / 删除', () => {
  it('createDirectory：递归创建、幂等、同名文件冲突、规格目录保护', () => {
    const created = createDirectory(root, 'd1/d2/d3')
    expect(created.created).toBe(true)
    expect(fs.statSync(path.join(root, 'd1', 'd2', 'd3')).isDirectory()).toBe(true)
    expect(createDirectory(root, 'd1/d2').created).toBe(false)
    expect(errCode(() => createDirectory(root, 'src/a.txt'))).toBe('STALE_FILE')
    expect(errCode(() => createDirectory(root, 'docs/workflow/sub'))).toBe('PATH_FORBIDDEN')
    expect(createDirectory(root, 'docs/workflow/sub', { allowSpec: true }).created).toBe(true)
    expect(errCode(() => createDirectory(root, '.git/sub'))).toBe('PATH_FORBIDDEN')
  })

  it('movePath：移动/覆盖/摘要校验/目录/自嵌套/保护与规格路径', () => {
    fs.writeFileSync(path.join(root, 'm1.txt'), 'move-me\n')
    const moved = movePath(root, 'm1.txt', 'src/m2.txt')
    expect(moved).toMatchObject({ fromRelativePath: 'm1.txt', relativePath: 'src/m2.txt', kind: 'file' })
    expect(fs.existsSync(path.join(root, 'm1.txt'))).toBe(false)
    expect(fs.readFileSync(path.join(root, 'src', 'm2.txt'), 'utf8')).toBe('move-me\n')

    // 目标已存在：默认 STALE_FILE；overwrite 可覆盖
    fs.writeFileSync(path.join(root, 'm3.txt'), 'other\n')
    expect(errCode(() => movePath(root, 'src/m2.txt', 'm3.txt'))).toBe('STALE_FILE')
    expect(fs.readFileSync(path.join(root, 'm3.txt'), 'utf8')).toBe('other\n')
    movePath(root, 'src/m2.txt', 'm3.txt', { overwrite: true })
    expect(fs.readFileSync(path.join(root, 'm3.txt'), 'utf8')).toBe('move-me\n')
    // expectedHash 校验
    expect(errCode(() => movePath(root, 'm3.txt', 'm4.txt', { expectedHash: 'deadbeef' }))).toBe('STALE_FILE')
    movePath(root, 'm3.txt', 'm4.txt', { expectedHash: sha256Hex('move-me\n') })

    // 目录移动与自嵌套
    fs.mkdirSync(path.join(root, 'dir1'))
    fs.writeFileSync(path.join(root, 'dir1', 'f.txt'), 'f\n')
    const dirMove = movePath(root, 'dir1', 'dir2')
    expect(dirMove.kind).toBe('directory')
    expect(fs.readFileSync(path.join(root, 'dir2', 'f.txt'), 'utf8')).toBe('f\n')
    expect(errCode(() => movePath(root, 'dir2', 'dir2/inner'))).toBe('PATH_FORBIDDEN')

    // 受保护 / 规格路径
    expect(errCode(() => movePath(root, '.env', 'env.txt'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => movePath(root, 'm4.txt', '.env'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => movePath(root, 'docs/requirements.md', 'docs/r2.md'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => movePath(root, 'm4.txt', 'task.md'))).toBe('PATH_FORBIDDEN')
    expect(movePath(root, 'docs/requirements.md', 'docs/requirements-v2.md', { allowSpec: true }).relativePath).toBe('docs/requirements-v2.md')
    expect(errCode(() => movePath(root, 'missing.txt', 'x.txt'))).toBe('NOT_FOUND')
    expect(errCode(() => movePath(root, 'm4.txt', '../outside/x.txt'))).toBe('PATH_FORBIDDEN')
  })

  it('deletePath：文件/摘要/目录递归保护/符号链接只删链接本身/规格与根保护', () => {
    fs.writeFileSync(path.join(root, 'del.txt'), 'delete-me\n')
    const del = deletePath(root, 'del.txt')
    expect(del).toMatchObject({ relativePath: 'del.txt', kind: 'file' })
    expect(fs.existsSync(path.join(root, 'del.txt'))).toBe(false)
    expect(errCode(() => deletePath(root, 'del.txt'))).toBe('NOT_FOUND')

    fs.writeFileSync(path.join(root, 'del2.txt'), 'x\n')
    expect(errCode(() => deletePath(root, 'del2.txt', { expectedHash: 'deadbeef' }))).toBe('STALE_FILE')
    deletePath(root, 'del2.txt', { expectedHash: sha256Hex('x\n') })
    expect(fs.existsSync(path.join(root, 'del2.txt'))).toBe(false)

    // 目录：默认拒绝递归；含敏感/受保护文件时拒绝
    fs.mkdirSync(path.join(root, 'deldir'))
    fs.writeFileSync(path.join(root, 'deldir', 'a.txt'), 'a\n')
    expect(errCode(() => deletePath(root, 'deldir'))).toBe('TOOL_INVALID_ARGS')
    fs.writeFileSync(path.join(root, 'deldir', '.env'), 'SECRET=2\n')
    expect(errCode(() => deletePath(root, 'deldir', { recursive: true }))).toBe('PATH_FORBIDDEN')
    expect(fs.existsSync(path.join(root, 'deldir', 'a.txt'))).toBe(true)
    fs.rmSync(path.join(root, 'deldir', '.env'))
    deletePath(root, 'deldir', { recursive: true })
    expect(fs.existsSync(path.join(root, 'deldir'))).toBe(false)

    // 含 .git 的目录拒绝递归删除
    fs.mkdirSync(path.join(root, 'withgit', '.git'), { recursive: true })
    fs.writeFileSync(path.join(root, 'withgit', '.git', 'config'), '[core]\n')
    expect(errCode(() => deletePath(root, 'withgit', { recursive: true }))).toBe('PATH_FORBIDDEN')

    // 含被忽略目录（node_modules / 平台数据）的目录也拒绝递归删除
    fs.mkdirSync(path.join(root, 'withdeps', 'node_modules', 'pkg'), { recursive: true })
    fs.writeFileSync(path.join(root, 'withdeps', 'node_modules', 'pkg', 'index.js'), 'x')
    fs.writeFileSync(path.join(root, 'withdeps', 'a.txt'), 'a\n')
    expect(errCode(() => deletePath(root, 'withdeps', { recursive: true }))).toBe('PATH_FORBIDDEN')
    expect(fs.existsSync(path.join(root, 'withdeps', 'a.txt'))).toBe(true)
    fs.rmSync(path.join(root, 'withdeps', 'node_modules'), { recursive: true })
    deletePath(root, 'withdeps', { recursive: true })
    expect(fs.existsSync(path.join(root, 'withdeps'))).toBe(false)

    // 符号链接：只删除链接本身，不删目标
    fs.symlinkSync(path.join(root, 'src'), path.join(root, 'link-in'), 'junction')
    const symDel = deletePath(root, 'link-in')
    expect(symDel.kind).toBe('symlink')
    expect(fs.existsSync(path.join(root, 'link-in'))).toBe(false)
    expect(fs.existsSync(path.join(root, 'src', 'a.txt'))).toBe(true)

    // 规格路径与根目录
    expect(errCode(() => deletePath(root, 'docs/requirements.md'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => deletePath(root, 'docs/workflow', { recursive: true }))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => deletePath(root, '.'))).toBe('PATH_FORBIDDEN')
    expect(errCode(() => deletePath(root, '.env'))).toBe('PATH_FORBIDDEN')
    expect(deletePath(root, 'docs/requirements.md', { allowSpec: true }).kind).toBe('file')
  })
})

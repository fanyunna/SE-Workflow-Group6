import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  DEFAULT_IGNORE_DIRS,
  ScopePathError,
  WorkspaceError,
  canGrantLeases,
  isIgnoredPath,
  isProtectedPath,
  isSensitivePath,
  isSpecPath,
  normalizeScopePath,
  pathsOverlap,
  requireWorkspacePath,
  resolveWorkspacePath,
  scopesConflict,
  splitTaskScopes,
} from '@se-workflow/workspace'

let root: string
let outside: string

beforeEach(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sew-ws-path-'))
  root = path.join(base, 'root')
  outside = path.join(base, 'outside')
  fs.mkdirSync(root)
  fs.mkdirSync(outside)
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1\n')
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=1\n')
  fs.mkdirSync(path.join(root, '.git'))
  fs.writeFileSync(path.join(root, '.git', 'config'), '[core]\n')
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
  fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'module.exports=1\n')
  fs.mkdirSync(path.join(root, 'secrets', '.ssh'), { recursive: true })
  fs.writeFileSync(path.join(root, 'secrets', '.ssh', 'id_rsa'), 'PRIVATE')
  fs.writeFileSync(path.join(root, 'docs-requirements-placeholder.txt'), '')
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true })
  fs.writeFileSync(path.join(root, 'docs', 'requirements.md'), '# req\n')
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside\n')
  // 在 root 内创建指向外部的符号链接与指向内部的符号链接
  fs.symlinkSync(outside, path.join(root, 'link-out-dir'))
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link-out-file'))
  fs.symlinkSync(path.join(root, 'src', 'a.ts'), path.join(root, 'link-in'))
  fs.mkdirSync(path.join(root, 'sub'))
  fs.symlinkSync(outside, path.join(root, 'sub', 'escape'))
  fs.symlinkSync(path.join(root, 'src'), path.join(root, 'sub', 'inner'))
})

afterEach(() => {
  fs.rmSync(path.dirname(root), { recursive: true, force: true })
})

describe('resolveWorkspacePath：路径安全', () => {
  it('解析普通文件与根目录', () => {
    const file = resolveWorkspacePath(root, 'src/a.ts')
    expect(file.ok).toBe(true)
    if (file.ok) {
      expect(file.relativePath).toBe('src/a.ts')
      expect(file.realPath).toBe(fs.realpathSync(path.join(root, 'src', 'a.ts')))
      expect(file.exists).toBe(true)
      expect(file.stat?.isFile()).toBe(true)
    }
    const dot = resolveWorkspacePath(root, '.')
    expect(dot.ok).toBe(true)
    if (dot.ok) {
      expect(dot.relativePath).toBe('.')
      expect(dot.realPath).toBe(fs.realpathSync(root))
    }
    const empty = resolveWorkspacePath(root, '')
    expect(empty.ok).toBe(true)
    if (empty.ok) expect(empty.relativePath).toBe('.')
    const normalized = resolveWorkspacePath(root, './src//a.ts')
    expect(normalized.ok).toBe(true)
    if (normalized.ok) expect(normalized.relativePath).toBe('src/a.ts')
  })

  it('拒绝绝对路径、盘符、.. 段与空字符', () => {
    for (const bad of ['/etc/passwd', 'C:\\Windows\\win.ini', '..', '../outside/secret.txt', 'src/../../outside/secret.txt', 'src/../src/a.ts', 'a\0b']) {
      const res = resolveWorkspacePath(root, bad)
      expect(res.ok, bad).toBe(false)
      if (!res.ok) expect(res.errorCode, bad).toBe('PATH_FORBIDDEN')
    }
  })

  it('允许 root 内符号链接，拒绝指向 root 外或悬空的符号链接', () => {
    const inside = resolveWorkspacePath(root, 'link-in')
    expect(inside.ok).toBe(true)
    if (inside.ok) {
      expect(inside.realPath).toBe(fs.realpathSync(path.join(root, 'src', 'a.ts')))
      expect(inside.relativePath).toBe('link-in')
    }
    // 目标存在但 realpath 在 root 外
    for (const bad of ['link-out-file', 'link-out-dir', 'link-out-dir/secret.txt', 'sub/escape/secret.txt']) {
      const res = resolveWorkspacePath(root, bad, { intent: 'read' })
      expect(res.ok, bad).toBe(false)
      if (!res.ok) expect(res.errorCode, bad).toBe('PATH_FORBIDDEN')
    }
    // 创建新文件时检查最近存在的父目录（越界符号链接祖先）
    for (const bad of ['link-out-dir/new.txt', 'sub/escape/new/deep.txt', 'link-out-file/x']) {
      const res = resolveWorkspacePath(root, bad, { intent: 'create' })
      expect(res.ok, bad).toBe(false)
      if (!res.ok) expect(res.errorCode, bad).toBe('PATH_FORBIDDEN')
    }
    // 悬空符号链接
    fs.symlinkSync(path.join(root, 'not-exist-target'), path.join(root, 'dangling'))
    const dangling = resolveWorkspacePath(root, 'dangling', { intent: 'write' })
    expect(dangling.ok).toBe(false)
    if (!dangling.ok) expect(dangling.errorCode).toBe('PATH_FORBIDDEN')
    const underDangling = resolveWorkspacePath(root, 'dangling/child.txt', { intent: 'create' })
    expect(underDangling.ok).toBe(false)
    if (!underDangling.ok) expect(underDangling.errorCode).toBe('PATH_FORBIDDEN')
  })

  it('允许在 root 内符号链接指向的目录下创建（最近存在的父目录在 root 内）', () => {
    const res = resolveWorkspacePath(root, 'sub/inner/new-dir/new.txt', { intent: 'create' })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.exists).toBe(false)
      expect(res.realPath).toBe(path.join(fs.realpathSync(path.join(root, 'src')), 'new-dir', 'new.txt'))
    }
  })

  it('读取缺失目标 → NOT_FOUND；写入意图允许缺失并返回将创建的真实路径', () => {
    const readMissing = resolveWorkspacePath(root, 'src/missing.txt')
    expect(readMissing.ok).toBe(false)
    if (!readMissing.ok) expect(readMissing.errorCode).toBe('NOT_FOUND')
    const writeMissing = resolveWorkspacePath(root, 'src/new-dir/new.txt', { intent: 'write' })
    expect(writeMissing.ok).toBe(true)
    if (writeMissing.ok) {
      expect(writeMissing.exists).toBe(false)
      expect(writeMissing.realPath).toBe(path.join(fs.realpathSync(path.join(root, 'src')), 'new-dir', 'new.txt'))
    }
    const parentFile = resolveWorkspacePath(root, 'src/a.ts/child.txt', { intent: 'write' })
    expect(parentFile.ok).toBe(false)
    if (!parentFile.ok) expect(parentFile.errorCode).toBe('PATH_FORBIDDEN')
    // write/create 意图可解析到已存在目录（由写入层决定是否允许；如 mkdir 幂等、move 覆盖判断）
    const dirResolved = resolveWorkspacePath(root, 'src', { intent: 'write' })
    expect(dirResolved.ok).toBe(true)
    if (dirResolved.ok) {
      expect(dirResolved.exists).toBe(true)
      expect(dirResolved.stat?.isDirectory()).toBe(true)
    }
  })

  it('根目录缺失或不合法返回 NOT_FOUND', () => {
    const missing = resolveWorkspacePath(path.join(root, 'nope'), 'a.txt')
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.errorCode).toBe('NOT_FOUND')
    const fileRoot = resolveWorkspacePath(path.join(root, 'src', 'a.ts'), 'a.txt')
    expect(fileRoot.ok).toBe(false)
    if (!fileRoot.ok) expect(fileRoot.errorCode).toBe('PATH_FORBIDDEN')
  })

  it('拒绝 FIFO 等特殊文件（若系统支持 mkfifo）', () => {
    const fifo = path.join(root, 'pipe.fifo')
    let created = false
    try {
      execFileSync('mkfifo', [fifo], { stdio: 'ignore' })
      created = true
    } catch {
      created = false
    }
    if (created) {
      const res = resolveWorkspacePath(root, 'pipe.fifo')
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.errorCode).toBe('PATH_FORBIDDEN')
    }
  })
})

describe('受保护 / 敏感 / 规格路径规则', () => {
  it('受保护路径包含 Git 内部、依赖、缓存、平台数据与敏感文件', () => {
    const protectedPaths = [
      '.git/HEAD',
      'node_modules/pkg/index.js',
      'dist/app.js',
      'coverage/lcov.info',
      '.pnpm-store/x',
      '.pnpm-cache/x',
      '.se-workflow/db.sqlite',
      '.env',
      '.env.local',
      'config/production.env',
      'certs/server.pem',
      'certs/server.key',
      'deploy/id_rsa',
      'deploy/id_rsa.pub',
      'deploy/id_ed25519',
      '.npmrc',
      '.ssh/config',
      '.aws/credentials',
      'home/.gnupg/secring.gpg',
      '.kube/config',
      'secrets/.ssh/id_rsa',
      '.DS_Store',
      'tsconfig.tsbuildinfo',
    ]
    for (const p of protectedPaths) expect(isProtectedPath(p), p).toBe(true)
    for (const p of ['src/a.ts', 'src/env.ts', 'src/keys.ts', 'docs/requirements.md', 'task.md', 'logs/app.log', '.gitignore', 'src/secrets.ts']) {
      expect(isProtectedPath(p), p).toBe(false)
    }
  })

  it('敏感与忽略分类可分别判断，且默认忽略目录可覆盖', () => {
    expect(isSensitivePath('.env')).toBe(true)
    expect(isSensitivePath('.git/config')).toBe(false)
    expect(isIgnoredPath('.git/config')).toBe(true)
    expect(isIgnoredPath('src/a.ts')).toBe(false)
    expect(isIgnoredPath('.log')).toBe(false)
    expect(isIgnoredPath('logs/app.log')).toBe(false)
    expect(DEFAULT_IGNORE_DIRS).toContain('node_modules')
    expect(isIgnoredPath('generated/x.js', [...DEFAULT_IGNORE_DIRS, 'generated'])).toBe(true)
  })

  it('规格路径：docs/requirements.md、docs/design.md、task.md、docs/workflow/**', () => {
    expect(isSpecPath('docs/requirements.md')).toBe(true)
    expect(isSpecPath('./docs/design.md')).toBe(true)
    expect(isSpecPath('task.md')).toBe(true)
    expect(isSpecPath('docs/workflow/plan.md')).toBe(true)
    expect(isSpecPath('docs/workflow')).toBe(true)
    expect(isSpecPath('docs/other.md')).toBe(false)
    expect(isSpecPath('src/task.md')).toBe(false)
    expect(isSpecPath('docs')).toBe(false)
    // 规格文档可读但默认受写保护（由文件写入层拒绝）
    expect(resolveWorkspacePath(root, 'docs/requirements.md').ok).toBe(true)
  })

  it('默认拒绝读取受保护路径，checkProtected:false 可解析（供内部工具/基线使用）', () => {
    for (const p of ['.env', '.git/config', 'node_modules/pkg/index.js', '.se-workflow/db.sqlite']) {
      const res = resolveWorkspacePath(root, p)
      expect(res.ok, p).toBe(false)
      if (!res.ok) expect(res.errorCode, p).toBe('PATH_FORBIDDEN')
    }
    const bypass = resolveWorkspacePath(root, '.git/config', { checkProtected: false })
    expect(bypass.ok).toBe(true)
    const missingProtected = resolveWorkspacePath(root, '.se-workflow/db.sqlite', { intent: 'write' })
    expect(missingProtected.ok).toBe(false)
    if (!missingProtected.ok) expect(missingProtected.errorCode).toBe('PATH_FORBIDDEN')
  })

  it('requireWorkspacePath 抛出带 code 的 WorkspaceError', () => {
    try {
      requireWorkspacePath(root, '../x')
      throw new Error('should not reach')
    } catch (error) {
      expect(error).toBeInstanceOf(WorkspaceError)
      expect((error as WorkspaceError).code).toBe('PATH_FORBIDDEN')
    }
    try {
      requireWorkspacePath(root, 'src/missing.txt')
      throw new Error('should not reach')
    } catch (error) {
      expect(error).toBeInstanceOf(WorkspaceError)
      expect((error as WorkspaceError).code).toBe('NOT_FOUND')
    }
  })
})

describe('scope 规范化与重叠判定', () => {
  it('normalizeScopePath 去 ./、末尾 /、统一 /，拒绝绝对与 ..', () => {
    expect(normalizeScopePath('./src/server/')).toBe('src/server')
    expect(normalizeScopePath('src\\server\\')).toBe('src/server')
    expect(normalizeScopePath('src//a.ts')).toBe('src/a.ts')
    expect(normalizeScopePath('./')).toBe('.')
    expect(normalizeScopePath('.')).toBe('.')
    for (const bad of ['', '   ', '..', '../x', 'src/../x', '/abs', 'C:/x', '\\server\\share', 'a\0b']) {
      expect(() => normalizeScopePath(bad), bad).toThrow(ScopePathError)
      try {
        normalizeScopePath(bad)
      } catch (error) {
        expect((error as ScopePathError).code).toBe('INVALID_SCOPE')
      }
    }
  })

  it('pathsOverlap 按路径组件前缀比较', () => {
    expect(pathsOverlap('src/server', 'src/server/a.ts')).toBe(true)
    expect(pathsOverlap('src/server/', 'src/server/a.ts')).toBe(true)
    expect(pathsOverlap('src/server/a.ts', 'src/server/b.ts')).toBe(false)
    expect(pathsOverlap('src/server/a.ts', 'src/server')).toBe(true)
    expect(pathsOverlap('src/server', 'src/server2/x')).toBe(false)
    expect(pathsOverlap('src/server/a.ts', 'src/server/a.ts.bak')).toBe(false)
    expect(pathsOverlap('.', 'src/a.ts')).toBe(true)
    expect(pathsOverlap('.', '.')).toBe(true)
    expect(pathsOverlap('src/a', 'src/a')).toBe(true)
  })

  it('scopesConflict：读读不冲突；写写/写读相交冲突；空 writePaths 独占', () => {
    expect(scopesConflict({ readPaths: ['src/a.ts'], writePaths: ['src/x'] }, { readPaths: ['src/a.ts'], writePaths: ['src/y'] })).toBe(false)
    expect(scopesConflict({ readPaths: [], writePaths: ['src/a.ts'] }, { readPaths: [], writePaths: ['src/a.ts'] })).toBe(true)
    expect(scopesConflict({ readPaths: [], writePaths: ['src/a.ts'] }, { readPaths: ['src/a.ts'], writePaths: ['src/b.ts'] })).toBe(true)
    expect(scopesConflict({ readPaths: ['src/a.ts'], writePaths: ['src/x'] }, { readPaths: [], writePaths: ['src/a.ts'] })).toBe(true)
    expect(scopesConflict({ readPaths: [], writePaths: ['src/a'] }, { readPaths: [], writePaths: ['src/b'] })).toBe(false)
    expect(scopesConflict({ readPaths: ['src/a'], writePaths: ['src/x'] }, { readPaths: ['src/a'], writePaths: ['src/y'] })).toBe(false)
    // 组件边界
    expect(scopesConflict({ readPaths: [], writePaths: ['src/server'] }, { readPaths: [], writePaths: ['src/server2/x'] })).toBe(false)
    expect(scopesConflict({ readPaths: [], writePaths: ['src/server'] }, { readPaths: [], writePaths: ['src/server/a.ts'] })).toBe(true)
    // 空 writePaths 视为独占：与任何写或读冲突
    expect(scopesConflict({ readPaths: [], writePaths: [] }, { readPaths: [], writePaths: ['src/a'] })).toBe(true)
    expect(scopesConflict({ readPaths: [], writePaths: [] }, { readPaths: ['src/a'], writePaths: ['src/b'] })).toBe(true)
    expect(scopesConflict({ readPaths: ['src/a'], writePaths: ['src/b'] }, { readPaths: [], writePaths: [] })).toBe(true)
    expect(scopesConflict({ readPaths: [], writePaths: [] }, { readPaths: [], writePaths: [] })).toBe(true)
  })

  it('splitTaskScopes 规范化、去重、保序', () => {
    expect(splitTaskScopes({ readPaths: ['./src/a/', 'src/a', 'src/b'], writePaths: ['src\\c\\'] })).toEqual({
      readPaths: ['src/a', 'src/b'],
      writePaths: ['src/c'],
    })
    expect(splitTaskScopes({})).toEqual({ readPaths: [], writePaths: [] })
  })

  it('canGrantLeases 全量一次性判定，不持有部分锁', () => {
    const active = [{ taskId: 'T-01', readPaths: ['src/a'], writePaths: ['src/a'] }]
    // 写读冲突
    expect(canGrantLeases(active, { taskId: 'T-02', readPaths: [], writePaths: ['src/a'] })).toBe(false)
    expect(canGrantLeases(active, { taskId: 'T-02', readPaths: ['src/a'], writePaths: ['src/b'] })).toBe(false)
    // 读读允许（两者都只读 src/a，各自写不同文件）
    expect(
      canGrantLeases([{ taskId: 'T-01', readPaths: ['src/a'], writePaths: ['src/x'] }], { taskId: 'T-02', readPaths: ['src/a'], writePaths: ['src/b'] }),
    ).toBe(true)
    // 不同目录并行
    expect(canGrantLeases(active, { taskId: 'T-02', readPaths: [], writePaths: ['src/b'] })).toBe(true)
    // 组件边界
    expect(canGrantLeases([{ taskId: 'T-01', readPaths: [], writePaths: ['src/server'] }], { taskId: 'T-02', readPaths: [], writePaths: ['src/server2/x'] })).toBe(true)
    expect(canGrantLeases([{ taskId: 'T-01', readPaths: [], writePaths: ['src/server'] }], { taskId: 'T-02', readPaths: [], writePaths: ['src/server/x'] })).toBe(false)
    // 批量候选：任一冲突即整体拒绝
    expect(canGrantLeases(active, [{ taskId: 'T-02', readPaths: [], writePaths: ['src/b'] }, { taskId: 'T-03', readPaths: [], writePaths: ['src/c'] }])).toBe(true)
    expect(canGrantLeases(active, [{ taskId: 'T-02', readPaths: [], writePaths: ['src/b'] }, { taskId: 'T-03', readPaths: [], writePaths: ['src/a'] }])).toBe(false)
    expect(canGrantLeases([], [{ taskId: 'T-02', readPaths: [], writePaths: ['src/b'] }, { taskId: 'T-03', readPaths: [], writePaths: ['src/b'] }])).toBe(false)
    // 续租（同 taskId）不与自身冲突
    expect(canGrantLeases(active, { taskId: 'T-01', readPaths: [], writePaths: ['src/a'] })).toBe(true)
    // 独占（空 writePaths）与一切冲突
    expect(canGrantLeases(active, { taskId: 'T-02', readPaths: [], writePaths: [] })).toBe(false)
    expect(canGrantLeases([{ taskId: 'T-01', readPaths: [], writePaths: [] }], { taskId: 'T-02', readPaths: [], writePaths: ['src/b'] })).toBe(false)
    expect(canGrantLeases(active, [])).toBe(true)
  })
})

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { checkBoundaries } from '../../scripts/check-boundaries.js'
import { checkLinks } from '../../scripts/check-links.js'
import { formatDocsCheckResult, runDocsCheck, type DocsCheckResult } from '../../scripts/docs-check.js'
import { GENERATED_DIR, checkGeneratedDocs, writeGeneratedDocs } from '../../scripts/docs-generate.js'

/**
 * A30 文档与 CI 夹具：
 * 1) 活动文档/包 README 夹具通过 `docs:check`（front matter、链接、索引、R/A/T、生成目录、表覆盖、JSON、README）；
 *    链接扫描覆盖 `AGENTS.md`、`.agents/notes/` 活跃笔记与 `.agents/skills/**`，排除归档笔记；
 * 2) 删除包 README、制造断链/坏锚点、改写生成文件、删除 R 编号、删除 A 编号时逐项失败并给出文件/错误，恢复后通过；
 *    AGENTS.md/活跃笔记/技能断链被拦截；archived 笔记中的断链豁免；
 * 3) `check-boundaries` 对跨层导入、深路径导入、测试资源导入与循环依赖报错，修正后通过；
 * 4) `docs-check --root <dir>` / `docs-generate --check --root <dir>` CLI 以夹具根运行；
 *    Agent Notes 门禁（format/tree）拒绝坏笔记、归档流程写入封印并拒绝被篡改的归档正文。
 *
 * 所有写入只发生在 os.tmpdir() 下的临时夹具；不访问网络、不改真实仓库。
 */

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const TSX_BIN = join(REPO_ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx')
const tempDirs: string[] = []

afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
})

function makeTempRoot(prefix = 'se-workflow-docs-ci-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** 把当前仓库的活动文档、包/应用 README 与测试文件复制到临时根，构造 docs:check 夹具。 */
function makeDocsFixture(): string {
  const dir = makeTempRoot()
  const copyFile = (rel: string): void => {
    const src = join(REPO_ROOT, rel)
    if (!existsSync(src)) return
    const dest = join(dir, rel)
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(src, dest)
  }
  // 根文件（README 链接目标也需存在）
  for (const rel of [
    'README.md',
    'AGENTS.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'CHANGELOG.md',
    'task.md',
    'workflow-ui.html',
    'package.json',
    'tsconfig.base.json',
    'tsconfig.client.json',
    'tsconfig.host.json',
    'legacy/README.md',
  ]) {
    copyFile(rel)
  }
  // docs：复制活动文档与生成目录；归档只保留被活动文档链接的索引与旧 README（归档正文不参与检查，节省夹具体积）
  cpSync(join(REPO_ROOT, 'docs'), join(dir, 'docs'), {
    recursive: true,
    filter: (src) => !src.split(/[\\/]/).includes('archive'),
  })
  for (const rel of ['docs/archive/legacy/README.md', 'docs/archive/legacy/README-legacy.md']) copyFile(rel)
  // Agent Notes 与技能：AGENTS.md、活跃笔记与技能 Markdown 参与链接扫描；归档目录豁免（仍复制以证明豁免）
  cpSync(join(REPO_ROOT, '.agents'), join(dir, '.agents'), {
    recursive: true,
    filter: (src) => !src.split(/[\\/]/).includes('node_modules'),
  })
  // examples 与 .github
  cpSync(join(REPO_ROOT, 'examples'), join(dir, 'examples'), { recursive: true })
  cpSync(join(REPO_ROOT, '.github'), join(dir, '.github'), { recursive: true })
  // 笔记中链接的仓库脚本（如 check-links.ts、docs-check.ts）需在夹具内可解析
  cpSync(join(REPO_ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true })
  // apps / packages：README、tests、src、package.json（排除 node_modules/dist/coverage）；README 声明的测试路径需存在
  const skip = (src: string): boolean => {
    const parts = src.split(/[\\/]/)
    return parts.includes('node_modules') || parts.includes('dist') || parts.includes('coverage') || parts.includes('.vite')
  }
  cpSync(join(REPO_ROOT, 'packages'), join(dir, 'packages'), { recursive: true, filter: (src) => !skip(src) })
  cpSync(join(REPO_ROOT, 'apps'), join(dir, 'apps'), { recursive: true, filter: (src) => !skip(src) })
  cpSync(join(REPO_ROOT, 'tests'), join(dir, 'tests'), { recursive: true })
  return dir
}

function failedItemIds(result: DocsCheckResult): string[] {
  return result.items.filter((i) => !i.ok).map((i) => i.id)
}

function allIssueText(result: DocsCheckResult): string {
  return result.items.flatMap((i) => i.issues.map((x) => `${x.file ?? ''}:${x.line ?? ''} ${x.message}`)).join('\n')
}

function expectDocsFailure(result: DocsCheckResult, itemId: string, needle: string): void {
  const rendered = formatDocsCheckResult(result)
  expect(result.ok, rendered).toBe(false)
  expect(failedItemIds(result), rendered).toContain(itemId)
  expect(allIssueText(result), rendered).toContain(needle)
}

describe('A30：活动文档夹具与 docs:check', () => {
  it('当前仓库活动文档夹具通过 docs:check（front matter、链接、索引、R/A/T、生成目录、表覆盖、JSON、README）', () => {
    const root = makeDocsFixture()
    const result = runDocsCheck({ root })
    expect(result.ok, formatDocsCheckResult(result)).toBe(true)
    expect(result.failed).toBe(0)
    expect(result.items.map((i) => i.id)).toEqual([
      'front-matter',
      'links',
      'index-coverage',
      'numbering-traceability',
      'generated-drift',
      'persistence-coverage',
      'json-examples',
      'readme-minimum',
    ])
    // 生成目录与当前源码一致（夹具复制自当前仓库）
    const drift = checkGeneratedDocs({ root })
    expect(drift.ok, drift.diffs.map((d) => `${d.file}: ${d.summary}`).join('\n')).toBe(true)
    // 链接扫描范围包含 AGENTS.md、活跃笔记（含 README）与技能 Markdown；不包含归档目录
    const linkCheck = checkLinks({ root })
    expect(linkCheck.files).toContain('AGENTS.md')
    expect(linkCheck.files).toContain('.agents/notes/README.md')
    expect(linkCheck.files).toContain('.agents/notes/implemented/process/2026-12-24-agent-notes-and-documentation-governance.md')
    expect(linkCheck.files.some((f) => f.startsWith('.agents/notes/archived/'))).toBe(false)
    expect(linkCheck.files).toContain('.agents/skills/write-notes-like-deepseek/PROVENANCE.md')
    expect(linkCheck.files).toContain('.agents/skills/write-notes-like-deepseek/SKILL.md')
    // 关键治理文件存在且可从入口到达：防误删后门禁静默通过
    expect(existsSync(join(REPO_ROOT, 'AGENTS.md'))).toBe(true)
    expect(existsSync(join(REPO_ROOT, '.agents/notes/README.md'))).toBe(true)
    expect(existsSync(join(REPO_ROOT, '.agents/skills/write-notes-like-deepseek/SKILL.md'))).toBe(true)
    expect(readFileSync(join(REPO_ROOT, 'README.md'), 'utf8')).toContain('AGENTS.md')
    expect(readFileSync(join(REPO_ROOT, 'docs/README.md'), 'utf8')).toContain('documentation-governance.md')
  })

  it('删除一个能力包 README → 索引覆盖与 README 最低要求报错；恢复后通过', () => {
    const root = makeDocsFixture()
    const rel = 'packages/team/README.md'
    const original = readFileSync(join(root, rel), 'utf8')
    unlinkSync(join(root, rel))

    const broken = runDocsCheck({ root })
    expectDocsFailure(broken, 'index-coverage', 'packages/team/README.md')
    expectDocsFailure(broken, 'readme-minimum', 'packages/team/README.md')
    expect(failedItemIds(broken)).toContain('links')

    writeFileSync(join(root, rel), original, 'utf8')
    const fixed = runDocsCheck({ root })
    expect(fixed.ok, formatDocsCheckResult(fixed)).toBe(true)
  })

  it('在 docs/README.md 制造断链与坏锚点 → links 报错并含文件/行/目标；AGENTS.md/活跃笔记/技能断链被拦截，归档笔记豁免', () => {
    const root = makeDocsFixture()
    const rel = 'docs/README.md'
    const original = readFileSync(join(root, rel), 'utf8')
    const marker = '\n\n[断链测试](missing-page-for-a30.md)\n[坏锚点测试](user/guide.md#不存在的标题)\n'
    writeFileSync(join(root, rel), original + marker, 'utf8')

    const broken = runDocsCheck({ root })
    expectDocsFailure(broken, 'links', 'missing-page-for-a30.md')
    expectDocsFailure(broken, 'links', 'user/guide.md#不存在的标题')
    const linkItem = broken.items.find((i) => i.id === 'links')!
    const missing = linkItem.issues.find((i) => i.message.includes('missing-page-for-a30.md'))!
    expect(missing.file).toBe('docs/README.md')
    // 行号应指向追加的链接行
    const lines = (original + marker).split('\n')
    expect(lines[(missing.line ?? 1) - 1]).toContain('missing-page-for-a30.md')

    // 直接调用纯链接检查也得到同样结论
    const direct = checkLinks({ root })
    expect(direct.issues.map((i) => i.kind)).toEqual(expect.arrayContaining(['missing-file', 'missing-anchor']))
    expect(direct.issues.every((i) => i.file === rel)).toBe(true)

    writeFileSync(join(root, rel), original, 'utf8')
    const fixed = runDocsCheck({ root })
    expect(fixed.ok, formatDocsCheckResult(fixed)).toBe(true)

    // AGENTS.md 与活跃 Agent Note 的断链同样被拦截
    const agentsPath = join(root, 'AGENTS.md')
    const agentsOriginal = readFileSync(agentsPath, 'utf8')
    writeFileSync(agentsPath, `${agentsOriginal}\n\n[AGENTS 断链](docs/missing-agents-target.md)\n`, 'utf8')
    const agentsBroken = runDocsCheck({ root })
    expectDocsFailure(agentsBroken, 'links', 'missing-agents-target.md')
    expect(allIssueText(agentsBroken)).toContain('AGENTS.md')
    writeFileSync(agentsPath, agentsOriginal, 'utf8')

    // 关键常驻文件被删除时由 README/CONTRIBUTING 的链接拦截（防止静默移除 AGENTS.md）
    unlinkSync(agentsPath)
    const missingAgents = runDocsCheck({ root })
    expectDocsFailure(missingAgents, 'links', 'AGENTS.md')
    writeFileSync(agentsPath, agentsOriginal, 'utf8')

    // 本项目维护的 PROVENANCE.md 与技能 Markdown 均纳入链接检查（行内代码/代码块中的示例链接不检查）
    const provenanceRel = '.agents/skills/write-notes-like-deepseek/PROVENANCE.md'
    const provenancePath = join(root, provenanceRel)
    const provenanceOriginal = readFileSync(provenancePath, 'utf8')
    writeFileSync(provenancePath, `${provenanceOriginal}\n\n[来源断链](missing-provenance-target.md)\n`, 'utf8')
    const provenanceBroken = runDocsCheck({ root })
    expectDocsFailure(provenanceBroken, 'links', 'missing-provenance-target.md')
    expect(allIssueText(provenanceBroken)).toContain(provenanceRel)
    writeFileSync(provenancePath, provenanceOriginal, 'utf8')

    const noteRel = '.agents/notes/implemented/process/2026-12-24-agent-notes-and-documentation-governance.md'
    const notePath = join(root, noteRel)
    const noteOriginal = readFileSync(notePath, 'utf8')
    writeFileSync(notePath, `${noteOriginal}\n\n[笔记断链](missing-note-target.md)\n`, 'utf8')
    const noteBroken = runDocsCheck({ root })
    expectDocsFailure(noteBroken, 'links', 'missing-note-target.md')
    expect(allIssueText(noteBroken)).toContain(noteRel)
    writeFileSync(notePath, noteOriginal, 'utf8')

    // 技能 Markdown 随仓库交付，断链同样被拦截（行内代码/代码块中的示例链接不检查）
    mkdirSync(join(root, '.agents/skills/demo'), { recursive: true })
    writeFileSync(
      join(root, '.agents/skills/demo/SKILL.md'),
      '---\nname: demo\ndescription: demo\n---\n\n[技能断链](missing-skill-target.md)\n',
      'utf8',
    )
    const skillBroken = runDocsCheck({ root })
    expectDocsFailure(skillBroken, 'links', 'missing-skill-target.md')
    expect(allIssueText(skillBroken)).toContain('.agents/skills/demo/SKILL.md')
    unlinkSync(join(root, '.agents/skills/demo/SKILL.md'))

    // 归档笔记中的断链不参与活动文档链接检查
    mkdirSync(join(root, '.agents/notes/archived/process'), { recursive: true })
    writeFileSync(
      join(root, '.agents/notes/archived/process/2025-01-01-old.md'),
      '# Agent Note: 旧笔记\n\nStatus: implemented\n\n[归档断链](missing-archived-target.md)\n',
      'utf8',
    )
    const exempt = runDocsCheck({ root })
    expect(exempt.ok, formatDocsCheckResult(exempt)).toBe(true)
  })

  it('改写 docs/reference/generated/tools.md → generated-drift 报错（含首个差异行与修复命令）；重新生成后通过', () => {
    const root = makeDocsFixture()
    const rel = `${GENERATED_DIR}/tools.md`
    const original = readFileSync(join(root, rel), 'utf8')
    const tampered = original.replace('## 工具总览', '## 已被手工改写的工具总览')
    expect(tampered).not.toBe(original)
    writeFileSync(join(root, rel), tampered, 'utf8')

    const broken = runDocsCheck({ root })
    expectDocsFailure(broken, 'generated-drift', `${GENERATED_DIR}/tools.md`)
    const driftItem = broken.items.find((i) => i.id === 'generated-drift')!
    const driftIssue = driftItem.issues.find((i) => (i.file ?? '').includes('tools.md'))!
    expect(driftIssue.message).toContain('首个差异行')
    expect(driftIssue.message).toContain('已被手工改写的工具总览')
    expect(driftIssue.hint ?? '').toContain('pnpm docs:generate')
    // 生成目录被篡改也会被链接/索引检查发现（索引仍指向该文件，不因内容变化而断链）→ 仅漂移项失败
    expect(failedItemIds(broken)).toEqual(['generated-drift'])

    // 生成器 --check 同样失败
    const checkBefore = checkGeneratedDocs({ root })
    expect(checkBefore.ok).toBe(false)

    // 重新生成到夹具（内容未变不写；此处写回正确内容）
    const written = writeGeneratedDocs({ root })
    expect(written.written).toContain('tools.md')
    expect(readFileSync(join(root, rel), 'utf8')).toBe(original)

    // 多余生成文件同样报错
    writeFileSync(join(root, GENERATED_DIR, 'extra.md'), '# 多余\n', 'utf8')
    const extra = runDocsCheck({ root })
    expectDocsFailure(extra, 'generated-drift', 'extra.md')
    unlinkSync(join(root, GENERATED_DIR, 'extra.md'))

    const fixed = runDocsCheck({ root })
    expect(fixed.ok, formatDocsCheckResult(fixed)).toBe(true)
  })

  it('删除 docs/requirements.md 中一条 R 编号 → numbering-traceability 报错；恢复后通过', () => {
    const root = makeDocsFixture()
    const rel = 'docs/requirements.md'
    const original = readFileSync(join(root, rel), 'utf8')
    const lines = original.split('\n')
    const kept = lines.filter((line) => !/^\|\s*R20\s*\|/.test(line))
    expect(kept.length).toBe(lines.length - 1)
    writeFileSync(join(root, rel), kept.join('\n'), 'utf8')

    const broken = runDocsCheck({ root })
    expectDocsFailure(broken, 'numbering-traceability', '缺少需求编号 R20')
    // A 行引用 R20 不会因此变成未知 R（R20 仍在验收矩阵中），但 R20 的覆盖由 requirements 缺失触发
    expect(allIssueText(broken)).toContain('缺少需求编号 R20')

    writeFileSync(join(root, rel), original, 'utf8')
    const fixed = runDocsCheck({ root })
    expect(fixed.ok, formatDocsCheckResult(fixed)).toBe(true)
  })

  it('删除 docs/development/acceptance.md 中一条 A 编号 → numbering-traceability 报错；恢复后通过', () => {
    const root = makeDocsFixture()
    const rel = 'docs/development/acceptance.md'
    const original = readFileSync(join(root, rel), 'utf8')
    const lines = original.split('\n')
    const kept = lines.filter((line) => !/^\|\s*A15\s*\|/.test(line))
    expect(kept.length).toBe(lines.length - 1)
    writeFileSync(join(root, rel), kept.join('\n'), 'utf8')

    const broken = runDocsCheck({ root })
    expectDocsFailure(broken, 'numbering-traceability', '缺少验收编号 A15')

    writeFileSync(join(root, rel), original, 'utf8')
    const fixed = runDocsCheck({ root })
    expect(fixed.ok, formatDocsCheckResult(fixed)).toBe(true)
  })

  it('CLI --root：docs-check 对夹具报错并非零退出；docs-generate --check 对一致夹具返回 0；Agent Notes 门禁拒绝坏笔记并校验归档封印', () => {
    const root = makeDocsFixture()
    // 先验证一致的夹具：docs-check 通过、docs-generate --check 通过
    const okRun = spawnSync(TSX_BIN, ['scripts/docs-check.ts', '--root', root], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 })
    expect(okRun.status, `${okRun.stdout}\n${okRun.stderr}`).toBe(0)
    expect(okRun.stdout).toContain('✓ 文档检查通过')
    const genCheck = spawnSync(TSX_BIN, ['scripts/docs-generate.ts', '--check', '--root', root], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 })
    expect(genCheck.status, `${genCheck.stdout}\n${genCheck.stderr}`).toBe(0)
    expect(genCheck.stdout).toContain('生成目录一致')

    // 制造断链后 CLI 非零退出并逐项报告
    const brokenRoot = makeDocsFixture()
    writeFileSync(join(brokenRoot, 'docs/README.md'), `${readFileSync(join(brokenRoot, 'docs/README.md'), 'utf8')}\n\n[CLI 断链](cli-missing.md)\n`, 'utf8')
    const badRun = spawnSync(TSX_BIN, ['scripts/docs-check.ts', '--root', brokenRoot], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 })
    expect(badRun.status).not.toBe(0)
    expect(badRun.stdout).toContain('FAIL')
    expect(badRun.stdout).toContain('cli-missing.md')
    expect(badRun.stdout).toContain('汇总：')

    // Agent Notes 门禁反例：坏格式笔记被 format 门禁拒绝；非法 INDEX.md 被 tree 门禁拒绝
    const badNotesRoot = makeTempRoot('se-workflow-notes-gate-')
    mkdirSync(join(badNotesRoot, 'implemented/process'), { recursive: true })
    writeFileSync(
      join(badNotesRoot, 'implemented/process/2026-12-24-bad.md'),
      '# Agent Note: 坏笔记\n\nStatus: implemented\n\n## Problem\n\n缺少 Decision、备选与后果。\n\n## Proposal\n\n提案态标题不应出现在 implemented 笔记。\n',
      'utf8',
    )
    const noteEnv = { ...process.env, AGENT_NOTE_ROOT: badNotesRoot }
    const formatScript = join(REPO_ROOT, '.agents/skills/write-notes-like-deepseek/scripts/verify-agent-note-format.ts')
    const badFormat = spawnSync(TSX_BIN, [formatScript], { cwd: REPO_ROOT, env: noteEnv, encoding: 'utf8', timeout: 60_000 })
    expect(badFormat.status, `${badFormat.stdout}\n${badFormat.stderr}`).not.toBe(0)
    expect(`${badFormat.stdout}\n${badFormat.stderr}`).toMatch(/missing one of|banned in implemented/)
    writeFileSync(join(badNotesRoot, 'INDEX.md'), '# 集中索引\n', 'utf8')
    const treeScript = join(REPO_ROOT, '.agents/skills/write-notes-like-deepseek/scripts/verify-agent-note-tree.ts')
    const badTree = spawnSync(TSX_BIN, [treeScript], { cwd: REPO_ROOT, env: noteEnv, encoding: 'utf8', timeout: 60_000 })
    expect(badTree.status, `${badTree.stdout}\n${badTree.stderr}`).not.toBe(0)
    expect(`${badTree.stdout}\n${badTree.stderr}`).toContain('INDEX.md')

    // 归档流程：有效笔记归档后封印校验通过；归档正文被改动或被删除时 verify-archived 失败
    const archiveRoot = makeTempRoot('se-workflow-notes-archive-')
    const archiveNoteRel = 'implemented/process/2026-12-24-archive-me.md'
    mkdirSync(join(archiveRoot, 'implemented/process'), { recursive: true })
    writeFileSync(
      join(archiveRoot, archiveNoteRel),
      '# Agent Note: 待归档笔记\n\nStatus: implemented\n\n## Problem\n\n归档夹具。\n\n## Decision\n\n归档决定。\n\n## Alternatives considered\n\n无。\n\n## Consequences\n\n归档后果。\n',
      'utf8',
    )
    const archiveEnv = { ...process.env, AGENT_NOTE_ROOT: archiveRoot }
    const archiveScript = join(REPO_ROOT, '.agents/skills/write-notes-like-deepseek/scripts/archive-agent-note.ts')
    const archived = spawnSync(TSX_BIN, [archiveScript, join(archiveRoot, archiveNoteRel)], { cwd: archiveRoot, env: archiveEnv, encoding: 'utf8', timeout: 60_000 })
    expect(archived.status, `${archived.stdout}\n${archived.stderr}`).toBe(0)
    const archivedPath = join(archiveRoot, 'archived/process/2026-12-24-archive-me.md')
    expect(existsSync(archivedPath)).toBe(true)
    expect(readFileSync(archivedPath, 'utf8')).toContain('Archived: ')
    const verifyArchivedScript = join(REPO_ROOT, '.agents/skills/write-notes-like-deepseek/scripts/verify-archived-agent-notes.ts')
    const archivedOk = spawnSync(TSX_BIN, [verifyArchivedScript], { cwd: archiveRoot, env: archiveEnv, encoding: 'utf8', timeout: 60_000 })
    expect(archivedOk.status, `${archivedOk.stdout}\n${archivedOk.stderr}`).toBe(0)
    writeFileSync(archivedPath, `${readFileSync(archivedPath, 'utf8')}\n被篡改的归档正文\n`, 'utf8')
    const tampered = spawnSync(TSX_BIN, [verifyArchivedScript], { cwd: archiveRoot, env: archiveEnv, encoding: 'utf8', timeout: 60_000 })
    expect(tampered.status, `${tampered.stdout}\n${tampered.stderr}`).not.toBe(0)
    expect(`${tampered.stdout}\n${tampered.stderr}`).toContain('seal mismatch')
  }, 120_000)
})

describe('A30/边界检查：check-boundaries 夹具', () => {
  function writeFixtureFile(root: string, rel: string, content: string): void {
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }

  it('跨层/深路径/测试资源/循环依赖均报错，错误含位置与修复提示', () => {
    const root = makeTempRoot('se-workflow-boundary-')
    // 浏览器/契约边界
    writeFixtureFile(root, 'packages/contracts/src/bad.ts', "import fs from 'node:fs'\nimport { z } from 'zod'\nexport const x = [fs, z.string()]\n")
    writeFixtureFile(root, 'packages/contracts/src/ok.ts', "import { z } from 'zod'\nexport const ok = z.object({ name: z.string() })\n")
    writeFixtureFile(root, 'apps/web/src/bad.tsx', "import { createApp } from '@se-workflow/server'\nimport React from 'react'\nimport fs from 'node:fs'\nimport { core } from '../../../packages/core/src/index.js'\nexport const y = [createApp, React, fs, core]\n")
    writeFixtureFile(root, 'apps/web/src/ok.tsx', "import React from 'react'\nimport { z } from '@se-workflow/contracts'\nimport { helper } from './helper.js'\nexport const ok = [React, z, helper]\n")
    writeFixtureFile(root, 'apps/web/src/helper.ts', 'export const helper = 1\n')
    // 包间边界
    writeFixtureFile(root, 'packages/workflow/src/bad.ts', "import fastify from 'fastify'\nimport { registry } from '@se-workflow/tools/src/registry.js'\nimport { spec } from '@se-workflow/tools/tests/registry.spec.js'\nexport const w = [fastify, registry, spec]\n")
    writeFixtureFile(root, 'packages/storage/src/bad.ts', "import Database from 'better-sqlite3'\nimport { w } from '@se-workflow/workflow'\nexport const s = [Database, w]\n")
    writeFixtureFile(root, 'packages/history/src/bad.ts', "import { run } from '@se-workflow/core'\nexport const h = run\n")
    writeFixtureFile(root, 'packages/observability/src/bad.ts', "import { core } from '@se-workflow/core'\nexport const o = core\n")
    writeFixtureFile(root, 'packages/core/src/bad.ts', "import { ctx } from '@se-workflow/context'\nexport const c = ctx\n")
    writeFixtureFile(root, 'packages/context/src/bad.ts', "import { c } from '@se-workflow/core'\nexport const ctx = c\n")
    // 循环依赖：team ↔ interaction（均为公开出口导入）
    writeFixtureFile(root, 'packages/team/src/cycle.ts', "import { form } from '@se-workflow/interaction'\nexport const team = form\n")
    writeFixtureFile(root, 'packages/interaction/src/cycle.ts', "import { team } from '@se-workflow/team'\nexport const form = team\n")
    // 正常导入：contracts + 自身相对路径
    writeFixtureFile(root, 'packages/tools/src/ok.ts', "import { z } from 'zod'\nimport { registry } from './registry.js'\nexport const ok = [z, registry]\n")
    writeFixtureFile(root, 'packages/tools/src/registry.ts', 'export const registry = true\n')
    writeFixtureFile(root, 'apps/server/src/ok.ts', "import fastify from 'fastify'\nimport { ok } from '@se-workflow/tools'\nexport const s = [fastify, ok]\n")

    const result = checkBoundaries({ root })
    const messages = result.errors.map((e) => `${e.file}:${e.line} ${e.message}`).join('\n')
    expect(result.errors.length, messages).toBeGreaterThanOrEqual(12)
    expect(result.filesChecked).toBeGreaterThanOrEqual(13)

    const has = (file: string, rule: string, needle: string): void => {
      const hit = result.errors.find((e) => e.file === file && e.rule === rule && e.message.includes(needle))
      expect(hit, `missing ${file} ${rule} ${needle}\n${messages}`).toBeTruthy()
      expect(hit!.line).toBeGreaterThanOrEqual(1)
      expect(hit!.hint.length).toBeGreaterThan(0)
    }
    has('packages/contracts/src/bad.ts', 'contracts-boundary', 'node:fs')
    has('apps/web/src/bad.tsx', 'web-boundary', '@se-workflow/server')
    has('apps/web/src/bad.tsx', 'web-boundary', 'node:fs')
    has('apps/web/src/bad.tsx', 'deep-import', 'packages/core/src/index.js')
    has('packages/workflow/src/bad.ts', 'package-framework', 'fastify')
    has('packages/workflow/src/bad.ts', 'deep-import', '@se-workflow/tools/src/registry.js')
    has('packages/workflow/src/bad.ts', 'deep-import', 'tests')
    has('packages/storage/src/bad.ts', 'storage-boundary', '@se-workflow/workflow')
    has('packages/history/src/bad.ts', 'history-readonly', '@se-workflow/core')
    has('packages/observability/src/bad.ts', 'observability-boundary', '@se-workflow/core')
    has('packages/core/src/bad.ts', 'layer', 'core 与 context')
    has('packages/context/src/bad.ts', 'layer', 'core/context 互导')

    // 循环依赖：team ↔ interaction 报出环路径
    expect(result.cycles.length).toBeGreaterThanOrEqual(1)
    const cycle = result.cycles.find((c) => c.includes('team') && c.includes('interaction'))
    expect(cycle, JSON.stringify(result.cycles)).toBeTruthy()
    expect(cycle!.join(' → ')).toContain('→')
    const cycleError = result.errors.find((e) => e.rule === 'cycle' && e.message.includes('team') && e.message.includes('interaction'))
    expect(cycleError, messages).toBeTruthy()
    // 无错误行号：循环依赖以 file=''/line=0 报告
    expect(cycleError!.file).toBe('')
    expect(cycleError!.line).toBe(0)

    // 合法文件不应被误报
    const okFiles = result.errors.filter((e) => e.file.endsWith('/ok.ts') || e.file.endsWith('/ok.tsx'))
    expect(okFiles, okFiles.map((e) => `${e.file}:${e.line} ${e.message}`).join('\n')).toEqual([])

    // 修正夹具：删除违规文件与环的一侧后重跑应通过
    for (const rel of [
      'packages/contracts/src/bad.ts',
      'apps/web/src/bad.tsx',
      'packages/workflow/src/bad.ts',
      'packages/storage/src/bad.ts',
      'packages/history/src/bad.ts',
      'packages/observability/src/bad.ts',
      'packages/core/src/bad.ts',
      'packages/context/src/bad.ts',
      'packages/team/src/cycle.ts',
      'packages/interaction/src/cycle.ts',
    ]) {
      unlinkSync(join(root, rel))
    }
    const fixed = checkBoundaries({ root })
    expect(fixed.errors, fixed.errors.map((e) => `${e.file}:${e.line} ${e.message}`).join('\n')).toEqual([])
    expect(fixed.cycles).toEqual([])
    expect(fixed.filesChecked).toBeGreaterThanOrEqual(6)
  })

  it('当前仓库边界检查通过（无跨层/深路径/循环依赖）', () => {
    const result = checkBoundaries({ root: REPO_ROOT })
    expect(result.errors, result.errors.map((e) => `${e.file}:${e.line} ${e.message}`).join('\n')).toEqual([])
    expect(result.filesChecked).toBeGreaterThan(100)
    expect(result.cycles).toEqual([])
  })
})

#!/usr/bin/env tsx
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkLinks, collectActiveDocFiles, extractLinks, resolveLinkTarget } from './check-links.js'
import {
  GENERATED_DIR,
  GENERATED_FILENAMES,
  SOURCE_ROOT,
  checkGeneratedDocs,
  generateDocs,
  getMigrationCatalog,
  parsePersistenceDoc,
} from './docs-generate.js'

/**
 * 文档一致性总检查（`pnpm docs:check`）。
 *
 * 检查项（按顺序；支持 `--root <dir>` 对测试夹具运行；默认当前仓库）：
 * 1. front-matter：活动规范页 + 生成文件（带 front matter 时）+ apps/packages 非导航 README 必须含
 *    title/kind/status/summary 且非空；status ∈ decided/implemented/archived。
 *    导航页（任意 README.md）、docs/archive/**、docs/README.md 豁免。
 * 2. links：复用 check-links 的活动文档相对链接与锚点检查（含 AGENTS.md、.agents/notes 活跃笔记与
 *    .agents/skills/**；docs/archive/**、.agents/notes/archived/**、legacy/** 旧文不扫描）。
 * 3. index-coverage：docs 各页可被所在目录 README / docs/README 链接到达；顶层 docs/*.md 被 docs/README 列出；
 *    apps/<app>/README.md 与 packages/<pkg>/README.md 存在并被 apps/README.md / packages/README.md 列出。
 * 4. numbering-traceability：R01～R28 各定义一次；A01～A30 各定义一次，矩阵列固定为
 *    「用例 | 对应需求 | 关联任务 | 操作与预期结果 | 自动化证据」；每个 A 的对应需求列含 ≥1 个 R、
 *    关联任务列含 ≥1 个 T、自动化证据非空；R01～R28 均被 A 覆盖；T01～T18 均被 A 覆盖且 task.md 各定义一次、
 *    完成证据列非空。此规则是对当前文档结构的显式约定（见 docs/development/acceptance.md 顶部说明）。
 * 5. generated-drift：重新生成 4 个参考文件并与 `<root>/docs/reference/generated/` 比较；缺文件/内容漂移/
 *    多余生成文件报错，修复命令 `pnpm docs:generate`。
 * 6. persistence-coverage：迁移 SQL 里的表全部出现在生成文件；生成文件里的表（含 schema_migrations）都在
 *    `docs/reference/persistence.md` 中出现；逻辑表目录与「迁移表补充说明」里列出的表必须是真实迁移表。
 * 7. json-examples：examples/ 下的 JSON、根 package.json、根 tsconfig*.json 合法；包/应用 README 里以
 *    `packages|apps|tests/...spec.ts(x)` 形式声明的测试文件存在。
 * 8. readme-minimum：packages/<pkg>/README.md 与 apps/<app>/README.md 存在、非空、含 front matter 规范
 *    （导航页 apps/README.md、packages/README.md 豁免）、含 ## 小节且包含“失败/限制/测试”之一。
 *
 * 所有检查只读；任何一项失败则 CLI 非零退出。输出逐项 PASS/FAIL、文件:行与修复提示，最后汇总。
 * Agent Notes 的目录/头部/骨架/归档封印由 `pnpm run verify-notes` 单独检查（见 docs/development/documentation-governance.md），
 * 不属于本脚本的 8 项规则；但活跃笔记、AGENTS.md 与 .agents/skills/** 的相对链接仍在第 2 项 links 中统一检查。
 */

export interface CheckIssue {
  file?: string
  line?: number
  message: string
  hint?: string
}

export interface CheckItemResult {
  id: string
  name: string
  ok: boolean
  issues: CheckIssue[]
  notes?: string[]
}

export interface DocsCheckResult {
  root: string
  ok: boolean
  items: CheckItemResult[]
  passed: number
  failed: number
}

export interface DocsCheckOptions {
  /** 检查根目录（其中应有 docs/、apps/、packages/、根 README 等）；默认当前工作目录。 */
  root?: string
  /** 生成器源码根；默认本脚本所在仓库。 */
  sourceRoot?: string
}

const EXPECTED_R = Array.from({ length: 28 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`)
const EXPECTED_A = Array.from({ length: 30 }, (_, i) => `A${String(i + 1).padStart(2, '0')}`)
const EXPECTED_T = Array.from({ length: 18 }, (_, i) => `T${String(i + 1).padStart(2, '0')}`)
const FRONT_MATTER_FIELDS = ['title', 'kind', 'status', 'summary']
const ALLOWED_STATUS = ['decided', 'implemented', 'archived']

function toPosix(p: string): string {
  return p.split(sep).join('/')
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function baseName(rel: string): string {
  const idx = rel.lastIndexOf('/')
  return idx >= 0 ? rel.slice(idx + 1) : rel
}

/** 递归列出 root 下某个目录的 Markdown 文件（相对 root 的 POSIX 路径，排序）。 */
function listMarkdown(root: string, dirRel: string, opts: { exclude?: (rel: string) => boolean } = {}): string[] {
  const out: string[] = []
  const start = join(root, dirRel)
  if (!isDir(start)) return out
  const walk = (abs: string): void => {
    let entries: string[]
    try {
      entries = readdirSync(abs)
    } catch {
      return
    }
    entries.sort()
    for (const name of entries) {
      if (name === 'node_modules' || name === 'dist' || name === 'coverage' || name.startsWith('.tmp-')) continue
      const child = join(abs, name)
      const rel = toPosix(relative(root, child))
      if (isDir(child)) {
        if (opts.exclude?.(`${rel}/`)) continue
        walk(child)
      } else if (name.endsWith('.md') && !opts.exclude?.(rel)) {
        out.push(rel)
      }
    }
  }
  walk(start)
  return out.sort()
}

/** 读取并解析 front matter（仅简单的 `key: value` 行；支持 JSON/单引号字符串）。 */
export function parseFrontMatter(content: string): Record<string, string> | null {
  const norm = content.replace(/^\uFEFF/, '')
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(norm)
  if (!m) return null
  const fields: Record<string, string> = {}
  for (const rawLine of m[1]!.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith('#')) continue
    const fm = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (!fm) continue
    const key = fm[1]!
    let value = fm[2]!.trim()
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      try {
        value = JSON.parse(value) as string
      } catch {
        value = value.slice(1, -1)
      }
    } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1)
    }
    fields[key] = value
  }
  return fields
}

function fieldLine(content: string, field: string): number {
  const lines = content.split(/\r?\n/)
  for (let i = 0; i < Math.min(lines.length, 20); i++) {
    if (new RegExp(`^${field}\\s*:`).test(lines[i]!.trim())) return i + 1
  }
  return 1
}

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim())
}

function listSubdirs(root: string, dirRel: string): string[] {
  const dir = join(root, dirRel)
  if (!isDir(dir)) return []
  return readdirSync(dir)
    .filter((name) => !name.startsWith('.') && name !== 'node_modules' && name !== 'dist' && isDir(join(dir, name)))
    .sort()
}

// ─────────────────────────────────────────────────────────────────────────────
// 各项检查
// ─────────────────────────────────────────────────────────────────────────────

function checkFrontMatter(root: string): CheckItemResult {
  const issues: CheckIssue[] = []
  const validate = (rel: string, required: boolean): void => {
    const abs = join(root, rel)
    if (!isFile(abs)) return
    const content = readFileSync(abs, 'utf8')
    const fm = parseFrontMatter(content)
    if (!fm) {
      if (required) {
        issues.push({
          file: rel,
          line: 1,
          message: '缺少 front matter（需含 title、kind、status、summary）',
          hint: '在文件首行添加 `---` 包围的 front matter；导航页 README 与归档页豁免',
        })
      }
      return
    }
    for (const field of FRONT_MATTER_FIELDS) {
      if (!fm[field] || fm[field]!.trim().length === 0) {
        issues.push({
          file: rel,
          line: fieldLine(content, field),
          message: `front matter 缺少必填字段或为空：${field}`,
          hint: `补齐 \`${field}\`；必填字段：${FRONT_MATTER_FIELDS.join('、')}`,
        })
      }
    }
    if (fm.status && fm.status.trim().length > 0 && !ALLOWED_STATUS.includes(fm.status)) {
      issues.push({
        file: rel,
        line: fieldLine(content, 'status'),
        message: `front matter status 非法：${fm.status}（允许 decided / implemented / archived）`,
        hint: '已定设计用 decided；有验收证据后改 implemented；历史材料用 archived 并放入 docs/archive/',
      })
    }
  }

  // docs 活动规范页（排除 archive、README 导航页；生成目录仅当带 front matter 时校验）
  const docsFiles = listMarkdown(root, 'docs', { exclude: (rel) => rel === 'docs/archive/' || rel.startsWith('docs/archive/') })
  for (const rel of docsFiles) {
    if (baseName(rel) === 'README.md') continue
    const generated = rel.startsWith(`${GENERATED_DIR}/`)
    validate(rel, !generated)
  }
  // 应用与能力包 README（导航页 apps/README.md、packages/README.md 豁免）
  for (const app of listSubdirs(root, 'apps')) validate(`apps/${app}/README.md`, true)
  for (const pkg of listSubdirs(root, 'packages')) validate(`packages/${pkg}/README.md`, true)

  return {
    id: 'front-matter',
    name: 'front matter（规范页与包/应用 README）',
    ok: issues.length === 0,
    issues,
    notes: [
      '导航页（任意 README.md）、docs/archive/** 豁免；docs/reference/generated/** 带 front matter 时同样校验（生成器输出 status: implemented + generated: true）。',
    ],
  }
}

function checkLinksItem(root: string): CheckItemResult {
  const result = checkLinks({ root })
  const issues: CheckIssue[] = result.issues.map((i) => ({
    file: i.file,
    line: i.line,
    message: i.message,
    hint: i.hint,
  }))
  return {
    id: 'links',
    name: '相对链接与锚点（活动文档）',
    ok: issues.length === 0,
    issues,
    notes: [`检查了 ${result.filesChecked} 个活动文档、${result.linksChecked} 个相对链接；含 AGENTS.md、.agents/notes 活跃笔记与 .agents/skills/**；docs/archive/**、.agents/notes/archived/** 与 legacy/** 旧文不扫描。`],
  }
}

function targetsOf(root: string, sourceRel: string): Set<string> {
  const abs = join(root, sourceRel)
  const set = new Set<string>()
  if (!isFile(abs)) return set
  let content = ''
  try {
    content = readFileSync(abs, 'utf8')
  } catch {
    return set
  }
  for (const link of extractLinks(content)) {
    const target = resolveLinkTarget(root, sourceRel, link.target)
    if (target) set.add(target)
  }
  return set
}

function checkIndexCoverage(root: string): CheckItemResult {
  const issues: CheckIssue[] = []
  const notes: string[] = []
  const docsFiles = listMarkdown(root, 'docs', { exclude: (rel) => rel === 'docs/archive/' || rel.startsWith('docs/archive/') })
  const pages = docsFiles.filter((rel) => baseName(rel) !== 'README.md')
  const linkCache = new Map<string, Set<string>>()
  const linkedTargets = (source: string): Set<string> => {
    let set = linkCache.get(source)
    if (!set) {
      set = targetsOf(root, source)
      linkCache.set(source, set)
    }
    return set
  }

  for (const page of pages) {
    // 可从页面所在目录逐级向上的 README，直至 docs/README.md 到达
    const candidates: string[] = []
    let dir = dirname(page)
    for (;;) {
      candidates.push(`${dir}/README.md`)
      if (dir === 'docs') break
      const parent = dirname(dir)
      if (parent === dir || parent === '.' || parent.length === 0) break
      dir = parent
    }
    candidates.push('docs/README.md')
    const linked = candidates.some((c) => isFile(join(root, c)) && linkedTargets(c).has(page))
    if (!linked) {
      const topic = page.split('/').slice(0, 2).join('/')
      issues.push({
        file: page,
        line: 1,
        message: `页面未被索引链接：${page}（应能从 ${topic}/README.md 或 docs/README.md 到达）`,
        hint: `在 ${topic}/README.md（或上层 README / docs/README.md）中增加指向该页的相对链接`,
      })
    }
  }
  notes.push(`docs 活动页（除 README）共 ${pages.length} 个；索引来源为页面所在目录及上级 README、docs/README.md。`)

  // apps 与 packages 索引
  for (const [group, indexRel] of [
    ['apps', 'apps/README.md'],
    ['packages', 'packages/README.md'],
  ] as const) {
    const dirs = listSubdirs(root, group)
    if (!isFile(join(root, indexRel))) {
      issues.push({
        file: indexRel,
        line: 1,
        message: `${indexRel} 缺失（${group} 索引页必须存在）`,
        hint: `新建 ${indexRel} 并列出 ${group} 下每个目录的 README`,
      })
      continue
    }
    const targets = linkedTargets(indexRel)
    for (const name of dirs) {
      const readmeRel = `${group}/${name}/README.md`
      if (!isFile(join(root, readmeRel))) {
        issues.push({
          file: readmeRel,
          line: 1,
          message: `${group}/${name} 缺少 README.md（每个${group === 'apps' ? '应用' : '包'}目录必须有 README）`,
          hint: `创建 ${readmeRel}（用途、公开出口、调用方、失败与限制、测试），并在 ${indexRel} 中链接`,
        })
        continue
      }
      if (!targets.has(readmeRel)) {
        issues.push({
          file: indexRel,
          line: 1,
          message: `${indexRel} 未列出 ${readmeRel}`,
          hint: `在 ${indexRel} 中增加指向 ${name}/README.md 的相对链接`,
        })
      }
    }
    // 索引本身应能从文档目录到达（仅提示，不强制）
    if (isFile(join(root, 'docs/README.md')) && !linkedTargets('docs/README.md').has(indexRel)) {
      notes.push(`提示：docs/README.md 未链接 ${indexRel}（当前仍可从根 README 进入）。`)
    }
  }

  return {
    id: 'index-coverage',
    name: '索引覆盖（docs 页面、apps/packages README）',
    ok: issues.length === 0,
    issues,
    notes,
  }
}

function checkNumbering(root: string): CheckItemResult {
  const issues: CheckIssue[] = []
  const notes: string[] = []

  // 1) 需求 R01～R28
  const reqRel = 'docs/requirements.md'
  const definedR = new Map<string, number[]>()
  if (isFile(join(root, reqRel))) {
    const lines = readFileSync(join(root, reqRel), 'utf8').split(/\r?\n/)
    lines.forEach((line, idx) => {
      const m = /^\|\s*(R\d{2})\s*\|/.exec(line)
      if (m) {
        const list = definedR.get(m[1]!) ?? []
        list.push(idx + 1)
        definedR.set(m[1]!, list)
      }
    })
  } else {
    issues.push({ file: reqRel, line: 1, message: '缺少需求规格文件', hint: '恢复 docs/requirements.md 并定义 R01～R28' })
  }
  for (const [r, lines] of definedR) {
    if (lines.length > 1) {
      issues.push({
        file: reqRel,
        line: lines[1]!,
        message: `R 编号重复定义：${r}（出现于第 ${lines.join('、')} 行）`,
        hint: '每个需求编号只能定义一次；修改引用而不是重复定义',
      })
    }
  }
  for (const r of EXPECTED_R) {
    if (!definedR.has(r)) {
      issues.push({
        file: reqRel,
        line: 1,
        message: `缺少需求编号 ${r}（应为 R01～R28 各一次）`,
        hint: '在需求表补回该行（`| Rxx | 名称 | 描述 |`）或修正编号',
      })
    }
  }
  notes.push(`requirements.md 定义 R 编号 ${definedR.size} 个（期望 28）。`)

  // 2) 验收 A01～A30（矩阵列固定；R/T 追踪）
  const accRel = 'docs/development/acceptance.md'
  const definedA = new Map<string, number[]>()
  const coveredR = new Set<string>()
  const coveredT = new Set<string>()
  if (isFile(join(root, accRel))) {
    const lines = readFileSync(join(root, accRel), 'utf8').split(/\r?\n/)
    lines.forEach((line, idx) => {
      const m = /^\|\s*(A\d{2})\s*\|/.exec(line)
      if (!m) return
      const a = m[1]!
      const lineNo = idx + 1
      const list = definedA.get(a) ?? []
      list.push(lineNo)
      definedA.set(a, list)
      const cells = tableCells(line)
      if (cells.length < 5) {
        issues.push({
          file: accRel,
          line: lineNo,
          message: `验收矩阵 ${a} 行应为 5 列：用例 | 对应需求 | 关联任务 | 操作与预期结果 | 自动化证据（当前 ${cells.length} 列）`,
          hint: '补齐“关联任务”与“自动化证据”列，见 docs/development/acceptance.md 顶部说明',
        })
        return
      }
      const reqCell = cells[1]!
      const taskCell = cells[2]!
      const evidenceCell = cells[4]!
      const rRefs = [...reqCell.matchAll(/\bR\d{2}\b/g)].map((x) => x[0])
      const tRefs = [...taskCell.matchAll(/\bT\d{2}\b/g)].map((x) => x[0])
      if (rRefs.length === 0) {
        issues.push({
          file: accRel,
          line: lineNo,
          message: `${a} 的“对应需求”列未引用任何 R 编号`,
          hint: '填写对应需求编号，例如 `R01` 或 `R03、R04`',
        })
      }
      if (tRefs.length === 0) {
        issues.push({
          file: accRel,
          line: lineNo,
          message: `${a} 的“关联任务”列未引用任何 T 编号`,
          hint: '填写对应实施任务编号，例如 `T04` 或 `T03、T09`',
        })
      }
      for (const r of rRefs) {
        if (!EXPECTED_R.includes(r)) {
          issues.push({ file: accRel, line: lineNo, message: `${a} 引用了未定义的 R 编号：${r}`, hint: '只引用 docs/requirements.md 定义的 R01～R28' })
        }
        coveredR.add(r)
      }
      for (const t of tRefs) {
        if (!EXPECTED_T.includes(t)) {
          issues.push({ file: accRel, line: lineNo, message: `${a} 引用了未定义的 T 编号：${t}`, hint: '只引用 task.md 定义的 T01～T18' })
        }
        coveredT.add(t)
      }
      if (evidenceCell.length === 0 || evidenceCell === '—' || evidenceCell === '-' || /^(?:待补|待补充|TODO)/i.test(evidenceCell)) {
        issues.push({
          file: accRel,
          line: lineNo,
          message: `${a} 缺少自动化证据（“自动化证据”列为空或为占位符）`,
          hint: '填写现有测试文件/用例主题或“缺口：…”说明；不要编造不存在的测试文件',
        })
      }
    })
  } else {
    issues.push({ file: accRel, line: 1, message: '缺少验收矩阵文件', hint: '恢复 docs/development/acceptance.md 并定义 A01～A30' })
  }
  for (const [a, lines] of definedA) {
    if (lines.length > 1) {
      issues.push({
        file: accRel,
        line: lines[1]!,
        message: `验收编号重复定义：${a}（出现于第 ${lines.join('、')} 行）`,
        hint: '验收矩阵每个 A 编号只能出现一次；证据写在同一行或单独的非 A 行表格',
      })
    }
  }
  for (const a of EXPECTED_A) {
    if (!definedA.has(a)) {
      issues.push({
        file: accRel,
        line: 1,
        message: `缺少验收编号 ${a}（应为 A01～A30 各一次）`,
        hint: '在验收矩阵补回该行，并保留对应需求、关联任务与自动化证据',
      })
    }
  }
  for (const a of [...definedA.keys()].sort()) {
    if (!EXPECTED_A.includes(a)) {
      issues.push({
        file: accRel,
        line: definedA.get(a)![0]!,
        message: `未知验收编号 ${a}（验收矩阵应为 A01～A30）`,
        hint: '修正编号或更新验收矩阵范围与检查脚本',
      })
    }
  }
  for (const r of EXPECTED_R) {
    if (!coveredR.has(r)) {
      issues.push({
        file: accRel,
        line: 1,
        message: `需求 ${r} 未被任何验收用例的“对应需求”列覆盖`,
        hint: `在某个 A 行的“对应需求”列加入 ${r}，保证 R01～R28 全部有验收场景`,
      })
    }
  }
  for (const t of EXPECTED_T) {
    if (!coveredT.has(t)) {
      issues.push({
        file: accRel,
        line: 1,
        message: `实施任务 ${t} 未被任何验收用例的“关联任务”列覆盖`,
        hint: `在某个 A 行的“关联任务”列加入 ${t}，保证 T01～T18 全部有验收追踪`,
      })
    }
  }
  notes.push(`acceptance.md 定义 A 编号 ${definedA.size} 个（期望 30）；R 覆盖 ${coveredR.size}/28，T 覆盖 ${coveredT.size}/18。`)

  // 3) task.md T01～T18 各一次，完成证据非空
  const taskRel = 'task.md'
  const definedT = new Map<string, number[]>()
  if (isFile(join(root, taskRel))) {
    const lines = readFileSync(join(root, taskRel), 'utf8').split(/\r?\n/)
    lines.forEach((line, idx) => {
      const m = /^\|\s*(T\d{2})(?:\s|\|)/.exec(line)
      if (!m) return
      const t = m[1]!
      const list = definedT.get(t) ?? []
      list.push(idx + 1)
      definedT.set(t, list)
      const cells = tableCells(line)
      if (cells.length < 4 || cells[3]!.length === 0 || cells[3] === '—' || cells[3] === '-' || /^(?:待补|待补充|TODO)/i.test(cells[3]!)) {
        issues.push({
          file: taskRel,
          line: idx + 1,
          message: `${t} 缺少“状态与完成证据”内容`,
          hint: '填写状态与实际证据（测试/文档/脚本位置）；未完成项明确写“待 lead 复核”或缺口',
        })
      }
    })
  } else {
    issues.push({ file: taskRel, line: 1, message: '缺少 task.md', hint: '恢复平台重构实施任务表（T01～T18）' })
  }
  for (const [t, lines] of definedT) {
    if (lines.length > 1) {
      issues.push({ file: taskRel, line: lines[1]!, message: `任务编号重复：${t}（出现于第 ${lines.join('、')} 行）`, hint: 'T01～T18 各定义一次' })
    }
  }
  for (const t of EXPECTED_T) {
    if (!definedT.has(t)) {
      issues.push({ file: taskRel, line: 1, message: `缺少实施任务 ${t}（应为 T01～T18 各一次）`, hint: '在 task.md 补回该任务行' })
    }
  }
  for (const t of [...definedT.keys()].sort()) {
    if (!EXPECTED_T.includes(t)) {
      issues.push({ file: taskRel, line: definedT.get(t)![0]!, message: `未知任务编号 ${t}（应为 T01～T18）`, hint: '修正编号或同步检查脚本' })
    }
  }
  notes.push(`task.md 定义 T 编号 ${definedT.size} 个（期望 18）。追踪规则：A 行“对应需求”覆盖 R，“关联任务”覆盖 T；task.md 完成证据非空。`)

  return { id: 'numbering-traceability', name: '编号与 R/T/A 追踪（requirements / acceptance / task）', ok: issues.length === 0, issues, notes }
}

function checkGeneratedDrift(root: string, sourceRoot: string): CheckItemResult {
  const result = checkGeneratedDocs({ root, sourceRoot })
  const issues: CheckIssue[] = result.diffs.map((d) => ({
    file: d.file ?? `${GENERATED_DIR}/${d.name}`,
    line: d.line ?? 1,
    message: d.summary,
    hint: `运行 \`pnpm docs:generate\` 重新生成并同步生成目录（夹具：\`pnpm docs:generate --root <dir>\`）；不要手工编辑生成文件`,
  }))
  return {
    id: 'generated-drift',
    name: '生成目录漂移（docs/reference/generated）',
    ok: issues.length === 0,
    issues,
    notes: [`重新计算 ${GENERATED_FILENAMES.length} 个生成文件并与 ${GENERATED_DIR}/ 比较；缺文件、内容不一致或多余 .md 都会失败。`],
  }
}

function checkPersistenceCoverage(root: string, sourceRoot: string): CheckItemResult {
  const issues: CheckIssue[] = []
  const notes: string[] = []
  const catalog = getMigrationCatalog()
  const expected = generateDocs({ sourceRoot })
  const generatedContent = expected['persistence.md']
  const persistenceRel = 'docs/reference/persistence.md'
  const docPath = join(root, persistenceRel)
  const migrationTables = catalog.tables.map((t) => t.name)
  const generatedTables = [...migrationTables, 'schema_migrations'].sort()

  // 迁移里的表全部出现在生成文件
  for (const table of migrationTables) {
    if (!generatedContent.includes(`### \`${table}\``)) {
      issues.push({
        file: `${GENERATED_DIR}/persistence.md`,
        line: 1,
        message: `迁移表 ${table} 未出现在生成的持久化目录中（生成器解析遗漏）`,
        hint: `检查 packages/storage/src/migrations.ts 中 ${table} 的 CREATE TABLE 语句格式并运行 pnpm docs:generate`,
      })
    }
  }
  if (!isFile(docPath)) {
    issues.push({
      file: persistenceRel,
      line: 1,
      message: '缺少手写持久化文档，无法校验表覆盖',
      hint: '恢复 docs/reference/persistence.md 并在逻辑表目录/迁移表补充说明中覆盖全部迁移表',
    })
    return { id: 'persistence-coverage', name: '持久化表覆盖一致性（迁移 ↔ 生成目录 ↔ 持久化文档）', ok: issues.length === 0, issues, notes }
  }
  const docMd = readFileSync(docPath, 'utf8')
  const docInfo = parsePersistenceDoc(docMd)

  // 生成目录的表（含 schema_migrations）都必须被手写持久化文档覆盖
  for (const table of generatedTables) {
    if (!new RegExp(`\\b${table}\\b`).test(docMd)) {
      issues.push({
        file: persistenceRel,
        line: 1,
        message: `迁移表 ${table} 未在 docs/reference/persistence.md 中出现（生成目录与手写文档不一致）`,
        hint: `在“逻辑表目录”或“迁移表补充说明”中补充 ${table} 的用途说明；不要只改生成文件`,
      })
    }
  }
  // 逻辑表目录列出的表必须是真实迁移表
  const known = new Set([...migrationTables, 'schema_migrations'])
  for (const table of docInfo.logicalTables) {
    if (!known.has(table)) {
      issues.push({
        file: persistenceRel,
        line: 1,
        message: `逻辑表目录列出 ${table}，但迁移中不存在该表`,
        hint: `改为实际表名；若为逻辑概念（如消息分块），在表格下方文字说明而不是作为表名列在目录中`,
      })
    }
  }
  for (const table of docInfo.supplementTables) {
    if (!known.has(table)) {
      issues.push({
        file: persistenceRel,
        line: 1,
        message: `“迁移表补充说明”列出 ${table}，但迁移中不存在该表`,
        hint: '核对表名是否与 MIGRATIONS 一致',
      })
    }
  }
  const purposeMissing = generatedTables.filter((t) => !docInfo.purposes.has(t))
  notes.push(
    `迁移表 ${migrationTables.length} 张 + schema_migrations；逻辑表目录 ${docInfo.logicalTables.length} 项、补充说明 ${docInfo.supplementTables.length} 项。` +
      (purposeMissing.length > 0 ? `用途说明缺失（回退为“见持久化文档”）：${purposeMissing.join('、')}。` : '所有表均有用途说明。'),
  )
  return { id: 'persistence-coverage', name: '持久化表覆盖一致性（迁移 ↔ 生成目录 ↔ 持久化文档）', ok: issues.length === 0, issues, notes }
}

function checkJsonAndTestPaths(root: string): CheckItemResult {
  const issues: CheckIssue[] = []
  const notes: string[] = []

  const checkJson = (rel: string, required: boolean): void => {
    const abs = join(root, rel)
    if (!isFile(abs)) {
      if (required) {
        issues.push({ file: rel, line: 1, message: `缺少 JSON 文件 ${rel}`, hint: '恢复该文件或同步检查范围' })
      }
      return
    }
    try {
      JSON.parse(readFileSync(abs, 'utf8'))
    } catch (err) {
      issues.push({
        file: rel,
        line: 1,
        message: `JSON 解析失败：${(err as Error).message}`,
        hint: '修复 JSON 语法（不能有注释、尾逗号或未加引号的键）',
      })
    }
  }

  checkJson('package.json', true)
  let tsconfigs: string[] = []
  try {
    tsconfigs = readdirSync(root)
      .filter((name) => /^tsconfig.*\.json$/.test(name))
      .sort()
  } catch {
    tsconfigs = []
  }
  for (const name of tsconfigs) checkJson(name, false)

  // examples/**/*.json
  const walkJson = (absDir: string): void => {
    if (!isDir(absDir)) return
    for (const name of readdirSync(absDir).sort()) {
      const child = join(absDir, name)
      if (isDir(child)) walkJson(child)
      else if (name.endsWith('.json')) checkJson(toPosix(relative(root, child)), false)
    }
  }
  walkJson(join(root, 'examples'))
  notes.push(`根 JSON：package.json + ${tsconfigs.length} 个 tsconfig；examples/ 下 JSON 一并校验。`)

  // 包/应用 README 声明的测试路径存在性
  const declaredRe = /(?:^|[^A-Za-z0-9_./-])((?:packages|apps|tests)\/[A-Za-z0-9_./-]+\.spec\.tsx?)/g
  const readmes: string[] = []
  for (const app of listSubdirs(root, 'apps')) readmes.push(`apps/${app}/README.md`)
  for (const pkg of listSubdirs(root, 'packages')) readmes.push(`packages/${pkg}/README.md`)
  let declaredCount = 0
  for (const rel of readmes) {
    const abs = join(root, rel)
    if (!isFile(abs)) continue
    const content = readFileSync(abs, 'utf8')
    const paths = new Set<string>()
    for (const m of content.matchAll(declaredRe)) paths.add(m[1]!)
    for (const testPath of [...paths].sort()) {
      declaredCount++
      if (!isFile(join(root, testPath))) {
        issues.push({
          file: rel,
          line: 1,
          message: `README 声明的测试文件不存在：${testPath}`,
          hint: '改为实际存在的测试文件路径（用反引号写路径），或先补齐测试；不要声明不存在的测试',
        })
      }
    }
  }
  notes.push(`包/应用 README 声明的测试文件路径 ${declaredCount} 处。`)

  return { id: 'json-examples', name: 'JSON 合法性与 README 测试路径', ok: issues.length === 0, issues, notes }
}

function checkReadmeMinimum(root: string): CheckItemResult {
  const issues: CheckIssue[] = []
  let checked = 0
  const targets: string[] = []
  for (const app of listSubdirs(root, 'apps')) targets.push(`apps/${app}/README.md`)
  for (const pkg of listSubdirs(root, 'packages')) targets.push(`packages/${pkg}/README.md`)
  for (const rel of targets) {
    checked++
    const abs = join(root, rel)
    if (!isFile(abs)) {
      issues.push({
        file: rel,
        line: 1,
        message: `缺少 README.md（${rel}）`,
        hint: '每个应用/能力包都需要 README：用途、公开出口、调用方、失败与限制、测试入口',
      })
      continue
    }
    const content = readFileSync(abs, 'utf8')
    if (content.trim().length === 0) {
      issues.push({ file: rel, line: 1, message: 'README 为空', hint: '补充用途、公开出口、调用方、失败与限制、测试入口等说明' })
      continue
    }
    const fm = parseFrontMatter(content)
    if (!fm) {
      issues.push({
        file: rel,
        line: 1,
        message: 'README 缺少 front matter（title/kind/status/summary）',
        hint: '包/应用 README 需含 front matter；导航页 apps/README.md、packages/README.md 豁免',
      })
    } else {
      for (const field of FRONT_MATTER_FIELDS) {
        if (!fm[field] || fm[field]!.trim().length === 0) {
          issues.push({ file: rel, line: fieldLine(content, field), message: `README front matter 缺少 ${field}`, hint: '补齐 title/kind/status/summary 且非空' })
        }
      }
      if (fm.status && !ALLOWED_STATUS.includes(fm.status)) {
        issues.push({ file: rel, line: fieldLine(content, 'status'), message: `README front matter status 非法：${fm.status}`, hint: '只允许 decided / implemented / archived' })
      }
    }
    if (!/^##\s+/m.test(content)) {
      issues.push({ file: rel, line: 1, message: 'README 缺少 `## ` 级小节（至少应有实现/接口/失败与限制/测试等结构）', hint: '使用 `## ` 组织小节，便于索引与检查' })
    }
    const groups: Array<{ label: string; re: RegExp }> = [
      { label: '失败/限制', re: /失败|限制/ },
      { label: '测试', re: /测试|验证/ },
    ]
    for (const g of groups) {
      if (!g.re.test(content)) {
        issues.push({
          file: rel,
          line: 1,
          message: `README 缺少“${g.label}”说明（关键词检查）`,
          hint: '补充“失败与限制”“测试入口/验证”小节，说明限制与失败行为、测试命令或测试文件',
        })
      }
    }
  }
  return {
    id: 'readme-minimum',
    name: '包/应用 README 最低要求',
    ok: issues.length === 0,
    issues,
    notes: [`检查 ${checked} 个 apps/packages README；要求存在、非空、带 front matter、含 ## 小节，并包含“失败/限制”与“测试/验证”说明。`],
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 聚合与输出
// ─────────────────────────────────────────────────────────────────────────────

/** 依次运行全部文档检查；不修改任何文件。 */
export function runDocsCheck(options: DocsCheckOptions = {}): DocsCheckResult {
  const root = resolve(options.root ?? process.cwd())
  const sourceRoot = resolve(options.sourceRoot ?? SOURCE_ROOT)
  const items: CheckItemResult[] = [
    checkFrontMatter(root),
    checkLinksItem(root),
    checkIndexCoverage(root),
    checkNumbering(root),
    checkGeneratedDrift(root, sourceRoot),
    checkPersistenceCoverage(root, sourceRoot),
    checkJsonAndTestPaths(root),
    checkReadmeMinimum(root),
  ]
  const passed = items.filter((i) => i.ok).length
  const failed = items.length - passed
  return { root, ok: failed === 0, items, passed, failed }
}

export function formatDocsCheckResult(result: DocsCheckResult): string {
  const lines: string[] = []
  lines.push(`文档检查根目录：${result.root}`)
  result.items.forEach((item, idx) => {
    lines.push('')
    lines.push(`[${idx + 1}/${result.items.length}] ${item.name} … ${item.ok ? 'PASS' : 'FAIL'}`)
    for (const note of item.notes ?? []) lines.push(`  · ${note}`)
    for (const issue of item.issues) {
      const loc = issue.file ? (issue.line ? `${issue.file}:${issue.line}` : issue.file) : ''
      lines.push(`  ✗ ${loc ? `${loc}  ` : ''}${issue.message}`)
      if (issue.hint) lines.push(`    修复提示：${issue.hint}`)
    }
  })
  lines.push('')
  lines.push(`汇总：${result.items.length} 项检查，PASS ${result.passed}，FAIL ${result.failed}`)
  if (result.ok) lines.push('✓ 文档检查通过')
  else lines.push('✗ 文档检查未通过：按上方修复提示处理后重新运行 pnpm docs:check')
  return lines.join('\n')
}

function parseArgs(argv: string[]): { root?: string; sourceRoot?: string; help: boolean } {
  let root: string | undefined
  let sourceRoot: string | undefined
  let help = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--help' || arg === '-h') help = true
    else if (arg === '--root') root = argv[++i]
    else if (arg.startsWith('--root=')) root = arg.slice('--root='.length)
    else if (arg === '--source-root') sourceRoot = argv[++i]
    else if (arg.startsWith('--source-root=')) sourceRoot = arg.slice('--source-root='.length)
  }
  return { root, sourceRoot, help }
}

const USAGE = `用法：tsx scripts/docs-check.ts [--root <dir>]

依次检查：front matter、活动文档相对链接与锚点、索引覆盖、R/A/T 编号与追踪、生成目录漂移、
持久化表覆盖一致性、JSON 合法性与 README 测试路径、包/应用 README 最低要求。
--root 指定检查根目录（测试夹具）；生成内容仍从当前仓库源码计算后与 <root>/docs/reference/generated 比较。
默认检查当前工作目录；任一项 FAIL 时非零退出。`

function main(): void {
  const { root, sourceRoot, help } = parseArgs(process.argv.slice(2))
  if (help) {
    console.log(USAGE)
    return
  }
  const result = runDocsCheck({ root, sourceRoot })
  console.log(formatDocsCheckResult(result))
  if (!result.ok) process.exitCode = 1
}

const isDirectRun = (() => {
  try {
    return process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isDirectRun) main()

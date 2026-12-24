import type { ArtifactKind, TaskSnapshot } from '@se-workflow/contracts'

/**
 * 规格文档与任务清单的校验、渲染和章节读取。作者只提交本会话已完成的正文块与类型，
 * 目标路径、版本号与文件写入全部由文档服务掌管。
 */

export const REQUIRED_SECTIONS: Record<'requirements' | 'design', string[]> = {
  requirements: ['文档信息', '背景与目标', '角色与场景', '业务流程', '功能需求', '非功能需求', '数据与外部接口', '验收标准', '决策与附录'],
  design: [
    '设计目标和上游版本',
    '系统结构',
    '页面与操作',
    '业务模块',
    'API 与事件',
    '数据设计',
    '核心时序',
    '安全与运维',
    '需求映射',
    '版本附录',
  ],
}

export interface DocValidationIssue {
  code: string
  message: string
  path?: string
}

export interface DocValidationResult {
  ok: boolean
  errors: DocValidationIssue[]
  reqIds: string[]
  acIds: string[]
  desIds: string[]
  decisionRefs: string[]
}

interface Heading {
  level: number
  title: string
  line: number
  raw: string
}

export function extractHeadings(markdown: string): Heading[] {
  const out: Heading[] = []
  const lines = markdown.split(/\r?\n/)
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line)
    if (m) {
      out.push({ level: m[1]!.length, title: m[2]!.trim(), line: i, raw: line })
    }
  }
  return out
}

/** 按章节标题读取正文（read_artifact 的 section 定位）。section 可为标题或编号。 */
export function sliceSection(markdown: string, section: string): { title: string; content: string } | null {
  const headings = extractHeadings(markdown)
  const target = headings.find((h) => h.title === section || h.title.includes(section) || h.title.replace(/^[一二三四五六七八九十\d.、\s]+/, '').startsWith(section))
  if (!target) return null
  const next = headings.find((h) => h.line > target.line && h.level <= target.level)
  const lines = markdown.split(/\r?\n/)
  const endLine = next ? next.line : lines.length
  return { title: target.title, content: lines.slice(target.line, endLine).join('\n').trim() }
}

function locateSection(headings: Heading[], name: string): Heading | undefined {
  return headings.find((h) => h.title.includes(name) || name.includes(h.title.replace(/^[一二三四五六七八九十\d.、\s]+/, '')))
}

/** 检查必填章节是否齐全且顺序正确。 */
export function checkRequiredSections(markdown: string, kind: 'requirements' | 'design'): DocValidationIssue[] {
  const errors: DocValidationIssue[] = []
  const headings = extractHeadings(markdown)
  let lastIndex = -1
  for (const section of REQUIRED_SECTIONS[kind]) {
    const found = headings.find((h) => h.title.includes(section))
    if (!found) {
      errors.push({ code: 'MISSING_SECTION', message: `${kind} 缺少必填章节「${section}」`, path: section })
      continue
    }
    if (found.line < lastIndex) {
      errors.push({ code: 'SECTION_ORDER', message: `章节「${section}」顺序应在上一节之后`, path: section })
    }
    lastIndex = Math.max(lastIndex, found.line)
  }
  return errors
}

function sectionText(markdown: string, sectionName: string): string {
  const headings = extractHeadings(markdown)
  const target = headings.find((h) => h.title.includes(sectionName))
  if (!target) return ''
  const next = headings.find((h) => h.line > target.line && h.level <= target.level)
  const lines = markdown.split(/\r?\n/)
  return lines.slice(target.line + 1, next ? next.line : lines.length).join('\n')
}

const REQ_ID_RE = /REQ-\d{2,}/g
const DES_ID_RE = /DES-\d{2,}/g

/** 提取章节中被定义为条目的编号（支持标题、加粗列表项与普通列表项）。 */
function extractDefinedIds(text: string, prefix: 'REQ' | 'AC' | 'DES'): string[] {
  const ids: string[] = []
  const re = new RegExp(`^\\s*(?:#{2,5}\\s*|[-*]\\s*(?:\\*\\*)?|\\*\\*)?(${prefix}-\\d{2,})\\b`, 'gm')
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) ids.push(m[1]!)
  return ids
}

function uniq(list: string[]): string[] {
  return [...new Set(list)]
}

function duplicates(list: string[]): string[] {
  const seen = new Set<string>()
  const dup = new Set<string>()
  for (const item of list) {
    if (seen.has(item)) dup.add(item)
    seen.add(item)
  }
  return [...dup]
}

export function validateRequirementsDocument(markdown: string, opts: { decisions?: string[] } = {}): DocValidationResult {
  const errors: DocValidationIssue[] = []
  const decisions = opts.decisions ?? []
  const reqIds: string[] = []
  const acIds: string[] = []
  const desIds: string[] = []
  const decisionRefs = uniq(markdown.match(/DEC-\d{2,}/g) ?? [])

  if (!markdown.trim()) {
    return { ok: false, errors: [{ code: 'EMPTY_DOCUMENT', message: '需求正文为空' }], reqIds, acIds, desIds, decisionRefs }
  }
  errors.push(...checkRequiredSections(markdown, 'requirements'))

  const funcText = sectionText(markdown, '功能需求')
  const defs = extractDefinedIds(funcText, 'REQ')
  if (defs.length === 0) {
    errors.push({ code: 'MISSING_REQ_IDS', message: '功能需求缺少 REQ-编号 条目（形如「### REQ-01 标题」或「- **REQ-01**」）', path: '功能需求' })
  }
  for (const d of duplicates(defs)) {
    errors.push({ code: 'DUPLICATE_REQ_ID', message: `功能需求中 REQ 编号重复定义：${d}`, path: d })
  }
  reqIds.push(...uniq(defs))
  if (reqIds.length === 0) {
    // 允许不以标准条目形式出现，但至少有一个 REQ 编号，避免空文档蒙混过关
    const fallback = uniq(funcText.match(REQ_ID_RE) ?? [])
    if (fallback.length === 0) {
      errors.push({ code: 'MISSING_REQ_IDS', message: '文档中至少需要一个 REQ-编号', path: '功能需求' })
    }
    reqIds.push(...fallback)
  }

  const acceptText = sectionText(markdown, '验收标准')
  const acDefs = extractDefinedIds(acceptText, 'AC')
  for (const d of duplicates(acDefs)) {
    errors.push({ code: 'DUPLICATE_AC_ID', message: `验收标准中 AC 编号重复：${d}`, path: d })
  }
  acIds.push(...uniq(acDefs))
  // 每条 AC 按段落/列表项切分，检查是否关联至少一项 REQ
  const acChunks = acceptText
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .reduce<string[]>((acc, line) => {
      if (/^\s*(?:#{2,5}\s*|[-*]\s*(?:\*\*)?|\*\*)?AC-\d{2,}\b/.test(line) || acc.length === 0) {
        acc.push(line)
      } else {
        acc[acc.length - 1] = `${acc[acc.length - 1]!}\n${line}`
      }
      return acc
    }, [])
  for (const id of acIds) {
    const chunk = acChunks.find((c) => c.includes(id)) ?? ''
    const refs = chunk.match(REQ_ID_RE) ?? []
    if (refs.length === 0) {
      errors.push({ code: 'AC_WITHOUT_REQ', message: `验收标准 ${id} 未关联任何 REQ 编号`, path: id })
      continue
    }
    for (const ref of refs) {
      if (!reqIds.includes(ref)) {
        errors.push({ code: 'UNKNOWN_REQ_REFERENCE', message: `验收标准 ${id} 引用了未定义的需求 ${ref}`, path: id })
      }
    }
  }
  if (acIds.length === 0) {
    errors.push({ code: 'MISSING_AC_IDS', message: '验收标准缺少 AC-编号 条目（形如「- **AC-01** …（REQ-01）」）', path: '验收标准' })
  }

  for (const ref of decisionRefs) {
    if (!decisions.includes(ref)) {
      errors.push({ code: 'UNKNOWN_DECISION_REFERENCE', message: `正文引用了不存在的用户决定 ${ref}`, path: ref })
    }
  }

  return { ok: errors.length === 0, errors, reqIds, acIds, desIds, decisionRefs }
}

export function validateDesignDocument(markdown: string, opts: { requirementsMarkdown?: string } = {}): DocValidationResult {
  const errors: DocValidationIssue[] = []
  const reqIds: string[] = []
  const acIds: string[] = []
  const desIds: string[] = []
  const decisionRefs = uniq(markdown.match(/DEC-\d{2,}/g) ?? [])
  if (!markdown.trim()) {
    return { ok: false, errors: [{ code: 'EMPTY_DOCUMENT', message: '设计正文为空' }], reqIds, acIds, desIds, decisionRefs }
  }
  errors.push(...checkRequiredSections(markdown, 'design'))

  const mappingText = sectionText(markdown, '需求映射')
  const allDes = uniq(markdown.match(DES_ID_RE) ?? [])
  const definedDes = extractDefinedIds(markdown, 'DES')
  desIds.push(...uniq(definedDes))
  for (const d of duplicates(definedDes)) {
    errors.push({ code: 'DUPLICATE_DES_ID', message: `设计编号重复定义：${d}`, path: d })
  }
  if (allDes.length === 0) {
    errors.push({ code: 'MISSING_DES_IDS', message: '设计正文至少需要一个 DES-编号（如 DES-01）', path: '设计' })
  }
  for (const d of allDes) {
    if (!mappingText.includes(d)) {
      errors.push({ code: 'DES_NOT_MAPPED', message: `设计编号 ${d} 未出现在「需求映射」章节`, path: '需求映射' })
    }
  }

  const upstreamReqs = uniq((opts.requirementsMarkdown ?? '').match(REQ_ID_RE) ?? [])
  const referencedReqs = uniq(markdown.match(REQ_ID_RE) ?? [])
  for (const ref of referencedReqs) {
    if (upstreamReqs.length > 0 && !upstreamReqs.includes(ref)) {
      errors.push({ code: 'UNKNOWN_REQ_REFERENCE', message: `设计引用了上游需求中不存在的 ${ref}`, path: ref })
    }
  }
  for (const req of upstreamReqs) {
    if (!referencedReqs.includes(req)) {
      errors.push({ code: 'REQ_NOT_COVERED_BY_DESIGN', message: `上游需求 ${req} 未在设计正文或需求映射中出现`, path: req })
    }
  }
  if (mappingText.trim().length === 0 || !/REQ-\d{2,}/.test(mappingText) || !/DES-\d{2,}/.test(mappingText)) {
    errors.push({ code: 'MISSING_REQUIREMENT_MAPPING', message: '「需求映射」章节必须包含 REQ → DES 的对应关系', path: '需求映射' })
  }
  reqIds.push(...upstreamReqs)

  for (const ref of decisionRefs) {
    // 只检查格式；决定存在性由需求文档审查负责，设计引用决定时需求中应已存在
    if (!/^DEC-\d{2,}$/.test(ref)) {
      errors.push({ code: 'UNKNOWN_DECISION_REFERENCE', message: `无效的决定编号 ${ref}`, path: ref })
    }
  }
  return { ok: errors.length === 0, errors, reqIds, acIds, desIds, decisionRefs }
}

export function validateArtifactDocument(
  kind: 'requirements' | 'design',
  markdown: string,
  opts: { decisions?: string[]; requirementsMarkdown?: string } = {},
): DocValidationResult {
  return kind === 'requirements' ? validateRequirementsDocument(markdown, opts) : validateDesignDocument(markdown, opts)
}

/** 把任务图渲染为公开 task.md。任务正文解释由编排器提供，任务状态以运行记录为准。 */
export function renderTaskMarkdown(input: {
  tasks: TaskSnapshot[]
  graphVersion: number
  requirementsVersion?: string
  designVersion?: string
  explanation?: string
  fixes?: Array<{ reviewId?: string; issueIds?: string[]; label?: string }>
  generatedAt: string
}): string {
  const lines: string[] = []
  lines.push('# task.md · 任务清单')
  lines.push('')
  lines.push(`- 图版本：v${input.graphVersion}`)
  if (input.requirementsVersion) lines.push(`- 需求版本：${input.requirementsVersion}`)
  if (input.designVersion) lines.push(`- 设计版本：${input.designVersion}`)
  lines.push(`- 更新时间：${input.generatedAt}`)
  lines.push('')
  lines.push('## 任务分工')
  lines.push('')
  lines.push('| ID | 目标与负责人 | 依赖 | 写入范围 | 依据及交接 |')
  lines.push('|---|---|---|---|---|')
  for (const t of input.tasks) {
    const owner = `**${t.taskId}** ${t.title}（${t.ownerAgentId}）`
    const deps = t.dependencies.length > 0 ? t.dependencies.join('、') : '无'
    const write = t.writePaths.length > 0 ? t.writePaths.map((p) => `\`${p}\``).join('、') : '（未声明，按独占处理）'
    const refs = [...t.requirements, ...t.designRefs].join('、')
    const handoff = t.handoff || '—'
    lines.push(`| ${t.taskId} | ${owner} | ${deps} | ${write} | ${refs ? `${refs}；` : ''}${handoff} |`)
  }
  lines.push('')
  lines.push('## 依赖图')
  lines.push('')
  for (const t of input.tasks) {
    if (t.dependencies.length === 0) {
      lines.push(`- ${t.taskId}：无前置（可与其他无冲突任务并行）`)
    } else {
      lines.push(`- ${t.taskId} ← ${t.dependencies.join('、')}`)
    }
  }
  lines.push('')
  const parallel = parallelGroups(input.tasks)
  lines.push('## 并行与顺序说明')
  lines.push('')
  lines.push(`- 无依赖且写入范围不冲突的任务可并行；默认并发上限受运行配置约束。`)
  for (const group of parallel) {
    if (group.length > 1) lines.push(`- 可并行参考：${group.join('、')}`)
  }
  lines.push('- 读写范围相交（共享写范围、写读相交，或未声明写范围按独占）的任务会排队；范围冲突由编排器通过新版任务协调。')
  lines.push('')
  lines.push('## 范围与交接')
  lines.push('')
  for (const t of input.tasks) {
    lines.push(`### ${t.taskId} ${t.title}`)
    lines.push('')
    lines.push(`- 目标：${t.objective}`)
    lines.push(`- 负责人：${t.ownerAgentId}（任务修订 v${t.revision}）`)
    lines.push(`- 读取范围：${t.readPaths.length > 0 ? t.readPaths.map((p) => `\`${p}\``).join('、') : '未声明（仅限任务所需读取）'}`)
    lines.push(`- 写入范围：${t.writePaths.length > 0 ? t.writePaths.map((p) => `\`${p}\``).join('、') : '未声明（按独占处理）'}`)
    if (t.requirements.length > 0) lines.push(`- 需求依据：${t.requirements.join('、')}`)
    if (t.designRefs.length > 0) lines.push(`- 设计依据：${t.designRefs.join('、')}`)
    if (t.acceptanceNotes) lines.push(`- 验收提示：${t.acceptanceNotes}`)
    lines.push(`- 交接要求：${t.handoff || '说明实际改动、限制与下游可用接口'}`)
    lines.push('')
  }
  if (input.explanation && input.explanation.trim()) {
    lines.push('## 编排说明')
    lines.push('')
    lines.push(input.explanation.trim())
    lines.push('')
  }
  if (input.fixes && input.fixes.length > 0) {
    lines.push('## 修复记录')
    lines.push('')
    for (const fix of input.fixes) {
      lines.push(`- ${fix.label ?? '修复'}：${(fix.issueIds ?? []).join('、') || '—'}${fix.reviewId ? `（${fix.reviewId}）` : ''}`)
    }
    lines.push('')
  }
  lines.push('---')
  lines.push('')
  lines.push('任务状态以运行记录为准；执行总结另记任务结果、实际路径、遗留事项及已有验证证据，不补写未执行的测试结论。')
  return lines.join('\n')
}

/** 计算可并行参考组：无依赖关系且写范围不冲突。 */
export function parallelGroups(tasks: TaskSnapshot[]): string[][] {
  const groups: string[][] = []
  const assigned = new Set<string>()
  for (const t of tasks) {
    if (assigned.has(t.taskId)) continue
    const group = [t.taskId]
    assigned.add(t.taskId)
    for (const other of tasks) {
      if (assigned.has(other.taskId)) continue
      if (tasksConflict(t, other)) continue
      // 与组内任一任务有依赖关系则不放入同组
      if (group.some((id) => other.dependencies.includes(id) || tasks.find((x) => x.taskId === id)?.dependencies.includes(other.taskId))) continue
      group.push(other.taskId)
      assigned.add(other.taskId)
    }
    groups.push(group)
  }
  return groups
}

function normPrefix(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
}

export function pathPrefixesOverlap(a: string, b: string): boolean {
  const x = normPrefix(a)
  const y = normPrefix(b)
  if (x === '' || y === '' || x === '.' || y === '.') return true
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)
}

export function tasksConflict(
  a: Pick<TaskSnapshot, 'readPaths' | 'writePaths' | 'taskId'>,
  b: Pick<TaskSnapshot, 'readPaths' | 'writePaths' | 'taskId'>,
): boolean {
  if (a.taskId === b.taskId) return false
  const aWrite = a.writePaths.length === 0
  const bWrite = b.writePaths.length === 0
  if (aWrite || bWrite) return true
  for (const wa of a.writePaths) {
    for (const wb of b.writePaths) {
      if (pathPrefixesOverlap(wa, wb)) return true
    }
    for (const rb of b.readPaths) {
      if (pathPrefixesOverlap(wa, rb)) return true
    }
  }
  for (const wb of b.writePaths) {
    for (const ra of a.readPaths) {
      if (pathPrefixesOverlap(wb, ra)) return true
    }
  }
  return false
}

export function artifactKindTitle(kind: ArtifactKind): string {
  return kind === 'requirements' ? '需求规格' : kind === 'design' ? '设计规格' : '任务清单'
}

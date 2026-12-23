import * as fs from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import git from 'isomorphic-git'
import { afterEach, describe, expect, it } from 'vitest'
import {
  makeTempDir,
  makeTempGitRepo,
  removeTempDir,
  sanitize,
  sanitizePreview,
  validDesignMarkdown,
  validRequirementsMarkdown,
  validTaskMarkdown,
} from '@se-workflow/test-support'

const cleanupDirs: string[] = []
afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()
    if (dir !== undefined) await removeTempDir(dir)
  }
})

const REQUIREMENTS_SECTIONS = [
  '文档信息',
  '背景与目标',
  '角色与场景',
  '业务流程',
  '功能需求',
  '非功能需求',
  '数据与外部接口',
  '验收标准',
  '决策与附录',
]

const DESIGN_SECTIONS = [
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
]

const TASK_SECTIONS = [
  '当前图版本与上游文档版本',
  '执行目标',
  '依赖图',
  '任务分工',
  '资源范围',
  '顺序与并行理由',
  '交接要求',
  '修复关联',
  '限制',
]

function sectionsOf(markdown: string): string[] {
  return markdown
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3).trim())
}

function uniqueIds(markdown: string, pattern: RegExp): string[] {
  return [...new Set(markdown.match(pattern) ?? [])]
}

describe('文档夹具：requirements.md', () => {
  it('包含模板要求的全部必填章节与稳定编号 REQ/AC/DEC；AC 关联到 REQ', () => {
    const markdown = validRequirementsMarkdown()
    expect(markdown.startsWith('# 需求规格：')).toBe(true)
    expect(sectionsOf(markdown)).toEqual(REQUIREMENTS_SECTIONS)

    const reqIds = uniqueIds(markdown, /\bREQ-\d{2}\b/g)
    const acIds = uniqueIds(markdown, /\bAC-\d{2}\b/g)
    const decIds = uniqueIds(markdown, /\bDEC-\d{2}\b/g)
    expect(reqIds).toEqual(['REQ-01', 'REQ-02', 'REQ-03'])
    expect(acIds).toEqual(['AC-01', 'AC-02', 'AC-03'])
    expect(decIds).toEqual(['DEC-01', 'DEC-02'])

    // 每个 AC 小节都通过“关联需求”引用一个存在的 REQ
    for (const acId of acIds) {
      const block = markdown.split(`### ${acId}`)[1]?.split('### ')[0] ?? ''
      expect(block, acId).toContain('关联需求：')
      const linked = block.match(/\bREQ-\d{2}\b/)?.[0]
      expect(linked, acId).toBeDefined()
      expect(reqIds).toContain(linked)
    }
    // 每个 REQ 小节都包含触发/输入/规则/输出/失败反馈
    for (const reqId of reqIds) {
      const block = markdown.split(`### ${reqId}`)[1]?.split('### ')[0] ?? ''
      for (const keyword of ['触发：', '输入：', '规则：', '输出：', '失败反馈：']) {
        expect(block, `${reqId} ${keyword}`).toContain(keyword)
      }
    }
    // 文档信息必填字段
    for (const keyword of ['项目：', '版本：', '对应确认方案：', '变更摘要：', '上版引用：']) {
      expect(markdown).toContain(keyword)
    }
    // 决策与附录包含用户决定编号
    expect(markdown).toContain('### DEC-01')
    expect(markdown).toContain('### DEC-02')
  })

  it('输出确定性（两次调用完全一致）；支持字符串与字段覆盖（项目/版本/自定义需求与决定）', () => {
    expect(validRequirementsMarkdown()).toBe(validRequirementsMarkdown())
    const fromString = validRequirementsMarkdown('图书借阅系统')
    expect(fromString).toContain('# 需求规格：图书借阅系统')
    expect(fromString).toContain('项目：图书借阅系统')

    const custom = validRequirementsMarkdown({
      project: '图书借阅系统',
      version: 'requirements-v2',
      proposal: '方案 B：借阅与续借',
      changeSummary: '新增续借规则',
      previousVersion: 'requirements-v1',
      requirements: [
        { title: '借书', detail: '读者扫码借书', acceptance: '借阅成功后库存减一', decision: 'DEC-01' },
        { title: '续借', detail: '读者在线续借一次', acceptance: '续借成功后归还日期顺延', decision: 'DEC-02' },
      ],
      decisions: [{ statement: '每人最多借 5 本' }, { id: 'DEC-02', statement: '续借仅限一次' }],
    })
    expect(sectionsOf(custom)).toEqual(REQUIREMENTS_SECTIONS)
    expect(uniqueIds(custom, /\bREQ-\d{2}\b/g)).toEqual(['REQ-01', 'REQ-02'])
    expect(uniqueIds(custom, /\bAC-\d{2}\b/g)).toEqual(['AC-01', 'AC-02'])
    expect(custom).toContain('版本：requirements-v2')
    expect(custom).toContain('上版引用：requirements-v1')
    expect(custom).toContain('借阅成功后库存减一')
    expect(custom).toContain('续借仅限一次')
    expect(custom).toContain('依据：DEC-02')
    expect(custom).not.toContain('实验室预约系统')
  })
})

describe('文档夹具：design.md', () => {
  it('包含全部必填章节、DES 编号与 REQ→DES→页面/接口/数据表/验收 的需求映射', () => {
    const markdown = validDesignMarkdown()
    expect(markdown.startsWith('# 设计规格：')).toBe(true)
    expect(sectionsOf(markdown)).toEqual(DESIGN_SECTIONS)

    expect(uniqueIds(markdown, /\bDES-\d{2}\b/g)).toEqual(['DES-01', 'DES-02', 'DES-03'])
    const mapping = markdown.split('## 需求映射')[1] ?? ''
    for (const reqId of ['REQ-01', 'REQ-02', 'REQ-03']) {
      const row = mapping.split('\n').find((line) => line.startsWith(`| ${reqId} `))
      expect(row, reqId).toBeDefined()
      expect(row).toMatch(/\bDES-\d{2}\b/)
      expect(row).toMatch(/\bAC-\d{2}\b/)
      expect(row).toContain('/')
    }
    // 上游需求版本与版本附录
    expect(markdown).toContain('上游需求版本：requirements-v1')
    expect(markdown).toContain('## 版本附录')
    // 设计章节关联需求（业务模块/映射中引用 REQ）
    expect(markdown).toContain('REQ-01、REQ-02、REQ-03')
    // 必填内容关键词
    for (const keyword of ['API', '事件', '唯一', '事务', '迁移', '安全', '权限', '幂等', '失败']) {
      expect(markdown).toContain(keyword)
    }
  })

  it('输出确定性；支持字段覆盖与字符串入参', () => {
    expect(validDesignMarkdown()).toBe(validDesignMarkdown())
    const custom = validDesignMarkdown({
      project: '图书借阅系统',
      version: 'design-v2',
      requirementsVersion: 'requirements-v2',
      technology: 'TypeScript + PostgreSQL',
    })
    expect(custom).toContain('# 设计规格：图书借阅系统')
    expect(custom).toContain('上游需求版本：requirements-v2')
    expect(custom).toContain('版本：design-v2')
    expect(custom).toContain('PostgreSQL')
    expect(sectionsOf(custom)).toEqual(DESIGN_SECTIONS)
    expect(validDesignMarkdown('图书借阅系统')).toContain('图书借阅系统')
  })
})

describe('文档夹具：task.md', () => {
  it('包含图版本/上游版本、依赖图、任务分工表（T-01..T-03）、资源范围、并行理由、交接、修复关联与限制', () => {
    const markdown = validTaskMarkdown()
    expect(markdown.startsWith('# 任务计划：')).toBe(true)
    expect(sectionsOf(markdown)).toEqual(TASK_SECTIONS)
    expect(markdown).toContain('当前图版本：graph-v1')
    expect(markdown).toContain('上游需求版本：requirements-v1')
    expect(markdown).toContain('上游设计版本：design-v1')
    expect(markdown).toContain('任务状态以运行记录为准')

    // 任务分工表：表头 + 三行任务
    expect(markdown).toContain('| ID | 目标与负责人 | 依赖 | 写入范围 | 依据及交接 |')
    const tableRows = markdown
      .split('\n')
      .filter((line) => line.startsWith('| T-'))
    expect(tableRows).toHaveLength(3)
    expect(tableRows.map((row) => row.split('|')[1].trim())).toEqual(['T-01', 'T-02', 'T-03'])
    // T-02/T-03 依赖 T-01 且写入范围不交叠
    expect(tableRows[0]).toContain('无')
    expect(tableRows[1]).toContain('T-01')
    expect(tableRows[2]).toContain('T-01')
    expect(markdown).toContain('src/shared/booking.ts')
    expect(markdown).toContain('src/server/booking/')
    expect(markdown).toContain('src/web/calendar/')
    // 依赖图与并行理由
    expect(markdown).toContain('T-01 → T-02')
    expect(markdown).toContain('T-01 → T-03')
    expect(markdown).toContain('可并行')
    // 引用上游需求与设计编号
    expect(uniqueIds(markdown, /\bDES-\d{2}\b/g)).toEqual(['DES-01', 'DES-02', 'DES-03'])
    expect(uniqueIds(markdown, /\bREQ-\d{2}\b/g)).toEqual(['REQ-01', 'REQ-02', 'REQ-03'])
  })

  it('输出确定性；支持自定义任务与字符串入参；未知依赖仍写入表格供工作流校验', () => {
    expect(validTaskMarkdown()).toBe(validTaskMarkdown())
    const custom = validTaskMarkdown({
      project: '图书借阅系统',
      graphVersion: 'graph-v3',
      requirementsVersion: 'requirements-v2',
      designVersion: 'design-v2',
      tasks: [
        { goal: '定义借阅契约', owner: '契约 Agent', writeScope: 'src/shared/loan.ts' },
        { goal: '实现借阅接口', owner: '服务 Agent', dependsOn: ['T-01', 'T-99'], writeScope: 'src/server/loan/', handoff: 'REQ-01、DES-01' },
      ],
    })
    expect(custom).toContain('当前图版本：graph-v3')
    expect(custom).toContain('上游需求版本：requirements-v2')
    expect(custom).toContain('上游设计版本：design-v2')
    const rows = custom.split('\n').filter((line) => line.startsWith('| T-'))
    expect(rows).toHaveLength(2)
    expect(rows[1]).toContain('T-01、T-99')
    expect(custom).toContain('src/server/loan/')
    expect(validTaskMarkdown('图书借阅系统')).toContain('任务计划：图书借阅系统')
  })

  it('三份夹具的编号体系相互自洽：设计映射覆盖全部 REQ；任务依据引用设计编号', () => {
    const requirements = validRequirementsMarkdown({ project: 'P' })
    const design = validDesignMarkdown({ project: 'P' })
    const task = validTaskMarkdown({ project: 'P' })
    const reqIds = uniqueIds(requirements, /\bREQ-\d{2}\b/g)
    const designReqs = new Set(uniqueIds(design, /\bREQ-\d{2}\b/g))
    for (const reqId of reqIds) expect(designReqs.has(reqId), `${reqId} 应被设计映射覆盖`).toBe(true)
    const designIds = uniqueIds(design, /\bDES-\d{2}\b/g)
    const taskDesigns = new Set(uniqueIds(task, /\bDES-\d{2}\b/g))
    for (const designId of designIds) expect(taskDesigns.has(designId), `${designId} 应被任务引用`).toBe(true)
    // 任务依赖只能引用已定义的任务
    const taskIds = uniqueIds(task, /\bT-\d{2}\b/g)
    for (const id of taskIds) expect(taskIds).toContain(id)
  })
})

describe('临时目录与临时 Git 仓库夹具', () => {
  it('makeTempDir 建在 os.tmpdir() 下且存在；removeTempDir 递归清理', async () => {
    const dir = await makeTempDir('se-workflow-test-')
    cleanupDirs.push(dir)
    expect(resolve(dir).startsWith(resolve(tmpdir()))).toBe(true)
    expect((await stat(dir)).isDirectory()).toBe(true)
    await removeTempDir(dir)
    await expect(access(dir)).rejects.toThrow()
    // 重复清理容错
    await removeTempDir(dir)
  })

  it('makeTempGitRepo 默认创建初始提交并写入文件（含嵌套目录）', async () => {
    const dir = await makeTempGitRepo({
      files: {
        'README.md': '# 测试仓库\n',
        'src/a.ts': 'export const a = 1\n',
        'src/nested/b.ts': 'export const b = 2\n',
      },
    })
    cleanupDirs.push(dir)
    expect((await stat(resolve(dir, '.git'))).isDirectory()).toBe(true)
    expect(await readFile(resolve(dir, 'README.md'), 'utf8')).toBe('# 测试仓库\n')
    expect(await readFile(resolve(dir, 'src/nested/b.ts'), 'utf8')).toBe('export const b = 2\n')

    const commits = await git.log({ fs, dir })
    expect(commits).toHaveLength(1)
    expect(commits[0].commit.message.trim()).toBe('initial commit')
    expect(commits[0].commit.author.name).toBe('SE Workflow Test')
    // 工作区干净：所有文件已提交
    const status = await git.statusMatrix({ fs, dir })
    for (const [, head, workdir, stage] of status) {
      expect(head).toBe(1)
      expect(workdir).toBe(1)
      expect(stage).toBe(1)
    }
  })

  it('commit:false：有效 Git 根但无任何提交（A01 无提交仓库场景），文件仍在工作区', async () => {
    const dir = await makeTempGitRepo({ commit: false, files: { 'note.md': '未提交内容\n' } })
    cleanupDirs.push(dir)
    expect((await stat(resolve(dir, '.git'))).isDirectory()).toBe(true)
    expect(await readFile(resolve(dir, 'note.md'), 'utf8')).toBe('未提交内容\n')
    const commits = await git.log({ fs, dir }).catch(() => [])
    expect(commits).toHaveLength(0)
    await expect(git.resolveRef({ fs, dir, ref: 'HEAD' })).rejects.toThrow()
    // 仓库可正常继续提交
    await git.add({ fs, dir, filepath: 'note.md' })
    await git.commit({
      fs,
      dir,
      message: 'first',
      author: { name: 'T', email: 't@example.invalid' },
      committer: { name: 'T', email: 't@example.invalid' },
    })
    expect(await git.log({ fs, dir })).toHaveLength(1)
  })

  it('支持自定义分支/作者/提交信息、复用已有目录，并拒绝越界文件路径', async () => {
    const existing = await makeTempDir('se-workflow-reuse-')
    cleanupDirs.push(existing)
    const dir = await makeTempGitRepo({
      dir: existing,
      defaultBranch: 'trunk',
      files: { 'a.txt': 'a' },
      author: { name: '测试作者', email: 'author@example.invalid' },
      message: '初始化仓库',
    })
    expect(dir).toBe(existing)
    const commits = await git.log({ fs, dir })
    expect(commits).toHaveLength(1)
    expect(commits[0].commit.message.trim()).toBe('初始化仓库')
    expect(commits[0].commit.author.name).toBe('测试作者')
    expect(await git.currentBranch({ fs, dir, fullname: false })).toBe('trunk')

    await expect(makeTempGitRepo({ files: { '../escape.txt': 'x' } })).rejects.toThrow(/相对路径/)
    await expect(makeTempGitRepo({ files: { '/abs.txt': 'x' } })).rejects.toThrow(/相对路径/)
  })
})

describe('sanitize 脱敏辅助', () => {
  it('替换显式密钥与常见令牌模式；sanitizePreview 压行限长', () => {
    const key = 'sk-test-runtime-0123456789abcdef'
    const text = `Authorization: Bearer ${key}\napi_key=another-secret-value\n普通文本保留`
    const cleaned = sanitize(text, [key])
    expect(cleaned).not.toContain(key)
    expect(cleaned).not.toContain('another-secret-value')
    expect(cleaned).toContain('普通文本保留')
    expect(cleaned).toContain('***')
    // 不传显式密钥时也能按模式脱敏
    expect(sanitize('key 是 sk-abcdefgh12345678')).not.toContain('sk-abcdefgh12345678')

    const preview = sanitizePreview('第一行\n\n第二行  第三行', [], 8)
    expect(preview).not.toContain('\n')
    expect(preview.length).toBeLessThanOrEqual(8)
    expect(preview.endsWith('…')).toBe(true)
  })
})

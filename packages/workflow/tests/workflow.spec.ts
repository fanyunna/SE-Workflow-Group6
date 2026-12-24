import { describe, expect, it } from 'vitest'
import { PHASES } from '@se-workflow/contracts'
import {
  PHASE_TRANSITIONS,
  canTransitionPhase,
  nodeIdForDiscussion,
  nodeIdForTask,
  actingRoleForPhase,
  phaseRequiresSubmission,
  validateRequirementsDocument,
  validateDesignDocument,
  sliceSection,
  renderTaskMarkdown,
  tasksConflict,
  pathPrefixesOverlap,
  validatePresentProposals,
  validateOpenTopic,
  validateSelectParticipants,
  evaluateFinishRound,
  validateTopicDecision,
  nextTopicAction,
  validateReviewSubmission,
  assignReviewIssueIds,
  validateReviewResolution,
} from '../src/index.js'

const REQ_DOC = `# 需求规格说明书

## 文档信息
- 项目：实验室设备预约
- 版本：v1
- 对应方案：P2-A
- 决定：DEC-01

## 背景与目标
实验室设备需要预约。

## 角色与场景
学生申请，管理员审批。

## 业务流程
提交申请 → 管理员审批。

## 功能需求
### REQ-01 提交预约
学生选择设备与时段提交申请。
### REQ-02 管理员审批
管理员批准或拒绝，依据 DEC-01。

## 非功能需求
同一时段只允许一条获批记录。

## 数据与外部接口
SQLite 保存申请。

## 验收标准
- **AC-01** 学生可以提交预约（REQ-01）
- **AC-02** 管理员审批后状态更新（REQ-02）

## 决策与附录
DEC-01 同一设备同一时段最多一条获批。
`

const DESIGN_DOC = `# 设计规格说明书

## 设计目标和上游版本
依据 requirements-v1，覆盖 REQ-01 与 REQ-02。

## 系统结构
单体服务。

## 页面与操作
预约页与审批页。

## 业务模块
### DES-01 预约服务
处理 REQ-01 的提交。
### DES-02 审批服务
处理 REQ-02 的审批。

## API 与事件
POST /bookings。

## 数据设计
bookings 表。

## 核心时序
提交后通知管理员。

## 安全与运维
只绑定回环地址。

## 需求映射
| 需求 | 设计 |
|---|---|
| REQ-01 | DES-01 |
| REQ-02 | DES-02 |

## 版本附录
无。
`

describe('阶段状态机', () => {
  it('所有阶段都有转移定义，正常主线可达 deliver', () => {
    for (const p of PHASES) expect(PHASE_TRANSITIONS[p]).toBeTruthy()
    expect(canTransitionPhase('preflight', 'clarify')).toBe(true)
    expect(canTransitionPhase('clarify', 'requirements')).toBe(false)
    expect(canTransitionPhase('summarize_round', 'decide')).toBe(true)
    expect(canTransitionPhase('resolve_req', 'roster')).toBe(true)
    expect(canTransitionPhase('resolve_code', 'plan')).toBe(true)
    expect(canTransitionPhase('deliver', 'execute')).toBe(false)
  })

  it('固定岗位与提交型阶段规则', () => {
    expect(actingRoleForPhase('clarify')).toBe('host')
    expect(actingRoleForPhase('design')).toBe('design_author')
    expect(actingRoleForPhase('review_code')).toBe('reviewer_code')
    expect(actingRoleForPhase('speak')).toBeNull()
    expect(phaseRequiresSubmission('requirements')).toBe(true)
    expect(phaseRequiresSubmission('speak')).toBe(false)
    expect(phaseRequiresSubmission('summarize_execution')).toBe(false)
  })

  it('节点 ID 稳定，循环回到同一节点沿用 ID', () => {
    expect(nodeIdForDiscussion('TP-1-1', 2)).toBe('N-discussion-TP-1-1-r2')
    expect(nodeIdForTask('T-01')).toBe('N-task-T-01')
  })
})

describe('文档校验', () => {
  it('合法需求文档通过并提取编号', () => {
    const r = validateRequirementsDocument(REQ_DOC, { decisions: ['DEC-01'] })
    expect(r.errors).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.reqIds).toEqual(['REQ-01', 'REQ-02'])
    expect(r.acIds).toEqual(['AC-01', 'AC-02'])
    expect(r.decisionRefs).toEqual(['DEC-01'])
  })

  it('缺章节、重复 REQ、验收无需求关联、未知决定、空文档均被拒', () => {
    const missing = validateRequirementsDocument(REQ_DOC.replace('## 数据与外部接口\nSQLite 保存申请。\n', ''))
    expect(missing.ok).toBe(false)
    expect(missing.errors.some((e) => e.code === 'MISSING_SECTION')).toBe(true)

    const dup = validateRequirementsDocument(REQ_DOC.replace('### REQ-02 管理员审批', '### REQ-01 管理员审批'))
    expect(dup.errors.some((e) => e.code === 'DUPLICATE_REQ_ID')).toBe(true)

    const noReq = validateRequirementsDocument(REQ_DOC.replace('（REQ-01）', ''))
    expect(noReq.errors.some((e) => e.code === 'AC_WITHOUT_REQ')).toBe(true)

    const unknownDecision = validateRequirementsDocument(REQ_DOC.replace('DEC-01 同一设备', 'DEC-99 同一设备'), { decisions: ['DEC-01'] })
    expect(unknownDecision.errors.some((e) => e.code === 'UNKNOWN_DECISION_REFERENCE')).toBe(true)

    expect(validateRequirementsDocument('').ok).toBe(false)
    const noIds = validateRequirementsDocument('# 需求\n## 文档信息\n## 背景与目标\n## 角色与场景\n## 业务流程\n## 功能需求\n全是文字\n## 非功能需求\n## 数据与外部接口\n## 验收标准\n## 决策与附录\n')
    expect(noIds.ok).toBe(false)
    expect(noIds.errors.some((e) => e.code === 'MISSING_REQ_IDS')).toBe(true)
  })

  it('设计文档校验：需求覆盖、DES 映射、未知需求引用', () => {
    const ok = validateDesignDocument(DESIGN_DOC, { requirementsMarkdown: REQ_DOC })
    expect(ok.errors).toEqual([])
    expect(ok.desIds).toEqual(['DES-01', 'DES-02'])

    const unmapped = validateDesignDocument(DESIGN_DOC.replace('| REQ-02 | DES-02 |\n', ''), { requirementsMarkdown: REQ_DOC })
    expect(unmapped.errors.some((e) => e.code === 'DES_NOT_MAPPED')).toBe(true)

    const uncovered = validateDesignDocument(DESIGN_DOC.replaceAll('REQ-02', 'REQ-03'), { requirementsMarkdown: REQ_DOC })
    expect(uncovered.errors.some((e) => e.code === 'REQ_NOT_COVERED_BY_DESIGN')).toBe(true)
    expect(uncovered.errors.some((e) => e.code === 'UNKNOWN_REQ_REFERENCE')).toBe(true)

    const missingMapping = validateDesignDocument(DESIGN_DOC.replace('| REQ-01 | DES-01 |\n| REQ-02 | DES-02 |\n', '见正文\n'), { requirementsMarkdown: REQ_DOC })
    expect(missingMapping.errors.some((e) => e.code === 'MISSING_REQUIREMENT_MAPPING')).toBe(true)
  })

  it('按章节读取产物正文', () => {
    const section = sliceSection(REQ_DOC, '功能需求')
    expect(section?.content).toContain('REQ-01')
    expect(section?.content).not.toContain('非功能需求')
    expect(sliceSection(REQ_DOC, '不存在')).toBeNull()
  })
})

describe('任务清单渲染与冲突', () => {
  const tasks = [
    {
      taskId: 'T-01',
      revision: 1,
      title: '定义类型',
      objective: '定义共享类型',
      requirements: ['REQ-01'],
      designRefs: ['DES-01'],
      dependencies: [],
      ownerAgentId: 'worker-types',
      readPaths: [],
      writePaths: ['src/shared/'],
      handoff: '提供 BookingStatus',
      acceptanceNotes: '',
      priority: 50,
      status: 'planned' as const,
    },
    {
      taskId: 'T-02',
      revision: 1,
      title: '实现服务',
      objective: '实现唯一批准',
      requirements: ['REQ-02'],
      designRefs: ['DES-02'],
      dependencies: ['T-01'],
      ownerAgentId: 'worker-server',
      readPaths: ['src/shared/'],
      writePaths: ['src/server/'],
      handoff: '提供接口',
      acceptanceNotes: '',
      priority: 50,
      status: 'planned' as const,
    },
    {
      taskId: 'T-03',
      revision: 1,
      title: '实现界面',
      objective: '展示冲突',
      requirements: ['REQ-02'],
      designRefs: ['DES-02'],
      dependencies: ['T-01'],
      ownerAgentId: 'worker-web',
      readPaths: ['src/shared/'],
      writePaths: ['src/web/'],
      handoff: '提供页面',
      acceptanceNotes: '',
      priority: 50,
      status: 'planned' as const,
    },
  ]
  it('渲染 task.md 含图版本、任务表、依赖与并行说明', () => {
    const md = renderTaskMarkdown({ tasks, graphVersion: 2, requirementsVersion: 'requirements-v1', designVersion: 'design-v1', explanation: 'T-02 与 T-03 可并行', generatedAt: '2026-12-23T00:00:00Z' })
    expect(md).toContain('# task.md')
    expect(md).toContain('- 图版本：v2')
    expect(md).toContain('| T-01 |')
    expect(md).toContain('T-02 ← T-01')
    expect(md).toContain('## 编排说明')
    expect(md).toContain('T-02、T-03')
    expect(md).toContain('不补写未执行的测试结论')
  })

  it('范围冲突：读读可并行，写写/写读相交排队，空写范围独占', () => {
    expect(tasksConflict(tasks[1]!, tasks[2]!)).toBe(false)
    expect(tasksConflict(tasks[0]!, tasks[1]!)).toBe(true)
    expect(pathPrefixesOverlap('src/server', 'src/server/a.ts')).toBe(true)
    expect(pathPrefixesOverlap('src/server', 'src/server2/a.ts')).toBe(false)
    expect(tasksConflict({ taskId: 'a', readPaths: ['src/a'], writePaths: [] }, { taskId: 'b', readPaths: [], writePaths: ['src/b'] })).toBe(true)
  })
})

describe('会议与讨论规则', () => {
  it('复议只允许完整、无重复地分配当前批次的问题', () => {
    const check = (cycle: string[], groups: (string[] | undefined)[], issueRefs?: string[]) =>
      validateSelectParticipants({
        roleRefs: ['host'], issueRefs, agenda: groups.map((refs) => ({ title: '讨论', issueRefs: refs })),
      }, (id) => id, cycle).ok
    const refs = ['Q-1', 'Q-3']
    expect(check(refs, [undefined])).toBe(true)
    expect(check(refs, [refs])).toBe(true)
    expect(check(refs, [['Q-3'], ['Q-1']], refs)).toBe(true)
    expect(check(refs, [['Q-1'], ['Q-2']])).toBe(false)
    expect(check(refs, [['Q-1']])).toBe(false)
    expect(check(refs, [refs, ['Q-1']])).toBe(false)
    expect(check(refs, [refs, undefined])).toBe(false)
    expect(check(refs, [undefined], ['Q-1', 'Q-2'])).toBe(false)
    expect(check(['Q-4'], [refs])).toBe(false)
    expect(check([], [refs])).toBe(false)
  })

  it('方案校验：1～3 个、正文块存在且不可共用、编号唯一', () => {
    const blocks: Record<string, string> = { b1: '方案 A 正文', b2: '方案 B 正文' }
    expect(validatePresentProposals([{ id: 'A', title: 'A', blockId: 'b1' }], (id) => blocks[id] ?? null).ok).toBe(true)
    expect(validatePresentProposals([{ id: 'A', title: 'A', blockId: 'b1' }, { id: 'B', title: 'B', blockId: 'b1' }], (id) => blocks[id] ?? null).errors.some((e) => e.code === 'DUPLICATE_PROPOSAL_BLOCK')).toBe(true)
    expect(validatePresentProposals([{ id: 'A', title: 'A', blockId: 'b9' }], (id) => blocks[id] ?? null).errors.some((e) => e.code === 'INVALID_BLOCK_REFERENCE')).toBe(true)
    expect(validatePresentProposals([], () => null).ok).toBe(false)
    expect(validatePresentProposals([{ id: 'A', title: 'A', blockId: 'b1' }, { id: 'A', title: 'B', blockId: 'b2' }], (id) => blocks[id] ?? null).errors.some((e) => e.code === 'DUPLICATE_PROPOSAL_ID')).toBe(true)
  })

  it('参会者与议题：未知角色、空名单、非成员、重复发言均拒绝', () => {
    const roles: Record<string, string> = { architect: 'role-architect', 'temp-1': 'role-temp-1' }
    const sel = validateSelectParticipants({ roleRefs: ['architect', 'temp-1', 'architect'], agenda: [{ title: '数据模型' }] }, (r) => roles[r] ?? null)
    expect(sel.ok).toBe(true)
    expect(sel.memberIds).toEqual(['role-architect', 'role-temp-1'])
    expect(validateSelectParticipants({ roleRefs: ['nope'], agenda: [{ title: 'x' }] }, (r) => roles[r] ?? null).ok).toBe(false)
    expect(validateOpenTopic({ orderedAgentIds: ['role-architect', 'role-architect'], question: 'q' }, ['role-architect']).errors.some((e) => e.code === 'DUPLICATE_SPEAKER')).toBe(true)
    expect(validateOpenTopic({ orderedAgentIds: ['role-ghost'], question: 'q' }, ['role-architect']).errors.some((e) => e.code === 'NOT_A_MEMBER')).toBe(true)
    expect(validateOpenTopic({ orderedAgentIds: [], question: 'q' }, ['role-architect']).ok).toBe(false)
  })

  it('轮次规则：收敛、继续、达上限强制裁决；仅下一轮可换人', () => {
    const base = { roundNo: 1, maxRounds: 3, currentOrder: ['a', 'b'], memberIds: ['a', 'b'] }
    expect(evaluateFinishRound({ ...base, consensus: ['锁定'], openIssues: [], outcome: 'converged' }).decision?.kind).toBe('converged')
    expect(evaluateFinishRound({ ...base, consensus: ['锁定'], openIssues: [], outcome: 'continue' }).decision?.kind).toBe('converged')
    expect(evaluateFinishRound({ ...base, consensus: [], openIssues: ['能排队吗'], outcome: 'converged' }).errors.some((e) => e.code === 'CONVERGED_WITH_OPEN_ISSUES')).toBe(true)
    expect(evaluateFinishRound({ ...base, consensus: ['锁定'], openIssues: ['能排队吗'], outcome: 'continue' }).decision).toMatchObject({ kind: 'next_round', roundNo: 2, order: ['a', 'b'] })
    const next = evaluateFinishRound({ ...base, roundNo: 1, consensus: ['锁定'], openIssues: ['能排队吗'], outcome: 'continue', nextOrder: ['b'] })
    expect(next.decision).toMatchObject({ kind: 'next_round', order: ['b'] })
    const atMax = evaluateFinishRound({ ...base, roundNo: 3, consensus: ['锁定'], openIssues: ['能排队吗'], outcome: 'continue' })
    expect(atMax.decision).toMatchObject({ kind: 'decision_required', roundNo: 3 })
    const noConclusion = evaluateFinishRound({ ...base, roundNo: 3, consensus: [], openIssues: [], outcome: 'continue' })
    expect(noConclusion.decision?.kind).toBe('decision_required')
    expect(evaluateFinishRound({ ...base, consensus: ['锁定'], openIssues: ['x'], outcome: 'continue', nextOrder: ['ghost'] }).ok).toBe(false)
  })

  it('用户裁决：选项或文本二选一，非空且属于当前选项', () => {
    const options = [{ optionId: 'allow', label: '允许排队' }, { optionId: 'lock', label: '锁定时段' }]
    expect(validateTopicDecision({ optionId: 'allow' }, options)).toMatchObject({ ok: true, text: '允许排队' })
    expect(validateTopicDecision({ customText: '  允许排队但需排序  ' }, options)).toMatchObject({ ok: true, text: '允许排队但需排序' })
    expect(validateTopicDecision({ optionId: 'allow', customText: 'x' }, options).ok).toBe(false)
    expect(validateTopicDecision({ customText: '   ' }, options).ok).toBe(false)
    expect(validateTopicDecision({ optionId: 'nope' }, options).ok).toBe(false)
  })

  it('下一题选择：有剩余议题继续，否则进入需求编写', () => {
    const topics = [{ topicId: 'TP-1-1', status: 'closed' }, { topicId: 'TP-1-2', status: 'planned' }]
    expect(nextTopicAction(topics, 'TP-1-1')).toEqual({ kind: 'next_topic', topicId: 'TP-1-2' })
    expect(nextTopicAction(topics, 'TP-1-2')).toEqual({ kind: 'requirements' })
    expect(nextTopicAction([], undefined)).toEqual({ kind: 'requirements' })
  })
})

describe('审查契约', () => {
  const issue = { location: 'REQ-02', title: '未界定超时通知', impact: '用户无法安排', evidence: 'REQ-02 只写处理期限', suggestion: '补充通知对象', severity: 'medium' as const }

  it('subjectVersion 必须匹配当前受审版本，空数组合法', () => {
    expect(validateReviewSubmission({ scope: 'requirements', subjectVersion: 'requirements-v1', expectedSubjectVersion: 'requirements-v1', issues: [] }).ok).toBe(true)
    const stale = validateReviewSubmission({ scope: 'requirements', subjectVersion: 'requirements-v1', expectedSubjectVersion: 'requirements-v2', issues: [issue] })
    expect(stale.ok).toBe(false)
    expect(stale.errors[0]!.code).toBe('STALE_REVIEW')
    expect(validateReviewSubmission({ scope: 'code', subjectVersion: 'CS-1', expectedSubjectVersion: null, issues: [] }).ok).toBe(false)
  })

  it('问题编号连续且带来源；处置校验互斥与空提交', () => {
    const issues = assignReviewIssueIds([issue, { ...issue, location: 'REQ-01' }], { nextNo: 12, prefix: 'Q' })
    expect(issues.map((i) => i.issueId)).toEqual(['Q-12', 'Q-13'])
    expect(issues.every((i) => i.origin === 'reviewer')).toBe(true)

    const ids = ['Q-12', 'Q-13']
    expect(validateReviewResolution({ payload: { action: 'resolve', selectedIssueIds: ['Q-12'], additions: ['补充说明'] }, issueIds: ids })).toMatchObject({ ok: true, resolution: { action: 'revise', selectedIssueIds: ['Q-12'], additions: ['补充说明'] } })
    expect(validateReviewResolution({ payload: { action: 'resolve', selectedIssueIds: [], additions: [] }, issueIds: ids }).errors[0]!.code).toBe('EMPTY_RESOLUTION')
    expect(validateReviewResolution({ payload: { action: 'resolve', selectedIssueIds: ['Q-99'], additions: [] }, issueIds: ids }).errors[0]!.code).toBe('UNKNOWN_ISSUE_ID')
    const ignore = validateReviewResolution({ payload: { action: 'ignore_all' }, issueIds: ids })
    expect(ignore.resolution).toMatchObject({ action: 'ignore_all', ignoredIssueIds: ['Q-12', 'Q-13'] })
    const mixed = validateReviewResolution({ payload: { action: 'ignore_all', selectedIssueIds: ['Q-12'] } as never, issueIds: ids })
    expect(mixed.ok).toBe(false)
  })
})

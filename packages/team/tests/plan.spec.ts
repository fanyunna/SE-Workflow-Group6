import { describe, expect, it } from 'vitest'
import { computeTodoOrder, validateTaskPlan, type TaskPlanTaskInput } from '@se-workflow/team'

function raw(overrides: Partial<TaskPlanTaskInput> & { title?: string }): TaskPlanTaskInput {
  return {
    title: '任务',
    objective: '完成某目标',
    ownerAgentId: 'worker-a',
    writePaths: ['src/a.ts'],
    ...overrides,
  }
}

function codes(result: ReturnType<typeof validateTaskPlan>): string[] {
  return result.ok ? [] : result.errors.map((e) => e.code)
}

describe('validateTaskPlan：初始计划', () => {
  it('合法任务图：规范化字段、默认值、拓扑信息与 newTaskIds', () => {
    const res = validateTaskPlan({
      mode: 'initial',
      tasks: [
        raw({ taskId: 'T-01', title: ' 建类型 ', objective: ' 定义类型 ', requirements: ['R1'], designRefs: ['D1'], readPaths: ['./src/shared/'], writePaths: ['src/types.ts'], handoff: '导出类型', priority: 70 }),
        raw({ taskId: 'T-02', title: '写服务', objective: '实现服务', dependencies: ['T-01'], readPaths: ['src/types.ts'], writePaths: ['src/service.ts'], ownerAgentId: 'worker-b' }),
      ],
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.newTaskIds).toEqual(['T-01', 'T-02'])
    expect(res.tasks).toHaveLength(2)
    const t1 = res.tasks[0]!
    expect(t1).toMatchObject({
      taskId: 'T-01',
      revision: 1,
      title: '建类型',
      objective: '定义类型',
      requirements: ['R1'],
      designRefs: ['D1'],
      dependencies: [],
      ownerAgentId: 'worker-a',
      readPaths: ['src/shared'],
      writePaths: ['src/types.ts'],
      handoff: '导出类型',
      acceptanceNotes: '',
      priority: 70,
      status: 'planned',
      isNew: true,
    })
    const t2 = res.tasks[1]!
    expect(t2).toMatchObject({ taskId: 'T-02', dependencies: ['T-01'], priority: 50, status: 'planned', revision: 1, isNew: true })
  })

  it('省略 taskId 自动生成 T-01…，且避开显式 ID 与已有任务', () => {
    const res = validateTaskPlan({
      tasks: [raw({ taskId: 'T-01' }), raw({}), raw({}), raw({})],
      existingTasks: [{ taskId: 'T-02', revision: 1, status: 'done' }],
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.tasks.map((t) => t.taskId)).toEqual(['T-01', 'T-03', 'T-04', 'T-05'])
  })

  it('空任务列表 → EMPTY_TASKS', () => {
    const res = validateTaskPlan({ tasks: [] })
    expect(res.ok).toBe(false)
    expect(codes(res)).toEqual(['EMPTY_TASKS'])
  })

  it('重复 ID → DUPLICATE_TASK_ID（含与已有任务重复）', () => {
    const dup = validateTaskPlan({ tasks: [raw({ taskId: 'T-01' }), raw({ taskId: 'T-01' })] })
    expect(dup.ok).toBe(false)
    expect(codes(dup)).toContain('DUPLICATE_TASK_ID')
    const dupExisting = validateTaskPlan({
      tasks: [raw({ taskId: 'T-01' })],
      existingTasks: [{ taskId: 'T-01', revision: 1, status: 'done' }],
    })
    expect(dupExisting.ok).toBe(false)
    expect(codes(dupExisting)).toContain('DUPLICATE_TASK_ID')
  })

  it('自环 → SELF_DEPENDENCY（不重复报环）', () => {
    const res = validateTaskPlan({ tasks: [raw({ taskId: 'T-01', dependencies: ['T-01'] })] })
    expect(res.ok).toBe(false)
    expect(codes(res)).toContain('SELF_DEPENDENCY')
    expect(codes(res)).not.toContain('DEPENDENCY_CYCLE')
    if (!res.ok) {
      const err = res.errors.find((e) => e.code === 'SELF_DEPENDENCY')!
      expect(err.taskId).toBe('T-01')
      expect(err.dependency).toBe('T-01')
    }
  })

  it('未知依赖 → UNKNOWN_DEPENDENCY（带 taskId 与 dependency）', () => {
    const res = validateTaskPlan({ tasks: [raw({ taskId: 'T-01', dependencies: ['T-99', 'T-02'] }), raw({ taskId: 'T-02' })] })
    expect(res.ok).toBe(false)
    expect(codes(res)).toEqual(['UNKNOWN_DEPENDENCY'])
    if (!res.ok) {
      expect(res.errors[0]).toMatchObject({ code: 'UNKNOWN_DEPENDENCY', taskId: 'T-01', dependency: 'T-99' })
    }
  })

  it('两节点环 → DEPENDENCY_CYCLE 且返回环路径', () => {
    const res = validateTaskPlan({
      tasks: [raw({ taskId: 'T-01', dependencies: ['T-02'] }), raw({ taskId: 'T-02', dependencies: ['T-01'] })],
    })
    expect(res.ok).toBe(false)
    const err = (res.ok ? [] : res.errors).find((e) => e.code === 'DEPENDENCY_CYCLE')
    expect(err).toBeDefined()
    expect(err!.cycle).toBeDefined()
    const cycle = err!.cycle!
    expect(cycle.length).toBe(3)
    expect(cycle[0]).toBe(cycle[cycle.length - 1])
    expect(new Set(cycle).size).toBe(2)
    expect(cycle).toContain('T-01')
    expect(cycle).toContain('T-02')
    expect(err!.taskId).toBe(cycle[0])
  })

  it('三节点环 → DEPENDENCY_CYCLE 返回完整环节点；非环节点不受影响', () => {
    const res = validateTaskPlan({
      tasks: [
        raw({ taskId: 'T-01', dependencies: ['T-02'] }),
        raw({ taskId: 'T-02', dependencies: ['T-03'] }),
        raw({ taskId: 'T-03', dependencies: ['T-01'] }),
        raw({ taskId: 'T-04', dependencies: [] }),
      ],
    })
    expect(res.ok).toBe(false)
    const err = (res.ok ? [] : res.errors).find((e) => e.code === 'DEPENDENCY_CYCLE')!
    expect(err.cycle).toHaveLength(4)
    expect(err.cycle![0]).toBe(err.cycle![err.cycle!.length - 1])
    expect(new Set(err.cycle)).toEqual(new Set(['T-01', 'T-02', 'T-03']))
  })

  it('owner 为空 → INVALID_OWNER；非法 scope → INVALID_SCOPE；非法 priority → INVALID_PRIORITY；非法 ID/字段', () => {
    const res = validateTaskPlan({
      tasks: [
        raw({ taskId: 'T-01', ownerAgentId: '  ', readPaths: ['../escape'], writePaths: ['/abs'], priority: 101 }),
        raw({ taskId: 'bad id!', title: '' }),
      ],
    })
    expect(res.ok).toBe(false)
    const list = codes(res)
    expect(list).toContain('INVALID_OWNER')
    expect(list).toContain('INVALID_SCOPE')
    expect(list).toContain('INVALID_PRIORITY')
    expect(list).toContain('INVALID_TASK_ID')
    expect(list).toContain('INVALID_TASK_FIELD')
    if (!res.ok) {
      const scopeErrors = res.errors.filter((e) => e.code === 'INVALID_SCOPE')
      expect(scopeErrors.map((e) => e.field).sort()).toEqual(['readPaths', 'writePaths'])
    }
  })

  it('maxWorkers 校验（1～8 整数）', () => {
    expect(validateTaskPlan({ tasks: [raw({ taskId: 'T-01' })], maxWorkers: 3 }).ok).toBe(true)
    expect(validateTaskPlan({ tasks: [raw({ taskId: 'T-01' })], maxWorkers: 8 }).ok).toBe(true)
    for (const bad of [0, 9, 2.5, -1]) {
      const res = validateTaskPlan({ tasks: [raw({ taskId: 'T-01' })], maxWorkers: bad })
      expect(res.ok, String(bad)).toBe(false)
      expect(codes(res), String(bad)).toContain('INVALID_MAX_WORKERS')
    }
  })
})

describe('validateTaskPlan：修复轮（fix）', () => {
  const existing = [
    { taskId: 'T-01', revision: 1, status: 'done' as const, dependencies: [] },
    { taskId: 'T-02', revision: 1, status: 'done' as const, dependencies: ['T-01'] },
  ]

  it('只追加新任务，依赖可引用已有任务与新任务', () => {
    const res = validateTaskPlan({
      mode: 'fix',
      existingTasks: existing,
      tasks: [
        raw({ taskId: 'T-03', title: '修复', objective: '修问题', dependencies: ['T-01', 'T-02'], writePaths: ['src/fix.ts'] }),
        raw({ taskId: 'T-04', title: '补测', objective: '加测试', dependencies: ['T-03'], writePaths: ['tests/fix.spec.ts'] }),
      ],
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.tasks.map((t) => t.taskId)).toEqual(['T-03', 'T-04'])
    expect(res.tasks.every((t) => t.isNew && t.revision === 1 && t.status === 'planned')).toBe(true)
    expect(res.newTaskIds).toEqual(['T-03', 'T-04'])
  })

  it('修复轮无新任务（全部复用已有 ID）→ FIX_WITHOUT_NEW_TASK', () => {
    const allOld = validateTaskPlan({
      mode: 'fix',
      existingTasks: existing,
      tasks: [raw({ taskId: 'T-01' }), raw({ taskId: 'T-02' })],
    })
    expect(allOld.ok).toBe(false)
    expect(codes(allOld)).toContain('FIX_WITHOUT_NEW_TASK')
    // 不重复报 DUPLICATE_TASK_ID
    expect(codes(allOld)).not.toContain('DUPLICATE_TASK_ID')

    // 空任务列表 → EMPTY_TASKS（不是 FIX_WITHOUT_NEW_TASK）
    const empty = validateTaskPlan({ mode: 'fix', existingTasks: existing, tasks: [] })
    expect(codes(empty)).toEqual(['EMPTY_TASKS'])
  })

  it('混合已有 ID 与新 ID → DUPLICATE_TASK_ID；新任务之间成环 → DEPENDENCY_CYCLE；未知依赖 → UNKNOWN_DEPENDENCY', () => {
    const mixed = validateTaskPlan({
      mode: 'fix',
      existingTasks: existing,
      tasks: [raw({ taskId: 'T-01' }), raw({ taskId: 'T-03' })],
    })
    expect(mixed.ok).toBe(false)
    expect(codes(mixed)).toContain('DUPLICATE_TASK_ID')
    expect(codes(mixed)).not.toContain('FIX_WITHOUT_NEW_TASK')

    const cyclic = validateTaskPlan({
      mode: 'fix',
      existingTasks: existing,
      tasks: [raw({ taskId: 'T-03', dependencies: ['T-04'] }), raw({ taskId: 'T-04', dependencies: ['T-03'] })],
    })
    expect(cyclic.ok).toBe(false)
    expect(codes(cyclic)).toContain('DEPENDENCY_CYCLE')

    const unknown = validateTaskPlan({
      mode: 'fix',
      existingTasks: existing,
      tasks: [raw({ taskId: 'T-03', dependencies: ['T-99'] })],
    })
    expect(unknown.ok).toBe(false)
    expect(codes(unknown)).toContain('UNKNOWN_DEPENDENCY')
  })
})

describe('validateTaskPlan：修订（revise）', () => {
  it('已有 ID 视为新修订：revision+1、status=offered、旧确认失效；可引用已有任务；新 ID 视为新增', () => {
    const res = validateTaskPlan({
      mode: 'revise',
      existingTasks: [
        { taskId: 'T-01', revision: 2, status: 'acknowledged', ownerAgentId: 'worker-a', nodeId: 'node-1' },
        { taskId: 'T-02', revision: 1, status: 'done' },
      ],
      tasks: [
        raw({ taskId: 'T-01', title: '改派后', objective: '更新范围', dependencies: ['T-02'], ownerAgentId: 'worker-b', writePaths: ['src/v2.ts'] }),
        raw({ taskId: 'T-03', title: '新任务', objective: '新增', dependencies: ['T-01'] }),
      ],
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const t1 = res.tasks.find((t) => t.taskId === 'T-01')!
    expect(t1).toMatchObject({ revision: 3, status: 'offered', ownerAgentId: 'worker-b', isNew: false, nodeId: 'node-1' })
    const t3 = res.tasks.find((t) => t.taskId === 'T-03')!
    expect(t3).toMatchObject({ revision: 1, status: 'planned', isNew: true })
    expect(res.newTaskIds).toEqual(['T-03'])
  })

  it('修订后与已有任务构成环 → DEPENDENCY_CYCLE', () => {
    const res = validateTaskPlan({
      mode: 'revise',
      existingTasks: [
        { taskId: 'T-01', revision: 1, status: 'done', dependencies: ['T-02'] },
        { taskId: 'T-02', revision: 1, status: 'done', dependencies: [] },
      ],
      tasks: [raw({ taskId: 'T-02', dependencies: ['T-01'] })],
    })
    // 仅 T-02 修订依赖 T-01；已有 T-01 依赖 T-02（未在本次提交中覆盖）→ 合并图成环
    expect(res.ok).toBe(false)
    expect(codes(res)).toContain('DEPENDENCY_CYCLE')
  })

  it('修订未知依赖 → UNKNOWN_DEPENDENCY；空列表 → EMPTY_TASKS', () => {
    expect(codes(validateTaskPlan({ mode: 'revise', existingTasks: [{ taskId: 'T-01', revision: 1, status: 'done' }], tasks: [raw({ taskId: 'T-01', dependencies: ['T-09'] })] }))).toContain(
      'UNKNOWN_DEPENDENCY',
    )
    expect(codes(validateTaskPlan({ mode: 'revise', existingTasks: [], tasks: [] }))).toEqual(['EMPTY_TASKS'])
  })
})

describe('computeTodoOrder', () => {
  it('依赖先于被依赖者；同优先级按 taskId；高优先级零入度优先', () => {
    const tasks = [
      { taskId: 'T-03', dependencies: ['T-01'], priority: 50 },
      { taskId: 'T-01', dependencies: [], priority: 10 },
      { taskId: 'T-02', dependencies: [], priority: 80 },
      { taskId: 'T-04', dependencies: [], priority: 80 },
    ]
    const order = computeTodoOrder(tasks)
    expect(order).toHaveLength(4)
    expect(order.indexOf('T-01')).toBeLessThan(order.indexOf('T-03'))
    // T-02 与 T-04 同为 80，taskId 升序；T-01(10) 在它们之后；T-03 依赖 T-01 只能更晚
    expect(order.slice(0, 2)).toEqual(['T-02', 'T-04'])
    expect(order[3]).toBe('T-03')
    expect(order[2]).toBe('T-01')
  })

  it('链式依赖保持拓扑顺序；重复调用结果稳定', () => {
    const tasks = [
      { taskId: 'T-01', dependencies: [], priority: 50 },
      { taskId: 'T-02', dependencies: ['T-01'], priority: 90 },
      { taskId: 'T-03', dependencies: ['T-02'], priority: 100 },
    ]
    expect(computeTodoOrder(tasks)).toEqual(['T-01', 'T-02', 'T-03'])
    expect(computeTodoOrder([...tasks].reverse())).toEqual(['T-01', 'T-02', 'T-03'])
  })

  it('含环时不丢任务：剩余任务按 priority/taskId 追加在末尾', () => {
    const tasks = [
      { taskId: 'T-01', dependencies: ['T-02'], priority: 50 },
      { taskId: 'T-02', dependencies: ['T-01'], priority: 50 },
      { taskId: 'T-03', dependencies: [], priority: 10 },
    ]
    const order = computeTodoOrder(tasks)
    expect(order).toHaveLength(3)
    expect(order[0]).toBe('T-03')
    expect(new Set(order)).toEqual(new Set(['T-01', 'T-02', 'T-03']))
  })

  it('未知依赖边被忽略（由 validateTaskPlan 报错）', () => {
    const order = computeTodoOrder([
      { taskId: 'T-01', dependencies: ['T-99'], priority: 50 },
      { taskId: 'T-02', dependencies: [], priority: 60 },
    ])
    expect(order[0]).toBe('T-02')
    expect(order).toContain('T-01')
  })
})

import { describe, expect, it } from 'vitest'
import {
  blockedTasks,
  planReadyTasks,
  selectReadyTasks,
  type SchedulerTask,
  type SelectReadyTasksInput,
} from '@se-workflow/team'

function task(overrides: Partial<SchedulerTask> & { taskId: string }): SchedulerTask {
  const id = overrides.taskId
  return {
    taskId: id,
    revision: overrides.revision ?? 1,
    status: overrides.status ?? 'acknowledged',
    dependencies: overrides.dependencies ?? [],
    ownerAgentId: overrides.ownerAgentId ?? `worker-${id}`,
    readPaths: overrides.readPaths ?? [],
    writePaths: overrides.writePaths ?? [`src/${id}/file.ts`],
    priority: overrides.priority ?? 50,
    ...(overrides.acknowledgedRevision !== undefined ? { acknowledgedRevision: overrides.acknowledgedRevision } : {}),
    ...(overrides.frozen !== undefined ? { frozen: overrides.frozen } : {}),
    ...(overrides.stopping !== undefined ? { stopping: overrides.stopping } : {}),
  }
}

function run(input: SelectReadyTasksInput) {
  return selectReadyTasks({ maxWorkers: 3, ...input })
}

describe('selectReadyTasks：就绪与资源冲突', () => {
  it('无依赖、范围不相交的多个任务可并行；返回槽位信息', () => {
    const res = run({
      tasks: [task({ taskId: 'T-01', writePaths: ['src/a.ts'] }), task({ taskId: 'T-02', status: 'ready', writePaths: ['src/b.ts'] })],
    })
    expect(res.ready).toEqual(['T-01', 'T-02'])
    expect(res.waiting).toEqual([])
    expect(res.slots).toEqual({ maxWorkers: 3, used: 2, available: 1 })
  })

  it('读读可并行（各自写不同文件）', () => {
    const res = run({
      tasks: [
        task({ taskId: 'T-01', readPaths: ['src/shared.ts'], writePaths: ['src/a.ts'] }),
        task({ taskId: 'T-02', readPaths: ['src/shared.ts'], writePaths: ['src/b.ts'] }),
      ],
    })
    expect(res.ready).toEqual(['T-01', 'T-02'])
  })

  it('写写同路径排队：先按优先级/拓扑选一个，另一个等待 resources', () => {
    const res = run({
      tasks: [task({ taskId: 'T-01', writePaths: ['src/a.ts'], priority: 50 }), task({ taskId: 'T-02', writePaths: ['src/a.ts'], priority: 40 })],
    })
    expect(res.ready).toEqual(['T-01'])
    expect(res.waiting).toEqual([{ taskId: 'T-02', reason: 'resources', detail: 'scope_conflict' }])
  })

  it('写读相交排队：读取被写任务覆盖路径的任务等待', () => {
    const res = run({
      tasks: [
        task({ taskId: 'T-01', writePaths: ['src/a.ts'] }),
        task({ taskId: 'T-02', readPaths: ['src/a.ts'], writePaths: ['src/b.ts'] }),
      ],
    })
    expect(res.ready).toEqual(['T-01'])
    expect(res.waiting).toEqual([{ taskId: 'T-02', reason: 'resources', detail: 'scope_conflict' }])

    // 读任务先选时，写该路径的任务等待
    const res2 = run({
      tasks: [
        task({ taskId: 'T-01', readPaths: ['src/a.ts'], writePaths: ['src/b.ts'], priority: 90 }),
        task({ taskId: 'T-02', writePaths: ['src/a.ts'], priority: 10 }),
      ],
    })
    expect(res2.ready).toEqual(['T-01'])
    expect(res2.waiting).toEqual([{ taskId: 'T-02', reason: 'resources', detail: 'scope_conflict' }])
  })

  it('不同目录并行；前缀按组件边界判断', () => {
    const diff = run({
      tasks: [task({ taskId: 'T-01', writePaths: ['src/a'] }), task({ taskId: 'T-02', writePaths: ['src/b'] })],
    })
    expect(diff.ready).toEqual(['T-01', 'T-02'])

    const boundary = run({
      tasks: [
        task({ taskId: 'T-01', writePaths: ['src/server'], priority: 80 }),
        task({ taskId: 'T-02', writePaths: ['src/server2/x'], priority: 70 }),
        task({ taskId: 'T-03', writePaths: ['src/server/a.ts'], priority: 60 }),
      ],
    })
    expect(boundary.ready).toEqual(['T-01', 'T-02'])
    expect(boundary.waiting).toEqual([{ taskId: 'T-03', reason: 'resources', detail: 'scope_conflict' }])
  })

  it('空 writePaths 视为独占：与其他任务（写或读）冲突；独占任务自身可启动', () => {
    const exclusiveFirst = run({
      tasks: [
        task({ taskId: 'T-01', writePaths: [], priority: 90 }),
        task({ taskId: 'T-02', writePaths: ['src/a.ts'], priority: 80 }),
        task({ taskId: 'T-03', readPaths: ['src/b.ts'], writePaths: ['src/c.ts'], priority: 70 }),
      ],
    })
    expect(exclusiveFirst.ready).toEqual(['T-01'])
    expect(exclusiveFirst.waiting.map((w) => `${w.taskId}:${w.reason}`)).toEqual(['T-02:resources', 'T-03:resources'])

    const exclusiveLast = run({
      tasks: [
        task({ taskId: 'T-01', writePaths: ['src/a.ts'], priority: 90 }),
        task({ taskId: 'T-02', writePaths: [], priority: 80 }),
      ],
    })
    expect(exclusiveLast.ready).toEqual(['T-01'])
    expect(exclusiveLast.waiting).toEqual([{ taskId: 'T-02', reason: 'resources', detail: 'scope_conflict' }])

    const onlyExclusive = run({ tasks: [task({ taskId: 'T-01', writePaths: [] })] })
    expect(onlyExclusive.ready).toEqual(['T-01'])
  })

  it('运行中任务的范围与负责人作为资源占用；activeLeases 可含非任务租约', () => {
    const res = run({
      tasks: [
        task({ taskId: 'T-R', status: 'running', ownerAgentId: 'worker-R', writePaths: ['src/run.ts'] }),
        task({ taskId: 'T-01', ownerAgentId: 'worker-A', writePaths: ['src/a.ts'] }),
        task({ taskId: 'T-02', ownerAgentId: 'worker-R', writePaths: ['src/b.ts'] }),
        task({ taskId: 'T-03', ownerAgentId: 'worker-B', writePaths: ['src/run.ts'] }),
      ],
    })
    expect(res.ready).toEqual(['T-01'])
    expect(res.waiting).toEqual([
      { taskId: 'T-02', reason: 'owner_busy', detail: 'owner:worker-R' },
      { taskId: 'T-03', reason: 'resources', detail: 'scope_conflict' },
    ])
    expect(res.slots).toEqual({ maxWorkers: 3, used: 2, available: 1 })

    // activeLeases 中的负责人与范围同样生效
    const withLeases = run({
      tasks: [
        task({ taskId: 'T-03', ownerAgentId: 'worker-A', writePaths: ['src/c.ts'] }),
        task({ taskId: 'T-04', ownerAgentId: 'worker-B', writePaths: ['src/z.ts'] }),
      ],
      activeLeases: [{ taskId: 'TR', ownerAgentId: 'worker-A', writePaths: ['src/z.ts'] }],
    })
    expect(withLeases.ready).toEqual([]) // T-04 与租约写冲突；T-03 负责人忙
    expect(withLeases.waiting).toEqual([
      { taskId: 'T-03', reason: 'owner_busy', detail: 'owner:worker-A' },
      { taskId: 'T-04', reason: 'resources', detail: 'scope_conflict' },
    ])
    expect(withLeases.slots).toEqual({ maxWorkers: 3, used: 1, available: 2 })
  })

  it('同 owner 同时只跑一个任务（本次选择内也只选一个）', () => {
    const sameOwner = run({
      tasks: [
        task({ taskId: 'T-01', ownerAgentId: 'worker-A', writePaths: ['src/a.ts'] }),
        task({ taskId: 'T-02', ownerAgentId: 'worker-A', writePaths: ['src/b.ts'] }),
      ],
    })
    expect(sameOwner.ready).toEqual(['T-01'])
    expect(sameOwner.waiting).toEqual([{ taskId: 'T-02', reason: 'owner_busy', detail: 'owner:worker-A' }])

    const diffOwner = run({
      tasks: [
        task({ taskId: 'T-01', ownerAgentId: 'worker-A', writePaths: ['src/a.ts'] }),
        task({ taskId: 'T-02', ownerAgentId: 'worker-B', writePaths: ['src/b.ts'] }),
      ],
    })
    expect(diffOwner.ready).toEqual(['T-01', 'T-02'])
  })
})

describe('selectReadyTasks：依赖、确认、状态与暂停', () => {
  it('前驱未 done → 等待 dependencies；前驱 done 后可就绪', () => {
    const pending = run({
      tasks: [
        task({ taskId: 'T-01', status: 'running', ownerAgentId: 'worker-A', writePaths: ['src/a.ts'] }),
        task({ taskId: 'T-02', dependencies: ['T-01'], priority: 90, ownerAgentId: 'worker-B', writePaths: ['src/b.ts'] }),
      ],
    })
    expect(pending.ready).toEqual([])
    expect(pending.waiting).toEqual([{ taskId: 'T-02', reason: 'dependencies', detail: '未完成依赖：T-01' }])

    const done = run({
      tasks: [
        task({ taskId: 'T-01', status: 'done', ownerAgentId: 'worker-A', writePaths: ['src/a.ts'] }),
        task({ taskId: 'T-02', dependencies: ['T-01'], priority: 90, ownerAgentId: 'worker-B', writePaths: ['src/b.ts'] }),
      ],
    })
    expect(done.ready).toEqual(['T-02'])
  })

  it('失败的依赖不会使下游就绪（等待 dependencies，由 blockedTasks 标出阻塞）', () => {
    const res = run({
      tasks: [
        task({ taskId: 'T-01', status: 'failed', ownerAgentId: 'worker-A', writePaths: ['src/a.ts'] }),
        task({ taskId: 'T-02', dependencies: ['T-01'], ownerAgentId: 'worker-B', writePaths: ['src/b.ts'] }),
      ],
    })
    expect(res.ready).toEqual([])
    expect(res.waiting).toEqual([{ taskId: 'T-02', reason: 'dependencies', detail: '未完成依赖：T-01' }])
    expect(blockedTasks([task({ taskId: 'T-01', status: 'failed' }), task({ taskId: 'T-02', dependencies: ['T-01'] })])).toEqual([
      { taskId: 'T-02', reason: 'failed_dependency', blockedBy: ['T-01'] },
    ])
  })

  it('优先级降序 → 拓扑顺序 → taskId 稳定排序', () => {
    const res = run({
      tasks: [
        task({ taskId: 'T-01', priority: 10 }),
        task({ taskId: 'T-02', priority: 80 }),
        task({ taskId: 'T-03', priority: 50 }),
      ],
    })
    expect(res.ready).toEqual(['T-02', 'T-03', 'T-01'])

    const dep = run({
      tasks: [
        task({ taskId: 'T-01', priority: 10 }),
        task({ taskId: 'T-02', priority: 80, dependencies: ['T-01'] }),
        task({ taskId: 'T-03', priority: 50 }),
      ],
    })
    expect(dep.ready).toEqual(['T-03', 'T-01'])
    expect(dep.waiting).toEqual([{ taskId: 'T-02', reason: 'dependencies', detail: '未完成依赖：T-01' }])

    const depDone = run({
      tasks: [
        task({ taskId: 'T-01', priority: 10, status: 'done' }),
        task({ taskId: 'T-02', priority: 80, dependencies: ['T-01'] }),
        task({ taskId: 'T-03', priority: 50 }),
      ],
    })
    expect(depDone.ready).toEqual(['T-02', 'T-03'])
  })

  it('并发上限：maxWorkers 与 runningCount；超出者等待 resources/capacity', () => {
    const res = run({
      maxWorkers: 2,
      tasks: [task({ taskId: 'T-01', priority: 90 }), task({ taskId: 'T-02', priority: 80 }), task({ taskId: 'T-03', priority: 70 })],
    })
    expect(res.ready).toEqual(['T-01', 'T-02'])
    expect(res.waiting).toEqual([{ taskId: 'T-03', reason: 'resources', detail: 'capacity' }])
    expect(res.slots).toEqual({ maxWorkers: 2, used: 2, available: 0 })

    const busy = run({
      maxWorkers: 3,
      runningCount: 2,
      tasks: [task({ taskId: 'T-01' }), task({ taskId: 'T-02' }), task({ taskId: 'T-03' })],
    })
    expect(busy.ready).toEqual(['T-01'])
    expect(busy.waiting).toEqual([
      { taskId: 'T-02', reason: 'resources', detail: 'capacity' },
      { taskId: 'T-03', reason: 'resources', detail: 'capacity' },
    ])
    expect(busy.slots).toEqual({ maxWorkers: 3, used: 3, available: 0 })

    const full = run({ maxWorkers: 2, runningCount: 2, tasks: [task({ taskId: 'T-01' })] })
    expect(full.ready).toEqual([])
    expect(full.waiting).toEqual([{ taskId: 'T-01', reason: 'resources', detail: 'capacity' }])
  })

  it('当前 revision 已确认才可启动：旧确认/未确认 → not_acknowledged', () => {
    const res = run({
      tasks: [
        task({ taskId: 'T-01', status: 'offered', ownerAgentId: 'worker-1', writePaths: ['src/1'] }),
        task({ taskId: 'T-02', status: 'planned', ownerAgentId: 'worker-2', writePaths: ['src/2'] }),
        task({ taskId: 'T-03', status: 'acknowledged', revision: 2, acknowledgedRevision: 1, ownerAgentId: 'worker-3', writePaths: ['src/3'] }),
        task({ taskId: 'T-04', status: 'ready', revision: 1, acknowledgedRevision: 1, ownerAgentId: 'worker-4', writePaths: ['src/4'] }),
        task({ taskId: 'T-05', status: 'acknowledged', revision: 1, acknowledgedRevision: 1, ownerAgentId: 'worker-5', writePaths: ['src/5'] }),
      ],
    })
    expect(res.ready).toEqual(['T-04', 'T-05'])
    const waiting = new Map(res.waiting.map((w) => [w.taskId, w]))
    expect(waiting.get('T-01')).toMatchObject({ reason: 'not_acknowledged', detail: 'status:offered' })
    expect(waiting.get('T-02')).toMatchObject({ reason: 'not_acknowledged', detail: 'status:planned' })
    expect(waiting.get('T-03')).toMatchObject({ reason: 'not_acknowledged', detail: 'revision_mismatch' })
  })

  it('blocked / needs_clarification / waiting_approval 不启动；不占负责人、不占范围', () => {
    const res = run({
      tasks: [
        task({ taskId: 'T-01', status: 'needs_clarification', ownerAgentId: 'worker-A', writePaths: ['src/a'] }),
        task({ taskId: 'T-02', status: 'blocked', ownerAgentId: 'worker-B', writePaths: ['src/b'] }),
        task({ taskId: 'T-03', status: 'waiting_approval', ownerAgentId: 'worker-C', writePaths: ['src/shared'] }),
        task({ taskId: 'T-04', ownerAgentId: 'worker-A', writePaths: ['src/shared'] }),
      ],
    })
    expect(res.ready).toEqual(['T-04']) // T-01 不占 owner-A；T-03 不占 src/shared
    expect(res.waiting).toEqual([
      { taskId: 'T-01', reason: 'dependencies', detail: 'status:needs_clarification' },
      { taskId: 'T-02', reason: 'dependencies', detail: 'status:blocked' },
      { taskId: 'T-03', reason: 'resources', detail: 'status:waiting_approval' },
    ])
    // 等待审批的任务不计入已用并发槽（不是 running）
    expect(res.slots.used).toBe(1)
  })

  it('暂停：ready 恒为空；可运行任务以 resources/paused 等待，其它原因保留；槽位 available=0', () => {
    const res = run({
      paused: true,
      tasks: [
        task({ taskId: 'T-01', ownerAgentId: 'worker-1' }),
        task({ taskId: 'T-02', dependencies: ['T-01'], ownerAgentId: 'worker-2' }),
        task({ taskId: 'T-03', status: 'offered', ownerAgentId: 'worker-3' }),
      ],
    })
    expect(res.ready).toEqual([])
    expect(res.slots).toEqual({ maxWorkers: 3, used: 0, available: 0 })
    const waiting = new Map(res.waiting.map((w) => [w.taskId, w]))
    expect(waiting.get('T-01')).toMatchObject({ reason: 'resources', detail: 'paused' })
    expect(waiting.get('T-02')).toMatchObject({ reason: 'dependencies' })
    expect(waiting.get('T-03')).toMatchObject({ reason: 'not_acknowledged', detail: 'status:offered' })
  })

  it('终态任务不参与；planReadyTasks 为 selectReadyTasks 别名；非法 maxWorkers 抛错', () => {
    const res = run({
      tasks: [
        task({ taskId: 'T-01', status: 'done' }),
        task({ taskId: 'T-02', status: 'failed' }),
        task({ taskId: 'T-03', status: 'cancelled' }),
        task({ taskId: 'T-04', status: 'running', ownerAgentId: 'worker-4' }),
      ],
    })
    expect(res.ready).toEqual([])
    expect(res.waiting).toEqual([])
    expect(res.slots.used).toBe(1)

    const input: SelectReadyTasksInput = { tasks: [task({ taskId: 'T-01' })], maxWorkers: 3 }
    expect(planReadyTasks(input)).toEqual(selectReadyTasks(input))
    expect(() => selectReadyTasks({ tasks: [], maxWorkers: 0 })).toThrow()
    expect(() => selectReadyTasks({ tasks: [], maxWorkers: 9 })).toThrow()
    expect(() => selectReadyTasks({ tasks: [], maxWorkers: 2.5 })).toThrow()
  })
})

describe('blockedTasks', () => {
  it('失败/取消依赖传递阻塞下游；已终态任务不列入；done 依赖不阻塞', () => {
    const tasks = [
      task({ taskId: 'T-01', status: 'failed', ownerAgentId: 'w1' }),
      task({ taskId: 'T-02', dependencies: ['T-01'], ownerAgentId: 'w2' }),
      task({ taskId: 'T-03', dependencies: ['T-02'], ownerAgentId: 'w3' }),
      task({ taskId: 'T-04', status: 'cancelled', ownerAgentId: 'w4' }),
      task({ taskId: 'T-05', dependencies: ['T-04'], ownerAgentId: 'w5' }),
      task({ taskId: 'T-06', dependencies: ['T-07'], ownerAgentId: 'w6' }),
      task({ taskId: 'T-07', status: 'done', ownerAgentId: 'w7' }),
      task({ taskId: 'T-08', dependencies: ['T-01'], status: 'failed', ownerAgentId: 'w8' }),
    ]
    const blocked = blockedTasks(tasks)
    expect(blocked).toEqual([
      { taskId: 'T-02', reason: 'failed_dependency', blockedBy: ['T-01'] },
      { taskId: 'T-03', reason: 'blocked_dependency', blockedBy: ['T-02'] },
      { taskId: 'T-05', reason: 'cancelled_dependency', blockedBy: ['T-04'] },
    ])
    expect(blocked.map((b) => b.taskId)).not.toContain('T-06')
    expect(blocked.map((b) => b.taskId)).not.toContain('T-07')
    expect(blocked.map((b) => b.taskId)).not.toContain('T-08')
  })

  it('直接失败优先于传递阻塞；依赖环不导致无限递归', () => {
    const tasks = [
      task({ taskId: 'T-01', status: 'failed', ownerAgentId: 'w1' }),
      task({ taskId: 'T-02', dependencies: ['T-01'], ownerAgentId: 'w2' }),
      task({ taskId: 'T-03', dependencies: ['T-01', 'T-02'], ownerAgentId: 'w3' }),
      task({ taskId: 'T-04', dependencies: ['T-05'], ownerAgentId: 'w4' }),
      task({ taskId: 'T-05', dependencies: ['T-04'], ownerAgentId: 'w5' }),
    ]
    const blocked = blockedTasks(tasks)
    const t3 = blocked.find((b) => b.taskId === 'T-03')!
    expect(t3.reason).toBe('failed_dependency')
    expect(t3.blockedBy).toEqual(['T-01', 'T-02'])
    // 环中任务没有失败/取消依赖 → 不标阻塞（由 validateTaskPlan 报环）
    expect(blocked.map((b) => b.taskId)).not.toContain('T-04')
    expect(blocked.map((b) => b.taskId)).not.toContain('T-05')
  })
})

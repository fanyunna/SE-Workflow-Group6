import { validDesignMarkdown, validRequirementsMarkdown, type FakeStep } from '@se-workflow/test-support'

export const FLOW_REQ_MD = validRequirementsMarkdown({ decisions: [], requirements: [{ title: '提交预约申请' }, { title: '管理员审批预约' }, { title: '冲突提示与恢复' }] })
export const FLOW_DESIGN_MD = validDesignMarkdown()

/**
 * 极简单任务流程：澄清 → 单方案 → 1 人 1 题收敛 → 需求 → 审查 → 设计 → 编排 T-01（worker-dev）→
 * worker 发起一次 shell（可分条件写文件并交接）→ 执行总结 → 代码审查 → 交付。
 * 用于审批、历史、恢复等场景的共享脚本；审批后的新回合以历史中的命令结果区分下一步。
 */
export function singleTaskShellSteps(opts: {
  command: string
  purpose?: string
  /** 命令成功执行后写入的文件（审批通过后的新回合）；缺省直接交接。 */
  afterWrite?: { path: string; content: string }
  /** 命令被拒后写入的文件（可选）。 */
  deniedWrite?: { path: string; content: string }
  /** 代码审查 subjectVersion（执行后扫描生成的变更集 ID）。 */
  reviewSubject: string
  /** 任务写入范围（默认 ['src/']）；命令写入范围外的文件会触发越界暂停。 */
  writePaths?: string[]
  summaryText?: string
  handoffSummary?: string
  deniedHandoffSummary?: string
}): FakeStep[] {
  const successIncludes = '命令执行成功'
  const steps: FakeStep[] = [
    { when: { role: 'host', phase: 'clarify' }, response: { text: '', toolCalls: [{ name: 'ask_user', arguments: { questions: [{ key: 'scope', prompt: '范围确认？', kind: 'text', required: true }] } }] } },
    { when: { role: 'host', phase: 'propose', includes: '用户已回答澄清' }, response: { text: '## 方案 A：单任务交付\n\n- 目标：完成一次受控命令与文件写入。\n- 代价：范围最小。\n- 推荐理由：适合作为端到端演示。' } },
    { when: { role: 'host', phase: 'propose' }, response: { text: '', toolCalls: [{ name: 'present_proposals', arguments: { items: [{ id: 'A', title: '方案 A：单任务交付', blockId: 'b1' }] } }] } },
    { when: { role: 'host', phase: 'roster' }, response: { text: '', toolCalls: [{ name: 'select_participants', arguments: { roleRefs: ['architect'], agenda: [{ title: '执行方式', question: '如何安全执行受控命令？' }] } }] } },
    { when: { role: 'host', phase: 'open_topic' }, response: { text: '', toolCalls: [{ name: 'open_topic', arguments: { topicId: 'TP-1-1', question: '如何安全执行受控命令？', orderedAgentIds: ['role-architect'] } }] } },
    { when: { role: 'discussant', agentId: 'role-architect', phase: 'speak' }, response: { text: '架构师：所有命令都经用户审批，批准后独占执行并重新扫描工作树。' } },
    { when: { role: 'host', phase: 'summarize_round' }, response: { text: '第 1 轮总结：命令须逐条审批并在安全边界执行，已收敛。', toolCalls: [{ name: 'finish_round', arguments: { consensus: ['命令逐条审批并独占执行'], openIssues: [], outcome: 'converged' } }] } },
    { when: { role: 'host', phase: 'requirements' }, response: { text: FLOW_REQ_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'requirements', blockIds: ['b3'] } }] } },
    { when: { role: 'reviewer_requirements', phase: 'review_req' }, response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: 'requirements-v1', issues: [] } }] } },
    { when: { role: 'design_author', phase: 'design' }, response: { text: FLOW_DESIGN_MD, toolCalls: [{ name: 'publish_artifact', arguments: { kind: 'design', blockIds: ['b1'], baseVersion: 'requirements-v1' } }] } },
    { when: { role: 'orchestrator', phase: 'plan' }, response: { text: '', toolCalls: [{ name: 'submit_task_plan', arguments: { tasks: [{ taskId: 'T-01', title: '实现可执行任务', objective: '在写入范围内执行受控命令并产出文件', requirements: ['REQ-01'], designRefs: ['DES-01'], dependencies: [], ownerAgentId: 'worker-dev', readPaths: [], writePaths: opts.writePaths ?? ['src/'], handoff: '提供受控命令执行记录与产出文件' }] } }] } },
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute' }, response: { text: '开始 T-01。', toolCalls: [{ name: 'ack_assignment', arguments: { assignmentMessageId: 'M-1', understoodScope: opts.writePaths ?? ['src/'] } }] } },
    { when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'ack_assignment' }, response: { text: '', toolCalls: [{ name: 'shell', arguments: { command: opts.command, purpose: opts.purpose ?? '执行任务所需的受控命令', cwd: '.' } }] } },
  ]
  // 命令成功后的新回合：写文件 → 交接
  if (opts.afterWrite) {
    steps.push({
      when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: successIncludes },
      response: { text: '', toolCalls: [{ name: 'write', arguments: { path: opts.afterWrite.path, content: opts.afterWrite.content } }] },
    })
    steps.push({
      when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'write' },
      response: { text: '命令已执行，产出文件已写入。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: [opts.afterWrite.path], summary: opts.handoffSummary ?? '执行受控命令并写入产出文件' } }] },
    })
  } else {
    steps.push({
      when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: successIncludes },
      response: { text: '命令已执行，可以交接。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: [], summary: opts.handoffSummary ?? '执行受控命令并交接' } }] },
    })
  }
  // 命令被拒绝后：可选写文件（不需要命令的剩余改动）→ 交接
  if (opts.deniedWrite) {
    steps.push({
      when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: 'APPROVAL_DENIED' },
      response: { text: '', toolCalls: [{ name: 'write', arguments: { path: opts.deniedWrite.path, content: opts.deniedWrite.content } }] },
    })
    steps.push({
      when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', lastToolName: 'write' },
      response: { text: '命令被拒绝，改为完成不需要命令的部分。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: [opts.deniedWrite.path], summary: opts.deniedHandoffSummary ?? '命令被拒绝未执行；完成剩余无需命令的改动' } }] },
    })
  } else {
    steps.push({
      when: { role: 'executor', agentId: 'worker-dev', phase: 'execute', includes: 'APPROVAL_DENIED' },
      response: { text: '用户拒绝了命令，该命令不是必需步骤。', toolCalls: [{ name: 'handoff', arguments: { changedPaths: [], summary: opts.deniedHandoffSummary ?? '命令被拒绝未执行，任务无需命令部分已完成' } }] },
    })
  }
  steps.push({
    when: { role: 'orchestrator', phase: 'summarize_execution' },
    response: { text: opts.summaryText ?? '执行总结：T-01 已完成；受控命令与被拒绝项见命令记录；未执行测试。' },
  })
  steps.push({
    when: { role: 'reviewer_code', phase: 'review_code' },
    response: { text: '', toolCalls: [{ name: 'submit_review', arguments: { subjectVersion: opts.reviewSubject, issues: [] } }] },
  })
  return steps
}

/** 把运行推进到待批 shell 审批（澄清→方案→选人→群聊→需求→审查→设计→编排→worker 发起 shell）。 */
export async function driveToShellApproval(
  test: {
    waitFor: (runId: string, pred: (s: import('@se-workflow/contracts').RunSnapshot) => boolean, opts?: { label?: string; timeoutMs?: number }) => Promise<import('@se-workflow/contracts').RunSnapshot>
    get: <T = any>(url: string) => Promise<T>
    post: <T = any>(url: string, body?: unknown) => Promise<{ status: number; json: T }>
    snapshot: (runId: string) => Promise<import('@se-workflow/contracts').RunSnapshot>
  },
  runId: string,
  answerFn: (test: any, runId: string, interactionId: string, kind: string, payload: Record<string, unknown>) => Promise<{ status: number; json: any }>,
): Promise<{ snap: import('@se-workflow/contracts').RunSnapshot; approvalId: string }> {
  let snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'clarification' && i.state === 'open'), { label: 'clarify' })
  await answerFn(test, runId, snap.interactions.find((i) => i.kind === 'clarification' && i.state === 'open')!.interactionId, 'clarification', { answers: { scope: '单任务' } })
  snap = await test.waitFor(runId, (s) => s.interactions.some((i) => i.kind === 'proposal' && i.state === 'open'), { label: 'proposal' })
  await answerFn(test, runId, snap.interactions.find((i) => i.kind === 'proposal' && i.state === 'open')!.interactionId, 'proposal', { action: 'select', proposalId: 'A' })
  snap = await test.waitFor(runId, (s) => s.approvals.some((a) => a.kind === 'shell' && a.state === 'pending'), { label: 'shell approval pending' })
  const approvalId = snap.approvals.find((a) => a.kind === 'shell' && a.state === 'pending')!.approvalId
  return { snap, approvalId }
}

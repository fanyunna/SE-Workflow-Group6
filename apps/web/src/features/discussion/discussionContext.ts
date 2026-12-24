import type { NodeView, RoundView, RunSnapshot, SeatView, TopicView } from '@se-workflow/contracts'

export interface DiscussionContextInfo {
  topicId?: string
  threadId?: string
  roundNo?: number
  cycleNo?: number
  topic?: TopicView
  round?: RoundView
  seats: SeatView[]
  /** 当前/最近一轮的主持人总结预览（如有）。 */
  summaryPreview?: string
  openIssues: string[]
  consensus: string[]
}

/**
 * 从 `snapshot.thread` 解析讨论节点对应的当前议题与轮次信息（按 as-of 快照，不读当前工作区）。
 * 仅对讨论类节点返回内容；找不到主题/轮次时仍给出节点自带的基本信息。
 */
export function findDiscussionContext(
  snapshot: RunSnapshot | null | undefined,
  node: NodeView | null | undefined,
): DiscussionContextInfo | null {
  if (!node) return null
  const isDiscussion = node.kind === 'discussion' || Boolean(node.topicId) || Boolean(node.threadId) || node.roundNo != null
  if (!isDiscussion) return null
  const cycles = snapshot?.thread?.cycles ?? []
  const topics = cycles.flatMap((cycle) => cycle.topics ?? [])
  let topic: TopicView | undefined
  if (node.topicId) topic = topics.find((t) => t.topicId === node.topicId)
  if (!topic && node.threadId) {
    const candidates = topics.filter((t) => t.threadId === node.threadId)
    topic = candidates.find((t) => t.status === 'open') ?? candidates[candidates.length - 1]
  }
  let round: RoundView | undefined
  if (topic) {
    if (node.roundNo != null) round = topic.rounds?.find((r) => r.roundNo === node.roundNo)
    if (!round) round = topic.rounds?.find((r) => r.status === 'open') ?? topic.rounds?.[topic.rounds.length - 1]
  }
  const seats = (round?.seats ?? []).slice().sort((a, b) => a.position - b.position)
  return {
    topicId: topic?.topicId ?? node.topicId,
    threadId: topic?.threadId ?? node.threadId,
    roundNo: round?.roundNo ?? node.roundNo,
    cycleNo: topic?.cycleNo ?? node.cycleNo,
    topic,
    round,
    seats,
    summaryPreview: round?.summaryPreview,
    openIssues: round?.openIssues ?? [],
    consensus: round?.consensus ?? [],
  }
}

/** 按 agentId 找到当前流式发言者在轮次席位中的位置信息。 */
export function currentSeatForAgent(info: DiscussionContextInfo | null, agentId: string | undefined): SeatView | undefined {
  if (!info || !agentId) return undefined
  return info.seats.find((seat) => seat.agentId === agentId)
}

/** 席位状态标签。 */
export function seatStatusTitle(status: string): string {
  switch (status) {
    case 'pending':
      return '待发言'
    case 'done':
      return '已完成'
    case 'failed':
      return '失败'
    case 'incomplete':
      return '未完成'
    default:
      return status
  }
}

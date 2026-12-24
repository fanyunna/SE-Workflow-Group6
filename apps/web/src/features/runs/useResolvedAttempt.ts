import { useEffect, useState } from 'react'
import type { AttemptView, NodeView } from '@se-workflow/contracts'
import { useNodeDetail } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'
import { defaultAttemptId } from './attempts.js'

/**
 * 解析节点当前应查看的尝试并拉取节点详情（运行页/历史页共用）。
 *
 * 先用 node.attemptId（或用户手动选择）拉一次详情以获知 attempts 列表；拿到列表后，
 * 任务跟随当前尝试。其他节点若用户未手动选择且“最新 attempt 仍在运行、已有更早完成 attempt”，则切到最新完成 attempt。
 * 已获知的 attempts 按 runId:nodeId 记忆，避免切换查询键时因 data 暂时为空而回退振荡。
 */
export function useResolvedAttempt(runId: string, node: NodeView | null, atSeq?: number) {
  const nodeKey = node ? `${runId}:${node.nodeId}` : null
  // 已获知的 attempts 列表按 as-of 序号隔离：历史回放切换 atSeq 时不复用另一时刻的尝试列表。
  const knownKey = node ? `${runId}:${node.nodeId}:${atSeq ?? 'live'}` : null
  const manualAttemptId = useAppStore((s) => (nodeKey ? s.attempts[nodeKey] : undefined))
  const [known, setKnown] = useState<{ key: string; attempts: AttemptView[] } | null>(null)
  const attemptsForNode = known && known.key === knownKey ? known.attempts : undefined
  const attemptId = manualAttemptId ?? (node?.kind === 'task' ? node.attemptId : defaultAttemptId(node, attemptsForNode))
  const detailQuery = useNodeDetail({ runId, nodeId: node?.nodeId ?? null, attemptId, atSeq })

  useEffect(() => {
    if (!knownKey) return
    const list = detailQuery.data?.attempts
    if (!list || list.length === 0) return
    setKnown((prev) => {
      if (
        prev &&
        prev.key === knownKey &&
        prev.attempts.length === list.length &&
        prev.attempts.every(
          (attempt, index) =>
            attempt.attemptId === list[index]?.attemptId && attempt.status === list[index]?.status,
        )
      ) {
        return prev
      }
      return { key: knownKey, attempts: list }
    })
  }, [knownKey, detailQuery.data])

  return { attemptId, detailQuery, manualAttemptId }
}

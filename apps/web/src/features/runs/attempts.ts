import type { AttemptView, NodeView } from '@se-workflow/contracts'

/**
 * 默认尝试选择策略：
 * - 用户未手动选择时优先最新已完成（done）attempt；
 * - 若最新 attempt 仍在运行且存在更早的已完成 attempt → 默认最新完成（避免打开空的运行中尝试）；
 * - 其余情况保持最新 attempt（node.attemptId），例如最新失败时让用户看到失败尝试。
 * 手动选择由调用方（store.attempts）优先，不经过此函数。
 */
export function defaultAttemptId(node: NodeView | null, attempts?: AttemptView[] | null): string | null {
  if (!node) return null
  if (!attempts || attempts.length === 0) return node.attemptId
  const sorted = attempts.slice().sort((a, b) => a.attemptNo - b.attemptNo)
  const latest = sorted[sorted.length - 1]
  if (latest && latest.status === 'running') {
    const completed = sorted
      .slice(0, -1)
      .reverse()
      .find((attempt) => attempt.status === 'done')
    if (completed) return completed.attemptId
  }
  return latest?.attemptId ?? node.attemptId
}

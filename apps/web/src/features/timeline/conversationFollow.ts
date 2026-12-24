/**
 * 会话自动跟随（auto-follow）纯函数：
 * 仅当用户接近底部时跟随新内容/流式增量滚动；用户上滚后停止跟随，直到手动滚回底部或点击“返回最新”。
 */

/** 距离底部多少像素内视为“接近底部”。 */
export const FOLLOW_THRESHOLD_PX = 48

export interface ScrollMetrics {
  scrollTop: number
  clientHeight: number
  scrollHeight: number
}

/** 当前滚动位置距离底部的像素数（不小于 0）。 */
export function distanceFromBottom(metrics: ScrollMetrics): number {
  const scrollTop = Number.isFinite(metrics.scrollTop) ? metrics.scrollTop : 0
  const clientHeight = Number.isFinite(metrics.clientHeight) ? metrics.clientHeight : 0
  const scrollHeight = Number.isFinite(metrics.scrollHeight) ? metrics.scrollHeight : 0
  return Math.max(0, scrollHeight - scrollTop - clientHeight)
}

/** 是否接近底部（用户若在此范围内，视为仍想跟随最新内容）。 */
export function isNearBottom(metrics: ScrollMetrics, threshold: number = FOLLOW_THRESHOLD_PX): boolean {
  return distanceFromBottom(metrics) <= threshold
}

/** 滚动事件后的跟随状态：接近底部 → 继续跟随；用户上滚离开底部 → 停止跟随。 */
export function followStateAfterScroll(metrics: ScrollMetrics, threshold: number = FOLLOW_THRESHOLD_PX): boolean {
  return isNearBottom(metrics, threshold)
}

/** 跟随状态下应滚动到的位置（底部）。 */
export function bottomScrollTop(metrics: Pick<ScrollMetrics, 'scrollHeight'>): number {
  return Number.isFinite(metrics.scrollHeight) ? Math.max(0, metrics.scrollHeight) : 0
}

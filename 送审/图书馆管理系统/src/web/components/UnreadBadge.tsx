/**
 * 未读角标（REQ-28、R-5、导航）：数量为 0 时不渲染；超过上限显示「N+」。
 * 数量一律来自服务端（`me.unreadNotificationCount` 或通知列表返回的未读总数）。
 */
import type { ReactElement } from 'react';

export function UnreadBadge({ count, max = 99 }: { count: number; max?: number }): ReactElement | null {
  const value = typeof count === 'number' && Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  if (value <= 0) return null;
  const text = value > max ? `${max}+` : String(value);
  return (
    <span className="unread-badge" aria-label={`未读 ${value} 条`}>
      {text}
    </span>
  );
}

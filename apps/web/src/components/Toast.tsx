import { useEffect } from 'react'
import { useAppStore } from '../transport/store.js'

/** 轻提示：操作成功/失败反馈；`role=status` 供辅助技术播报。 */
export function Toast() {
  const toast = useAppStore((s) => s.toast)
  const clearToast = useAppStore((s) => s.clearToast)

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => clearToast(), 2800)
    return () => window.clearTimeout(timer)
  }, [toast, clearToast])

  return (
    <div id="toast" role="status" aria-live="polite">
      {toast ?? ''}
    </div>
  )
}

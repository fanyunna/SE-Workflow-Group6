import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '../transport/store.js'
import { Icon } from './icons.js'

export interface CopyButtonProps {
  text: string
  label?: string
  className?: string
}

/** 复制文本（不改变任何业务状态）。不可用剪贴板 API 时退化为 execCommand。 */
export function CopyButton({ text, label = '复制', className }: CopyButtonProps) {
  const showToast = useAppStore((s) => s.showToast)
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  const onCopy = async () => {
    let ok = false
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text)
        ok = true
      }
    } catch {
      ok = false
    }
    if (!ok) {
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', 'readonly')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
        area.remove()
      } catch {
        ok = false
      }
    }
    if (ok) {
      setCopied(true)
      showToast('已复制到剪贴板')
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1800)
    } else {
      showToast('复制失败，请手动选择文本')
    }
  }

  return (
    <button type="button" className={`btn sm ${className ?? ''}`.trim()} onClick={onCopy} aria-label={label}>
      <Icon name="copy" />
      <span>{copied ? '已复制' : label}</span>
    </button>
  )
}

import { useLayoutEffect, useRef, useState } from 'react'

export function DockDivider({ page }: { page: 'run' | 'history' }) {
  const key = `se-workflow.${page}.dockRatio`
  const ref = useRef<HTMLDivElement>(null)
  const offset = useRef(0)
  const [ratio, setRatio] = useState<number | null>(() => {
    try {
      const value = Number(localStorage.getItem(key))
      if (value > 0 && value < 1) return value
    } catch { /* 浏览器禁用存储时使用默认布局。 */ }
    return null
  })
  const [size, setSize] = useState({ total: 0, bottom: 0 })
  const min = Math.min(120, size.total / 2)
  const max = size.total - min

  // 分隔栏与上下滚动区同级，只计算两块正文的空间，排除标题、标签和状态栏。
  useLayoutEffect(() => {
    const divider = ref.current!
    const body = divider.previousElementSibling
    if (!body) return
    const dock = divider.nextElementSibling!
    const measure = () => {
      const bottom = dock.getBoundingClientRect().height
      const total = body.getBoundingClientRect().height + bottom
      if (total > 0) setSize({ total, bottom })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    observer.observe(dock)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const dock = ref.current!.nextElementSibling as HTMLElement
    if (!size.total) return
    dock.style.setProperty('--dock-limit', `${max}px`)
    if (ratio === null) dock.style.removeProperty('--dock-height')
    else dock.style.setProperty('--dock-height', `${Math.max(min, Math.min(max, size.total * ratio))}px`)
  }, [ratio, min, max, size.total])

  function resize(height: number | null, save = true) {
    if (!size.total) return
    const next = height === null ? null : Math.max(min, Math.min(max, height)) / size.total
    setRatio(next)
    if (!save) return
    try {
      if (next === null) localStorage.removeItem(key)
      else localStorage.setItem(key, String(next))
    } catch { /* 当前页面仍可调整。 */ }
  }

  return (
    <div
      className="dock-divider"
      ref={ref}
      role="separator"
      tabIndex={0}
      aria-label="调整底部操作区高度"
      aria-orientation="horizontal"
      aria-valuemin={Math.round(Math.min(min, size.bottom))}
      aria-valuemax={Math.round(max)}
      aria-valuenow={Math.round(size.bottom)}
      title="拖动或按上下方向键调整高度，双击或按 Enter 恢复默认"
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        offset.current = e.clientY + size.bottom
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(offset.current - e.clientY, false)
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(offset.current - e.clientY)
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp') resize(size.bottom + 16)
        else if (e.key === 'ArrowDown') resize(size.bottom - 16)
        else if (e.key === 'Enter') resize(null)
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
      onDoubleClick={() => resize(null)}
    />
  )
}

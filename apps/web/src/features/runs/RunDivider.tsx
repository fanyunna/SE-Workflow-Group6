import { useLayoutEffect, useRef, useState } from 'react'

const settings = {
  run: { key: 'se-workflow.run.canvasRatio', variable: '--canvas-share', label: '调整工作流画布宽度' },
  timeline: { key: 'se-workflow.history.timelineWidth', variable: '--timeline-width', label: '调整事件时间线宽度' },
  detail: { key: 'se-workflow.history.detailWidth', variable: '--detail-width', label: '调整节点详情宽度' },
}

export function RunDivider() {
  return <GridDivider pane="run" />
}

export function GridDivider({ pane }: { pane: keyof typeof settings }) {
  const { key, variable, label } = settings[pane]
  // 分隔线坐标始终从左向右增加，详情宽度从右边缘计算。
  function limits(width: number) {
    return pane === 'timeline'
      ? { min: 220, max: Math.min(480, width - 720) }
      : { min: 320, max: width - 400 }
  }
  const ref = useRef<HTMLDivElement>(null)
  const offset = useRef(0)
  const [sizes, setSizes] = useState({ min: 0, max: 100, now: 45 })

  useLayoutEffect(() => {
    const divider = ref.current!
    const grid = divider.parentElement!
    try {
      const value = Number(localStorage.getItem(key))
      if (Number.isFinite(value) && value > 0) {
        if (pane !== 'run') grid.style.setProperty(variable, `${value}px`)
        else if (value < 1) grid.style.setProperty(variable, `${value * 100}%`)
      }
    } catch { /* 浏览器禁用存储时仍允许本页调整。 */ }

    const update = () => {
      const width = grid.clientWidth
      if (!width) return
      const percent = (pixels: number) => Math.round(pixels * 100 / width)
      const { min, max } = limits(width)
      setSizes({ min: percent(min), max: percent(max), now: percent(grid.firstElementChild!.clientWidth) })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(grid)
    observer.observe(grid.firstElementChild!)
    return () => observer.disconnect()
  }, [pane])

  function resize(x?: number, save = true) {
    const grid = ref.current!.parentElement!
    const { left, width } = grid.getBoundingClientRect()
    const { min, max } = limits(width)
    const edge = Math.max(min, Math.min(max, (x ?? left) - left))
    const value = pane === 'run' ? edge / width : pane === 'timeline' ? edge : width - edge
    if (x === undefined) grid.style.removeProperty(variable)
    else grid.style.setProperty(variable, pane === 'run' ? `${value * 100}%` : `${value}px`)
    if (!save) return
    try {
      if (x === undefined) localStorage.removeItem(key)
      else localStorage.setItem(key, String(value))
    } catch { /* 仅保留当前页面的宽度。 */ }
  }

  return (
    <div
      ref={ref}
      className="run-divider"
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={sizes.min}
      aria-valuemax={sizes.max}
      aria-valuenow={sizes.now}
      title="拖动或按左右方向键调整宽度，双击或按 Enter 恢复默认"
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        offset.current = e.clientX - e.currentTarget.getBoundingClientRect().left
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.clientX - offset.current, false)
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.clientX - offset.current)
      }}
      onDoubleClick={() => resize()}
      onKeyDown={(e) => {
        const bounds = e.currentTarget.getBoundingClientRect()
        const edge = bounds.left
        if (e.key === 'ArrowLeft') resize(edge - 16)
        else if (e.key === 'ArrowRight') resize(edge + 16)
        else if (e.key === 'Enter') resize()
        else return
        e.preventDefault()
      }}
    />
  )
}

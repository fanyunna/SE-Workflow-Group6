import { useLayoutEffect, useRef, useState } from 'react'

const key = 'se-workflow.run.canvasRatio'

export function RunDivider() {
  const ref = useRef<HTMLDivElement>(null)
  const offset = useRef(0)
  const [sizes, setSizes] = useState({ min: 0, max: 100, now: 45 })

  useLayoutEffect(() => {
    const divider = ref.current!
    const grid = divider.parentElement!
    try {
      const ratio = Number(localStorage.getItem(key))
      if (ratio > 0 && ratio < 1) grid.style.setProperty('--canvas-share', `${ratio * 100}%`)
    } catch { /* 浏览器禁用存储时仍允许本页调整。 */ }

    const update = () => {
      const width = grid.clientWidth
      if (!width) return
      const percent = (pixels: number) => Math.round(pixels * 100 / width)
      setSizes({ min: percent(320), max: percent(width - 400), now: percent(grid.firstElementChild!.clientWidth) })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(grid)
    observer.observe(grid.firstElementChild!)
    return () => observer.disconnect()
  }, [])

  function resize(x?: number, save = true) {
    const grid = ref.current!.parentElement!
    const { left, width } = grid.getBoundingClientRect()
    const ratio = Math.max(320, Math.min(width - 400, (x ?? left) - left)) / width
    if (x === undefined) grid.style.removeProperty('--canvas-share')
    else grid.style.setProperty('--canvas-share', `${ratio * 100}%`)
    if (!save) return
    try {
      if (x === undefined) localStorage.removeItem(key)
      else localStorage.setItem(key, String(ratio))
    } catch { /* 仅保留当前页面的宽度。 */ }
  }

  return (
    <div
      ref={ref}
      className="run-divider"
      role="separator"
      tabIndex={0}
      aria-label="调整工作流画布宽度"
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

import type { Page } from 'playwright/test'

/**
 * 前端布局/视觉审计（在浏览器内执行）。
 *
 * 检查项（对应 docs/frontend.md 的 V 系列）：
 * - 文档级横向溢出；
 * - 交互控件（按钮/链接/输入/下拉/文本域/标签页等）越出视口、被祖先裁切、被其他控件或浮层遮挡；
 * - 非可滚动容器内被裁切的文本（无省略号提示）；
 * - 可见文本字号 < 12px；
 * - 交互目标过小（< 20px，仅提示）；
 * - 弹窗打开时只审计最上层弹窗内部（背景被遮罩覆盖是预期行为）。
 *
 * 说明：结果用于人工复核与断言；`small-target` 为不阻塞的提示，由调用方过滤。
 * 规则边界：横向越界检查交互控件；被裁切检查交互控件（横向/纵向）与元素自身直接文本（横向）；
 * 遮挡与重叠只检查交互控件之间的采样交叠，不检查非交互元素之间的重叠，也没有对齐/错位规则。
 */

export type LayoutIssueKind =
  | 'doc-overflow'
  | 'control-offscreen'
  | 'control-clipped'
  | 'control-covered'
  | 'control-overlap'
  | 'text-clipped'
  | 'small-text'
  | 'small-target'

export interface LayoutIssue {
  kind: LayoutIssueKind
  detail: string
}

export interface LayoutMetrics {
  viewport: { width: number; height: number }
  doc: { scrollWidth: number; clientWidth: number; bodyScrollWidth: number }
  sidebar: { width: number; left: number; visible: boolean } | null
  panels: Array<{ left: number; width: number; height: number }>
  modalOpen: boolean
}

export interface LayoutAuditResult {
  metrics: LayoutMetrics
  issues: LayoutIssue[]
  /** 供人工/报告使用的统计。 */
  counts: Record<string, number>
}

/** 在页面内收集布局问题；返回结构化结果（不抛错，由调用方断言）。 */
export async function auditLayout(page: Page): Promise<LayoutAuditResult> {
  return await page.evaluate(() => {
    const vw = window.innerWidth
    const vh = window.innerHeight
    const issues: Array<{ kind: string; detail: string }> = []
    const seen = new Set<string>()
    const push = (kind: string, detail: string): void => {
      const key = `${kind}|${detail}`
      if (seen.has(key)) return
      seen.add(key)
      issues.push({ kind, detail })
    }
    const clean = (s: string): string => s.replace(/\s+/g, ' ').trim()
    const desc = (el: Element): string => {
      const tag = el.tagName.toLowerCase()
      const clsRaw = typeof el.className === 'string' ? el.className : ''
      const cls = clsRaw
        .trim()
        .split(/\s+/)
        .filter((c) => c && !c.startsWith('tone-') && !c.startsWith('react-flow__'))
        .slice(0, 3)
        .map((c) => `.${c}`)
        .join('')
      const aria = el.getAttribute('aria-label') || el.getAttribute('title') || ''
      const text = clean((el as HTMLElement).innerText ?? el.textContent ?? '').slice(0, 28)
      const label = aria || text
      return `${tag}${cls}${label ? `[${label}]` : ''}`
    }
    const visible = (el: Element): boolean => {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.05) return false
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) return false
      return true
    }
    const visibleText = (el: Element): boolean => {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.05) return false
      return true
    }
    const INTERACTIVE =
      'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="radio"], [role="checkbox"], [role="switch"], [contenteditable="true"]'
    const isInteractive = (el: Element): boolean => el.matches(INTERACTIVE)

    // 弹窗打开：只审计最上层弹窗内部（其余内容被遮罩盖住属预期）。
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(visibleText)
    const modalOpen = dialogs.length > 0
    const scope: ParentNode = modalOpen ? dialogs[dialogs.length - 1]! : document.body

    // ── 文档级横向溢出 ──
    const docEl = document.documentElement
    const doc = {
      scrollWidth: docEl.scrollWidth,
      clientWidth: docEl.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
    }
    if (doc.scrollWidth > vw + 1 || doc.bodyScrollWidth > vw + 1) {
      push('doc-overflow', `文档横向溢出：viewport=${vw} scrollWidth=${doc.scrollWidth} body=${doc.bodyScrollWidth}`)
    }

    // ── 收集滚动/裁切祖先信息 ──
    interface AncestorInfo {
      el: Element
      cs: CSSStyleDeclaration
      r: DOMRect
    }
    const ancestorsOf = (el: Element): AncestorInfo[] => {
      const list: AncestorInfo[] = []
      let p = el.parentElement
      while (p) {
        list.push({ el: p, cs: getComputedStyle(p), r: p.getBoundingClientRect() })
        p = p.parentElement
      }
      return list
    }
    const hasScrollAncestorX = (anc: AncestorInfo[]): boolean =>
      anc.some((a) => ['auto', 'scroll'].includes(a.cs.overflowX))
    const hasScrollAncestorY = (anc: AncestorInfo[]): boolean =>
      anc.some((a) => ['auto', 'scroll'].includes(a.cs.overflowY))

    // ── 交互控件检查 ──
    const controls = Array.from(scope.querySelectorAll(INTERACTIVE)).filter(
      (el) => visible(el) && el.closest('.react-flow__attribution') == null,
    )
    for (const el of controls) {
      const r = el.getBoundingClientRect()
      const anc = ancestorsOf(el)
      // 画布节点位于可平移/缩放的 React Flow 视口内，滚出视口属预期；不参与“被裁切/越出视口”检查。
      const inCanvasNode = el.closest('.react-flow__node') != null
      const scrollX = hasScrollAncestorX(anc)
      const scrollY = hasScrollAncestorY(anc)
      // 1) 横向越出视口（除非处于横向可滚动容器，如代码块/表格）
      if (!scrollX && !inCanvasNode) {
        if (r.left < -1 || r.right > vw + 1) {
          push('control-offscreen', `${desc(el)} 横向越出视口：left=${Math.round(r.left)} right=${Math.round(r.right)} vw=${vw}`)
        }
      }
      // 2) 被不可滚动祖先裁切（横向/纵向）；若中间存在对应方向滚动容器则视为可滚动到达
      let clippedX = false
      let clippedY = false
      for (const a of anc) {
        if (!scrollX && ['hidden', 'clip'].includes(a.cs.overflowX)) {
          if (r.left < a.r.left - 1 || r.right > a.r.right + 1) clippedX = true
        }
        if (!scrollY && ['hidden', 'clip'].includes(a.cs.overflowY)) {
          if (r.top < a.r.top - 1 || r.bottom > a.r.bottom + 1) clippedY = true
        }
      }
      if (clippedX && !inCanvasNode) push('control-clipped', `${desc(el)} 被不可滚动祖先横向裁切：left=${Math.round(r.left)} right=${Math.round(r.right)}`)
      if (clippedY && !inCanvasNode) push('control-clipped', `${desc(el)} 被不可滚动祖先纵向裁切：top=${Math.round(r.top)} bottom=${Math.round(r.bottom)}`)
      // 3) 点击目标过小（提示级）
      if (r.width < 20 || r.height < 20) {
        push('small-target', `${desc(el)} 交互目标过小：${Math.round(r.width)}×${Math.round(r.height)}`)
      }
      // 4) 可见区域内采样，检测被其他控件/浮层遮挡
      //    计算与视口及各裁切/滚动祖先的交集（仅取仍在视口内且未被滚动容器滚出的部分）
      let vis = { left: Math.max(r.left, 0), top: Math.max(r.top, 0), right: Math.min(r.right, vw), bottom: Math.min(r.bottom, vh) }
      for (const a of anc) {
        if (['hidden', 'clip', 'auto', 'scroll'].includes(a.cs.overflowX)) {
          vis = { ...vis, left: Math.max(vis.left, a.r.left), right: Math.min(vis.right, a.r.right) }
        }
        if (['hidden', 'clip', 'auto', 'scroll'].includes(a.cs.overflowY)) {
          vis = { ...vis, top: Math.max(vis.top, a.r.top), bottom: Math.min(vis.bottom, a.r.bottom) }
        }
      }
      if (vis.right - vis.left < 2 || vis.bottom - vis.top < 2) continue
      const xs = [vis.left + 3, (vis.left + vis.right) / 2, vis.right - 3]
      const ys = [vis.top + 3, (vis.top + vis.bottom) / 2, vis.bottom - 3]
      const found = new Set<string>()
      for (const x of xs) {
        for (const y of ys) {
          const top = document.elementFromPoint(x, y)
          if (!top) continue
          if (top === el || el.contains(top) || top.contains(el)) continue
          // React Flow 的第三方署名水印固定贴在画布右下角，接受其可能与可平移节点重叠；
          // 仅作为遮挡元素忽略（不视为控件错位）。
          if (top.closest('.react-flow__attribution')) continue
          // 待办 Dock 的表单操作栏吸底（sticky）会覆盖滚动内容底部；这是为避免主操作沉到首屏外而
          // 采用的设计，输入控件聚焦时通过 scroll-padding 滚到操作栏上方。此处只忽略同一 Dock 内
          // 吸底操作栏造成的遮挡，其他控件重叠仍会报告。
          if (top.closest('.form-actions') && el.closest('.dock')) continue
          // 越过本控件边界外（例如圆角）不算遮挡
          if (!top.contains(el)) {
            // 若 top 本身是透明/无点击的布局容器（例如 svg 边界）也跳过；仅记录真正的遮挡元素
            const topInteractive = isInteractive(top)
            const d = `${desc(el)} 被 ${topInteractive ? '其他控件' : '浮层/元素'} ${desc(top)} 遮挡（点 ${Math.round(x)},${Math.round(y)}）`
            const key = `${topInteractive ? 'control-overlap' : 'control-covered'}|${d}`
            if (!found.has(key)) {
              found.add(key)
              push(topInteractive ? 'control-overlap' : 'control-covered', d)
            }
          }
        }
      }
    }

    // ── 文本裁切与字号 ──
    const all = Array.from(scope.querySelectorAll('*'))
    const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'PATH', 'TITLE', 'META', 'LINK'])
    for (const el of all) {
      if (skipTags.has(el.tagName)) continue
      if (el.closest('.sr-only')) continue
      if (el.closest('svg')) continue
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') continue
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) continue
      // 元素自身直接包含非空白文本才检查字号与裁切
      let directText = ''
      for (const node of Array.from(el.childNodes)) {
        if (node.nodeType === 3) directText += node.textContent ?? ''
      }
      const hasOwnText = directText.trim().length > 0
      if (!hasOwnText) continue
      const fontSize = parseFloat(cs.fontSize)
      if (fontSize < 12) {
        // 库署名（React Flow attribution）为第三方水印，单独归为 warning；其余为问题
        const isAttribution = el.closest('.react-flow__attribution') != null
        push(isAttribution ? 'small-text' : 'small-text', `${desc(el)} 字号 ${fontSize}px < 12px`)
      }
      // 被非滚动容器裁切的文本（排除省略号截断：有 text-overflow: ellipsis 的为有意截断）
      if (['hidden', 'clip'].includes(cs.overflowX) && cs.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 2) {
        // 检查是否处于横向可滚动容器
        const anc = ancestorsOf(el)
        if (!hasScrollAncestorX(anc)) {
          push('text-clipped', `${desc(el)} 文本被裁切：scrollWidth=${el.scrollWidth} clientWidth=${el.clientWidth}`)
        }
      }
    }

    // ── 布局指标 ──
    const sidebarEl = document.querySelector('aside.sidebar')
    let sidebar: { width: number; left: number; visible: boolean } | null = null
    if (sidebarEl) {
      const r = sidebarEl.getBoundingClientRect()
      const cs = getComputedStyle(sidebarEl)
      sidebar = { width: Math.round(r.width), left: Math.round(r.left), visible: cs.visibility !== 'hidden' && cs.display !== 'none' && r.right > 0 }
    }
    const panels = Array.from(document.querySelectorAll('.panels > :is(.canvas, .panel)'))
      .filter(visible)
      .map((el) => {
        const r = el.getBoundingClientRect()
        return { left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) }
      })

    const counts: Record<string, number> = {}
    for (const issue of issues) counts[issue.kind] = (counts[issue.kind] ?? 0) + 1
    return {
      metrics: {
        viewport: { width: vw, height: vh },
        doc,
        sidebar,
        panels,
        modalOpen,
      },
      issues: issues as Array<{ kind: string; detail: string }>,
      counts,
    } as unknown as LayoutAuditResult
  })
}

/** 把审计结果格式化为多行文本（写报告/失败信息）。 */
export function formatAudit(result: LayoutAuditResult): string {
  const lines: string[] = []
  lines.push(`viewport=${result.metrics.viewport.width}x${result.metrics.viewport.height} modal=${result.metrics.modalOpen}`)
  lines.push(`doc scrollWidth=${result.metrics.doc.scrollWidth} body=${result.metrics.doc.bodyScrollWidth}`)
  if (result.metrics.sidebar) {
    lines.push(`sidebar width=${result.metrics.sidebar.width} left=${result.metrics.sidebar.left} visible=${result.metrics.sidebar.visible}`)
  }
  if (result.metrics.panels.length > 0) {
    lines.push(`panels=${result.metrics.panels.map((p) => `${p.left}+${p.width}`).join(', ')}`)
  }
  for (const issue of result.issues) lines.push(`- [${issue.kind}] ${issue.detail}`)
  return lines.join('\n')
}

/** 轻量包装：审计并写出报告文件；返回审计结果。 */
export async function auditAndRecord(page: Page, reportPath: string): Promise<LayoutAuditResult> {
  const result = await auditLayout(page)
  const { writeFileSync } = await import('node:fs')
  writeFileSync(reportPath, formatAudit(result) + '\n', 'utf8')
  return result
}

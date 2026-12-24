/**
 * 展示用行级 unified diff（不依赖第三方 diff 库）。
 *
 * - 采用 Myers 最短编辑脚本（先裁剪公共前后缀）；差异过大时降级为“删除中间段 + 插入中间段”，仍产出合法 unified diff；
 * - 默认 3 行上下文，hunk 合并规则与常见 diff 一致；
 * - 只用于模型/审查展示与 diffRef 内容，不保证可直接 `git apply` 的换行细节（会标注无末尾换行）。
 */

export interface UnifiedDiffOptions {
  oldText: string
  newText: string
  /** 旧路径（相对工作区，POSIX `/`）；删除/重命名时提供。 */
  oldPath?: string
  /** 新路径（相对工作区，POSIX `/`）；新增/重命名时提供。 */
  newPath?: string
  /** 上下文行数，默认 3。 */
  contextLines?: number
}

type OpType = 'equal' | 'delete' | 'insert'

interface DiffOp {
  type: OpType
  line: string
}

/** 把文本拆成行（按 `\n`，去掉行尾 `\r`；末尾换行不产生额外空行）。 */
export function splitDiffLines(text: string): string[] {
  if (text === '') return []
  const lines = text.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
}

function sameLine(a: string, b: string): boolean {
  return a === b
}

const MAX_EDIT_DISTANCE = 1500

/** Myers 差分；超过最大编辑距离返回 null（由调用方降级）。 */
function myersDiff(a: string[], b: string[]): DiffOp[] | null {
  const n = a.length
  const m = b.length
  const maxD = Math.min(n + m, MAX_EDIT_DISTANCE)
  const offset = maxD
  const v = new Int32Array(2 * maxD + 1)
  const trace: Int32Array[] = []
  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x: number
      const idx = k + offset
      if (k === -d || (k !== d && (v[idx - 1] ?? 0) < (v[idx + 1] ?? 0))) {
        x = v[idx + 1] ?? 0
      } else {
        x = (v[idx - 1] ?? 0) + 1
      }
      let y = x - k
      while (x < n && y < m && sameLine(a[x]!, b[y]!)) {
        x++
        y++
      }
      v[idx] = x
      if (x >= n && y >= m) {
        return backtrack(trace, a, b, offset)
      }
    }
  }
  return null
}

function backtrack(trace: Int32Array[], a: string[], b: string[], offset: number): DiffOp[] {
  const reversed: DiffOp[] = []
  let x = a.length
  let y = b.length
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d]!
    const k = x - y
    let prevK: number
    if (k === -d || (k !== d && (v[k - 1 + offset] ?? 0) < (v[k + 1 + offset] ?? 0))) {
      prevK = k + 1
    } else {
      prevK = k - 1
    }
    const prevX = v[prevK + offset] ?? 0
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      reversed.push({ type: 'equal', line: a[x - 1]! })
      x--
      y--
    }
    if (d === 0) break
    if (x === prevX) {
      reversed.push({ type: 'insert', line: b[y - 1]! })
      y--
    } else {
      reversed.push({ type: 'delete', line: a[x - 1]! })
      x--
    }
  }
  while (x > 0 && y > 0) {
    reversed.push({ type: 'equal', line: a[x - 1]! })
    x--
    y--
  }
  while (x > 0) {
    reversed.push({ type: 'delete', line: a[x - 1]! })
    x--
  }
  while (y > 0) {
    reversed.push({ type: 'insert', line: b[y - 1]! })
    y--
  }
  reversed.reverse()
  return reversed
}

/** 计算行级操作序列（equal/delete/insert）。 */
export function diffLines(a: string[], b: string[]): DiffOp[] {
  let prefix = 0
  while (prefix < a.length && prefix < b.length && sameLine(a[prefix]!, b[prefix]!)) prefix++
  let suffix = 0
  while (suffix < a.length - prefix && suffix < b.length - prefix && sameLine(a[a.length - 1 - suffix]!, b[b.length - 1 - suffix]!)) suffix++

  const midA = a.slice(prefix, a.length - suffix)
  const midB = b.slice(prefix, b.length - suffix)
  const ops: DiffOp[] = []
  for (let i = 0; i < prefix; i++) ops.push({ type: 'equal', line: a[i]! })

  if (midA.length === 0) {
    for (const line of midB) ops.push({ type: 'insert', line })
  } else if (midB.length === 0) {
    for (const line of midA) ops.push({ type: 'delete', line })
  } else {
    const middle = myersDiff(midA, midB)
    if (middle) {
      ops.push(...middle)
    } else {
      // 降级：整段替换（仍为合法 unified diff，只是不是最小编辑）
      for (const line of midA) ops.push({ type: 'delete', line })
      for (const line of midB) ops.push({ type: 'insert', line })
    }
  }
  for (let i = a.length - suffix; i < a.length; i++) ops.push({ type: 'equal', line: a[i]! })
  return ops
}

interface AnnotatedOp {
  type: OpType
  line: string
  /** 该操作发生前已消费的旧行数（0 基）；旧行号 = oldBefore + 1（若该操作消费旧行）。 */
  oldBefore: number
  newBefore: number
}

function annotate(ops: DiffOp[]): AnnotatedOp[] {
  let oldPos = 0
  let newPos = 0
  const out: AnnotatedOp[] = []
  for (const op of ops) {
    out.push({ type: op.type, line: op.line, oldBefore: oldPos, newBefore: newPos })
    if (op.type === 'equal') {
      oldPos++
      newPos++
    } else if (op.type === 'delete') {
      oldPos++
    } else {
      newPos++
    }
  }
  return out
}

function formatRange(start: number, count: number): string {
  return count === 1 ? `${start}` : `${start},${count}`
}

/**
 * 生成 unified diff 文本。oldText 与 newText 完全相同时返回空字符串。
 * 新增文件不传 oldPath（输出 `--- /dev/null`）；删除文件不传 newPath（输出 `+++ /dev/null`）。
 */
export function createUnifiedDiff(options: UnifiedDiffOptions): string {
  const context = Math.max(0, options.contextLines ?? 3)
  const oldText = options.oldText ?? ''
  const newText = options.newText ?? ''
  if (oldText === newText) return ''
  const oldLines = splitDiffLines(oldText)
  const newLines = splitDiffLines(newText)
  const ops = diffLines(oldLines, newLines)
  const annotated = annotate(ops)
  const oldNoEol = oldText.length > 0 && !oldText.endsWith('\n')
  const newNoEol = newText.length > 0 && !newText.endsWith('\n')

  const changedIndices: number[] = []
  annotated.forEach((op, idx) => {
    if (op.type !== 'equal') changedIndices.push(idx)
  })
  if (changedIndices.length === 0) return ''

  // 合并 hunk
  interface Hunk {
    start: number
    end: number
  }
  const hunks: Hunk[] = []
  let curStart = Math.max(0, changedIndices[0]! - context)
  let curLast = changedIndices[0]!
  for (let i = 1; i < changedIndices.length; i++) {
    const c = changedIndices[i]!
    if (c - curLast <= 2 * context + 1) {
      curLast = c
    } else {
      hunks.push({ start: curStart, end: Math.min(annotated.length - 1, curLast + context) })
      curStart = Math.max(0, c - context)
      curLast = c
    }
  }
  hunks.push({ start: curStart, end: Math.min(annotated.length - 1, curLast + context) })

  const out: string[] = []
  out.push(`--- ${options.oldPath ? `a/${options.oldPath}` : '/dev/null'}`)
  out.push(`+++ ${options.newPath ? `b/${options.newPath}` : '/dev/null'}`)

  for (const hunk of hunks) {
    let oldCount = 0
    let newCount = 0
    for (let i = hunk.start; i <= hunk.end; i++) {
      const op = annotated[i]!
      if (op.type !== 'insert') oldCount++
      if (op.type !== 'delete') newCount++
    }
    let oldStart = annotated[hunk.start]!.oldBefore + 1
    let newStart = annotated[hunk.start]!.newBefore + 1
    if (oldCount === 0) oldStart = annotated[hunk.start]!.oldBefore
    if (newCount === 0) newStart = annotated[hunk.start]!.newBefore
    out.push(`@@ -${formatRange(oldStart, oldCount)} +${formatRange(newStart, newCount)} @@`)

    for (let i = hunk.start; i <= hunk.end; i++) {
      const op = annotated[i]!
      const prefix = op.type === 'equal' ? ' ' : op.type === 'delete' ? '-' : '+'
      out.push(prefix + op.line)
      // 无末尾换行标记
      const oldLineNo = op.type === 'insert' ? -1 : op.oldBefore + 1
      const newLineNo = op.type === 'delete' ? -1 : op.newBefore + 1
      const oldLast = oldNoEol && oldLineNo === oldLines.length
      const newLast = newNoEol && newLineNo === newLines.length
      if (op.type === 'delete' && oldLast) out.push('\\ No newline at end of file')
      else if (op.type === 'insert' && newLast) out.push('\\ No newline at end of file')
      else if (op.type === 'equal' && oldLast && newLast) out.push('\\ No newline at end of file')
      else if (op.type === 'equal' && oldLast && !newLast) out.push('\\ No newline at end of file')
      else if (op.type === 'equal' && newLast && !oldLast) out.push('\\ No newline at end of file')
    }
  }
  return out.join('\n') + '\n'
}

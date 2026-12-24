import fs from 'node:fs'
import path from 'node:path'
import git from 'isomorphic-git'
import { isIgnoredPath } from './path.js'

/**
 * Git 元数据读取（只使用 isomorphic-git 库，不 exec 系统 git）。
 *
 * - 不支持无 Git 的目录直接绑定；无首次提交（unborn HEAD）也视为 ready。
 * - `.gitignore` 由 isomorphic-git 的 statusMatrix 处理；额外忽略 `.git`、`node_modules`、平台数据目录等。
 * - 不做 commit、不改分支、不配置全局身份；初始化由 server 经审批后通过 shell 执行 `git init`。
 */

/** 初始化命令：不带任何全局身份、不改分支，也不添加 `-b`（沿用系统默认分支名）。 */
export const GIT_INIT_COMMAND = 'git init'

/** 返回初始化仓库应执行的 Shell 命令（由 server 走审批与 Shell 执行通道）。 */
export function buildInitCommand(): string {
  return GIT_INIT_COMMAND
}

export type GitState = 'ready' | 'not_repo' | 'missing'

export interface GitInspection {
  gitState: GitState
  /**
   * 是否可直接作为工作区根使用：
   * - ready 且绑定的根就是 Git 工作树根 → true；
   * - 绑定的是仓库子目录时 gitState 仍为 ready，但 gitReady 为 false，root 返回真实 Git 根，由 server 提示重新绑定；
   * - not_repo / missing → false。
   */
  gitReady: boolean
  /** 当前 HEAD 提交 oid；空仓库（无提交）为 null。 */
  head: string | null
  /** 是否存在修改、删除、未跟踪非忽略文件（含已暂存变更）。 */
  dirty: boolean
  /** 实际 Git 工作树根（真实路径）；非仓库时缺省。 */
  root?: string
  /** 绑定根的真实路径。 */
  bindRoot?: string
}

/** Git 状态行（相对 Git 根）。`head/workdir/stage` 语义同 isomorphic-git statusMatrix。 */
export interface GitStatusRow {
  path: string
  head: 0 | 1
  workdir: 0 | 1 | 2
  stage: 0 | 1 | 2 | 3
}

export interface GitStatusSnapshot {
  /** 真实 Git 工作树根。 */
  gitRoot: string
  head: string | null
  rows: GitStatusRow[]
  dirty: boolean
}

/** 把路径解析到最近存在的目录（用于 findRoot 探测）。 */
function existingDirForProbe(targetPath: string): string | null {
  let cur = path.resolve(targetPath)
  for (;;) {
    try {
      const st = fs.statSync(cur)
      if (st.isDirectory()) return fs.realpathSync(cur)
      if (st.isFile()) return fs.realpathSync(path.dirname(cur))
    } catch {
      // 继续向上
    }
    const parent = path.dirname(cur)
    if (parent === cur) return null
    cur = parent
  }
}

/**
 * 查找路径所属的 Git 工作树根（真实路径）。非仓库返回 null。
 * 传入仓库子目录或文件时返回真实根。
 */
export async function findGitRoot(targetPath: string): Promise<string | null> {
  const probe = existingDirForProbe(targetPath)
  if (!probe) return null
  try {
    const root = await git.findRoot({ fs, filepath: probe })
    if (!root) return null
    // Windows 在盘符根继续上溯时可能返回当前进程目录。只接受实际包含探测路径的工作树。
    const realRoot = fs.realpathSync(root)
    const relative = path.relative(realRoot, probe)
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) return null
    return realRoot
  } catch {
    // isomorphic-git 在非仓库时抛 NotFoundError
    return null
  }
}

/** 读取 HEAD；空仓库/无提交返回 null。 */
async function resolveHead(gitRoot: string): Promise<string | null> {
  try {
    return await git.resolveRef({ fs, dir: gitRoot, ref: 'HEAD' })
  } catch {
    return null
  }
}

function isDirtyRow(row: GitStatusRow): boolean {
  return !(row.head === 1 && row.workdir === 1 && row.stage === 1)
}

/**
 * 读取 Git 状态（含全部非忽略文件行）。非仓库返回 null。
 * 行路径相对 Git 工作树根。
 */
export async function readGitStatus(root: string): Promise<GitStatusSnapshot | null> {
  let realRoot: string
  try {
    realRoot = fs.realpathSync(path.resolve(root))
    if (!fs.statSync(realRoot).isDirectory()) return null
  } catch {
    return null
  }
  let gitRoot: string | null
  try {
    gitRoot = await findGitRoot(realRoot)
  } catch {
    gitRoot = null
  }
  if (!gitRoot) return null

  const head = await resolveHead(gitRoot)
  let rows: GitStatusRow[] = []
  try {
    const matrix = await git.statusMatrix({ fs, dir: gitRoot, ignored: false })
    rows = matrix
      .map((r) => ({ path: String(r[0]).replace(/\\/g, '/'), head: r[1] as 0 | 1, workdir: r[2] as 0 | 1 | 2, stage: r[3] as 0 | 1 | 2 | 3 }))
      // 额外应用平台忽略规则（Git 未忽略的 node_modules/dist/平台数据目录等也排除）
      .filter((row) => !isIgnoredPath(row.path))
  } catch {
    // 仓库损坏或无法读取状态时按无状态处理；调用方可继续走文件系统降级
    rows = []
  }
  const dirty = rows.some(isDirtyRow)
  return { gitRoot, head, rows, dirty }
}

/**
 * 检查目录的 Git 状态。
 * - `missing`：目录不存在（或不是目录）；
 * - `not_repo`：目录存在但不是 Git 仓库（或不在仓库内）；
 * - `ready`：位于 Git 仓库内；`root` 返回真实 Git 根，`gitReady` 仅在绑定根等于该根时为 true。
 */
export async function inspectGit(root: string): Promise<GitInspection> {
  let realRoot: string
  try {
    realRoot = fs.realpathSync(path.resolve(root))
    const st = fs.statSync(realRoot)
    if (!st.isDirectory()) {
      return { gitState: 'missing', gitReady: false, head: null, dirty: false }
    }
  } catch {
    return { gitState: 'missing', gitReady: false, head: null, dirty: false }
  }

  let gitRoot: string | null
  try {
    gitRoot = await findGitRoot(realRoot)
  } catch {
    gitRoot = null
  }
  if (!gitRoot) {
    return { gitState: 'not_repo', gitReady: false, head: null, dirty: false, bindRoot: realRoot }
  }

  const status = await readGitStatus(realRoot)
  const head = status?.head ?? null
  const dirty = status?.dirty ?? false
  const sameRoot = gitRoot === realRoot
  return {
    gitState: 'ready',
    gitReady: sameRoot,
    head,
    dirty,
    root: gitRoot,
    bindRoot: realRoot,
  }
}

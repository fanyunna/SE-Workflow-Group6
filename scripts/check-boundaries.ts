#!/usr/bin/env tsx
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/**
 * 包边界与循环依赖静态检查（`pnpm lint` / `pnpm check:boundaries`）。
 *
 * 规则来源：CONTRIBUTING.md 的“分层与包边界”与 task 的边界约定。
 * - 只读取源码 import（含 `import type`、`export ... from`、动态 `import()`、`require()`），不执行源码。
 * - 支持 `--root <dir>`，便于测试夹具；默认当前工作目录。
 * - 输出 `文件:行` 与修复提示；有错误时非零退出。
 *
 * 规则摘要（详见下方 RULES 与各分支注释）：
 * 1. `packages/contracts/src/**`：仅允许相对导入（包内）与 `zod`；禁止 Node 内置、react、fastify、
 *    better-sqlite3、drizzle-orm 及其他 `@se-workflow/*`。
 * 2. `apps/web/src/**`：仅允许 `@se-workflow/contracts`、react/react-dom、@xyflow/react、
 *    @tanstack/react-query、zustand、react-markdown、remark-gfm、lucide-react 与 `apps/web/src` 内的相对路径；
 *    禁止 Node 内置、其他 `@se-workflow/<pkg>`、任何 `packages/<pkg>/src` 相对路径。
 * 3. `core` / `context` / `llm` / `agents`：只允许依赖 `@se-workflow/contracts`（含 core/context 互导禁止）。
 * 4. `workflow` / `team` / `interaction` / `history`：不得导入 fastify、react、react-dom、better-sqlite3、
 *    drizzle-orm；`history` 只读，还不得导入 tools、team、core、llm、workspace。
 *    （这些包允许 Node 内置模块，例如 interaction 的 `node:crypto`；这是有意放行，见 task 分层约定。）
 * 5. `tools`、`storage`、`workspace` 等能力包不得导入 fastify/react/react-dom；仅 `storage` 可导入
 *    better-sqlite3、drizzle-orm；`storage` 还不得导入 workflow、team。
 * 6. `observability` 只允许 contracts、tslog 与 Node 内置模块。
 * 7. `apps/server` 可导入全部 `@se-workflow/*` 与 fastify 等；但不得导入 react/react-dom（服务端不渲染前端）。
 * 8. 跨包只能从公开出口（`@se-workflow/<pkg>`）导入：禁止 `@se-workflow/<pkg>/src/...`、相对路径进入
 *    其他包的 `src/` 或 `tests/`，也禁止导入任何包的 `tests/`。包不得引用 `@se-workflow/server`。
 * 9. 包级 import 图（只统计 `packages/<pkg>/src`）检测循环依赖并报出环路径。
 */

export interface BoundaryError {
  /** 相对 root 的 POSIX 路径；循环依赖错误为空串。 */
  file: string
  /** 1 基行号；循环依赖错误为 0。 */
  line: number
  rule: string
  message: string
  hint: string
}

export interface BoundaryCheckResult {
  root: string
  filesChecked: number
  errors: BoundaryError[]
  /** 包级 import 图（仅 packages/*，含被指向的包）。 */
  graph: Record<string, string[]>
  cycles: string[][]
}

export interface BoundaryCheckOptions {
  root?: string
}

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts']

/** 允许出现在 packages/contracts/src 内的裸模块（含子路径）。 */
const CONTRACTS_ALLOWED_EXTERNALS = ['zod']
/** apps/web/src 浏览器边界允许的裸模块；匹配包名或其子路径（如 react-dom/client）。 */
const WEB_ALLOWED_EXTERNALS = [
  'react',
  'react-dom',
  '@xyflow/react',
  '@tanstack/react-query',
  'zustand',
  'react-markdown',
  'remark-gfm',
  'lucide-react',
]
const OBSERVABILITY_ALLOWED_EXTERNALS = ['tslog']

const LOW_LEVEL_PACKAGES = new Set(['core', 'context', 'llm', 'agents'])
const READ_ONLY_HISTORY_FORBIDDEN = ['tools', 'team', 'core', 'llm', 'workspace']
const STORAGE_FORBIDDEN_PACKAGES = ['workflow', 'team']
/** 任何能力包都不得导入的框架/前端依赖（仅 apps 可导入相应依赖）。 */
const PACKAGE_FORBIDDEN_FRAMEWORK = ['fastify', 'react', 'react-dom']
/** 仅 storage 可导入的数据库驱动。 */
const DATABASE_DRIVERS = ['better-sqlite3', 'drizzle-orm']

function toPosix(p: string): string {
  return p.split(sep).join('/')
}

function isNodeBuiltin(specifier: string): boolean {
  if (specifier.startsWith('node:')) return true
  // 常见无前缀 Node 内置模块（不在允许清单内时也要给出明确提示）。
  const bare = specifier.split('/')[0]!
  return NODE_BUILTINS.has(bare) || bare === 'fs' || bare === 'path' || bare === 'crypto' || bare === 'os' || bare === 'child_process'
}

const NODE_BUILTINS = new Set([
  'assert',
  'async_hooks',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'constants',
  'crypto',
  'dgram',
  'diagnostics_channel',
  'dns',
  'domain',
  'events',
  'fs',
  'http',
  'http2',
  'https',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'punycode',
  'querystring',
  'readline',
  'repl',
  'stream',
  'string_decoder',
  'timers',
  'tls',
  'trace_events',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'wasi',
  'worker_threads',
  'zlib',
])

function matchesPackage(specifier: string, allowed: string): boolean {
  return specifier === allowed || specifier.startsWith(`${allowed}/`)
}

function walkSourceFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  entries.sort()
  for (const name of entries) {
    if (name === 'node_modules' || name === 'dist' || name === 'coverage' || name.startsWith('.')) continue
    const abs = join(dir, name)
    let st
    try {
      st = statSync(abs)
    } catch {
      continue
    }
    if (st.isDirectory()) walkSourceFiles(abs, out)
    else if (st.isFile() && SOURCE_EXTENSIONS.some((ext) => name.endsWith(ext))) out.push(abs)
  }
}

export function collectSourceFiles(root: string): string[] {
  const out: string[] = []
  const packagesDir = join(root, 'packages')
  if (existsSync(packagesDir)) {
    for (const pkg of readdirSync(packagesDir).sort()) {
      const src = join(packagesDir, pkg, 'src')
      if (existsSync(src)) walkSourceFiles(src, out)
    }
  }
  const appsDir = join(root, 'apps')
  if (existsSync(appsDir)) {
    for (const app of readdirSync(appsDir).sort()) {
      const src = join(appsDir, app, 'src')
      if (existsSync(src)) walkSourceFiles(src, out)
    }
  }
  return out
}

interface ImportRef {
  specifier: string
  line: number
  typeOnly: boolean
}

/** 用 TypeScript AST 提取 import/export-from/动态 import/require，注释与字符串中的伪 import 不会被误判。 */
export function parseImports(fileName: string, text: string): ImportRef[] {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind)
  const refs: ImportRef[] = []
  const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
  const add = (specifier: string, node: ts.Node, typeOnly = false): void => {
    refs.push({ specifier, line: lineOf(node), typeOnly })
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      add(node.moduleSpecifier.text, node, node.importClause?.isTypeOnly === true)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      add(node.moduleSpecifier.text, node, node.isTypeOnly)
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const expr = node.moduleReference.expression
      if (ts.isStringLiteral(expr)) add(expr.text, node, node.isTypeOnly)
    } else if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteral(node.arguments[0]!)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      if (isDynamicImport || isRequire) add(node.arguments[0]!.text, node)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return refs
}

interface SourceLocation {
  area: 'package' | 'app'
  /** 包名或应用名（server / web ...）。 */
  name: string
}

function locateSource(rel: string): SourceLocation | null {
  const parts = rel.split('/')
  if (parts[0] === 'packages' && parts.length >= 3 && parts[2] === 'src') return { area: 'package', name: parts[1]! }
  if (parts[0] === 'apps' && parts.length >= 3 && parts[2] === 'src') return { area: 'app', name: parts[1]! }
  return null
}

/** 将相对路径解析到仓库内并归一到 POSIX；返回相对 root 的路径，越出 root 时为 null。 */
function resolveRelative(root: string, fromRel: string, specifier: string): string | null {
  const abs = resolve(root, dirname(fromRel), specifier)
  const rel = toPosix(relative(root, abs))
  if (rel === '' || rel.startsWith('..') || rel.startsWith('/')) return null
  return rel
}

/** 判断某个仓库内路径属于哪个包/应用区域。 */
function locateTarget(rel: string): { kind: 'package' | 'app'; name: string; area: 'src' | 'tests' | 'other' } | null {
  const parts = rel.split('/')
  if (parts[0] === 'packages' && parts.length >= 3) {
    const area = parts[2] === 'src' ? 'src' : parts[2] === 'tests' ? 'tests' : 'other'
    return { kind: 'package', name: parts[1]!, area }
  }
  if (parts[0] === 'apps' && parts.length >= 3) {
    const area = parts[2] === 'src' ? 'src' : parts[2] === 'tests' ? 'tests' : 'other'
    return { kind: 'app', name: parts[1]!, area }
  }
  return null
}

function isPackageDir(root: string, name: string): boolean {
  return existsSync(join(root, 'packages', name, 'src'))
}

function frameworkHint(lib: string): string {
  if (lib === 'fastify') return 'HTTP 框架只能出现在 apps/server；领域/能力包应通过端口与纯函数协作'
  if (lib === 'react' || lib === 'react-dom') return 'React 只能出现在 apps/web；能力包不得依赖浏览器渲染'
  if (DATABASE_DRIVERS.includes(lib)) return 'SQLite/Drizzle 只能出现在 packages/storage；其他包通过端口读取'
  return '按 CONTRIBUTING.md 的“分层与包边界”改为从公开出口或注入端口调用'
}

/**
 * 执行边界检查。`root` 默认当前工作目录。
 * 夹具目录只需包含 `packages/<name>/src/**` 与/或 `apps/<app>/src/**`。
 */
export function checkBoundaries(options: BoundaryCheckOptions = {}): BoundaryCheckResult {
  const root = resolve(options.root ?? process.cwd())
  const files = collectSourceFiles(root)
  const errors: BoundaryError[] = []
  const graphSets = new Map<string, Set<string>>()

  const addError = (file: string, line: number, rule: string, message: string, hint: string): void => {
    errors.push({ file, line, rule, message, hint })
  }
  const addGraphEdge = (from: string, to: string): void => {
    if (!graphSets.has(from)) graphSets.set(from, new Set())
    graphSets.get(from)!.add(to)
  }

  for (const abs of files) {
    const rel = toPosix(relative(root, abs))
    const fromLoc = locateSource(rel)
    if (!fromLoc) continue
    let text: string
    try {
      text = readFileSync(abs, 'utf8')
    } catch (err) {
      addError(rel, 1, 'read', `无法读取源码：${(err as Error).message}`, '检查文件权限后重试')
      continue
    }
    const refs = parseImports(abs, text)
    for (const ref of refs) {
      const { specifier, line } = ref
      const where = `${fromLoc.area === 'package' ? `packages/${fromLoc.name}` : `apps/${fromLoc.name}`}`

      // ── 1) 工作区包导入：@se-workflow/* ──────────────────────────────────
      if (specifier.startsWith('@se-workflow/')) {
        const rest = specifier.slice('@se-workflow/'.length)
        const segs = rest.split('/').filter((s) => s.length > 0)
        const targetName = segs[0] ?? ''
        const subPath = segs.slice(1).join('/')

        if (subPath.length > 0) {
          if (segs.includes('tests')) {
            addError(rel, line, 'deep-import', `禁止导入其他包的测试资源：${specifier}`, '测试资源不能进入生产源码；把需要的夹具放回本包 tests/ 或改用公开契约')
          } else {
            addError(
              rel,
              line,
              'deep-import',
              `跨包深路径导入：${specifier}；只能从包公开出口 @se-workflow/${targetName}（src/index.ts）导入`,
              `改为从 @se-workflow/${targetName} 导入公开导出；不要引用其他包的 src/ 内部文件`,
            )
          }
          continue
        }

        // 目标归属
        const targetIsApp = targetName === 'server'
        const targetPkgKnown = !targetIsApp && isPackageDir(root, targetName)

        // 包不得引用应用入口
        if (fromLoc.area === 'package' && targetIsApp) {
          addError(rel, line, 'layer', `能力包不得导入应用入口 ${specifier}`, '依赖方向应为 apps → packages；把共享逻辑下沉到能力包公开出口')
          continue
        }

        // 循环依赖图只统计 packages/*/src → packages
        if (fromLoc.area === 'package' && targetPkgKnown && targetName !== fromLoc.name) {
          addGraphEdge(fromLoc.name, targetName)
        }

        if (fromLoc.area === 'app') {
          if (fromLoc.name === 'web') {
            if (targetName !== 'contracts') {
              addError(
                rel,
                line,
                'web-boundary',
                `apps/web 只允许导入 @se-workflow/contracts，禁止导入 ${specifier}`,
                '浏览器端不得依赖服务器、存储、工作流等内部包；改用 contracts 的公开类型与 API 约定',
              )
            }
          }
          // apps/server：允许全部 @se-workflow/*（深路径与 tests 已在上面拦截）
          continue
        }

        // 以下是 packages/*/src 的 @se-workflow 规则
        const from = fromLoc.name

        if (from === 'contracts') {
          addError(
            rel,
            line,
            'contracts-boundary',
            `contracts 禁止导入其他工作区包：${specifier}`,
            'contracts 只允许纯 TypeScript 与 zod，不得依赖其他 @se-workflow/* 包',
          )
          continue
        }

        if (from === 'observability') {
          if (targetName !== 'contracts') {
            addError(rel, line, 'observability-boundary', `observability 只允许依赖 contracts、tslog 与 Node 内置模块，禁止导入 ${specifier}`, '把观测实现依赖收敛到 contracts/tslog；其他能力通过端口注入')
          }
          continue
        }

        if (LOW_LEVEL_PACKAGES.has(from)) {
          if (targetName !== 'contracts') {
            const mutual = (from === 'core' && targetName === 'context') || (from === 'context' && targetName === 'core')
            addError(
              rel,
              line,
              'layer',
              mutual
                ? `${from} 与 ${targetName} 不得互相导入（core/context 互导禁止）`
                : `分层规则：${from} 只允许依赖 @se-workflow/contracts，禁止导入 ${specifier}`,
              `${from} 属于低层能力包，依赖方向应指向 contracts；业务编排放到 workflow/team 或 apps/server`,
            )
          }
          continue
        }

        if (from === 'history' && READ_ONLY_HISTORY_FORBIDDEN.includes(targetName)) {
          addError(
            rel,
            line,
            'history-readonly',
            `history 只读：不得导入 @se-workflow/${targetName} 的写/执行实现`,
            '历史查询只做只读投影与查询；通过 contracts 的只读端口取数据，不触发工具、模型、审批或目录读取',
          )
          continue
        }

        if (from === 'storage' && STORAGE_FORBIDDEN_PACKAGES.includes(targetName)) {
          addError(
            rel,
            line,
            'storage-boundary',
            `storage 不得导入 @se-workflow/${targetName}（存储层只依赖 contracts 与数据库驱动）`,
            '把业务状态机/调度逻辑留在 workflow/team；storage 只做持久化与事务',
          )
          continue
        }

        // 其他情况（workflow/team/interaction/tools/workspace/test-support 等）允许依赖其他能力包，
        // 但仍受公开出口、tests 与循环依赖约束。
        continue
      }

      // ── 2) 相对路径导入 ─────────────────────────────────────────────────
      if (specifier.startsWith('.') || specifier.startsWith('/')) {
        const targetRel = resolveRelative(root, rel, specifier)
        if (targetRel === null) {
          addError(
            rel,
            line,
            'relative-outside',
            `相对导入越出仓库范围：${specifier}`,
            '只允许引用本包/本应用 src 内的文件，跨包请使用 @se-workflow/<pkg> 公开出口',
          )
          continue
        }
        const targetLoc = locateTarget(targetRel)
        if (targetLoc === null) {
          addError(
            rel,
            line,
            'relative-outside',
            `源码不得通过相对路径引用仓库其他位置：${targetRel}`,
            '共享代码请放到 packages 的公开出口；测试夹具放在本包 tests/',
          )
          continue
        }
        // 引用其他包/应用的 src 或任意 tests 都禁止
        if (targetLoc.kind === 'package' && targetLoc.area === 'tests') {
          addError(
            rel,
            line,
            'tests-import',
            `禁止导入测试资源：${targetRel}`,
            '生产源码不得引用 tests/；测试夹具请留在测试文件内',
          )
          continue
        }
        if (targetLoc.area === 'tests') {
          addError(rel, line, 'tests-import', `生产源码不得导入 tests/：${targetRel}`, '把测试辅助代码移到 tests/ 之外或改为测试内联')
          continue
        }
        if (targetLoc.area === 'other') {
          // 例如 packages/x/package.json 或根目录脚本：不属于 src 公开出口
          addError(
            rel,
            line,
            'deep-import',
            `跨包只能从公开出口导入：相对路径指向 ${targetRel}，不在 src/ 内`,
            '改为从 @se-workflow/<pkg> 导入；包元数据/脚本不是可导入模块',
          )
          continue
        }
        if (targetLoc.kind !== fromLoc.area || targetLoc.name !== fromLoc.name) {
          addError(
            rel,
            line,
            'deep-import',
            `跨包深路径导入：${specifier} → ${targetRel}；只能从 @se-workflow/${targetLoc.name} 的公开出口导入`,
            `改为 import ... from '@se-workflow/${targetLoc.name}'；不要通过相对路径引用其他包 ${targetLoc.kind === 'package' ? 'src' : '应用'} 内部文件`,
          )
          continue
        }
        // 引用本包/本应用其他文件：若指向其他包 src 的路径已在上面拦截；循环图统计：
        if (fromLoc.area === 'package' && targetLoc.kind === 'package' && targetLoc.name !== fromLoc.name) {
          addGraphEdge(fromLoc.name, targetLoc.name)
        }
        continue
      }

      // ── 3) 裸模块（第三方 / Node 内置）─────────────────────────────────
      const rootPkg = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!
      const builtin = isNodeBuiltin(specifier)

      if (fromLoc.area === 'app') {
        if (fromLoc.name === 'web') {
          const allowed = WEB_ALLOWED_EXTERNALS.some((p) => matchesPackage(specifier, p)) || matchesPackage(specifier, '@se-workflow/contracts')
          if (!allowed) {
            let message: string
            if (builtin) message = `apps/web 禁止导入 Node 内置模块：${specifier}`
            else message = `apps/web 禁止导入浏览器边界清单外的依赖：${specifier}`
            addError(
              rel,
              line,
              'web-boundary',
              message,
              '浏览器允许清单：@se-workflow/contracts、react/react-dom、@xyflow/react、@tanstack/react-query、zustand、react-markdown、remark-gfm、lucide-react；Node 内置与其他 @se-workflow/* 一律禁止',
            )
          }
          continue
        }
        // apps/server：可导入 fastify 等，但不应依赖 React/前端渲染
        if (rootPkg === 'react' || rootPkg === 'react-dom') {
          addError(rel, line, 'server-boundary', `apps/server 不得导入 ${specifier}`, '服务端只做装配与 HTTP/SSE；前端渲染属于 apps/web')
        }
        continue
      }

      // packages/*/src 的裸模块规则
      const from = fromLoc.name

      if (from === 'contracts') {
        if (!CONTRACTS_ALLOWED_EXTERNALS.some((p) => matchesPackage(specifier, p))) {
          let message: string
          if (builtin) message = `contracts 禁止导入 Node 内置模块：${specifier}`
          else if (rootPkg === 'react' || rootPkg === 'react-dom' || rootPkg === 'fastify' || rootPkg === 'better-sqlite3' || rootPkg === 'drizzle-orm') {
            message = `contracts 禁止导入 ${specifier}（只允许纯 TypeScript 与 zod）`
          } else {
            message = `contracts 只允许纯 TypeScript 与 zod，禁止导入 ${specifier}`
          }
          addError(rel, line, 'contracts-boundary', message, 'contracts 必须可同时运行在浏览器与 Node；只用纯类型、Schema 与相对导入')
        }
        continue
      }

      if (from === 'observability') {
        const allowed = OBSERVABILITY_ALLOWED_EXTERNALS.some((p) => matchesPackage(specifier, p)) || builtin
        if (!allowed) {
          addError(
            rel,
            line,
            'observability-boundary',
            `observability 只允许依赖 contracts、tslog 与 Node 内置模块，禁止导入 ${specifier}`,
            '日志/诊断实现只依赖 contracts 的脱敏工具、tslog 与 Node 内置模块',
          )
        }
        continue
      }

      // 任何能力包都不得导入前端/HTTP 框架；数据库驱动仅 storage 可导入
      if (PACKAGE_FORBIDDEN_FRAMEWORK.includes(rootPkg) || (rootPkg === '@fastify' && specifier.startsWith('@fastify/'))) {
        addError(
          rel,
          line,
          'package-framework',
          `能力包 ${where} 不得导入 ${specifier}`,
          frameworkHint(rootPkg === '@fastify' ? 'fastify' : rootPkg),
        )
        continue
      }
      if (DATABASE_DRIVERS.includes(rootPkg) && from !== 'storage') {
        addError(
          rel,
          line,
          'package-database',
          `能力包 ${where} 不得导入数据库驱动 ${specifier}（仅 packages/storage 可导入）`,
          frameworkHint(rootPkg),
        )
        continue
      }
      // 其他第三方/Node 内置依赖：workflow/team/interaction 等纯逻辑包允许 Node 内置（如 node:crypto），
      // 但不得借此引入上述框架或数据库；未列出的第三方依赖由包自身 package.json 约束。
      continue
    }
  }

  // ── 4) 循环依赖检测（包级 import 图）────────────────────────────────────
  const graph: Record<string, string[]> = {}
  const allNodes = new Set<string>()
  for (const [from, tos] of graphSets) {
    graph[from] = [...tos].sort()
    allNodes.add(from)
    for (const to of tos) allNodes.add(to)
  }
  for (const pkg of readdirSync(join(root, 'packages')).sort()) {
    if (existsSync(join(root, 'packages', pkg, 'src'))) allNodes.add(pkg)
  }
  const sortedNodes = [...allNodes].sort()
  const cycles: string[][] = []
  const seenCycles = new Set<string>()
  const state = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []

  const recordCycle = (cycle: string[]): void => {
    // 规范化：从字典序最小的节点开始，便于稳定输出与去重
    let minIdx = 0
    for (let i = 1; i < cycle.length - 1; i++) if (cycle[i]! < cycle[minIdx]!) minIdx = i
    const rotated = [...cycle.slice(minIdx, cycle.length - 1), ...cycle.slice(0, minIdx), cycle[minIdx]!]
    const key = rotated.join('→')
    if (seenCycles.has(key)) return
    seenCycles.add(key)
    cycles.push(rotated)
  }

  const dfs = (node: string): void => {
    state.set(node, 1)
    stack.push(node)
    for (const next of graph[node] ?? []) {
      const s = state.get(next) ?? 0
      if (s === 0) dfs(next)
      else if (s === 1) {
        const idx = stack.indexOf(next)
        if (idx >= 0) recordCycle([...stack.slice(idx), next])
      }
    }
    stack.pop()
    state.set(node, 2)
  }
  for (const node of sortedNodes) if ((state.get(node) ?? 0) === 0) dfs(node)

  for (const cycle of cycles) {
    errors.push({
      file: '',
      line: 0,
      rule: 'cycle',
      message: `循环依赖：${cycle.join(' → ')}`,
      hint: '把共享类型/端口下沉到 contracts，或通过注入端口打破回边；必要时用 import type 只保留类型依赖（类型导入同样计入边界与环检测）',
    })
  }

  // 排序：文件/行错误在前，循环依赖在最后；文件内按行号
  errors.sort((a, b) => {
    if (a.rule === 'cycle' && b.rule !== 'cycle') return 1
    if (b.rule === 'cycle' && a.rule !== 'cycle') return -1
    if (a.file !== b.file) return a.file < b.file ? -1 : 1
    return a.line - b.line
  })

  return { root, filesChecked: files.length, errors, graph, cycles }
}

export function formatBoundaryResult(result: BoundaryCheckResult): string {
  const lines: string[] = []
  for (const e of result.errors) {
    if (e.rule === 'cycle') {
      lines.push(`✗ ${e.message}`)
      lines.push(`  修复提示：${e.hint}`)
    } else {
      lines.push(`✗ ${e.file}:${e.line}  ${e.message}`)
      lines.push(`  修复提示：${e.hint}`)
    }
  }
  lines.push(`检查了 ${result.filesChecked} 个文件，错误数 ${result.errors.length}`)
  if (result.errors.length === 0) lines.push('✓ 包边界与循环依赖检查通过')
  return lines.join('\n')
}

function parseArgs(argv: string[]): { root?: string; help: boolean } {
  let root: string | undefined
  let help = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--help' || arg === '-h') help = true
    else if (arg === '--root') root = argv[++i]
    else if (arg.startsWith('--root=')) root = arg.slice('--root='.length)
  }
  return { root, help }
}

const USAGE = `用法：tsx scripts/check-boundaries.ts [--root <dir>]

静态检查 packages/*/src 与 apps/*/src 的 import（含 import type / export-from / 动态 import / require），
按 CONTRIBUTING.md 的“分层与包边界”报告文件:行与修复提示，并检测包级循环依赖。
默认以当前工作目录为仓库根；--root 用于测试夹具。`

function main(): void {
  const { root, help } = parseArgs(process.argv.slice(2))
  if (help) {
    console.log(USAGE)
    return
  }
  const result = checkBoundaries({ root })
  console.log(formatBoundaryResult(result))
  if (result.errors.length > 0) process.exitCode = 1
}

const isDirectRun = (() => {
  try {
    return process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isDirectRun) main()

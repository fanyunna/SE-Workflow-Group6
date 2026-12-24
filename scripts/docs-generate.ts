#!/usr/bin/env tsx
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import {
  EVENT_DEFS,
  EVENT_DEF_MAP,
  EVENT_FAMILIES,
  TOOL_INPUT_SCHEMAS,
  type EventKind,
} from '../packages/contracts/src/index.js'
import { TOOL_NAMES, TOOL_REGISTRY } from '../packages/tools/src/index.js'
import { MIGRATIONS, openStore } from '../packages/storage/src/index.js'

/**
 * 生成 `docs/reference/generated/` 下的四个参考目录（`pnpm docs:generate`）。
 *
 * 来源（只读可信源码声明，不伪造）：
 * - tools.md       ← `@se-workflow/tools` 的 `TOOL_REGISTRY`/`TOOL_NAMES` 与 `@se-workflow/contracts` 的 `TOOL_INPUT_SCHEMAS`
 * - events.md      ← `@se-workflow/contracts` 的 `EVENT_DEFS`/`EVENT_DEF_MAP`
 * - config.md      ← 在 node:os 临时数据目录 `openStore` 读取 `listSettings()`/`listProviders()`/`listModels()`
 * - persistence.md ← `@se-workflow/storage` 的 `MIGRATIONS`（建表与索引 SQL）；用途说明取自
 *                    `docs/reference/persistence.md` 的逻辑表目录与「迁移表补充说明」
 *
 * 约定：
 * - 输出固定排序、无时间戳、无本机绝对路径；每个文件末尾注明来源、再生成命令与“请勿手工编辑”。
 * - 写前先计算，内容未变不写；`--check` 只比较不写，存在差异/缺文件/多余生成文件时非零退出。
 * - `--root <dir>` 指定生成输出/比较根目录（默认当前仓库）；源码始终来自本脚本所在仓库。
 * - 核心函数均导出，供 `scripts/docs-check.ts` 与测试直接 import。
 */

export const GENERATED_FILENAMES = ['config.md', 'events.md', 'persistence.md', 'tools.md'] as const
export type GeneratedFilename = (typeof GENERATED_FILENAMES)[number]
/** 生成目录相对仓库根的路径。 */
export const GENERATED_DIR = 'docs/reference/generated'

/** 本脚本所在仓库根目录（源码来源）。 */
export const SOURCE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const REGENERATE_COMMAND = 'pnpm docs:generate'
const FOOTER_SUFFIX = `再生成命令：${REGENERATE_COMMAND}；请勿手工编辑。`
const BREADCRUMB = '[文档首页](../../../README.md)　/　[完整目录](../../README.md)　/　reference'

export interface GeneratedDoc {
  name: GeneratedFilename
  content: string
}

export type GeneratedDocs = Record<GeneratedFilename, string>

// ─────────────────────────────────────────────────────────────────────────────
// 通用 Markdown 辅助
// ─────────────────────────────────────────────────────────────────────────────

function cell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim()
}

function code(value: string): string {
  return `\`${value.replace(/`/g, '')}\``
}

function frontMatter(title: string, summary: string): string {
  return ['---', `title: ${JSON.stringify(title)}`, 'kind: reference', 'status: implemented', `summary: ${JSON.stringify(summary)}`, 'generated: true', '---'].join('\n')
}

function docHeader(title: string, summary: string, intro: string[]): string {
  return [frontMatter(title, summary), '', BREADCRUMB, '', `# ${title}`, '', ...intro, ''].join('\n')
}

function docFooter(sources: string): string {
  return ['---', '', `来源：${sources}；${FOOTER_SUFFIX}`, ''].join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────
// JSON Schema 辅助（工具与事件共用）
// ─────────────────────────────────────────────────────────────────────────────

export interface JsonSchema {
  type?: string | string[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  enum?: unknown[]
  const?: unknown
  anyOf?: JsonSchema[]
  oneOf?: JsonSchema[]
  description?: string
  additionalProperties?: boolean | JsonSchema
  propertyNames?: JsonSchema
  [key: string]: unknown
}

function toJsonSchema(schema: z.ZodType): JsonSchema {
  return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema
}

function literal(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  return JSON.stringify(value) ?? 'undefined'
}

/** 将 JSON Schema 渲染成适合表格单元格的简短类型标签（嵌套对象展开一层字段名）。 */
export function schemaTypeLabel(schema: JsonSchema | undefined, depth = 0): string {
  if (!schema || typeof schema !== 'object') return 'unknown'
  if (schema.const !== undefined) return `常量 ${literal(schema.const)}`
  if (Array.isArray(schema.enum)) return schema.enum.map((v) => literal(v)).join(' | ')
  if (Array.isArray(schema.anyOf)) return schema.anyOf.map((s) => schemaTypeLabel(s, depth)).join(' | ')
  if (Array.isArray(schema.oneOf)) return schema.oneOf.map((s) => schemaTypeLabel(s, depth)).join(' | ')
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : []
  if (types.length > 0) {
    return types
      .map((t) => {
        if (t === 'array') return `${schemaTypeLabel(schema.items, depth + 1)}[]`
        if (t === 'object') {
          if (schema.properties && Object.keys(schema.properties).length > 0 && depth < 2) {
            const keys = Object.keys(schema.properties)
            return `object{${keys.join(', ')}}`
          }
          if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
            const extra = schemaTypeLabel(schema.additionalProperties, depth + 1)
            return extra === 'unknown' ? 'Record<string, unknown>' : `Record<string, ${extra}>`
          }
          return 'object'
        }
        return t
      })
      .join(' | ')
  }
  if (schema.properties) return 'object'
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    const extra = schemaTypeLabel(schema.additionalProperties, depth + 1)
    return extra === 'unknown' ? 'Record<string, unknown>' : `Record<string, ${extra}>`
  }
  return 'unknown'
}

/** 从对象 Schema 生成字段表（按字段名排序）。 */
export function fieldTable(schema: z.ZodType): string {
  const js = toJsonSchema(schema)
  const properties = js.properties ?? {}
  const names = Object.keys(properties).sort()
  if (names.length === 0) return '_无字段（空对象）_'
  const required = new Set(js.required ?? [])
  const rows = ['| 字段 | 类型 | 必填 | 说明 |', '|---|---|---|---|']
  for (const name of names) {
    const prop = properties[name]!
    rows.push(
      `| ${code(name)} | ${cell(schemaTypeLabel(prop))} | ${required.has(name) ? '是' : '否'} | ${cell(prop.description ?? '—')} |`,
    )
  }
  return rows.join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────
// tools.md
// ─────────────────────────────────────────────────────────────────────────────

function listOrStar(value: string[] | '*', starLabel: string): string {
  if (value === '*') return `*（${starLabel}）`
  return value.map((v) => code(v)).join('、')
}

export function renderToolsDoc(): string {
  const names = [...TOOL_NAMES].sort()
  const overview: string[] = ['| 名称 | 标题 | 类别 | 允许岗位 | 允许阶段 |', '|---|---|---|---|---|']
  const sections: string[] = []
  for (const name of names) {
    const meta = TOOL_REGISTRY[name]
    if (!meta) throw new Error(`TOOL_REGISTRY 缺少工具 ${name} 的元数据`)
    const schema = TOOL_INPUT_SCHEMAS[name]
    if (!schema) throw new Error(`TOOL_INPUT_SCHEMAS 缺少工具 ${name} 的参数 Schema`)
    const roleText = listOrStar(meta.roles, '全部岗位')
    const phaseText = listOrStar(meta.phases, '全部阶段')
    overview.push(`| ${code(name)} | ${cell(meta.title)} | ${code(meta.category)} | ${cell(roleText)} | ${cell(phaseText)} |`)

    const lines: string[] = [`### ${code(name)} · ${meta.title}`, '']
    lines.push(`- 名称：${code(name)}`)
    lines.push(`- 标题：${meta.title}`)
    lines.push(`- 类别：${code(meta.category)}`)
    lines.push(`- 允许岗位：${roleText}`)
    lines.push(`- 允许阶段：${phaseText}`)
    if (meta.phaseRoles && Object.keys(meta.phaseRoles).length > 0) {
      const phaseRoles = Object.keys(meta.phaseRoles)
        .sort()
        .map((phase) => `${code(phase)} → ${(meta.phaseRoles![phase as keyof typeof meta.phaseRoles] ?? []).map((r) => code(r)).join('、')}`)
        .join('；')
      lines.push(`- 分阶段岗位（覆盖“允许岗位”）：${phaseRoles}`)
    }
    lines.push(`- 说明：${meta.description}`)
    lines.push(`- 补充说明：${meta.detail}`)
    lines.push('')
    lines.push('参数 JSON Schema（来自 `TOOL_INPUT_SCHEMAS`，`z.toJSONSchema(schema, { io: "input" })`）：')
    lines.push('')
    lines.push('```json')
    lines.push(JSON.stringify(toJsonSchema(schema), null, 2))
    lines.push('```')
    lines.push('')
    sections.push(lines.join('\n'))
  }

  return [
    docHeader('工具目录（生成）', '由工具注册表与参数 Schema 自动生成的工具目录，含角色/阶段授权与参数 JSON Schema；请勿手工编辑。', [
      '> 本文件由 `pnpm docs:generate` 从可信源码声明生成，请勿手工编辑。',
      '',
      `共 ${names.length} 个工具，按名称排序。允许岗位/阶段取自 \`TOOL_REGISTRY\`；参数 JSON Schema 取自 \`TOOL_INPUT_SCHEMAS\`（输入视角）。`,
      '',
      '手写说明与审批约定见 [工具目录、授权与审批约定](../tools.md)。',
    ]),
    '## 工具总览',
    '',
    ...overview,
    '',
    '## 工具明细',
    '',
    ...sections,
    docFooter('`packages/tools/src/registry.ts`（`TOOL_REGISTRY`、`TOOL_NAMES`）与 `packages/contracts/src/domain/actions.ts`（`TOOL_INPUT_SCHEMAS`）'),
  ].join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────
// events.md
// ─────────────────────────────────────────────────────────────────────────────

const FAMILY_LABELS: Record<string, string> = {
  run: '运行',
  baseline: '基线',
  node: '节点与尝试',
  agent: 'Agent 与角色',
  message: '消息',
  tool: '工具调用',
  meeting: '会议与讨论',
  interaction: '人工交互',
  artifact: '产物与版本',
  review: '审查',
  task: '任务与信箱',
  approval: '审批',
  command: '命令执行',
  changes: '变更集',
  delivery: '交付',
  context: '上下文压缩',
  usage: '用量',
}

export function renderEventsDoc(): string {
  const defs = [...EVENT_DEFS].sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0))
  const familyCounts = new Map<string, number>()
  for (const def of defs) familyCounts.set(def.family, (familyCounts.get(def.family) ?? 0) + 1)

  const overview = ['| family | 含义 | 事件数 |', '|---|---|---|']
  for (const family of EVENT_FAMILIES) {
    overview.push(`| ${code(family)} | ${FAMILY_LABELS[family] ?? '—'} | ${familyCounts.get(family) ?? 0} |`)
  }

  const sections: string[] = []
  for (const family of EVENT_FAMILIES) {
    const familyDefs = defs.filter((d) => d.family === family)
    if (familyDefs.length === 0) continue
    const lines: string[] = [`## ${family}（${FAMILY_LABELS[family] ?? family}）`, '']
    for (const def of familyDefs) {
      const mapped = (EVENT_DEF_MAP as Record<string, { payload: z.ZodType }>)[def.kind as EventKind]
      const payload = mapped?.payload ?? def.payload
      lines.push(`### ${code(def.kind)}`, '')
      lines.push(`说明：${def.description}`, '')
      lines.push(fieldTable(payload), '')
    }
    sections.push(lines.join('\n'))
  }

  return [
    docHeader('事件目录（生成）', '由事件声明自动生成的事件族、事件说明与 payload 字段表；请勿手工编辑。', [
      '> 本文件由 `pnpm docs:generate` 从可信源码声明生成，请勿手工编辑。',
      '',
      `共 ${defs.length} 个事件，按 family（\`EVENT_FAMILIES\` 顺序）与 kind 排序；payload 字段取自 \`EVENT_DEF_MAP[kind].payload\`（\`z.toJSONSchema\` 输入视角，按字段名排序）。`,
      '',
      '手写接口与事件示例见 [工作流工具参数与事件示例](../actions.md)、[本机 API 与 SSE 事件目录](../api.md)。',
    ]),
    '## 事件族总览',
    '',
    ...overview,
    '',
    ...sections,
    docFooter('`packages/contracts/src/domain/events.ts`（`EVENT_DEFS`/`EVENT_DEF_MAP`）'),
  ].join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────
// config.md
// ─────────────────────────────────────────────────────────────────────────────

/** 设置项说明（手写维护的小映射；未列出的键回退为语义说明）。 */
const SETTING_DESCRIPTIONS: Record<string, string> = {
  'workflow.activeLimit': '全应用活动运行名额上限；固定为 1，等待/暂停/恢复中的运行也占名额',
  'workflow.workspaceMode': '工作区写入模式；`shared` 表示执行者直接写入已绑定的 Git 根目录',
  'run.limits': '新运行默认限制，maxTopics 按每次议程计数，maxSubAgents 按整次运行累计的不同执行者计数',
  'discussion.maxRounds': '每个议题默认最大讨论轮数；启动前可调整，按题计数',
  'discussion.allowInterruption': '是否允许用户主动打断常规讨论；固定为 `false`，仅主持人提交裁决',
  'scheduler.maxWorkers': '执行阶段默认并发槽上限；实际并发还受依赖、负责人与写入范围冲突约束',
  'scheduler.replyReminderSec': '等待回复的提醒秒数；超时只提示协调者，不自动授权',
  'shell.policy': 'Shell 命令审批策略；默认 `ask` 逐条审批，`allow_all` 仅当前运行有效，重启/取消/结束复位',
  'shell.terminal': '默认命令解释器，auto 按平台选择 cmd 或 sh，新运行创建时固定',
  'shell.timeoutSec': '普通命令默认超时秒数；审批前显示实际值',
  'model.provider': '默认模型供应商 ID',
  'model.protocol': '默认模型协议（`chat_completions` 或 `responses`）',
  'model.id': '默认模型 ID',
  'model.effort': '旧版全局默认推理强度，新运行优先使用所选模型的档位（DeepSeek 为 low / high / max）',
  'context.triggerRatio': '触发摘要压缩的上下文预算占比',
  'context.retainRatio': '压缩时保留的近端上下文预算占比（必须小于触发比例）',
  'logging.level': '诊断日志级别；`debug` 仍需脱敏',
  'logging.retentionDays': '诊断日志默认保留天数（与运行历史分开）',
  'history.retention': '运行历史保留策略；首版长期保留，不自动清除',
  'history.pageSize': '运行历史列表每页条数（上限 100）',
  'history.timelinePageSize': '时间线按事件序号分页大小（上限 100）',
  'history.checkpointInterval': '每多少条事件（及阶段切换）建立历史视图检查点',
  'history.diffMaxBytes': '每个可审查文本文件每版保存的差异材料上限（字节）',
  'ui.autoFollow': '实时页是否自动跟随最新事件；用户回看历史或手动选择节点时暂停跟随',
}

/** configuration.md 中列出、但实现里不是 `settings` 表的固定行为/约定。 */
const FIXED_CONFIG_NOTES: Record<string, string> = {
  'proposals.count': '每批 1～3 个方案，由主持人按批决定，不作为持久化设置项',
  'documents.editable': '需求与设计全文固定只读（`false`），无编辑入口',
  'plan.requireConfirmation': '有效任务图生成 `task.md` 后直接派工（`false`），无用户确认步骤',
}

export interface ConfigDefaultsSnapshot {
  settings: Record<string, unknown>
  providers: Array<{
    providerId: string
    name: string
    baseUrl: string
    protocol: string
    credentialRef: string
    timeoutSec: number
    enabled: boolean
  }>
  models: Array<{
    modelId: string
    providerId: string
    window: number
    maxOutput: number
    thinking: boolean
    effort: string
    tools: boolean
    images: boolean
    cacheUsage: boolean
  }>
}

/**
 * 在 node:os 临时数据目录打开全新 store，读取种子默认设置、默认供应商与默认模型后关闭并清理。
 * 不写入仓库；不解析/展开 `credentialRef`。
 */
export function readConfigDefaults(): ConfigDefaultsSnapshot {
  const dataDir = mkdtempSync(join(tmpdir(), 'se-workflow-docs-'))
  let store: ReturnType<typeof openStore> | undefined
  try {
    store = openStore({ dataDir })
    const settings = store.listSettings()
    const providers = store
      .listProviders()
      .map((p) => ({
        providerId: p.providerId,
        name: p.name,
        baseUrl: p.baseUrl,
        protocol: p.protocol,
        credentialRef: p.credentialRef,
        timeoutSec: p.timeoutSec,
        enabled: p.enabled,
      }))
      .sort((a, b) => (a.providerId < b.providerId ? -1 : a.providerId > b.providerId ? 1 : 0))
    const models = store
      .listModels()
      .map((m) => ({
        modelId: m.modelId,
        providerId: m.providerId,
        window: m.window,
        maxOutput: m.maxOutput,
        thinking: m.thinking,
        effort: m.effort,
        tools: m.tools,
        images: m.images,
        cacheUsage: m.cacheUsage,
      }))
      .sort((a, b) => (a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0))
    return { settings, providers, models }
  } finally {
    try {
      store?.close()
    } catch {
      // ignore
    }
    rmSync(dataDir, { recursive: true, force: true })
  }
}

function formatSettingValue(value: unknown): string {
  if (typeof value === 'string') return code(JSON.stringify(value))
  if (value === null) return code('null')
  if (typeof value === 'object') return code(JSON.stringify(value))
  return code(String(value))
}

interface ConfigDocRow {
  key: string
  defaultValue: string
  note: string
}

/** 从 `docs/reference/configuration.md` 的配置表解析键（支持 `model.id / effort` 这类合并写法）。 */
export function parseConfigDoc(markdown: string): ConfigDocRow[] {
  const rows: ConfigDocRow[] = []
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue
    const cells = line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split(/(?<!\\)\|/)
      .map((c) => c.trim())
    if (cells.length < 3) continue
    const keyCell = cells[0]!.replace(/`/g, '')
    if (!/^[a-z][A-Za-z0-9.]*(?:\s*\/\s*[A-Za-z][A-Za-z0-9.]*)*$/.test(keyCell)) continue
    const tokens = keyCell.split('/').map((t) => t.trim())
    if (!tokens[0]!.includes('.')) continue
    const prefix = tokens[0]!.slice(0, tokens[0]!.lastIndexOf('.'))
    for (const token of tokens) {
      const key = token.includes('.') ? token : `${prefix}.${token}`
      rows.push({ key, defaultValue: cells[1]!, note: cells[2] ?? '' })
    }
  }
  return rows
}

export function renderConfigDoc(sourceRoot: string = SOURCE_ROOT): string {
  const snapshot = readConfigDefaults()
  const settings = snapshot.settings
  const keys = Object.keys(settings).sort()

  const settingsTable = ['| 设置项 | 默认值 | 说明 |', '|---|---|---|']
  for (const key of keys) {
    const value = settings[key]
    const desc = SETTING_DESCRIPTIONS[key] ?? '见 `docs/reference/configuration.md` 或设置项键名语义'
    settingsTable.push(`| ${code(key)} | ${formatSettingValue(value)} | ${cell(desc)} |`)
  }

  const providerTable = ['| providerId | 名称 | baseUrl | 协议 | 凭据引用（不展开） | 超时（秒） | 启用 |', '|---|---|---|---|---|---|---|']
  for (const p of snapshot.providers) {
    providerTable.push(
      `| ${code(p.providerId)} | ${cell(p.name)} | ${cell(p.baseUrl)} | ${code(p.protocol)} | ${cell(code(p.credentialRef))} | ${p.timeoutSec} | ${p.enabled ? '是' : '否'} |`,
    )
  }

  const modelTable = ['| modelId | providerId | 上下文窗口 | 最大输出 | thinking | 默认 effort | 工具调用 | 图片 | 缓存用量 |', '|---|---|---|---|---|---|---|---|---|']
  for (const m of snapshot.models) {
    modelTable.push(
      `| ${code(m.modelId)} | ${code(m.providerId)} | ${m.window} | ${m.maxOutput} | ${m.thinking ? '是' : '否'} | ${code(m.effort)} | ${m.tools ? '是' : '否'} | ${m.images ? '是' : '否'} | ${m.cacheUsage ? '是' : '否'} |`,
    )
  }

  const configPath = join(sourceRoot, 'docs/reference/configuration.md')
  const configRows = existsSync(configPath) ? parseConfigDoc(readFileSync(configPath, 'utf8')) : []
  const seen = new Set<string>()
  const uniqueRows = configRows.filter((r) => (seen.has(r.key) ? false : (seen.add(r.key), true)))
  const covered = uniqueRows.filter((r) => Object.prototype.hasOwnProperty.call(settings, r.key))
  const notCovered = uniqueRows.filter((r) => !Object.prototype.hasOwnProperty.call(settings, r.key))
  const docKeys = new Set(uniqueRows.map((r) => r.key))
  const settingsNotInDoc = keys.filter((k) => !docKeys.has(k))

  const coverageTable = ['| 配置键 | 文档默认 | 是否在 `settings` 中 | 说明 |', '|---|---|---|---|']
  for (const row of uniqueRows) {
    const inSettings = Object.prototype.hasOwnProperty.call(settings, row.key)
    const note = inSettings
      ? `默认值取自全新数据目录的 \`listSettings()\`；文档默认：${cell(row.defaultValue)}`
      : (FIXED_CONFIG_NOTES[row.key] ?? '未持久化为 `settings` 表项：属于固定行为或由请求/界面参数决定')
    coverageTable.push(`| ${code(row.key)} | ${cell(row.defaultValue)} | ${inSettings ? '是' : '否'} | ${note} |`)
  }

  return [
    docHeader('设置与默认值（生成）', '由全新数据目录的种子默认值与默认供应商/模型生成的配置参考；请勿手工编辑。', [
      '> 本文件由 `pnpm docs:generate` 从运行默认设置与默认供应商/模型声明生成，请勿手工编辑。',
      '',
      '生成方式：在 `node:os` 临时数据目录执行 `openStore({ dataDir })` 后读取 `listSettings()`、`listProviders()`、`listModels()`，生成结束即关闭并清理临时目录；不写入仓库，不解析或展开 `credentialRef`。',
      '',
      '手写的设置说明与变更规则见 [设置与默认行为](../configuration.md)。',
    ]),
    '## 设置默认值',
    '',
    `共 ${keys.length} 项，按设置键排序。`,
    '',
    ...settingsTable,
    '',
    '## 默认供应商',
    '',
    '`credentialRef` 仅显示引用字符串（不读取环境变量，不展开密钥）。',
    '',
    ...providerTable,
    '',
    '## 默认模型能力',
    '',
    ...modelTable,
    '',
    '## 与手写配置文档的覆盖对照',
    '',
    `\`docs/reference/configuration.md\` 的配置表共解析出 ${uniqueRows.length} 个配置键：${covered.length} 个由 \`settings\` 默认值覆盖，${notCovered.length} 个为固定行为/由请求决定的约定（未持久化为 \`settings\` 表项）。`,
    '',
    ...coverageTable,
    '',
    ...(settingsNotInDoc.length > 0
      ? [`> 注意：以下 \`settings\` 键未出现在 \`docs/reference/configuration.md\` 的配置表中：${settingsNotInDoc.map((k) => code(k)).join('、')}。请在配置文档中补充说明。`, '']
      : ['> `settings` 表中的全部键均已在 `docs/reference/configuration.md` 的配置表中出现。', '']),
    docFooter('`packages/storage/src/store.ts`（`Store.seedDefaults` 种子默认值）与 `docs/reference/configuration.md`（配置项对照）'),
  ].join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────
// persistence.md
// ─────────────────────────────────────────────────────────────────────────────

export interface ColumnDef {
  name: string
  type: string
  primaryKey: boolean
  notNull: boolean
  unique: boolean
  autoincrement: boolean
  default?: string
  references?: string
  check?: string
}

export interface IndexDef {
  name: string
  table: string
  columns: string[]
  unique: boolean
  where?: string
}

export interface TableDef {
  name: string
  columns: ColumnDef[]
  tableConstraints: string[]
  indexes: IndexDef[]
}

export interface MigrationCatalog {
  tables: TableDef[]
  indexes: IndexDef[]
  versions: Array<{ version: number; name: string }>
}

const TABLE_CONSTRAINT_START = /^(?:PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY|CONSTRAINT)\b/i

/** 去掉 SQL 字符串/注释并按顶层分号切分语句。 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = []
  let start = 0
  let depth = 0
  let quote: string | null = null
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!
    if (quote) {
      if (ch === quote) {
        if (sql[i + 1] === quote) i++
        else quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    else if (ch === ';' && depth === 0) {
      const stmt = sql.slice(start, i).trim()
      if (stmt.length > 0) statements.push(stmt)
      start = i + 1
    }
  }
  const tail = sql.slice(start).trim()
  if (tail.length > 0) statements.push(tail)
  return statements
}

/** 从 `open` 位置的左括号开始，找到配对的右括号下标（忽略字符串内的括号）。 */
function findMatchingParen(text: string, open: number): number {
  let depth = 0
  let quote: string | null = null
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!
    if (quote) {
      if (ch === quote) {
        if (text[i + 1] === quote) i++
        else quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/** 按顶层逗号切分（忽略括号内与字符串内的逗号）。 */
function splitTopLevel(text: string): string[] {
  const parts: string[] = []
  let start = 0
  let depth = 0
  let quote: string | null = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quote) {
      if (ch === quote) {
        if (text[i + 1] === quote) i++
        else quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = text.slice(start).trim()
  if (tail.length > 0) parts.push(tail)
  return parts
}

function normalizeSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function parseColumnDef(item: string): ColumnDef | null {
  const trimmed = normalizeSpace(item)
  const m = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z]+(?:\s*\([^)]*\))?)\s*(.*)$/.exec(trimmed)
  if (!m) return null
  const name = m[1]!
  const type = m[2]!.replace(/\s+/g, ' ')
  let rest = m[3] ?? ''
  const col: ColumnDef = {
    name,
    type,
    primaryKey: false,
    notNull: false,
    unique: false,
    autoincrement: false,
  }
  // CHECK (...) 需要平衡括号提取，先从 rest 中移除，避免误判内部关键字
  const checkMatch = /\bCHECK\s*\(/i.exec(rest)
  if (checkMatch) {
    const openIdx = rest.indexOf('(', checkMatch.index)
    const closeIdx = findMatchingParen(rest, openIdx)
    if (closeIdx > 0) {
      col.check = normalizeSpace(rest.slice(checkMatch.index, closeIdx + 1))
      rest = `${rest.slice(0, checkMatch.index)} ${rest.slice(closeIdx + 1)}`
    }
  }
  const defaultMatch = /\bDEFAULT\s+('(?:[^']|'')*'|[^\s,]+)/i.exec(rest)
  if (defaultMatch) {
    col.default = defaultMatch[1]!
    rest = `${rest.slice(0, defaultMatch.index)} ${rest.slice(defaultMatch.index + defaultMatch[0].length)}`
  }
  const refMatch = /\bREFERENCES\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/i.exec(rest)
  if (refMatch) {
    col.references = `${refMatch[1]}(${normalizeSpace(refMatch[2]!)})`
    rest = `${rest.slice(0, refMatch.index)} ${rest.slice(refMatch.index + refMatch[0].length)}`
  }
  col.primaryKey = /\bPRIMARY\s+KEY\b/i.test(rest)
  col.notNull = /\bNOT\s+NULL\b/i.test(rest)
  col.unique = /\bUNIQUE\b/i.test(rest)
  col.autoincrement = /\bAUTOINCREMENT\b/i.test(rest)
  return col
}

function parseCreateTable(stmt: string): TableDef | null {
  const m = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?([A-Za-z_][A-Za-z0-9_]*)[`"]?\s*\(/i.exec(stmt)
  if (!m) return null
  const openIdx = stmt.indexOf('(', m.index)
  const closeIdx = findMatchingParen(stmt, openIdx)
  if (closeIdx < 0) throw new Error(`无法解析建表语句的括号配对：${m[1]}`)
  const body = stmt.slice(openIdx + 1, closeIdx)
  const items = splitTopLevel(body)
  const columns: ColumnDef[] = []
  const tableConstraints: string[] = []
  for (const item of items) {
    const trimmed = item.trim()
    if (trimmed.length === 0) continue
    if (TABLE_CONSTRAINT_START.test(trimmed)) {
      tableConstraints.push(normalizeSpace(trimmed))
      continue
    }
    const col = parseColumnDef(trimmed)
    if (!col) throw new Error(`无法解析表 ${m[1]} 的列定义：${trimmed}`)
    columns.push(col)
  }
  return { name: m[1]!, columns, tableConstraints, indexes: [] }
}

function parseCreateIndex(stmt: string): IndexDef | null {
  const m = /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?([A-Za-z_][A-Za-z0-9_]*)[`"]?\s+ON\s+[`"]?([A-Za-z_][A-Za-z0-9_]*)[`"]?\s*\(/i.exec(stmt)
  if (!m) return null
  const unique = Boolean(m[1])
  const name = m[2]!
  const table = m[3]!
  const openIdx = stmt.indexOf('(', m.index)
  const closeIdx = findMatchingParen(stmt, openIdx)
  if (closeIdx < 0) throw new Error(`无法解析索引 ${name} 的括号配对`)
  const columns = splitTopLevel(stmt.slice(openIdx + 1, closeIdx)).map((c) => normalizeSpace(c))
  const rest = stmt.slice(closeIdx + 1).trim()
  const whereMatch = /^WHERE\s+([\s\S]+)$/i.exec(rest)
  const where = whereMatch ? normalizeSpace(whereMatch[1]!) : undefined
  return { name, table, columns, unique, ...(where ? { where } : {}) }
}

/** 解析迁移 SQL 列表为表/索引/版本目录（按表名、索引名排序，输出稳定）。 */
export function parseMigrations(migrations: ReadonlyArray<{ version: number; name: string; sql: string }> = MIGRATIONS): MigrationCatalog {
  const tableMap = new Map<string, TableDef>()
  let indexes: IndexDef[] = []
  for (const migration of migrations) {
    for (const stmt of splitSqlStatements(migration.sql)) {
      const table = parseCreateTable(stmt)
      if (table) {
        if (tableMap.has(table.name)) throw new Error(`迁移中出现重复表定义：${table.name}`)
        tableMap.set(table.name, table)
        continue
      }
      const drop = /^DROP\s+TABLE\s+([A-Za-z_][A-Za-z0-9_]*)$/i.exec(stmt)
      if (drop) {
        const name = drop[1]!
        if (!tableMap.delete(name)) throw new Error(`迁移中 DROP TABLE 引用了未知表：${name}`)
        indexes = indexes.filter((index) => index.table !== name)
        continue
      }
      const rename = /^ALTER\s+TABLE\s+([A-Za-z_][A-Za-z0-9_]*)\s+RENAME\s+TO\s+([A-Za-z_][A-Za-z0-9_]*)$/i.exec(stmt)
      if (rename) {
        const from = rename[1]!
        const to = rename[2]!
        const table = tableMap.get(from)
        if (!table) throw new Error(`迁移中 ALTER TABLE 引用了未知表：${from}`)
        if (tableMap.has(to)) throw new Error(`迁移中表重命名的目标已存在：${to}`)
        tableMap.delete(from)
        tableMap.set(to, { ...table, name: to })
        for (const index of indexes) {
          if (index.table === from) index.table = to
        }
        continue
      }
      const alter = /^ALTER\s+TABLE\s+([A-Za-z_][A-Za-z0-9_]*)\s+ADD\s+(?:COLUMN\s+)?(.+)$/is.exec(stmt)
      if (alter) {
        const table = tableMap.get(alter[1]!)
        if (!table) throw new Error(`迁移中 ALTER TABLE 引用了未知表：${alter[1]}`)
        const col = parseColumnDef(alter[2]!)
        if (!col) throw new Error(`迁移中无法解析 ADD COLUMN 列定义：${stmt}`)
        if (!table.columns.some((c) => c.name === col.name)) table.columns.push(col)
        continue
      }
      const index = parseCreateIndex(stmt)
      if (index) indexes.push(index)
    }
  }
  for (const index of indexes) {
    const table = tableMap.get(index.table)
    if (table) table.indexes.push(index)
  }
  for (const table of tableMap.values()) table.indexes.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const tables = [...tableMap.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  indexes.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return {
    tables,
    indexes,
    versions: migrations.map((m) => ({ version: m.version, name: m.name })).sort((a, b) => a.version - b.version),
  }
}

export interface PersistenceDocInfo {
  purposes: Map<string, string>
  /** 逻辑表目录中列出的表名。 */
  logicalTables: string[]
  /** 迁移表补充说明中列出的表名。 */
  supplementTables: string[]
}

/** 解析 `docs/reference/persistence.md` 的逻辑表目录与「迁移表补充说明」，供生成用途列与一致性检查共用。 */
export function parsePersistenceDoc(markdown: string): PersistenceDocInfo {
  const purposes = new Map<string, string>()
  const logicalTables: string[] = []
  const supplementTables: string[] = []
  let section: 'logical' | 'supplement' | null = null
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^(#{2,4})\s+(.*)$/.exec(line)
    if (heading) {
      const text = heading[2]!.trim()
      section = /逻辑表目录/.test(text) ? 'logical' : /迁移表补充/.test(text) ? 'supplement' : null
      continue
    }
    if (section === null) continue
    if (!line.trim().startsWith('|')) continue
    const cells = line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split(/(?<!\\)\|/)
      .map((c) => c.trim())
    if (cells.length < 2) continue
    if (/^:?-{2,}:?$/.test(cells[0]!.replace(/\s/g, ''))) continue
    if (cells[0] === '表组' || cells[0] === '表') continue
    if (section === 'logical') {
      const names = cells[0]!
        .split('/')
        .map((s) => s.trim())
        .filter((s) => /^[a-z_][a-z0-9_]*$/.test(s))
      const purpose = cells[2] ?? ''
      for (const name of names) {
        logicalTables.push(name)
        if (purpose && !purposes.has(name)) purposes.set(name, purpose)
      }
    } else {
      const name = cells[0]!.trim()
      if (/^[a-z_][a-z0-9_]*$/.test(name)) {
        supplementTables.push(name)
        const purpose = cells[1] ?? ''
        if (purpose && !purposes.has(name)) purposes.set(name, purpose)
      }
    }
  }
  return { purposes, logicalTables, supplementTables }
}

/** `schema_migrations` 由 `applyMigrations` 创建（不在 `MIGRATIONS` 的 SQL 内），这里按实现固定输出结构说明。 */
export const SCHEMA_MIGRATIONS_COLUMNS: ColumnDef[] = [
  { name: 'version', type: 'INTEGER', primaryKey: true, notNull: false, unique: false, autoincrement: false },
  { name: 'name', type: 'TEXT', primaryKey: false, notNull: true, unique: false, autoincrement: false },
  { name: 'checksum', type: 'TEXT', primaryKey: false, notNull: true, unique: false, autoincrement: false },
  { name: 'applied_at', type: 'TEXT', primaryKey: false, notNull: true, unique: false, autoincrement: false },
]

function renderColumnTable(columns: ColumnDef[]): string {
  const rows = ['| 列名 | 类型 | 约束 | 默认值 | 引用 |', '|---|---|---|---|---|']
  for (const c of columns) {
    const constraints: string[] = []
    if (c.primaryKey) constraints.push('PRIMARY KEY')
    if (c.notNull) constraints.push('NOT NULL')
    if (c.unique) constraints.push('UNIQUE')
    if (c.autoincrement) constraints.push('AUTOINCREMENT')
    if (c.check) constraints.push(c.check.replace(/\|/g, '\\|'))
    rows.push(
      `| ${code(c.name)} | ${code(c.type)} | ${constraints.length > 0 ? constraints.join('、') : '—'} | ${c.default !== undefined ? code(c.default) : '—'} | ${c.references ? code(c.references) : '—'} |`,
    )
  }
  return rows.join('\n')
}

function renderIndexTable(indexes: IndexDef[]): string {
  const rows = ['| 索引 | 列 | 唯一 | 条件（partial index） |', '|---|---|---|---|']
  for (const idx of indexes) {
    rows.push(`| ${code(idx.name)} | ${idx.columns.map((c) => code(c)).join('、')} | ${idx.unique ? '是' : '否'} | ${idx.where ? code(idx.where) : '—'} |`)
  }
  return rows.join('\n')
}

export function renderPersistenceDoc(catalog: MigrationCatalog, info: PersistenceDocInfo): string {
  const tableSections: string[] = []
  for (const table of catalog.tables) {
    const lines: string[] = [`### ${code(table.name)}`, '']
    lines.push(`用途：${info.purposes.get(table.name) ?? '见持久化文档（`docs/reference/persistence.md`）'}`, '')
    if (table.tableConstraints.length > 0) {
      lines.push(`表级约束：${table.tableConstraints.map((c) => code(c)).join('；')}`, '')
    }
    lines.push(renderColumnTable(table.columns), '')
    lines.push('索引：', '')
    lines.push(table.indexes.length > 0 ? renderIndexTable(table.indexes) : '_无显式索引_', '')
    tableSections.push(lines.join('\n'))
  }

  const versionTable = ['| 版本 | 名称 |', '|---|---|', ...catalog.versions.map((v) => `| ${v.version} | ${cell(v.name)} |`)]

  return [
    docHeader('数据库表结构与迁移目录（生成）', '由迁移 SQL 自动生成的表、列、约束、索引与迁移版本目录；请勿手工编辑。', [
      '> 本文件由 `pnpm docs:generate` 从 `MIGRATIONS` 的建表/索引 SQL 生成，请勿手工编辑。',
      '',
      '表结构以 `packages/storage/src/migrations.ts` 的实际 SQL 为准；用途说明取自 [SQLite、诊断日志和断点恢复](../persistence.md) 的逻辑表目录与「迁移表补充说明」。全文布局、恢复与留存策略仍以手写持久化文档为准。',
    ]),
    '## 迁移版本',
    '',
    ...versionTable,
    '',
    '`schema_migrations` 表由 `applyMigrations` 创建（不在 `MIGRATIONS` 的建表 SQL 内），记录已应用迁移：',
    '',
    renderColumnTable(SCHEMA_MIGRATIONS_COLUMNS),
    '',
    '## 表目录',
    '',
    `共 ${catalog.tables.length} 张业务表（按表名排序），另有 1 张迁移记录表 \`schema_migrations\`。`,
    '',
    ...tableSections,
    docFooter('`packages/storage/src/migrations.ts`（`MIGRATIONS`）与 `docs/reference/persistence.md`（用途说明）'),
  ].join('\n')
}

// ─────────────────────────────────────────────────────────────────────────────
// 聚合、写入与比较
// ─────────────────────────────────────────────────────────────────────────────

export interface GenerateDocsOptions {
  /** 源码仓库根（读取配置对照与持久化用途说明）；默认本脚本所在仓库。 */
  sourceRoot?: string
}

/** 纯计算：返回四个生成文件的完整内容（不写盘）。 */
export function generateDocs(options: GenerateDocsOptions = {}): GeneratedDocs {
  const sourceRoot = resolve(options.sourceRoot ?? SOURCE_ROOT)
  const persistenceDocPath = join(sourceRoot, 'docs/reference/persistence.md')
  const persistenceMd = existsSync(persistenceDocPath) ? readFileSync(persistenceDocPath, 'utf8') : ''
  const catalog = parseMigrations(MIGRATIONS)
  const info = parsePersistenceDoc(persistenceMd)
  return {
    'config.md': renderConfigDoc(sourceRoot),
    'events.md': renderEventsDoc(),
    'persistence.md': renderPersistenceDoc(catalog, info),
    'tools.md': renderToolsDoc(),
  }
}

export interface WriteGeneratedResult {
  targetDir: string
  written: string[]
  unchanged: string[]
}

/** 生成并写入 `<root>/docs/reference/generated/`；仅内容变化时写盘。 */
export function writeGeneratedDocs(options: { root?: string; sourceRoot?: string } = {}): WriteGeneratedResult {
  const root = resolve(options.root ?? SOURCE_ROOT)
  const docs = generateDocs({ sourceRoot: options.sourceRoot })
  const targetDir = join(root, GENERATED_DIR)
  mkdirSync(targetDir, { recursive: true })
  const written: string[] = []
  const unchanged: string[] = []
  for (const name of GENERATED_FILENAMES) {
    const path = join(targetDir, name)
    const next = docs[name]
    const prev = existsSync(path) ? readFileSync(path, 'utf8') : null
    if (prev === next) {
      unchanged.push(name)
      continue
    }
    writeFileSync(path, next, 'utf8')
    written.push(name)
  }
  return { targetDir, written, unchanged }
}

export interface GeneratedDiff {
  name: string
  kind: 'missing' | 'changed' | 'extra'
  /** 简短差异摘要（首个差异行 + 少量上下文），不包含时间戳/绝对路径。 */
  summary: string
  file?: string
  /** 首个差异行（1 基）；缺失/多余文件为 1。 */
  line?: number
}

export interface CheckGeneratedResult {
  ok: boolean
  expectedDir: string
  diffs: GeneratedDiff[]
}

/** 生成期望内容并与 `<root>/docs/reference/generated/` 实际文件比较（不写盘）。 */
export function checkGeneratedDocs(options: { root?: string; sourceRoot?: string } = {}): CheckGeneratedResult {
  const root = resolve(options.root ?? SOURCE_ROOT)
  const docs = generateDocs({ sourceRoot: options.sourceRoot })
  const dirRel = GENERATED_DIR
  const dirAbs = join(root, dirRel)
  const diffs: GeneratedDiff[] = []

  for (const name of GENERATED_FILENAMES) {
    const path = join(dirAbs, name)
    const expected = docs[name]
    if (!existsSync(path)) {
      diffs.push({
        name,
        kind: 'missing',
        file: `${dirRel}/${name}`,
        line: 1,
        summary: `缺少生成文件 ${dirRel}/${name}（期望 ${expected.split('\n').length} 行）`,
      })
      continue
    }
    const actual = readFileSync(path, 'utf8')
    if (actual === expected) continue
    const expectedLines = expected.split('\n')
    const actualLines = actual.split('\n')
    const max = Math.max(expectedLines.length, actualLines.length)
    let first = -1
    for (let i = 0; i < max; i++) {
      if (expectedLines[i] !== actualLines[i]) {
        first = i
        break
      }
    }
    const oldLine = first >= 0 ? actualLines[first] : undefined
    const newLine = first >= 0 ? expectedLines[first] : undefined
    const clip = (s: string | undefined): string => {
      if (s === undefined) return '（无）'
      const t = s.length > 140 ? `${s.slice(0, 137)}…` : s
      return t.length === 0 ? '（空行）' : t
    }
    diffs.push({
      name,
      kind: 'changed',
      file: `${dirRel}/${name}`,
      line: first + 1,
      summary: `首个差异行 ${first + 1}：实际「${clip(oldLine)}」 ≠ 期望「${clip(newLine)}」（实际 ${actualLines.length - 1} 行 / 期望 ${expectedLines.length - 1} 行）`,
    })
  }

  // 生成目录内多余文件
  if (existsSync(dirAbs)) {
    const entries = readdirSync(dirAbs).sort()
    for (const entry of entries) {
      if ((GENERATED_FILENAMES as readonly string[]).includes(entry)) continue
      if (!entry.endsWith('.md')) continue
      diffs.push({
        name: entry,
        kind: 'extra',
        file: `${dirRel}/${entry}`,
        line: 1,
        summary: `生成目录存在多余文件 ${dirRel}/${entry}（不在生成清单：${GENERATED_FILENAMES.join('、')}）`,
      })
    }
  }

  return { ok: diffs.length === 0, expectedDir: dirRel, diffs }
}

/** 供 docs-check 使用：从迁移 SQL 生成目录（含 schema_migrations 的固定列）。 */
export function getMigrationCatalog(): MigrationCatalog & { extraTables: Array<{ name: string; columns: ColumnDef[] }> } {
  const catalog = parseMigrations(MIGRATIONS)
  return { ...catalog, extraTables: [{ name: 'schema_migrations', columns: SCHEMA_MIGRATIONS_COLUMNS }] }
}

// ─────────────────────────────────────────────────────────────────────────────
// CLI
// ─────────────────────────────────────────────────────────────────────────────

function parseArgs(argv: string[]): { check: boolean; root?: string; help: boolean } {
  let check = false
  let root: string | undefined
  let help = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--check') check = true
    else if (arg === '--help' || arg === '-h') help = true
    else if (arg === '--root') root = argv[++i]
    else if (arg.startsWith('--root=')) root = arg.slice('--root='.length)
    else if (arg === '--source-root') i++
    else if (arg.startsWith('--source-root=')) continue
  }
  return { check, root, help }
}

const USAGE = `用法：tsx scripts/docs-generate.ts [--check] [--root <dir>]

从可信源码声明生成 docs/reference/generated/ 下的 4 个参考文件：
  tools.md / events.md / config.md / persistence.md
默认写入当前仓库（源码来自本脚本所在仓库）；--root 指定输出/比较根目录（测试夹具）。
--check 只比较不写：缺文件、内容漂移或多余生成文件时非零退出。`

function main(): void {
  const { check, root, help } = parseArgs(process.argv.slice(2))
  if (help) {
    console.log(USAGE)
    return
  }
  if (check) {
    const result = checkGeneratedDocs({ root })
    if (result.ok) {
      console.log(`生成目录一致：${GENERATED_DIR}（${GENERATED_FILENAMES.length} 个文件）`)
      return
    }
    for (const d of result.diffs) {
      console.log(`✗ ${d.file ?? d.name}：${d.summary}`)
    }
    console.log(`生成目录存在 ${result.diffs.length} 处差异；修复：运行 pnpm docs:generate 后重新检查`)
    process.exitCode = 1
    return
  }
  const result = writeGeneratedDocs({ root })
  console.log(`生成目录：${GENERATED_DIR}`)
  console.log(`已写入：${result.written.length > 0 ? result.written.join('、') : '（无变化）'}`)
  console.log(`未变化：${result.unchanged.length > 0 ? result.unchanged.join('、') : '（无）'}`)
}

const isDirectRun = (() => {
  try {
    return process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isDirectRun) main()

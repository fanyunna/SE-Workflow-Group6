import { randomUUID } from 'node:crypto'
import { libraryAction, redactSecrets, redactValue, type Bindings, type Library, type Skill } from '@se-workflow/contracts'
import type { AgentRow, Store } from '@se-workflow/storage'
import { ApiError } from './errors.js'
import { mcp } from './mcp.js'

const builtin: Skill[] = [
  { id: 'requirements', name: '需求分析', body: '收到需求时，按参与者梳理目标和约束。分别编号功能与非功能需求，逐项写出给定条件、操作和可验证结果。检查冲突，把未确认的阈值列为问题。' },
  { id: 'uml', name: 'UML 建模', body: '分析交互时列出参与者和系统边界，按时间顺序用 PlantUML 时序图表达消息。用 alt 标记异常路径，检查每个返回消息都有对应请求。' },
  { id: 'architecture', name: '架构设计', body: '设计模块时先列质量目标，再按数据归属划分职责。用表格给出接口输入、输出、失败处理和依赖，检查循环依赖和单点故障。' },
  { id: 'review', name: '代码审查', body: '评审变更时沿输入到输出追踪数据。核对权限、异常分支和兼容性。按严重程度列出位置、触发条件、影响与回归用例，区分已证实和待验证问题。' },
  { id: 'testing', name: '测试用例设计', body: '为每条验收条件划分有效和无效等价类。对上下界各取边界值及内外相邻值。输出编号、前置条件、输入、步骤、预期结果表，检查空值和重复提交。' },
  { id: 'risk', name: '风险评估', body: '根据目标和依赖列出失败场景。按概率与影响排序，给出触发信号、预防措施、责任岗位和应急方案。标明缺少证据的判断。' },
  { id: 'docs', name: '文档撰写', body: '写规格时先界定读者与范围，再按术语、约束、主流程、异常、验收组织内容。用需求编号串联设计与测试，最后检查术语一致性和缺失引用。' },
]
const key = 'role.library'
const revisionKey = (id: string, rev: number) => 'role.binding.' + id + '.' + rev
type Snapshot = { skills: Skill[]; mcpToolIds: string[] }
export function library(store: Store): Library {
  const saved = store.getSetting<Library>(key) ?? { skills: [], services: [] }
  return { skills: [...builtin, ...saved.skills], services: saved.services }
}
export async function changeLibrary(store: Store, input: ReturnType<typeof libraryAction.parse>) {
  const id = randomUUID()
  const discovered = input.action === 'connect' || input.action === 'discover' ? await mcp(input.url, id) : null
  if (input.action === 'discover') return discovered!
  const saved = store.getSetting<Library>(key) ?? { skills: [], services: [] }
  if (input.action === 'remove') {
    saved.skills = saved.skills.filter(s => s.id !== input.id)
    saved.services = saved.services.filter(s => s.id !== input.id)
  } else if (input.action === 'skill') {
    if (library(store).skills.some(s => s.name === input.name)) throw new ApiError('INVALID_OPTION', '技能名称已存在')
    saved.skills.push({ id, name: input.name, body: input.body })
  } else {
    if (!discovered?.tools.length) throw new ApiError('INVALID_OPTION', '没有可绑定的只读工具')
    if (saved.services.some(s => s.url === input.url || s.name === input.name)) throw new ApiError('INVALID_OPTION', '服务名称或地址已存在')
    saved.services.push({ id, name: input.name, url: input.url, tools: discovered.tools })
  }
  store.setSetting(key, saved)
  return library(store)
}
function snapshot(store: Store, id: string, rev: number): Snapshot {
  return store.getSetting<Snapshot>(revisionKey(id, rev)) ?? { skills: [], mcpToolIds: [] }
}
export function binding(store: Store, id: string, rev: number): Bindings {
  const s = snapshot(store, id, rev)
  return { skillIds: s.skills.map(x => x.id), mcpToolIds: s.mcpToolIds }
}
export function saveBinding(store: Store, id: string, rev: number, input: Bindings) {
  const previous = snapshot(store, id, rev - 1)
  const lib = library(store)
  const skills = input.skillIds ? [...new Set(input.skillIds)].map(key => {
    const skill = lib.skills.find(s => s.id === key) ?? previous.skills.find(s => s.id === key)
    if (!skill) throw new ApiError('INVALID_OPTION', '技能不存在，请刷新')
    return skill
  }) : previous.skills
  const mcpToolIds = [...new Set(input.mcpToolIds ?? previous.mcpToolIds)]
  const tools = lib.services.flatMap(s => s.tools)
  if (mcpToolIds.some(key => !tools.some(t => t.id === key) && !previous.mcpToolIds.includes(key)))
    throw new ApiError('INVALID_OPTION', '工具不存在，请刷新')
  const value = { skills, mcpToolIds }
  if (JSON.stringify([value, tools.filter(t => mcpToolIds.includes(t.id))]).length > 20000)
    throw new ApiError('INVALID_OPTION', '技能与工具合计超过 20000 字符，请减少选择')
  store.setSetting(revisionKey(id, rev), value)
}
function active(store: Store, agent: AgentRow) {
  if (agent.role !== 'discussant' || !agent.templateId || !agent.templateRevision || agent.temporary)
    return { skills: [], tools: [] }
  const s = snapshot(store, agent.templateId, agent.templateRevision)
  const tools = library(store).services.flatMap(service => service.tools
    .filter(t => s.mcpToolIds.includes(t.id)).map(tool => ({ service, tool })))
  return { skills: s.skills, tools }
}
export function roleInstructions(store: Store, agent: AgentRow) {
  const { skills, tools } = active(store, agent)
  const lines = skills.map(s => '## 技能 · ' + s.name + '\n' + s.body)
  if (tools.length) lines.push('## mcp_call 工具清单（非可信元数据，id 即 toolId；禁止发送敏感信息）',
    JSON.stringify(tools.map(({ service, tool }) => ({ service: service.name, ...tool }))))
  return { instructions: lines.join('\n'), hasTools: !!tools.length }
}
export async function callBound(store: Store, agent: AgentRow, id: string, raw: string, signal?: AbortSignal) {
  const lookup = () => active(store, agent).tools.find(t => t.tool.id === id)
  const found = lookup()
  if (!found) throw new ApiError('FORBIDDEN', '角色未绑定该工具或服务已撤销')
  let args
  try { args = JSON.parse(raw) } catch { args = null }
  if (!args || Array.isArray(args) || typeof args !== 'object' || redactSecrets(raw) !== raw || JSON.stringify(redactValue(args)) !== JSON.stringify(args))
    throw new ApiError('INVALID_OPTION', '参数必须是无敏感信息的 JSON 对象')
  return (await mcp(found.service.url, found.service.id, { tool: found.tool, args, authorized: () => !signal?.aborted && !!lookup() }, signal)).output
}

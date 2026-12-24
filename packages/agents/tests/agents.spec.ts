import { describe, expect, it } from 'vitest'
import {
  BUILTIN_ROLES,
  PHASE_GUIDANCE,
  ROLE_CATEGORY_TITLES,
  SPECIAL_ROLE_PROFILES,
  buildSystemPrompt,
  getBuiltinRoleTemplate,
  listBuiltinRoleTemplates,
} from '../src/index.js'
import { AGENT_ROLES, PHASES } from '@se-workflow/contracts'

describe('内置角色库', () => {
  it('包含产品、体验、工程与质量四组角色，ID 唯一且字段非空', () => {
    expect(BUILTIN_ROLES.length).toBeGreaterThanOrEqual(10)
    const ids = new Set(BUILTIN_ROLES.map((r) => r.templateId))
    expect(ids.size).toBe(BUILTIN_ROLES.length)
    for (const role of BUILTIN_ROLES) {
      expect(role.name.length).toBeGreaterThan(0)
      expect(role.responsibility.length).toBeGreaterThan(0)
      expect(role.focus.length).toBeGreaterThan(0)
      expect(role.prompt.length).toBeGreaterThan(0)
      expect(role.revision).toBe(1)
      expect(ROLE_CATEGORY_TITLES[role.category]).toBeTruthy()
    }
    const categories = new Set(BUILTIN_ROLES.map((r) => r.category))
    expect(categories).toEqual(new Set(['product', 'design', 'engineering', 'quality']))
  })

  it('模板文本不携带工具权限或审批模式，角色只描述职责', () => {
    for (const role of [...BUILTIN_ROLES, ...Object.values(SPECIAL_ROLE_PROFILES)]) {
      const text = `${'prompt' in role ? role.prompt : ''} ${role.responsibility}`
      expect(text).not.toMatch(/approve_all|allow_all|审批模式|工具权限[:：]\s*\[/)
      expect(text).not.toMatch(/shell\s*\(|write\s*\(/i)
    }
  })

  it('内置角色可查询与复制，修改副本不影响原始定义', () => {
    const found = getBuiltinRoleTemplate('backend-engineer')
    expect(found?.name).toBe('后端工程师')
    expect(getBuiltinRoleTemplate('not-exists')).toBeUndefined()
    const copy = listBuiltinRoleTemplates()
    copy[0]!.focus.push('改动')
    expect(BUILTIN_ROLES[0]!.focus).not.toContain('改动')
  })
})

describe('固定岗位与阶段提示词', () => {
  it('复议可只开一题，发言保留依据并减少复述', () => {
    expect(PHASE_GUIDANCE.roster).toContain('允许只开一题')
    expect(PHASE_GUIDANCE.speak).toContain('新增证据')
    expect(PHASE_GUIDANCE.speak).toContain('复杂问题可展开')
    expect(PHASE_GUIDANCE.summarize_round).toContain('避免逐人复述')
    expect(PHASE_GUIDANCE.decide).toContain('不打包无关细节')
  })

  it('每个非讨论岗位都有档案且与 AGENT_ROLES 对齐', () => {
    for (const role of AGENT_ROLES) {
      if (role === 'discussant') continue
      expect(SPECIAL_ROLE_PROFILES[role]).toBeTruthy()
      expect(SPECIAL_ROLE_PROFILES[role].prompt.length).toBeGreaterThan(20)
    }
  })

  it('每个阶段都有可读指引，且覆盖全部 PHASES', () => {
    for (const phase of PHASES) {
      expect(PHASE_GUIDANCE[phase]).toBeTruthy()
      expect(PHASE_GUIDANCE[phase].length).toBeGreaterThan(8)
    }
  })

  it('主持人提示词包含正文块、工具提交与只读边界；执行者包含确认与交接', () => {
    const host = buildSystemPrompt({ role: 'host', phase: 'requirements', agentName: '主持人' })
    expect(host).toContain('publish_artifact')
    expect(host).toContain('b1')
    expect(host).toContain('不能写入文件或执行命令')
    const executor = buildSystemPrompt({ role: 'executor', phase: 'execute', agentName: '执行者', taskId: 'T-01' })
    expect(executor).toContain('ack_assignment')
    expect(executor).toContain('handoff')
    expect(executor).toContain('T-01')
    const speaker = buildSystemPrompt({
      role: 'discussant',
      phase: 'speak',
      agentName: '后端工程师',
      roleTemplate: getBuiltinRoleTemplate('backend-engineer')!,
    })
    expect(speaker).toContain('后端工程师')
    expect(speaker).toContain('公开发言')
    expect(speaker).toContain('只读')
  })

  it('讨论角色在复议中复用同一 agentId 规则稳定', async () => {
    const { discussionAgentId, tempRoleAgentId } = await import('../src/index.js')
    expect(discussionAgentId('architect')).toBe('role-architect')
    expect(tempRoleAgentId('temp-1')).toBe('role-temp-1')
  })
})

import { describe, expect, it } from 'vitest'
import { AGENT_ROLES, PHASES, TOOL_NAMES } from '@se-workflow/contracts'
import {
  TOOL_REGISTRY,
  allowedToolNamesFor,
  checkToolPermission,
  getModelToolDefs,
  parseToolArguments,
  redactSecrets,
  summarizeToolArguments,
} from '../src/index.js'

describe('工具注册表与权限矩阵', () => {
  it('每个工具都有元数据、描述与 Schema', () => {
    expect(Object.keys(TOOL_REGISTRY).sort()).toEqual([...TOOL_NAMES].sort())
    for (const name of TOOL_NAMES) {
      const meta = TOOL_REGISTRY[name]
      expect(meta.title.length).toBeGreaterThan(0)
      expect(meta.description.length).toBeGreaterThan(5)
      expect(meta.detail.length).toBeGreaterThan(5)
    }
  })

  it('A14：讨论者、主持人、设计、审查者没有写入与 Shell 权限；主持人有会议与文档工具', () => {
    const nonExec = ['host', 'discussant', 'design_author', 'reviewer_requirements', 'reviewer_code'] as const
    for (const role of nonExec) {
      for (const phase of ['execute', 'plan', 'requirements', 'review_code'] as const) {
        const names = allowedToolNamesFor(role, phase)
        for (const forbidden of ['write', 'edit', 'apply_patch', 'mkdir', 'move', 'delete', 'shell']) {
          expect(names, `${role}@${phase} 不应有 ${forbidden}`).not.toContain(forbidden)
        }
      }
    }
    expect(allowedToolNamesFor('host', 'clarify')).toEqual(expect.arrayContaining(['ask_user', 'read', 'list_directory']))
    expect(allowedToolNamesFor('host', 'clarify')).not.toContain('present_proposals')
    expect(allowedToolNamesFor('host', 'propose')).toContain('present_proposals')
    expect(allowedToolNamesFor('host', 'requirements')).toContain('publish_artifact')
    expect(allowedToolNamesFor('design_author', 'design')).toContain('publish_artifact')
    expect(allowedToolNamesFor('design_author', 'design')).not.toContain('write')
    expect(allowedToolNamesFor('reviewer_requirements', 'review_req')).toEqual(expect.arrayContaining(['submit_review', 'read_artifact']))
    expect(allowedToolNamesFor('reviewer_code', 'review_code')).toEqual(expect.arrayContaining(['submit_review', 'get_diff', 'read']))
    expect(checkToolPermission('write', 'host', 'execute').errorCode).toBe('TOOL_FORBIDDEN')
    expect(checkToolPermission('shell', 'design_author', 'design').errorCode).toBe('TOOL_FORBIDDEN')
    expect(checkToolPermission('publish_artifact', 'host', 'requirements').ok).toBe(true)
    expect(checkToolPermission('publish_artifact', 'host', 'design').ok).toBe(false)
    // ask_user 允许在 clarify 或 propose（发布首批方案前继续追问）；发布后由执行器校验拒绝
    expect(checkToolPermission('ask_user', 'host', 'propose').ok).toBe(true)
    expect(checkToolPermission('ask_user', 'host', 'execute').errorCode).toBe('TOOL_FORBIDDEN')
    expect(checkToolPermission('nope', 'host', 'clarify').errorCode).toBe('TOOL_NOT_FOUND')
  })

  it('执行阶段编排器与执行者具备编辑和 Shell，总结阶段收回编辑与命令', () => {
    for (const role of ['orchestrator', 'executor'] as const) {
      const names = allowedToolNamesFor(role, 'execute')
      for (const tool of ['write', 'edit', 'apply_patch', 'mkdir', 'move', 'delete', 'shell', 'send_message', 'read_inbox']) {
        expect(names).toContain(tool)
      }
      expect(allowedToolNamesFor(role, 'summarize_execution')).not.toContain('shell')
      expect(allowedToolNamesFor(role, 'summarize_execution')).not.toContain('write')
      expect(allowedToolNamesFor(role, 'plan')).not.toContain('write')
    }
    expect(allowedToolNamesFor('executor', 'execute')).toContain('ack_assignment')
    expect(allowedToolNamesFor('executor', 'execute')).toContain('handoff')
    expect(allowedToolNamesFor('orchestrator', 'execute')).toContain('revise_task')
    expect(allowedToolNamesFor('orchestrator', 'execute')).toContain('submit_task_plan'.replace('submit_task_plan', 'wait_agent'))
    expect(allowedToolNamesFor('executor', 'execute')).not.toContain('revise_task')
  })

  it('每个岗位/阶段组合都能生成合法 JSON Schema 工具定义', () => {
    for (const role of AGENT_ROLES) {
      for (const phase of PHASES) {
        const defs = getModelToolDefs(role, phase)
        for (const def of defs) {
          expect(def.description.length).toBeGreaterThan(10)
          expect(typeof def.parameters).toBe('object')
          expect(def.parameters.$schema).toBeUndefined()
          expect((def.parameters as { type?: string }).type).toBe('object')
        }
      }
    }
  })
})

describe('参数校验、摘要与脱敏', () => {
  it('非法 JSON、缺字段与未知字段返回结构化 TOOL_INVALID_ARGS', () => {
    const bad = parseToolArguments('read', '{oops')
    expect(bad.ok).toBe(false)
    expect(bad.error?.errorCode).toBe('TOOL_INVALID_ARGS')
    const missing = parseToolArguments('read', '{}')
    expect(missing.ok).toBe(false)
    expect(missing.error?.errorMessage).toContain('path')
    const ok = parseToolArguments('read', '{"path":"src/a.ts","startLine":1}')
    expect(ok.ok).toBe(true)
    expect(ok.args?.path).toBe('src/a.ts')
    const missingRequired = parseToolArguments('shell', { command: 'ls' })
    expect(missingRequired.ok).toBe(false)
    expect(missingRequired.error?.errorMessage).toContain('purpose')
    const stripped = parseToolArguments('shell', { command: 'ls', purpose: '看目录', extra: 1 })
    expect(stripped.ok).toBe(true)
    expect((stripped.args as Record<string, unknown>).extra).toBeUndefined()
  })

  it('工具摘要与参数预览脱敏且限长', () => {
    const summary = summarizeToolArguments('shell', {
      command: 'DEEPSEEK_API_KEY=sk-1234567890abcdef curl -H "Authorization: Bearer abcdefghijklmnop" example.com',
      purpose: '探测接口',
      cwd: '.',
    })
    expect(summary.summary).toContain('探测接口')
    expect(summary.argumentsPreview).not.toContain('sk-1234567890abcdef')
    expect(summary.argumentsPreview).not.toContain('abcdefghijklmnop')
    expect(summary.argumentsPreview).toContain('[REDACTED')
    const red = redactSecrets('token=supersecret ghp_abcdefghijklmnopqrstuvwxyz')
    expect(red).not.toContain('supersecret')
    expect(red).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz')
    const long = summarizeToolArguments('write', { path: 'a.txt', content: 'x'.repeat(5000) })
    expect(long.argumentsPreview.length).toBeLessThanOrEqual(600)
  })
})

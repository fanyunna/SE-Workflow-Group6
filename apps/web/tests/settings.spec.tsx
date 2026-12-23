// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ModelView, ProviderView, RoleTemplateView } from '@se-workflow/contracts'
import { SettingsPage } from '../src/features/settings/SettingsPage.js'
import {
  CSRF_TOKEN,
  findCalls,
  installFetchMock,
  jsonResponse,
  renderWithApp,
  sessionRoute,
} from './helpers.js'

const builtinRole: RoleTemplateView = {
  templateId: 'host-base',
  revision: 1,
  name: '主持人',
  responsibility: '组织讨论并归纳共识',
  focus: ['议程', '共识'],
  origin: 'builtin',
  description: '内置主持人模板',
}

const userRole: RoleTemplateView = {
  templateId: 'user-sec',
  revision: 2,
  name: '安全审查员',
  responsibility: '检查权限边界与敏感数据',
  focus: ['权限'],
  origin: 'user',
}

const provider: ProviderView = {
  providerId: 'deepseek',
  name: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com',
  protocol: 'chat_completions',
  credentialRef: 'env:DEEPSEEK_API_KEY',
  credentialConfigured: true,
  timeoutSec: 120,
  enabled: true,
  isDefault: true,
}

const model: ModelView = {
  modelId: 'deepseek-chat',
  providerId: 'deepseek',
  window: 64000,
  maxOutput: 8192,
  thinking: true,
  effort: 'high',
  tools: true,
  images: false,
  cacheUsage: true,
  isDefault: true,
}

function installSettingsRoutes() {
  return installFetchMock([
    sessionRoute,
    { method: 'GET', path: '/api/v1/roles', handler: () => jsonResponse({ items: [builtinRole, userRole] }) },
    { method: 'GET', path: '/api/v1/providers', handler: () => jsonResponse({ items: [provider] }) },
    { method: 'GET', path: '/api/v1/models', handler: () => jsonResponse({ items: [model] }) },
    {
      method: 'POST',
      path: '/api/v1/roles',
      handler: ({ body }) => {
        const input = body as { name: string; responsibility: string; focus?: string[]; prompt?: string }
        return jsonResponse(
          {
            requestId: 'req-test-201',
            role: {
              templateId: 'user-perf',
              revision: 1,
              name: input.name,
              responsibility: input.responsibility,
              focus: input.focus ?? [],
              prompt: input.prompt,
              origin: 'user',
            },
          },
          201,
        )
      },
    },
    {
      method: 'POST',
      path: '/api/v1/providers/deepseek/check',
      handler: () =>
        jsonResponse({
          requestId: 'req-test-200',
          result: {
            ok: true,
            providerId: 'deepseek',
            modelId: 'deepseek-chat',
            latencyMs: 123,
            message: '模型可用',
          },
        }),
    },
  ])
}

describe('设置页（SettingsPage）', () => {
  it('角色模板：展示内置/用户来源；用户模板可编辑；新建用户模板提交 POST /roles 并带 CSRF/幂等键', async () => {
    const user = userEvent.setup()
    const { calls } = installSettingsRoutes()
    renderWithApp(<SettingsPage />, { path: '/settings' })

    // 角色列表：内置/用户来源、修订、职责与关注点
    await screen.findByText('安全审查员')
    expect(screen.getByText('主持人')).toBeInTheDocument()
    expect(screen.getByText('内置模板')).toBeInTheDocument()
    expect(screen.getByText('用户模板')).toBeInTheDocument()
    expect(screen.getByText('v2')).toBeInTheDocument()
    // 仅用户模板有编辑按钮
    expect(screen.getAllByRole('button', { name: /编辑角色模板/ })).toHaveLength(1)
    expect(screen.getByRole('button', { name: '编辑角色模板 安全审查员' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑角色模板 主持人' })).toBeNull()

    // 新建用户模板
    await user.click(screen.getByRole('button', { name: /新建用户模板/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('角色名称'), { target: { value: '性能审查员' } })
    fireEvent.change(within(dialog).getByLabelText('职责'), {
      target: { value: '关注响应时间与资源占用' },
    })
    fireEvent.change(within(dialog).getByLabelText(/关注点/), { target: { value: '时延、吞吐' } })
    fireEvent.change(within(dialog).getByLabelText(/提示词/), { target: { value: '审查性能风险' } })
    await user.click(within(dialog).getByRole('button', { name: /创建模板/ }))

    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/roles')).toHaveLength(1)
    })
    const createCall = findCalls(calls, 'POST', '/api/v1/roles')[0]!
    expect(createCall.body).toEqual({
      name: '性能审查员',
      responsibility: '关注响应时间与资源占用',
      focus: ['时延', '吞吐'],
      prompt: '审查性能风险',
    })
    expect(createCall.headers['x-csrf-token']).toBe(CSRF_TOKEN)
    expect(createCall.headers['idempotency-key']).toBeTruthy()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('供应商：展示凭据引用与已配置状态（无明文密钥）；连接检查提示可能产生费用并展示结果；模型展示能力且“设为默认”仅展示不提交', async () => {
    const user = userEvent.setup()
    const { calls } = installSettingsRoutes()
    renderWithApp(<SettingsPage />, { path: '/settings' })
    await screen.findByText('安全审查员')

    // 切到供应商
    await user.click(screen.getByRole('tab', { name: /供应商/ }))
    expect(await screen.findByText('DeepSeek')).toBeInTheDocument()
    expect(screen.getAllByText('env:DEEPSEEK_API_KEY').length).toBeGreaterThan(0)
    expect(screen.getByText('凭据已配置')).toBeInTheDocument()
    expect(screen.getAllByText(/可能产生费用/).length).toBeGreaterThan(0)
    // 页面不展示任何明文密钥样式的内容
    expect(document.body.textContent ?? '').not.toMatch(/sk-[A-Za-z0-9]{8,}/)

    // 连接检查：真实请求 → 展示结果
    await user.click(screen.getByRole('button', { name: /对供应商 DeepSeek 执行连接检查/ }))
    await waitFor(() => {
      expect(findCalls(calls, 'POST', '/api/v1/providers/deepseek/check')).toHaveLength(1)
    })
    const checkCall = findCalls(calls, 'POST', '/api/v1/providers/deepseek/check')[0]!
    expect(checkCall.headers['x-csrf-token']).toBe(CSRF_TOKEN)
    expect(checkCall.headers['idempotency-key']).toBeTruthy()
    expect(await screen.findByText('连接成功')).toBeInTheDocument()
    expect(screen.getByText('延迟 123 ms')).toBeInTheDocument()
    expect(screen.getByText('模型 deepseek-chat')).toBeInTheDocument()
    expect(screen.getByText('模型可用')).toBeInTheDocument()

    // 切到模型
    await user.click(screen.getByRole('tab', { name: /模型/ }))
    expect(await screen.findByText('deepseek-chat')).toBeInTheDocument()
    expect(screen.getByText('上下文窗口 64000')).toBeInTheDocument()
    expect(screen.getByText('最大输出 8192')).toBeInTheDocument()
    expect(screen.getByText('工具调用：支持')).toBeInTheDocument()
    expect(screen.getByText('图片输入：不支持')).toBeInTheDocument()
    expect(screen.getByText('缓存用量：支持')).toBeInTheDocument()
    expect(screen.getByText('当前默认')).toBeInTheDocument()
    // “设为默认”仅展示：按钮禁用、不提交任何默认设置
    const defaultButton = screen.getByRole('button', { name: '设为默认模型 deepseek-chat（暂未开放）' })
    expect(defaultButton).toBeDisabled()
    expect(findCalls(calls, 'PATCH', '/api/v1/models')).toHaveLength(0)
    expect(findCalls(calls, 'POST', '/api/v1/models')).toHaveLength(0)
  })
})

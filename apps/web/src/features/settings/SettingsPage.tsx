import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { SettingsView } from '@se-workflow/contracts'
import { apiGet, apiPatch } from '../../transport/api.js'
import { useState } from 'react'
import { Link } from '../../app/router.js'
import { SidebarToggle } from '../../app/shell.js'
import { Icon } from '../../components/icons.js'
import { Tabs, tabPanelId } from '../../components/Tabs.js'
import type { TabItem } from '../../components/Tabs.js'
import { AppearanceSection } from './AppearanceSection.js'
import { ModelsSection } from './ModelsSection.js'
import { ProvidersSection } from './ProvidersSection.js'
import { RolesSection } from './RolesSection.js'

import { RunLimitsSection } from './RunLimits.js'

type SettingsTab = 'limits' | 'roles' | 'providers' | 'models' | 'terminal' | 'appearance'

const TABS: Array<TabItem<SettingsTab>> = [
  { id: 'roles', label: '角色模板', icon: 'users' },
  { id: 'providers', label: '供应商', icon: 'model' },
  { id: 'models', label: '模型', icon: 'code' },
  { id: 'limits', label: '运行限制', icon: 'flow' },
  { id: 'terminal', label: '终端', icon: 'terminal' },
  { id: 'appearance', label: '外观', icon: 'sun' },
]

/**
 * 设置页 /settings：角色模板、供应商、模型、运行限制、默认终端和外观主题。
 * 只展示/管理配置，不显示明文密钥；错误统一展示 message、错误码与 requestId。
 */
export function SettingsPage() {
  const [tab, setTab] = useState<SettingsTab>('roles')
  return (
    <div className="page settings-page">
      <header className="topbar">
        <SidebarToggle />
        <h1 className="run-title">模型与设置</h1>
        <div className="push" />
        <Link className="btn sm" to="/">
          <Icon name="home" />
          <span>工作台</span>
        </Link>
        <Link className="btn sm" to="/history">
          <Icon name="history" />
          <span>运行历史</span>
        </Link>
      </header>
      <div className="page-scroll">
        <div className="content settings-content">
          <p className="settings-note">
            <Icon name="lock" /> 配置仅保存在本机；服务器凭据只显示引用，不显示明文。
          </p>

          <div className="settings-tabs">
            <Tabs tabs={TABS} value={tab} onChange={setTab} ariaLabel="设置分类" idPrefix="settings" />
          </div>

          <div
            role="tabpanel"
            id={tabPanelId('settings', tab)}
            aria-labelledby={`settings-tab-${tab}`}
            tabIndex={0}
            className="settings-panel"
          >
            {tab === 'roles' ? <RolesSection /> : null}
            {tab === 'providers' ? <ProvidersSection /> : null}
            {tab === 'models' ? <ModelsSection /> : null}
            {tab === 'limits' && <RunLimitsSection />}
            {tab === 'terminal' && <TerminalSection />}
            {tab === 'appearance' && <AppearanceSection />}
          </div>
        </div>
      </div>
    </div>
  )
}

function TerminalSection() {
  const queryKey = ['settings'] as const
  const client = useQueryClient()
  const [draft, setDraft] = useState<string>()
  const settings = useQuery({ queryKey, queryFn: () => apiGet<SettingsView>('/settings') })
  const save = useMutation({
    mutationFn: (terminal: string) => apiPatch<SettingsView>('/settings/terminal', { terminal }),
    onSuccess(data) {
      client.setQueryData(queryKey, data)
      setDraft(undefined)
    },
  })
  if (settings.error) return <p role="alert">{settings.error.message}</p>
  if (!settings.data) return <p role="status">正在读取终端设置…</p>
  const current = String(settings.data.values['shell.terminal'] ?? 'auto')
  const terminals = settings.data.terminals ?? []
  const selected = draft ?? current
  return (
    <section className="settings-section" aria-label="终端设置">
      <div className="field">
        <label htmlFor="default-terminal">默认终端</label>
        <select id="default-terminal" value={selected} disabled={save.isPending}
          onChange={event => { save.reset(); setDraft(event.target.value) }}>
          {!terminals.some(item => item.id === current) && <option disabled value={current}>{current}（不可用）</option>}
          {terminals.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <p className="hint">新建运行时，Agent 将用此终端在后台执行命令。已有运行和待审批命令保持原设置。</p>
      </div>
      <button type="button" className="btn primary" disabled={selected === current || save.isPending}
        onClick={() => save.mutate(selected)}>保存默认终端</button>
      {save.isSuccess && <p role="status">默认终端已保存</p>}
      {save.error && <p role="alert">{save.error.message}</p>}
    </section>
  )
}

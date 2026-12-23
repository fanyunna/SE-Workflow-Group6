import { useState } from 'react'
import { Link } from '../../app/router.js'
import { SidebarToggle } from '../../app/shell.js'
import { Icon } from '../../components/icons.js'
import { Tabs, tabPanelId } from '../../components/Tabs.js'
import type { TabItem } from '../../components/Tabs.js'
import { ModelsSection } from './ModelsSection.js'
import { ProvidersSection } from './ProvidersSection.js'
import { RolesSection } from './RolesSection.js'

type SettingsTab = 'roles' | 'providers' | 'models'

const TABS: Array<TabItem<SettingsTab>> = [
  { id: 'roles', label: '角色模板', icon: 'users' },
  { id: 'providers', label: '供应商', icon: 'model' },
  { id: 'models', label: '模型', icon: 'code' },
]

/**
 * 设置页 /settings：角色模板、供应商、模型三类配置。
 * 只展示/管理配置，不显示明文密钥；错误统一展示 message、错误码与 requestId。
 */
export function SettingsPage() {
  const [tab, setTab] = useState<SettingsTab>('roles')
  return (
    <div className="page settings-page">
      <header className="topbar">
        <SidebarToggle />
        <h1 className="run-title">模型与设置</h1>
        <span className="tag tone-muted desktop-only">
          <Icon name="settings" /> 仅本机配置
        </span>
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
          <section className="card settings-intro" aria-label="设置说明">
            <h2>本机配置</h2>
            <ul className="tips-list">
              <li>设置只在本机生效；浏览器不持有或展示服务器凭据，只保存凭据引用（如 <code>env:DEEPSEEK_API_KEY</code>）。</li>
              <li>修改角色模板、供应商或模型不会重写已发生的历史版本，也不会改变进行中运行已冻结的配置。</li>
              <li>连接检查会向供应商发起真实请求，可能产生费用；不输入明文密钥、不自动上传历史。</li>
            </ul>
          </section>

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
          </div>
        </div>
      </div>
    </div>
  )
}

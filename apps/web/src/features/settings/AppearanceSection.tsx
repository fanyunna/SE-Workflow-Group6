import { Icon } from '../../components/icons.js'
import type { IconName } from '../../components/icons.js'
import { useAppStore } from '../../transport/store.js'
import type { ThemePreference } from '../../transport/store.js'

const OPTIONS: Array<{ id: ThemePreference; label: string; desc: string; icon: IconName }> = [
  { id: 'light', label: '浅色', desc: '白天使用，明亮清晰', icon: 'sun' },
  { id: 'dark', label: '深色', desc: '夜间使用，低眩光', icon: 'moon' },
  { id: 'system', label: '跟随系统', desc: '随操作系统自动切换', icon: 'monitor' },
]

/** 外观设置：浅色 / 深色 / 跟随系统三选一，偏好保存在本机浏览器并立即生效。 */
export function AppearanceSection() {
  const theme = useAppStore((s) => s.theme)
  const effective = useAppStore((s) => s.resolvedTheme)
  const setTheme = useAppStore((s) => s.setTheme)
  return (
    <section className="settings-section appearance-section" aria-label="外观设置">
      <fieldset className="appearance-fieldset">
        <legend className="appearance-title">主题外观</legend>
        <p className="hint appearance-lead">
          选择日间浅色或夜间深色，也可以跟随操作系统自动切换。偏好仅保存在本机浏览器，切换后立即生效。
        </p>
        <div className="appearance-grid">
          {OPTIONS.map((option) => (
            <label key={option.id} className={`appearance-card ${theme === option.id ? 'chosen' : ''}`}>
              <input
                type="radio"
                name="appearance-theme"
                value={option.id}
                checked={theme === option.id}
                onChange={() => setTheme(option.id)}
              />
              <span className="appearance-preview" data-preview={option.id} aria-hidden="true">
                <span className="appearance-preview-side" />
                <span className="appearance-preview-body">
                  <span className="appearance-preview-line" />
                  <span className="appearance-preview-line short" />
                  <span className="appearance-preview-line" />
                </span>
              </span>
              <span className="appearance-meta">
                <span className="appearance-name">
                  <Icon name={option.icon} />
                  {option.label}
                </span>
                <span className="hint">{option.desc}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <p className="hint appearance-state" role="status">
        当前生效：{effective === 'dark' ? '深色' : '浅色'}
        {theme === 'system' ? '（跟随系统）' : ''}
      </p>
    </section>
  )
}

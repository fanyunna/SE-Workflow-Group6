import { useRef } from 'react'
import type { KeyboardEvent } from 'react'
import { Icon } from './icons.js'
import type { IconName } from './icons.js'

export interface TabItem<T extends string> {
  id: T
  label: string
  icon?: IconName
  badge?: string | number
}

export interface TabsProps<T extends string> {
  tabs: Array<TabItem<T>>
  value: T
  onChange: (id: T) => void
  ariaLabel: string
  /** 用于生成 tab / panel 的 DOM id。 */
  idPrefix: string
}

/** 可访问标签页：role=tablist/tab，左右方向键与 Home/End 切换。 */
export function Tabs<T extends string>({ tabs, value, onChange, ariaLabel, idPrefix }: TabsProps<T>) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.findIndex((t) => t.id === value)
    if (index < 0) return
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = tabs.length - 1
    else return
    event.preventDefault()
    const target = tabs[next]
    if (!target) return
    onChange(target.id)
    refs.current[target.id]?.focus()
  }
  return (
    <div className="tabs" role="tablist" aria-label={ariaLabel} onKeyDown={onKeyDown}>
      {tabs.map((tab) => {
        const selected = tab.id === value
        return (
          <button
            key={tab.id}
            ref={(el) => {
              refs.current[tab.id] = el
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            className={selected ? 'chosen' : ''}
            onClick={() => onChange(tab.id)}
          >
            {tab.icon ? <Icon name={tab.icon} /> : null}
            <span>{tab.label}</span>
            {tab.badge !== undefined && tab.badge !== 0 ? <span className="tab-badge">{tab.badge}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

export function tabPanelId(idPrefix: string, id: string): string {
  return `${idPrefix}-panel-${id}`
}

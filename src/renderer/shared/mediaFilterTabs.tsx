import React from 'react'
import { LayoutGroup } from 'motion/react'
import { Icon, type IconName } from '../core/icons'
import { TabHighlight } from './tabMotion'
import { LiquidGlass } from './liquidGlass'

type FilterTab<Value> = {
  value: Value
  label: string
  icon: IconName
  count?: number
}

export function MediaFilterTabs<Value extends string>({
  id, label, value, tabs, locale, reducedMotion, onChange,
}: {
  id: string
  label: string
  value: Value
  tabs: readonly FilterTab<Value>[]
  locale?: string
  reducedMotion: boolean
  onChange: (value: Value) => void
}) {
  return (
    <LayoutGroup id={id}>
      <div className="library-tab-dock media-filter-tabs" role="group" aria-label={label}>
        {tabs.map((tab) => {
          const active = tab.value === value
          const count = tab.count?.toLocaleString(locale)
          return (
            <button
              key={tab.value}
              type="button"
              aria-pressed={active}
              aria-label={count === undefined ? tab.label : tab.label + ' ' + count}
              data-tooltip={tab.label}
              className={active ? 'active' : ''}
              onClick={() => onChange(tab.value)}
            >
              {active && <TabHighlight reducedMotion={reducedMotion} />}
              <Icon name={tab.icon} size={16} />
              <span className="library-category-label">{tab.label}</span>
              {count !== undefined && <span className="library-category-count">{count}</span>}
            </button>
          )
        })}
        <LiquidGlass pane />
      </div>
    </LayoutGroup>
  )
}

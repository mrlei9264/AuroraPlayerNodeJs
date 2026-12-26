import React, { useEffect, useRef, useState } from 'react'
import { Icon } from '../core/icons'
import { FloatingMenu } from '../shared/floatingMenu'

export interface SettingsSelectOption {
  value: string
  label: string
  fontFamily?: string
}

export function SettingsSelect({
  label,
  value,
  options,
  onChange,
  className = '',
  disabled = false
}: {
  label: string
  value: string
  options: SettingsSelectOption[]
  onChange: (value: string) => void
  className?: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value))
  const selected = options[selectedIndex] ?? options[0]

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  useEffect(() => {
    if (!open) return
    const frame = window.requestAnimationFrame(() => optionRefs.current[selectedIndex]?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [open, selectedIndex])

  const choose = (nextValue: string) => {
    onChange(nextValue)
    setOpen(false)
    window.requestAnimationFrame(() => triggerRef.current?.focus())
  }

  const moveOptionFocus = (currentIndex: number, offset: number) => {
    const nextIndex = (currentIndex + offset + options.length) % options.length
    optionRefs.current[nextIndex]?.focus()
  }

  return (
    <div className={`settings-font-select settings-custom-select ${className}`.trim()} ref={rootRef} data-open={open ? 'true' : 'false'}>
      <button
        ref={triggerRef}
        type="button"
        className="settings-font-select-trigger"
        disabled={disabled}
        aria-label={selected ? label + ' · ' + selected.label : label}
        data-tooltip={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((visible) => !visible)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setOpen(true)
          }
          if (event.key === 'Escape') setOpen(false)
        }}
      >
        <span className="settings-select-option-main">
          <span style={selected?.fontFamily ? { fontFamily: selected.fontFamily } : undefined}>{selected?.label ?? ''}</span>
        </span>
        <Icon name={open ? 'chevronUp' : 'chevronDown'} size={18} />
      </button>
      <FloatingMenu
        open={open}
        anchorRef={rootRef}
        onClose={() => setOpen(false)}
        className={`settings-font-menu settings-select-menu ${className}`.trim()}
        role="listbox"
        ariaLabel={label}
        maxHeight={224}
      >
          {options.map((option, index) => (
            <button
              ref={(node) => { optionRefs.current[index] = node }}
              type="button"
              role="option"
              aria-selected={value === option.value}
              aria-label={option.label}
              data-tooltip={option.label}
              className={value === option.value ? 'selected' : ''}
              key={option.value}
              onClick={() => choose(option.value)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') { event.preventDefault(); moveOptionFocus(index, 1) }
                if (event.key === 'ArrowUp') { event.preventDefault(); moveOptionFocus(index, -1) }
                if (event.key === 'Home') { event.preventDefault(); optionRefs.current[0]?.focus() }
                if (event.key === 'End') { event.preventDefault(); optionRefs.current[options.length - 1]?.focus() }
                if (event.key === 'Escape') { event.preventDefault(); setOpen(false); triggerRef.current?.focus() }
              }}
            >
              <span className="settings-select-option-main">
                <span style={option.fontFamily ? { fontFamily: option.fontFamily } : undefined}>{option.label}</span>
              </span>
              {value === option.value && <Icon name="check" size={17} />}
            </button>
          ))}
      </FloatingMenu>
    </div>
  )
}

export function SettingRow({ label, description, hint, children }: { label: string; description?: string; hint?: string; children: React.ReactNode }) {
  const hintId = React.useId()
  return (
    <div
      className={hint ? 'settings-row settings-hint-row' : 'settings-row'}
      role={hint ? 'group' : undefined}
      aria-label={hint ? label : undefined}
      aria-describedby={hint ? hintId : undefined}
    >
      <div className="settings-row-copy">
        <span className="settings-row-label">
          <span>{label}</span>
          {description && <SettingsHelp label={label} description={description} />}
        </span>
        {hint && <small id={hintId}>{hint}</small>}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  )
}

function SettingsHelp({ label, description }: { label: string; description: string }) {
  return (
    <span className="settings-help">
      <button type="button" className="settings-help-trigger" aria-label={label} data-tooltip={description}>
        <Icon name="help" size={16} strokeWidth={1.8} />
      </button>
    </span>
  )
}

export function SettingsGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="settings-group">
      <h3 className="settings-group-title">{title}</h3>
      <div className="settings-group-rows">{children}</div>
    </section>
  )
}

export function SettingsSwitch({ checked, label, onChange }: { checked: boolean; label: string; onChange: (checked: boolean) => void }) {
  return (
    <button
      type="button"
      className={`settings-switch ${checked ? 'on' : ''}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-tooltip={label}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  )
}

export function SegmentedControl({ label, options, selected, onSelect }: { label: string; options: { value: string; label: string }[]; selected: string; onSelect: (selected: string) => void }) {
  return (
    <div className="settings-segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button type="button" key={option.value} className={selected === option.value ? 'active' : ''} aria-pressed={selected === option.value} data-tooltip={option.label} aria-label={option.label} onClick={() => onSelect(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  )
}

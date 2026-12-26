import React from 'react'
import { Icon } from '../core/icons'

export function PageBackButton({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <button type="button" className="page-back-button" aria-label={label} data-tooltip={label} onClick={onBack}>
      <Icon name="chevronLeft" size={19} />
    </button>
  )
}

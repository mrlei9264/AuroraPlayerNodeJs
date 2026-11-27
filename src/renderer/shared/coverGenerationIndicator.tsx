import React from 'react'
import { useCoverGenerationStage, useLibraryRuntime } from '../core/runtime'

export function CoverGenerationIndicator({ mediaId, compact = false }: {
  mediaId: number
  compact?: boolean
}) {
  const stage = useCoverGenerationStage(mediaId)
  const { t } = useLibraryRuntime()
  if (!stage) return null
  const label = t(stage === 'reading' ? 'readingEmbeddedCover' : 'capturingVideoCover')
  return (
    <span
      className={`cover-generation${compact ? ' is-compact' : ''}`}
      role="progressbar"
      aria-label={label}
    >
      <span className="cover-generation-content" aria-hidden="true" data-tooltip={label}>
        <span className="cover-generation-spinner" />
        {!compact && <span className="cover-generation-label">{label}</span>}
      </span>
    </span>
  )
}

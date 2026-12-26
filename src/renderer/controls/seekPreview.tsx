import React, { useEffect, useMemo, useRef, useState } from 'react'
import { I } from '../../shared/channels'
import { formatTime, type Chapter } from '../../shared/types'

type SeekProps = {
  mediaId?: number
  duration: number
  chapters: Chapter[]
  children: React.ReactElement
}

// Keep pointer movement local to the progress bar. The video surface and
// playback state should not rerender or seek as the user inspects the timeline.
export function SeekPreview({ mediaId, duration, chapters, children }: SeekProps) {
  const [ratio, setRatio] = useState<number | null>(null)
  const [image, setImage] = useState<{ key: string; src: string } | null>(null)
  const frames = useRef(new Map<string, string>())
  const seconds = (ratio ?? 0) * duration
  const step = Math.max(1, Math.min(5, duration / 180))
  const sample = Math.min(Math.max(0, duration - .1), Math.floor(seconds / step) * step)
  const key = mediaId != null && ratio != null ? mediaId + ':' + sample : null
  let chapter: Chapter | undefined
  if (ratio != null) {
    for (const entry of chapters) {
      if (entry.time > seconds) break
      chapter = entry
    }
  }
  const markers = useMemo(() => {
    if (!(duration > 0)) return []
    let last = 0
    return chapters.flatMap((entry, index) => {
      const fraction = entry.time / duration
      if (!Number.isFinite(fraction) || fraction - last < .008 || fraction >= 1) return []
      last = fraction
      return <i key={index} style={{ left: fraction * 100 + '%' }} />
    })
  }, [chapters, duration])

  useEffect(() => {
    if (!key || mediaId == null || frames.current.has(key)) return
    let active = true
    let pending = false
    const timer = setTimeout(async () => {
      pending = true
      try {
        const src = await window.aurora.invoke(I.mediaSeekPreview, mediaId, sample)
        if (!active || typeof src !== 'string') return
        const cache = frames.current
        if (cache.size >= 32) cache.delete(cache.keys().next().value!)
        cache.set(key, src)
        setImage({ key, src })
      } catch { /* Time and chapter labels remain usable without a frame. */ }
      finally { pending = false }
    }, 160)
    return () => {
      active = false
      clearTimeout(timer)
      if (pending) void window.aurora.invoke(I.mediaSeekPreview, mediaId, null).catch(() => {})
    }
  }, [key, mediaId, sample])

  const src = key && (image?.key === key ? image.src : frames.current.get(key))
  return (
    <div className="seek-rail" onPointerMove={(event) => {
      if (!(duration > 0)) return
      const bounds = event.currentTarget.getBoundingClientRect()
      const x = (event.clientX - bounds.left - 6) / Math.max(1, bounds.width - 12)
      setRatio(Math.max(0, Math.min(1, x)))
    }} onPointerLeave={() => setRatio(null)} onPointerCancel={() => setRatio(null)}>
      {children}
      <span aria-hidden="true" className="seek-markers">{markers}</span>
      {ratio != null && duration > 0 && (
        <div className="seek-popover" aria-hidden="true" style={{ left: `clamp(96px, ${ratio * 100}%, 100% - 96px)` }}>
          {src && <img src={src} alt="" />}
          <span><b>{formatTime(seconds)}</b>{chapter && <small>{chapter.title}</small>}</span>
        </div>
      )}
    </div>
  )
}

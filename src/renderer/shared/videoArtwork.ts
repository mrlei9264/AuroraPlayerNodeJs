import { useEffect, useState } from 'react'
import type { MediaArtwork, MediaItem } from '../../shared/types'
import { I } from '../../shared/channels'
import { coverUrl } from '../core/player'

type Entry = { art: MediaArtwork; until: number }
const cache = new Map<number, Entry>()
const changes = new EventTarget()

function remember(id: number, art: MediaArtwork) {
  if (cache.size >= 400) cache.delete(cache.keys().next().value!)
  cache.set(id, { art, until: Date.now() + 15000 })
}

export function hasCustomPoster(id: number) {
  return cache.get(id)?.art.custom === true
}

export async function changePoster(id: number, action: 'choose' | 'reset') {
  const result = await window.aurora.invoke(I.mediaArtwork, id, action) as MediaArtwork | null
  if (!result) return false
  remember(id, result)
  changes.dispatchEvent(new Event(String(id)))
  return true
}

function cached(id?: number) {
  const entry = id == null ? null : cache.get(id)
  return entry && entry.until > Date.now() ? entry.art : null
}

export function useVideoArtwork(item?: MediaItem, delayMs = 70) {
  const id = item && !item.isAudio && !item.isImage ? item.id : undefined
  const [value, setValue] = useState(() => ({ id, art: cached(id) }))
  useEffect(() => {
    if (id == null) return
    let current = true
    const changed = () => {
      current = false
      setValue({ id, art: cached(id) })
    }
    changes.addEventListener(String(id), changed)
    // Skip transient rows when scrolling through a large virtualized list.
    const timer = setTimeout(async () => {
      try {
        const existing = cached(id)
        const art = existing ?? await window.aurora.invoke(I.mediaArtwork, id) as MediaArtwork | null
        if (!current || !art) return
        if (!existing) remember(id, art)
        setValue(previous => previous.id === id && previous.art === art ? previous : { id, art })
      } catch { /* Generated artwork remains available. */ }
    }, delayMs)
    return () => {
      current = false
      clearTimeout(timer)
      changes.removeEventListener(String(id), changed)
    }
  }, [id, item?.url, item?.sourceAvailable, delayMs])
  const art = value.id === id ? value.art : cached(id)
  const poster = art?.poster ? coverUrl(art.poster) + (art.custom ? '&revision=' + art.revision : '') : ''
  return { poster, fanart: art?.fanart ? coverUrl(art.fanart) : '' }
}

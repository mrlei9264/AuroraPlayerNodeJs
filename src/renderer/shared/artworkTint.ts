import { useCallback, useState, type CSSProperties, type SyntheticEvent } from 'react'

type ArtworkSample = { color: string | null; bright: boolean }

// Favour repeated, well-lit colours. A few saturated pixels (logos or captions)
// should not outweigh the rest of the artwork. Ignore black bars and grey art.
export function sampleTint(pixels: Uint8ClampedArray): ArtworkSample {
  let highlights = 0
  const buckets = new Map<number, { weight: number; r: number; g: number; b: number }>()
  let best: ReturnType<typeof buckets.get>
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2]
    if (pixels[i + 3] >= 160 && .2126 * r + .7152 * g + .0722 * b > 180) highlights++
    const hi = Math.max(r, g, b), lo = Math.min(r, g, b)
    if (pixels[i + 3] < 160 || hi < 44 || hi - lo < 22 || lo > 210) continue
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5)
    const bucket = buckets.get(key) ?? { weight: 0, r: 0, g: 0, b: 0 }
    const weight = (hi - lo) / hi
    bucket.weight += weight
    bucket.r += r * weight
    bucket.g += g * weight
    bucket.b += b * weight
    buckets.set(key, bucket)
    if (!best || bucket.weight > best.weight) best = bucket
  }
  const bright = highlights > pixels.length / 16
  if (!best || best.weight < pixels.length / 400) return { color: null, bright }
  const scale = 232 / Math.max(best.r, best.g, best.b)
  const color = `rgb(${[best.r, best.g, best.b].map(channel => Math.round(channel * scale)).join(' ')})`
  return { color, bright }
}

// Reuse the displayed image. Never fetch a second copy just for the tint.
const cache = new Map<string, ArtworkSample>()
export function useArtworkTint(src: string | null) {
  const [sample, setSample] = useState<{ src: string; value: ArtworkSample } | null>(null)
  const onLoad = useCallback((event: SyntheticEvent<HTMLImageElement>) => {
    if (!src) return
    const cached = cache.get(src)
    if (cached) {
      setSample({ src, value: cached })
      return
    }
    let value: ArtworkSample
    try {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 24
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(event.currentTarget, 0, 0, 24, 24)
      value = sampleTint(ctx.getImageData(0, 0, 24, 24).data)
    } catch { return }
    if (cache.size >= 48) cache.delete(cache.keys().next().value!)
    cache.set(src, value)
    setSample({ src, value })
  }, [src])
  const value = src ? (sample?.src === src ? sample.value : cache.get(src)) : null
  const style = value ? {
    '--art-tint': value.color ?? 'var(--accent)',
    '--art-shade': value.bright ? '82%' : '66%',
    '--art-glass': value.bright ? '78%' : '54%'
  } as CSSProperties : undefined
  return { onLoad, onError: handleArtworkError, style }
}

function handleArtworkError(event: SyntheticEvent<HTMLImageElement>) {
  const image = event.currentTarget
  // A cover CDN may allow display without allowing canvas pixel access.
  if (image.crossOrigin && image.src.startsWith('https://')) {
    const source = image.src
    image.removeAttribute('crossorigin')
    image.src = source
  } else image.hidden = true
}

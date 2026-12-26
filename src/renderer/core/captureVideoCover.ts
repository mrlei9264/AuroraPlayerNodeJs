import { coverFrameLimit, videoCoverCrop, videoCoverSize, videoCoverTime } from '../../shared/videoCover'
export async function captureVideoCover(url: string, signal?: AbortSignal): Promise<string | null> {
  return await new Promise((resolve) => {
    const video = document.createElement('video')
    const events = new AbortController()
    const onAbort = () => done(null)
    let settled = false
    const done = (value: string | null) => {
      if (settled) return
      settled = true
      window.clearTimeout(timeout)
      events.abort()
      signal?.removeEventListener('abort', onAbort)
      video.pause()
      video.removeAttribute('src')
      video.load()
      resolve(value)
    }
    const capture = () => {
      try {
        if (!video.videoWidth || !video.videoHeight) return done(null)
        const scale = Math.min(1, coverFrameLimit / Math.max(video.videoWidth, video.videoHeight))
        const width = Math.max(1, Math.round(video.videoWidth * scale))
        const height = Math.max(1, Math.round(video.videoHeight * scale))
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d', { willReadFrequently: true })
        if (!context) return done(null)
        context.drawImage(video, 0, 0, width, height)
        const rect = videoCoverCrop(context.getImageData(0, 0, width, height).data, width, height)
        const output = document.createElement('canvas')
        const size = videoCoverSize(rect.width, rect.height)
        output.width = size.width
        output.height = size.height
        const outputContext = output.getContext('2d')
        if (!outputContext) return done(null)
        outputContext.imageSmoothingQuality = 'high'
        outputContext.drawImage(canvas, rect.x, rect.y, rect.width, rect.height, 0, 0, size.width, size.height)
        const data = output.toDataURL('image/jpeg', 0.87)
        canvas.width = canvas.height = 0
        output.width = output.height = 0
        done(data)
      } catch {
        done(null)
      }
    }
    const timeout = window.setTimeout(() => done(null), 30_000)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) return done(null)
    video.crossOrigin = 'anonymous'
    video.preload = 'metadata'
    video.muted = true
    video.addEventListener('error', () => done(null), { once: true, signal: events.signal })
    video.addEventListener('loadedmetadata', () => {
      const target = videoCoverTime(video.duration)
      if (target > 0) video.currentTime = target
    }, { once: true, signal: events.signal })
    video.addEventListener('seeked', capture, { once: true, signal: events.signal })
    video.addEventListener('loadeddata', () => {
      if (videoCoverTime(video.duration) === 0) capture()
    }, { once: true, signal: events.signal })
    video.src = url
    video.load()
  })
}

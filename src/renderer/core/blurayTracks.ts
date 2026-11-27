import type { MediaTrackCatalog, TrackInfo } from '../../shared/types'

interface MpvDiscTrack {
  id: number
  type: string
  title?: string
  lang?: string
  codec?: string
  selected?: boolean
  default?: boolean
  'demux-w'?: number
  'demux-h'?: number
  'demux-fps'?: number
  'demux-channel-count'?: number
  'demux-samplerate'?: number
}

interface MpvDiscData {
  duration?: number
  tracks?: MpvDiscTrack[]
  chapters?: { title?: string; time: number }[]
}

export function blurayTrackCatalog(data: unknown): MediaTrackCatalog | null {
  if (!data || typeof data !== 'object') return null
  const disc = data as MpvDiscData
  const duration = Number.isFinite(disc.duration) ? Math.max(0, disc.duration!) : 0
  const tracks = Array.isArray(disc.tracks) ? disc.tracks : []
  const mapTracks = (type: string): TrackInfo[] => {
    const matches = tracks.filter((track) => track?.type === type && Number.isSafeInteger(track.id) && track.id > 0)
    const hasSelection = matches.some((track) => track.selected === true)
    return matches.map((track) => ({
      id: track.id,
      title: track.title ?? '',
      language: track.lang ?? '',
      codec: track.codec,
      default: hasSelection ? track.selected === true : track.default === true,
      width: track['demux-w'],
      height: track['demux-h'],
      fps: track['demux-fps'],
      channels: track['demux-channel-count'],
      sampleRate: track['demux-samplerate'],
    }))
  }
  const starts = Array.isArray(disc.chapters)
    ? disc.chapters.filter((chapter) => Number.isFinite(chapter?.time) && chapter.time >= 0)
    : []
  const chapters = starts.map(({ time, title }, index) => ({
    title: title || String(index + 1),
    time,
    duration: Math.max(0, (starts[index + 1]?.time ?? duration) - time),
  }))
  const video = mapTracks('video')
  const activeVideo = video.find((track) => track.default) ?? video[0]
  return {
    duration,
    chapters,
    video,
    audio: mapTracks('audio'),
    subtitles: mapTracks('sub'),
    width: activeVideo?.width ?? 0,
    height: activeVideo?.height ?? 0,
    fps: activeVideo?.fps ?? 0,
    videoCodec: activeVideo?.codec,
  }
}

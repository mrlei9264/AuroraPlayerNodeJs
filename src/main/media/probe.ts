import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { app, ipcMain, nativeImage } from 'electron'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { I, E } from '../../shared/channels'
import { cleanMediaText, isBlurayMedia, type AudioMetadata, type Chapter, type CoverGenerationStage, type MediaAudioFeatures, type MediaItem, type MediaTrackCatalog, type ProbeProgress, type TrackInfo } from '../../shared/types'
import { coverFrameLimit, discCoverTimes, videoCoverCrop, videoCoverHasPicture, videoCoverSize, videoCoverTime, type VideoCoverFrame } from '../../shared/videoCover'
import { LibraryRepository } from '../library/repository'
import { Logger } from '../system/diagnostics'
import { probeTags } from './tags'
import { resolveMediaCommand } from './commands'
import { blurayDevicePath } from '../playback/bluray'

const execFileAsync = promisify(execFile)
const PROBE_CACHE_LIMIT = 256
const MAX_CONCURRENT_PROBES = 3

function musicMetadata(formatTags: Record<string, string> = {}, streamTags: Record<string, string> = {}): AudioMetadata {
  const tags = new Map<string, string>()
  for (const source of [streamTags, formatTags]) {
    for (const [key, value] of Object.entries(source)) {
      const text = cleanMediaText(value)
      if (text) tags.set(key.toLowerCase().replace(/[\s_-]/g, ''), text.slice(0, 2000))
    }
  }
  const pick = (...keys: string[]) => keys.map((key) => tags.get(key)).find(Boolean) ?? ''
  const number = (key: string, ...totalKeys: string[]) => {
    const value = pick(key, `${key}number`)
    const total = pick(...totalKeys)
    return value && total && !value.includes('/') ? `${value}/${total}` : value
  }
  return {
    title: pick('title'), artist: pick('artist', 'artists', 'performer', 'author'), album: pick('album'),
    albumArtist: pick('albumartist'), composer: pick('composer'), genre: pick('genre'), date: pick('date', 'year', 'originaldate'),
    track: number('track', 'tracktotal', 'totaltracks'), disc: number('disc', 'disctotal', 'totaldiscs'),
    publisher: pick('publisher', 'organization', 'label'), copyright: pick('copyright'), comment: pick('comment', 'description')
  }
}

function readLru<K, V>(cache: Map<K, V>, key: K): V | undefined {
  const value = cache.get(key)
  if (value === undefined) return undefined
  cache.delete(key)
  cache.set(key, value)
  return value
}

function writeLru<K, V>(cache: Map<K, V>, key: K, value: V): void {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > PROBE_CACHE_LIMIT) {
    const oldest = cache.keys().next()
    if (oldest.done) break
    cache.delete(oldest.value)
  }
}

export interface CoverRecord {
  coverPath: string | null
  mime: string
}

interface EmbeddedMediaMetadata {
  title?: string
  artist?: string
  album?: string
  duration?: number
  cover?: Buffer
  coverMime?: string
}

interface DiscCoverSource {
  coverFrames: VideoCoverFrame[]
  dispose?(): void
}

interface ProbeJob {
  mediaId: number
  url: string
  frames?: VideoCoverFrame[]
  controller: AbortController
}

interface AttachedPicture {
  index: number
  disposition?: { attached_pic?: number }
  tags?: { filename?: string }
}

type FfprobeAudioStream = {
  codec_name?: string
  codec_long_name?: string
  profile?: string
  channels?: number
  channel_layout?: string
  sample_rate?: string | number
  bits_per_sample?: number
  bits_per_raw_sample?: string | number
  bit_rate?: string | number
  tags?: Record<string, string>
  side_data_list?: Array<Record<string, unknown>>
}

type FfprobeDurationResult = {
  format?: { duration?: string | number }
  streams?: Array<{ duration?: string | number }>
}

type FfprobeTrackStream = {
  codec_type?: string
  codec_name?: string
  codec_long_name?: string
  disposition?: { default?: number }
  width?: number
  height?: number
  avg_frame_rate?: string
  r_frame_rate?: string
  duration?: string | number
  nb_frames?: string | number
  profile?: string
  pix_fmt?: string
  color_space?: string
  color_transfer?: string
  color_primaries?: string
  bits_per_raw_sample?: string | number
  bits_per_sample?: string | number
  sample_rate?: string | number
  bit_rate?: string | number
  channel_layout?: string
  side_data_list?: Array<Record<string, unknown>>
  channels?: number
  tags?: Record<string, string>
}

type FfprobeChapter = {
  start_time?: string | number
  end_time?: string | number
  tags?: Record<string, string>
}

export function durationFromProbe(result: FfprobeDurationResult): number {
  const values = [result.format?.duration, ...(result.streams ?? []).map((stream) => stream.duration)]
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0)
  return values.length ? Math.max(...values) : 0
}

export function audioFeaturesFromStreams(streams: FfprobeAudioStream[]): MediaAudioFeatures {
  const primary = streams[0]
  if (!primary) return { atmos: false, codec: '', profile: '', channels: 0, channelLayout: '', sampleRate: 0, bitDepth: 0, bitrate: 0 }
  const atmos = streams.some((stream) => {
    const evidence = [
      stream.codec_name,
      stream.codec_long_name,
      stream.profile,
      stream.channel_layout,
      ...Object.values(stream.tags ?? {}),
      JSON.stringify(stream.side_data_list ?? [])
    ].filter(Boolean).join(' ').toLowerCase()
    return /\batmos\b|\bjoc\b|joint object coding|object.?based audio/.test(evidence)
  })
  return {
    atmos,
    codec: primary.codec_name ?? '',
    profile: primary.profile ?? '',
    channels: primary.channels ?? 0,
    channelLayout: primary.channel_layout ?? '',
    sampleRate: finitePositive(primary.sample_rate),
    bitDepth: finitePositive(primary.bits_per_raw_sample) || finitePositive(primary.bits_per_sample),
    bitrate: finitePositive(primary.bit_rate)
  }
}

function finitePositive(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

function parseFrameRate(value?: string): number {
  if (!value) return 0
  const [numerator, denominator] = value.split('/').map(Number)
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return 0
  return numerator / denominator
}

const MAX_PLAUSIBLE_MEDIA_FPS = 480

function plausibleFrameRate(value: number): number {
  return Number.isFinite(value) && value > 0 && value <= MAX_PLAUSIBLE_MEDIA_FPS ? value : 0
}

function frameRateFromVideoStream(stream: FfprobeTrackStream): number {
  const average = plausibleFrameRate(parseFrameRate(stream.avg_frame_rate))
  if (average) return average

  const frameCount = finitePositive(stream.nb_frames)
  const duration = finitePositive(stream.duration)
  const countedAverage = plausibleFrameRate(frameCount && duration ? frameCount / duration : 0)
  if (countedAverage) return countedAverage

  // r_frame_rate can be a codec/container time base (for example 90000/1),
  // so only use it when it falls within a realistic playback range.
  return plausibleFrameRate(parseFrameRate(stream.r_frame_rate))
}

function bitDepthFromPixelFormat(pixelFormat?: string): number {
  return Number(String(pixelFormat ?? '').match(/(?:p|yuv)\D*(10|12|16)(?:le|be)?$/i)?.[1]) || 0
}

function hdrTypeFromVideoStream(stream: FfprobeTrackStream): string {
  const evidence = [
    stream.profile,
    stream.color_transfer,
    stream.color_primaries,
    JSON.stringify(stream.side_data_list ?? [])
  ].filter(Boolean).join(' ').toLowerCase()
  if (/dolby.?vision|dovi/.test(evidence)) return 'Dolby Vision'
  if (/hdr10\+|smpte.?2094|dynamic hdr plus/.test(evidence)) return 'HDR10+'
  if (/smpte2084|smpte.?st.?2084|pq/.test(evidence)) return 'HDR10'
  if (/arib.?std.?b67|hlg/.test(evidence)) return 'HLG'
  return ''
}

function audioStreamHasAtmos(stream: FfprobeTrackStream): boolean {
  const evidence = [
    stream.codec_name,
    stream.codec_long_name,
    stream.profile,
    stream.channel_layout,
    ...Object.values(stream.tags ?? {}),
    JSON.stringify(stream.side_data_list ?? [])
  ].filter(Boolean).join(' ').toLowerCase()
  return /\batmos\b|\bjoc\b|joint object coding|object.?based audio/.test(evidence)
}

export class MediaProbeService {
  private pending = new Map<number, ProbeJob>()
  private running = new Map<number, ProbeJob>()
  private frameRequests = new Map<number, { token: string; settle: (coverDataUrl: string | null) => void }>()
  private progress: ProbeProgress = { covers: {} }
  private audioFeatureCache = new Map<number, MediaAudioFeatures>()
  private durationCache = new Map<number, number>()
  private trackCache = new Map<number, MediaTrackCatalog>()
  private changedIds = new Set<number>()
  private libraryEmitTimer: ReturnType<typeof setTimeout> | null = null
  private coverDir: string

  constructor(
    private repo: LibraryRepository,
    private logger: Logger,
    private broadcast: (channel: string, payload: unknown) => void,
    coverDirectory: string,
    private readRemoteTags: (item: MediaItem) => Promise<{ title?: string; artist?: string; album?: string; duration?: number; cover?: Buffer; coverMime?: string }>,
    private mediaUrlFor: (item: MediaItem) => string,
    private resolveDiscCover: (item: MediaItem, signal: AbortSignal) => Promise<DiscCoverSource | null>
  ) {
    this.coverDir = coverDirectory
    fs.mkdirSync(this.coverDir, { recursive: true })
  }

  init(): void {
    ipcMain.handle(I.probeGet, () => this.progress)
    ipcMain.handle(I.probeRequest, (_e, mediaIds: number | number[]) => {
      const ids = Array.isArray(mediaIds) ? mediaIds : [mediaIds]
      for (const id of ids) this.request(id)
    })
    ipcMain.handle(I.probeResult, (_e, mediaId: number, token: string, coverDataUrl: string | null) => {
      const request = this.frameRequests.get(mediaId)
      if (request && request.token === token) request.settle(coverDataUrl)
    })
    ipcMain.handle(I.probeCancel, () => this.cancel())
  }

  getCoverPath(mediaId: number): CoverRecord | null {
    const item = this.repo.findById(mediaId)
    if (!item) return null
    if (item.coverPath && fs.existsSync(item.coverPath)) return { coverPath: item.coverPath, mime: mimeFromPath(item.coverPath) }
    return null
  }

  async getChapters(mediaId: number): Promise<Chapter[]> {
    return (await this.getTracks(mediaId)).chapters
  }

  async getAudioFeatures(mediaId: number): Promise<MediaAudioFeatures> {
    const cached = readLru(this.audioFeatureCache, mediaId)
    if (cached) return cached
    const item = this.repo.findById(mediaId)
    const empty: MediaAudioFeatures = { atmos: false, codec: '', profile: '', channels: 0, channelLayout: '', sampleRate: 0, bitDepth: 0, bitrate: 0 }
    if (!item || item.isImage) return empty
    const input = item.protocol === 'local' ? item.url : this.mediaUrlFor(item)
    try {
      const { stdout } = await execFileAsync(resolveMediaCommand('ffprobe'), [
        '-v', 'error',
        '-select_streams', 'a',
        '-show_streams',
        '-of', 'json',
        input
      ], { windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 })
      const parsed = JSON.parse(stdout) as { streams?: FfprobeAudioStream[] }
      const features = audioFeaturesFromStreams(parsed.streams ?? [])
      const current = this.repo.findById(mediaId)
      if (current?.url === item.url) writeLru(this.audioFeatureCache, mediaId, features)
      return features
    } catch (error) {
      this.logger.warn('probe', `audio feature probe failed media=${mediaId}`, error)
      return empty
    }
  }

  async getPlaybackDuration(mediaId: number): Promise<number> {
    const cached = readLru(this.durationCache, mediaId)
    if (cached) return cached
    const item = this.repo.findById(mediaId)
    if (!item || item.isImage) return 0
    if (isBlurayMedia(item)) return item.duration
    const input = item.protocol === 'local' ? item.url : this.mediaUrlFor(item)
    try {
      const { stdout } = await execFileAsync(resolveMediaCommand('ffprobe'), [
        '-v', 'error',
        '-show_entries', 'format=duration:stream=duration',
        '-of', 'json',
        input
      ], { windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024 })
      const duration = durationFromProbe(JSON.parse(stdout) as FfprobeDurationResult)
      if (duration > 0) {
        const current = this.repo.findById(mediaId)
        if (current?.url === item.url) writeLru(this.durationCache, mediaId, duration)
        if (Math.abs(duration - item.duration) > 0.5) {
          this.repo.updateFields(mediaId, { duration })
          this.emitLibrary(mediaId)
        }
        return duration
      }
    } catch {
      void 0
    }
    return item.duration > 0 && Number.isFinite(item.duration) ? item.duration : 0
  }

  async getTracks(mediaId: number, inputOverride?: string): Promise<MediaTrackCatalog> {
    const empty: MediaTrackCatalog = { video: [], audio: [], subtitles: [], chapters: [], width: 0, height: 0, fps: 0 }
    const cached = readLru(this.trackCache, mediaId)
    if (cached) return cached
    const item = this.repo.findById(mediaId)
    if (!item || item.isImage) return empty
    if (isBlurayMedia(item)) return { ...empty, duration: item.duration }
    const input = inputOverride ?? (item.protocol === 'local' ? item.url : this.mediaUrlFor(item))
    try {
      const { stdout } = await execFileAsync(resolveMediaCommand('ffprobe'), [
        '-v', 'error',
        '-show_streams',
        '-show_chapters',
        '-show_format',
        '-of', 'json',
        input
      ], { windowsHide: true, timeout: 45_000, maxBuffer: 8 * 1024 * 1024 })
      const parsed = JSON.parse(stdout) as { streams?: FfprobeTrackStream[]; chapters?: FfprobeChapter[]; format?: { tags?: Record<string, string>; duration?: string; bit_rate?: string } }
      const video: TrackInfo[] = []
      const audio: TrackInfo[] = []
      const subtitles: TrackInfo[] = []
      let width = 0
      let height = 0
      let fps = 0
      let primaryVideo: FfprobeTrackStream | undefined
      for (const stream of parsed.streams ?? []) {
        const kind = stream.codec_type
        const ordinal = kind === 'video' ? video.length : kind === 'audio' ? audio.length : kind === 'subtitle' ? subtitles.length : -1
        if (ordinal < 0) continue
        const tags = stream.tags ?? {}
        const title = cleanMediaText(tags.title) || cleanMediaText(tags.handler_name)
        const language = cleanMediaText(tags.language)
        const info: TrackInfo = {
          id: ordinal,
          title: title || `${kind === 'video' ? 'Video' : kind === 'audio' ? 'Audio' : 'Subtitle'} ${ordinal + 1}`,
          language,
          codec: cleanMediaText(stream.codec_name),
          default: Number(stream.disposition?.default) === 1
        }
        if (kind === 'video') {
          if (!primaryVideo) primaryVideo = stream
          info.width = Number(stream.width) || undefined
          info.height = Number(stream.height) || undefined
          info.profile = cleanMediaText(stream.profile)
          info.fps = frameRateFromVideoStream(stream)
          info.pixelFormat = cleanMediaText(stream.pix_fmt)
          info.colorTransfer = cleanMediaText(stream.color_transfer)
          info.colorPrimaries = cleanMediaText(stream.color_primaries)
          info.bitDepth = finitePositive(stream.bits_per_raw_sample) || bitDepthFromPixelFormat(stream.pix_fmt)
          info.hdrType = hdrTypeFromVideoStream(stream)
          video.push(info)
          if (!width && Number.isFinite(stream.width)) width = Number(stream.width)
          if (!height && Number.isFinite(stream.height)) height = Number(stream.height)
          if (!fps) fps = frameRateFromVideoStream(stream)
        } else if (kind === 'audio') {
          info.profile = cleanMediaText(stream.profile)
          info.channels = finitePositive(stream.channels)
          info.channelLayout = cleanMediaText(stream.channel_layout)
          info.sampleRate = finitePositive(stream.sample_rate)
          info.bitDepth = finitePositive(stream.bits_per_raw_sample) || finitePositive(stream.bits_per_sample)
          info.bitrate = finitePositive(stream.bit_rate)
          info.atmos = audioStreamHasAtmos(stream)
          audio.push(info)
        } else {
          subtitles.push(info)
        }
      }
      const chapters = chaptersFromProbe(parsed.chapters ?? [])
      const colorTransfer = cleanMediaText(primaryVideo?.color_transfer)
      const hdrType = primaryVideo ? hdrTypeFromVideoStream(primaryVideo) : ''
      const pixelFormat = cleanMediaText(primaryVideo?.pix_fmt)
      const pixelBitDepth = bitDepthFromPixelFormat(pixelFormat)
      const result: MediaTrackCatalog = {
        video, audio, subtitles, chapters, width, height, fps,
        duration: finitePositive(parsed.format?.duration),
        bitrate: finitePositive(parsed.format?.bit_rate),
        music: item.isAudio ? musicMetadata(parsed.format?.tags, parsed.streams?.find((stream) => stream.codec_type === 'audio')?.tags) : undefined,
        videoCodec: cleanMediaText(primaryVideo?.codec_name),
        videoProfile: cleanMediaText(primaryVideo?.profile),
        pixelFormat,
        colorSpace: cleanMediaText(primaryVideo?.color_space),
        colorTransfer,
        colorPrimaries: cleanMediaText(primaryVideo?.color_primaries),
        bitDepth: finitePositive(primaryVideo?.bits_per_raw_sample) || pixelBitDepth,
        hdrType
      }
      const current = this.repo.findById(mediaId)
      if (current?.url === item.url) writeLru(this.trackCache, mediaId, result)
      return result
    } catch (error) {
      this.logger.warn('probe', `track probe failed media=${mediaId}`, error)
      return empty
    }
  }

  request(mediaId: number, frames?: VideoCoverFrame[]): boolean {
    const item = this.repo.findById(mediaId)
    if (!item || item.isImage) return false
    const disc = isBlurayMedia(item)
    if (disc && item.protocol !== 'local' && !frames?.length) return false
    // Import- or playback-triggered probing is a one-shot operation. Manual cover
    // regeneration resets this flag explicitly.
    if (item.metaProbed && (!disc || item.coverPath)) return false
    return this.enqueueProbe(item, frames)
  }

  private enqueueProbe(item: MediaItem, frames?: VideoCoverFrame[]): boolean {
    const mediaId = item.id
    if (this.pending.has(mediaId) || this.running.get(mediaId)?.controller.signal.aborted === false) return false
    this.pending.set(mediaId, { mediaId, url: item.url, frames, controller: new AbortController() })
    // Do not let synchronous tag parsing delay the playback planning IPC.
    setImmediate(() => void this.drain())
    return true
  }

  regenerateCover(mediaId: number): boolean {
    const item = this.repo.findById(mediaId)
    if (!item || item.isImage || this.running.get(mediaId)?.controller.signal.aborted === false) return false
    this.forgetMedia(mediaId)
    this.repo.updateFields(mediaId, { metaProbed: false })
    const queued = this.enqueueProbe(item)
    this.emitLibrary(mediaId)
    return queued
  }

  removeTemporaryCover(coverPath: string | null): void {
    if (!coverPath) return
    const resolved = path.resolve(coverPath)
    if (path.dirname(resolved) !== path.resolve(this.coverDir)) return
    try {
      fs.rmSync(resolved, { force: true })
    } catch {
      void 0
    }
  }

  dispose(): void {
    this.cancel()
    if (this.libraryEmitTimer) clearTimeout(this.libraryEmitTimer)
    this.changedIds.clear()
  }

  cancel(): void {
    this.pending.clear()
    for (const job of this.running.values()) job.controller.abort()
    this.setProgress({ covers: {} })
  }

  forgetMedia(mediaId: number): void {
    this.changedIds.delete(mediaId)
    this.pending.delete(mediaId)
    this.running.get(mediaId)?.controller.abort()
    this.setCoverStage(mediaId)
    this.audioFeatureCache.delete(mediaId)
    this.durationCache.delete(mediaId)
    this.trackCache.delete(mediaId)
  }

  private drain(): void {
    for (const [mediaId, job] of this.pending) {
      if (this.running.size >= MAX_CONCURRENT_PROBES) break
      if (this.running.has(mediaId)) continue
      this.pending.delete(mediaId)
      this.running.set(mediaId, job)
      void this.runProbe(job)
    }
  }

  private async runProbe(job: ProbeJob): Promise<void> {
    const { signal } = job.controller
    try {
      const item = this.repo.findById(job.mediaId)
      if (item?.url === job.url && !signal.aborted) {
        if (item.protocol === 'local' && !fs.existsSync(item.url)) {
          this.repo.updateFields(item.id, { sourceAvailable: false, metaProbed: true })
          this.emitLibrary(item.id)
        } else {
          if (!item.isAudio) this.setCoverStage(item.id, 'reading')
          const tags = isBlurayMedia(item) ? {}
            : item.protocol === 'local' ? await probeTags(job.url) : await this.readRemoteTags(item)
          await this.finishProbe(item, tags, signal, job.frames)
          if (!signal.aborted) this.emitLibrary(item.id)
        }
      }
    } catch (err) {
      if (!signal.aborted) this.logger.warn('probe', `probe failed for ${job.url}`, err as Error)
    } finally {
      this.running.delete(job.mediaId)
      this.setCoverStage(job.mediaId)
      setImmediate(() => this.drain())
    }
  }

  private async finishProbe(item: MediaItem, metadata: EmbeddedMediaMetadata, signal: AbortSignal, discFrames?: VideoCoverFrame[]): Promise<void> {
    signal.throwIfAborted()
    const isVideo = !item.isAudio && !item.isImage
    const disc = isBlurayMedia(item)
    const input = disc || item.protocol === 'local' ? item.url : this.mediaUrlFor(item)
    let coverPath: string | null = null
    let duration = metadata.duration || item.duration
    if (metadata.cover && !nativeImage.createFromBuffer(metadata.cover).isEmpty()) {
      coverPath = this.saveCover(item.id, metadata.cover, metadata.coverMime ?? 'image/jpeg')
    }
    if (!coverPath && !disc) {
      const embedded = await this.findAttachedPictures(input, signal)
      duration ||= embedded.duration
      for (const picture of embedded.pictures) {
        signal.throwIfAborted()
        const image = await this.readCoverImage(input, String(picture.index), signal)
        if (image.isEmpty()) continue
        coverPath = this.saveCover(item.id, image.toPNG(), 'image/png')
        if (coverPath) break
      }
    }
    if (!coverPath && isVideo && !signal.aborted) {
      if (disc) {
        coverPath = await this.captureDiscCover(item, signal, discFrames)
      } else {
        this.setCoverStage(item.id, 'capturing')
        coverPath = await this.captureVideoFrame(item.id, { input, time: videoCoverTime(duration) }, signal)
        if (!coverPath && !signal.aborted) {
          const data = await this.requestRendererFrame(item, signal)
          const jpeg = 'data:image/jpeg;base64,'
          if (typeof data === 'string' && data.startsWith(jpeg)) {
            coverPath = this.saveCover(item.id, Buffer.from(data.slice(jpeg.length), 'base64'), 'image/jpeg')
          }
        }
      }
    }

    const current = this.repo.findById(item.id)
    if (current?.url !== item.url || signal.aborted) {
      this.removeTemporaryCover(coverPath)
      return
    }
    if (current.coverPath !== item.coverPath && coverPath) {
      this.removeTemporaryCover(coverPath)
      coverPath = null
    }
    this.repo.updateFields(item.id, {
      title: current.title !== item.title ? current.title : metadata.title ?? current.title,
      artist: current.artist !== item.artist ? current.artist : metadata.artist ?? current.artist,
      album: current.album !== item.album ? current.album : metadata.album ?? current.album,
      duration: disc ? current.duration : duration || current.duration,
      coverPath: coverPath ?? current.coverPath,
      metaProbed: !disc || coverPath !== null
    })
    if (coverPath && current.coverPath !== coverPath) this.removeTemporaryCover(current.coverPath)
  }

  private async findAttachedPictures(input: string, signal: AbortSignal) {
    try {
      const { stdout } = await execFileAsync(resolveMediaCommand('ffprobe'), [
        '-v', 'error', '-select_streams', 'v',
        '-show_entries', 'stream=index:stream_disposition=attached_pic:stream_tags=filename:format=duration',
        '-of', 'json', input
      ], { windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024, signal })
      const result = JSON.parse(stdout) as { streams?: AttachedPicture[]; format?: { duration?: string } }
      const pictures = (result.streams ?? []).filter((stream) => stream.disposition?.attached_pic === 1)
      const isCover = (picture: AttachedPicture) => /^(?:cover|front|folder)\./i.test(picture.tags?.filename ?? '')
      pictures.sort((a, b) => Number(isCover(b)) - Number(isCover(a)))
      return { pictures, duration: Number(result.format?.duration) || 0 }
    } catch {
      return { pictures: [], duration: 0 }
    }
  }

  private async readCoverImage(input: string, stream: string, signal: AbortSignal, seek?: VideoCoverFrame) {
    const timing = seek ? [...(seek.absoluteTimestamp ? ['-seek_timestamp', '1'] : []), '-ss', seek.time.toFixed(3)] : []
    const displayHeight = `min(ih,${coverFrameLimit}/max(1,dar))`
    const filters = seek ? [
      '-vf', `scale=w='max(1,round(${displayHeight}*dar))':h='max(1,round(${displayHeight}))',setsar=1`
    ] : []
    try {
      const { stdout } = await execFileAsync(resolveMediaCommand('ffmpeg'), [
        '-hide_banner', '-loglevel', 'error', '-filter_threads', '1', '-threads', '2', ...timing, '-i', input, '-map', `0:${stream}`,
        '-frames:v', '1', ...filters, '-threads', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'
      ], { windowsHide: true, timeout: 30_000, maxBuffer: 24 * 1024 * 1024, encoding: 'buffer', signal })
      return nativeImage.createFromBuffer(stdout)
    } catch {
      return nativeImage.createEmpty()
    }
  }

  private async captureDiscCover(item: MediaItem, signal: AbortSignal, playbackFrames?: VideoCoverFrame[]): Promise<string | null> {
    let source: DiscCoverSource | null = null
    try {
      if (!playbackFrames?.length) source = await this.resolveDiscCover(item, signal)
      signal.throwIfAborted()
      const frames = playbackFrames ?? source?.coverFrames ?? (item.protocol === 'local'
        ? discCoverTimes(item.duration).map((time) => ({ input: `bluray:${blurayDevicePath(item.url)}`, time })) : [])
      if (frames.length) this.setCoverStage(item.id, 'capturing')
      for (const frame of frames) {
        signal.throwIfAborted()
        const coverPath = await this.captureVideoFrame(item.id, frame, signal, true)
        if (coverPath) return coverPath
      }
      return null
    } finally {
      source?.dispose?.()
    }
  }

  private async captureVideoFrame(mediaId: number, frame: VideoCoverFrame, signal: AbortSignal, rejectDark = false): Promise<string | null> {
    const image = await this.readCoverImage(frame.input, 'V:0', signal, frame)
    if (signal.aborted || image.isEmpty()) return null
    const { width, height } = image.getSize()
    const pixels = image.toBitmap()
    if (rejectDark && !videoCoverHasPicture(pixels, width, height)) return null
    const rect = videoCoverCrop(pixels, width, height)
    const cropped = image.crop(rect)
    const cover = cropped.resize({ ...videoCoverSize(rect.width, rect.height), quality: 'best' })
    return this.saveCover(mediaId, cover.toJPEG(87), 'image/jpeg')
  }

  private requestRendererFrame(item: MediaItem, signal: AbortSignal): Promise<string | null> {
    const token = crypto.randomUUID()
    const url = this.mediaUrlFor(item)
    return new Promise((resolve) => {
      const settle = (data: string | null) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        this.frameRequests.delete(item.id)
        resolve(data)
      }
      const cancel = () => {
        settle(null)
        this.broadcast(E.probeFrameCanceled, { token })
      }
      const timer = setTimeout(cancel, 35_000).unref()
      this.frameRequests.set(item.id, { token, settle })
      signal.addEventListener('abort', cancel, { once: true })
      this.broadcast(E.probeFrameRequested, { mediaId: item.id, token, url })
    })
  }

  private saveCover(mediaId: number, data: Buffer, mime: string): string | null {
    let file: string | null = null
    try {
      const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : mime.includes('bmp') ? 'bmp' : 'jpg'
      file = path.join(this.coverDir, `${mediaId}-${crypto.randomUUID()}.${ext}`)
      fs.writeFileSync(file, data)
      return file
    } catch (err) {
      this.removeTemporaryCover(file)
      this.logger.warn('probe', 'cover save failed', err as Error)
      return null
    }
  }

  private setCoverStage(mediaId: number, stage?: CoverGenerationStage): void {
    if (this.progress.covers[mediaId] === stage) return
    const covers = { ...this.progress.covers }
    if (stage) covers[mediaId] = stage
    else delete covers[mediaId]
    this.setProgress({ ...this.progress, covers })
  }

  private setProgress(p: ProbeProgress): void {
    this.progress = p
    this.broadcast(E.probeProgress, p)
  }

  private emitLibrary(mediaId: number): void {
    this.changedIds.add(mediaId)
    if (this.libraryEmitTimer) return
    this.libraryEmitTimer = setTimeout(() => {
      this.libraryEmitTimer = null
      const ids = Array.from(this.changedIds)
      this.changedIds.clear()
      const items = this.repo.findByIds(ids).filter(item => !item.isImage)
      if (items.length) this.broadcast(E.libraryDelta, {items})
    }, 120)
  }
}

function chaptersFromProbe(raw: FfprobeChapter[]): Chapter[] {
  return raw
    .map((chapter, index): Chapter | null => {
      const time = Number(chapter.start_time)
      const end = Number(chapter.end_time)
      if (!Number.isFinite(time) || time < 0) return null
      const title = cleanMediaText(chapter.tags?.title) || `Chapter ${index + 1}`
      return { title, time, duration: Number.isFinite(end) && end > time ? end - time : 0 }
    })
    .filter((chapter): chapter is Chapter => chapter !== null)
    .sort((a, b) => a.time - b.time)
}

export function fingerprintFor(pathOrUrl: string, size: number): string {
  return crypto.createHash('sha1').update(`${pathOrUrl}|${size}`).digest('hex').slice(0, 16)
}

function mimeFromPath(p: string): string {
  const ext = path.extname(p).slice(1).toLowerCase()
  if (ext === 'png') return 'image/png'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'bmp') return 'image/bmp'
  return 'image/jpeg'
}

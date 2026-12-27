export interface MediaArtwork {
  poster: string | null
  fanart: string | null
  custom: boolean
  revision: number
}

export interface MediaItem {
  id: number
  url: string
  fileName: string
  isAudio: boolean
  isImage: boolean
  sourceId: number | null
  remotePath: string | null
  protocol: string
  sourceName: string
  sourceAvailable: boolean
  title: string
  artist: string
  album: string
  favorite: boolean
  addedAt: number
  fileSize?: number
  lastPlayedAt: number
  lastPosition: number
  duration: number
  coverPath: string | null
  metaProbed: boolean
}

export function isNetworkBlurayMedia(item: Pick<MediaItem, 'sourceId' | 'remotePath'>): boolean {
  return item.sourceId != null && /(?:\.iso|\/index\.bdmv)$/i.test(item.remotePath ?? '')
}

export function isBlurayMedia(item: Pick<MediaItem, 'protocol' | 'url' | 'sourceId' | 'remotePath'>): boolean {
  return isNetworkBlurayMedia(item) || (item.protocol === 'local' && /(?:\.iso$|[\\/]BDMV[\\/]index\.bdmv$)/i.test(item.url))
}

export function isBlurayDriveMedia(item: Pick<MediaItem, 'protocol' | 'url'>): boolean {
  return item.protocol === 'local' && /^[a-z]:[\\/]BDMV[\\/]index\.bdmv$/i.test(item.url)
}

export interface LocalImportResult {
  added: number
  playableFileIds: number[]
}

export function cleanMediaText(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || /[\u0000-\u001f\u007f-\u009f\ufffd]/.test(text)) return ''
  return text
}

const TITLE_TECH_TOKEN = /\b(?:2160p|1080p|720p|576p|480p|4k|8k|hdr(?:10\+?)?|dolby|vision|bluray|blu-ray|web[- .]?dl|webrip|bdrip|remux|x26[45]|h[ .]?26[45]|hevc|av1|aac|dts|atmos|\d{2,3}\s*fps)\b/gi
const TITLE_YEAR_TOKEN = /(?:^|[\s._([{_-])(?:19|20)\d{2}(?=$|[\s._)\]}-])/g

/** Prefer embedded metadata titles; fall back to a readable filename. */
export function displayMediaTitle(title: string, fileName: string): string {
  const tagged = cleanMediaText(title)
  const rawFileName = cleanMediaText(fileName)
  if (tagged && tagged !== rawFileName) return tagged
  const source = rawFileName.replace(/\.[a-z0-9]{2,5}$/i, '').trim()
  if (!source) return tagged || rawFileName

  TITLE_YEAR_TOKEN.lastIndex = 0
  const releaseYear = [...source.matchAll(TITLE_YEAR_TOKEN)].reverse().find((match) => {
    TITLE_TECH_TOKEN.lastIndex = 0
    return TITLE_TECH_TOKEN.test(source.slice((match.index ?? 0) + match[0].length))
  })
  const trimmed = releaseYear?.index != null
    ? source.slice(0, releaseYear.index + releaseYear[0].length)
    : source
  TITLE_TECH_TOKEN.lastIndex = 0
  const display = trimmed
    .replace(TITLE_TECH_TOKEN, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s[\](){}-]+|[\s[\](){}-]+$/g, '')
    .trim()
  return display || tagged || rawFileName
}

export interface QueueEntry {
  position: number
  mediaId: number
  title: string
  artist: string
  duration: number
  isAudio: boolean
  isImage: boolean
}

export interface Playlist {
  id: number
  name: string
  createdAt: number
  entries: QueueEntry[]
}

export interface ManagedFolder {
  path: string
  lastScanned: number
  scanning: boolean
  found: number
}

export type RemoteProtocol = 'http' | 'ftp' | 'ftps' | 'webdav' | 'smb' | 'sftp'

export interface RemoteSource {
  id: number
  name: string
  protocol: RemoteProtocol
  host: string
  port: number
  username: string
  basePath: string
  secure?: boolean
  tlsMode?: 'none' | 'explicit' | 'implicit'
  domain?: string
  authMode?: 'password' | 'privateKey'
  privateKeyPath?: string
  hasPassword: boolean
  autoReconnect?: boolean
  createdAt: number
}

export interface RemoteSourceInput {
  name: string
  protocol: RemoteProtocol
  host: string
  port: number
  username: string
  password: string
  basePath: string
  secure?: boolean
  tlsMode?: 'none' | 'explicit' | 'implicit'
  domain?: string
  authMode?: 'password' | 'privateKey'
  privateKeyPath?: string
  rememberPassword?: boolean
  autoReconnect?: boolean
}

export interface RemoteEntry {
  name: string
  isDirectory: boolean
  size: number
  modifiedAt: number
}

export interface LyricsWord {
  time: number
  endTime?: number
  text: string
}

export interface LyricsLine {
  time: number
  endTime?: number
  text: string
  words?: LyricsWord[]
}

export interface LyricsData {
  lines: LyricsLine[]
  title?: string
  artist?: string
  album?: string
  offsetMs: number
  source: 'external' | 'embedded' | 'none'
}

export interface Chapter {
  title: string
  time: number
  duration: number
}

export interface TrackInfo {
  id: number
  title: string
  language: string
  /** ffprobe codec name; useful for deciding whether a subtitle can be rendered as text. */
  codec?: string
  /** Whether the container marks this track as the default. */
  default?: boolean
  width?: number
  height?: number
  profile?: string
  fps?: number
  pixelFormat?: string
  colorTransfer?: string
  colorPrimaries?: string
  bitDepth?: number
  hdrType?: string
  channels?: number
  channelLayout?: string
  sampleRate?: number
  bitrate?: number
  atmos?: boolean
}

export interface MediaTrackCatalog {
  duration?: number
  bitrate?: number
  music?: AudioMetadata
  video: TrackInfo[]
  audio: TrackInfo[]
  subtitles: TrackInfo[]
  chapters: Chapter[]
  width: number
  height: number
  fps: number
  videoCodec?: string
  videoProfile?: string
  pixelFormat?: string
  colorSpace?: string
  colorTransfer?: string
  colorPrimaries?: string
  bitDepth?: number
  hdrType?: string
}

export interface AudioMetadata {
  title: string
  artist: string
  album: string
  albumArtist: string
  composer: string
  genre: string
  date: string
  track: string
  disc: string
  publisher: string
  copyright: string
  comment: string
}

export interface VideoPreviewFrame {
  time: number
  path: string
}

export interface VideoPreviewResult {
  mediaId: number
  requestId: string
  status: 'generating' | 'ready' | 'needs-download' | 'error' | 'cancelled'
  frames: VideoPreviewFrame[]
  imagePath?: string
  error?: 'tool-missing' | 'read-limit' | 'range-unsupported'
  total: number
}

export interface MediaAudioFeatures {
  atmos: boolean
  codec: string
  profile: string
  channels: number
  channelLayout: string
  sampleRate: number
  bitDepth: number
  bitrate: number
}

export interface MediaInfoData {
  duration: number
  width: number
  height: number
  bitrate: number
  fps: number
  hdr: boolean
  videoTracks: TrackInfo[]
  audioTracks: TrackInfo[]
  subtitleTracks: TrackInfo[]
  chapters: Chapter[]
}

export type SessionPhase = 'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'error'
export type MediaKind = 'video' | 'audio'

export interface SessionState {
  phase: SessionPhase
  kind: MediaKind
  mediaId: number | null
  position: number
  duration: number
  paused: boolean
  loaded: boolean
  buffering: boolean
  /** Seconds of media buffered ahead of the current playback position. */
  bufferedSeconds?: number
  /** Actual bytes-per-second rate observed by the application's stream proxy. */
  networkSpeed?: number
  seeking: boolean
  idle: boolean
  error: string | null
  volume: number
  muted: boolean
  speed: number
  repeatMode: 'none' | 'all' | 'one'
  shuffle: boolean
  lastPositionKnown: number
}

export interface PlayRequest {
  mediaIds: number[]
  index: number
  action: 'play' | 'playNext' | 'playPrevious' | 'resume' | 'restart'
}

export type PlayPlanResult =
  | 'ready'
  | 'invalidRequest'
  | 'localFileMissing'
  | 'remoteSourceMissing'
  | 'remoteBlurayUnavailable'
  | 'remoteBlurayImageUnavailable'

export interface PlayPlan {
  onlineId?: string
  ok: boolean
  result: PlayPlanResult
  item: MediaItem | null
  url: string
  kind: MediaKind
  resumePosition: number
  discChapters?: Chapter[]
}

export interface HudStats {
  cpu: number
  gpu: number
  memoryMb: number
  networkBps: number
  fps: number
  cpuUnavailable: boolean
  gpuUnavailable: boolean
}

export interface NotificationItem {
  id: number
  kind: 'info' | 'success' | 'error' | 'update'
  title: string
  message?: string
  action?: { label: string; handler: () => void }
}

export const DOWNLOAD_FILE_NOT_IN_BACKUP = 'download-file-not-in-backup'

export interface DownloadTask {
  id: number
  sourceId: number
  sourceName: string
  remotePath: string
  fileName: string
  localPath: string
  bytesTotal: number
  bytesDone: number
  speedBps: number
  status: 'queued' | 'running' | 'paused' | 'completed' | 'cancelled' | 'error'
  error: string | null
  createdAt: number
  threadCount: number
  speedLimitMbps: number
  segments: DownloadSegment[]
}

export interface DownloadSegment {
  start: number
  end: number
  done: number
}

export interface DownloadOptions {
  threadCount: number
  speedLimitMbps: number
}

export interface UpdateStatus {
  status: 'checking' | 'available' | 'uptodate' | 'error' | 'disabled'
  version?: string
  url?: string
  message?: string
}

export type CoverGenerationStage = 'reading' | 'capturing'

export interface ProbeProgress {
  covers: Readonly<Partial<Record<number, CoverGenerationStage>>>
}

export interface FolderScanProgress {
  folder: string
  phase: 'scanning' | 'done' | 'error'
  found: number
  message?: string
}

export interface WindowState {
  maximized: boolean
  fullscreen: boolean
}

export type Section =
  | 'home'
  | 'onlineMusic'
  | 'videos'
  | 'music'
  | 'playlists'
  | 'remote'
  | 'downloads'
  | 'settings'
  | 'library'
  | 'player'

export interface NavState {
  detailsOrigin?: 'home'
  section: Section
  mediaId?: number
  playlistId?: number
  remoteTab?: 'sources' | 'config' | 'browser' | 'downloads'
  sourceId?: number
  remoteProtocol?: Exclude<RemoteProtocol, 'ftps'>
}

export interface NotificationRecord {
  id: string
  kind: 'info' | 'success' | 'error'
  title?: string
  message: string
  createdAt: number
}

export const MEDIA_VIDEO_EXTS = [
  'mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'wmv', 'asf', 'flv', 'f4v',
  'mpg', 'mpeg', 'mpe', 'm1v', 'm2v', 'vob', 'ts', 'm2ts', 'mts', '3gp',
  '3g2', 'ogv', 'ogm', 'rm', 'rmvb', 'divx', 'dv', 'mxf', 'wtv', 'nsv',
  'mj2', 'mjp2', 'm4p', 'f4p'
]
export const MEDIA_AUDIO_EXTS = [
  'mp3', 'mp2', 'mp1', 'mpa', 'flac', 'wav', 'aiff', 'aif', 'aifc', 'au',
  'snd', 'ogg', 'oga', 'ogx', 'm4a', 'm4b', 'aac', 'opus', 'wma', 'ape',
  'mka', 'amr', 'wv', 'tta', 'dts', 'ac3', 'eac3', 'dsf', 'dff', 'mpc',
  'mid', 'midi', 'ra', 'ram', 'spx', 'xm', 'mod', 's3m', 'it'
]
export const MEDIA_EXTS = [...MEDIA_VIDEO_EXTS, ...MEDIA_AUDIO_EXTS]

const extOf = (e: string): string => {
  const lower = e.toLowerCase().replace(/\\/g, '/')
  const idx = lower.lastIndexOf('.')
  return idx >= 0 ? lower.slice(idx + 1) : lower
}

export const isVideoExt = (e: string) => MEDIA_VIDEO_EXTS.includes(extOf(e))
export const isAudioExt = (e: string) => MEDIA_AUDIO_EXTS.includes(extOf(e))
export const isMediaExt = (e: string) => isVideoExt(e) || isAudioExt(e)

export function classifyFile(name: string): MediaKind | null {
  const idx = name.lastIndexOf('.')
  if (idx < 0) return null
  const ext = name.slice(idx + 1).toLowerCase()
  if (isVideoExt(ext)) return 'video'
  if (isAudioExt(ext)) return 'audio'
  return null
}

export function formatTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) sec = 0
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`
}

export function formatBytes(n: number): string {
  if (!isFinite(n) || n < 0) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function formatBps(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB/s` : `${(n / 1024).toFixed(0)} KB/s`
}

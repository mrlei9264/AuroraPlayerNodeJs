import type { LyricsData } from './types'

export const MUSIC_PAGE_SIZE = 30
export type MusicPlatform = 'netease' | 'qq'
export const isMusicPlatform = (value?: string): value is MusicPlatform => value === 'netease' || value === 'qq'
export type MusicCollection = 'daily' | 'liked' | 'created' | 'collected' | 'tracks'
export type MusicIssue = 'login' | 'engine' | 'unavailable' | 'timeout' | 'response' | 'failed' | 'expired'
  | 'qqWeb' | 'qqUnavailable' | 'qqLibrary' | 'qqConnectionClosed' | 'qqLogin' | 'neteaseWeb' | 'neteaseUnavailable'

export interface MusicEntry {
  platform: MusicPlatform
  id: string
  kind: 'song' | 'playlist'
  title: string
  artist: string
  album: string
  cover: string
  seconds: number
  playable: boolean
}
export interface MusicPageResult {
  entries: MusicEntry[]
  nextOffset?: number
  total?: number
  limited?: boolean
}
export interface MusicProfile {
  nickname: string
  avatar: string
}
export interface MusicDetails {
  title?: string
  artist?: string
  album?: string
  cover?: string
  seconds?: number
  lyrics?: LyricsData
}

export type MusicRequest =
  | { action: 'details'; id: string }
  | { action: 'profile' | 'logout' | 'login' }
  | { action: 'browse'; collection: MusicCollection; playlistId?: string; offset?: number }
  | { action: 'play'; id: string; playerId: string }
  | { action: 'release'; playerId: string }

export type MusicResponse<T> = { ok: true; data: T } | { ok: false; issue: MusicIssue }

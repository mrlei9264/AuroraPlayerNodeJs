import { useEffect, useSyncExternalStore } from 'react'
import { musicBrowsers } from './onlineMusicBrowser'
import { I } from '../../shared/channels'
import type { PlayPlan } from '../../shared/types'
import type { MusicEntry, MusicIssue, MusicProfile, MusicPlatform, MusicRequest, MusicResponse } from '../../shared/onlineMusic'

export async function musicRequest<T>(request: MusicRequest, platform: MusicPlatform): Promise<T> {
  const result = await window.aurora.invoke(I.onlineMusic, platform, request) as MusicResponse<T>
  if (!result.ok) {
    if (platform === 'qq' && result.issue === 'qqLogin') updateAccount('qq', { issue: 'login' })
    if ((request.action === 'browse' || request.action === 'play') && result.issue === 'login') {
      updateAccount(platform, { issue: result.issue })
    }
    throw new Error(result.issue)
  }
  return result.data
}

// The page unmounts on every visit to the player. Share one account lookup
// across routes, without persisting account details or credentials to disk.
type Account = { profile?: MusicProfile; historyRevision?: number; issue?: MusicIssue; loading?: boolean }
const accounts: Record<MusicPlatform, Account> = { netease: {}, qq: {} }
const subscribers = new Set<() => void>()
function subscribe(listener: () => void) {
  subscribers.add(listener)
  return () => { subscribers.delete(listener) }
}
function updateAccount(platform: MusicPlatform, next: Account) {
  if (accounts[platform].profile && !next.profile) musicBrowsers[platform].reset()
  accounts[platform] = next
  subscribers.forEach(listener => listener())
}
export async function recordOnlinePlay(platform: MusicPlatform, id: string, playerId: string) {
  try {
    const historyCount = await musicRequest<number>({ action: 'played', id, playerId }, platform)
    const account = accounts[platform]
    if (account.profile && !account.loading) {
      updateAccount(platform, { ...account, profile: { ...account.profile, historyCount },
        historyRevision: (account.historyRevision ?? 0) + 1 })
    }
  } catch { /* A superseded player or a history write failure must not interrupt audio. */ }
}

export async function refreshAccount(platform: MusicPlatform, login = false) {
  const pending = { profile: accounts[platform].profile, historyRevision: accounts[platform].historyRevision, loading: true }
  updateAccount(platform, pending)
  try {
    const profile = await musicRequest<MusicProfile>({ action: login ? 'login' : 'profile' }, platform)
    if (accounts[platform] === pending) updateAccount(platform, { profile, historyRevision: (pending.historyRevision ?? 0) + 1 })
  } catch (error) {
    const issue = issueOf(error)
    if (accounts[platform] === pending) updateAccount(platform, { issue, historyRevision: pending.historyRevision, profile: issue === 'login' ? undefined : pending.profile })
  }
}
export function useMusicAccount(platform: MusicPlatform) {
  const snapshot = useSyncExternalStore(subscribe, () => accounts[platform])
  useEffect(() => {
    const account = accounts[platform]
    if (!account.loading && !account.profile && !account.issue) void refreshAccount(platform)
  }, [platform])
  return snapshot
}
export async function logoutMusic(platform: MusicPlatform) {
  await musicRequest({ action: 'logout' }, platform)
  updateAccount(platform, { issue: 'login' })
}

const errors: Record<MusicIssue, [string, string]> = {
  searchFailed: ['音乐搜索失败，请稍后重试。', 'Search failed. Please try again.'],
  qqConnectionClosed: ['连接 QQ 音乐时连接被关闭，重试后仍未恢复。请检查网络、代理或安全软件。', 'The connection to QQ Music closed again after retrying. Check your network, proxy or security software.'],
  qqLibrary: ['QQ 音乐列表加载失败，请重试或检查登录状态。', 'Could not load the QQ Music list. Retry or check your sign-in status.'],
  qqWeb: ['QQ 音乐网页连接失败，请检查网络或重新登录。', 'Unable to connect to QQ Music. Check your connection or sign in again.'],
  qqLogin: ['请先登录 QQ 音乐，再尝试播放。', 'Sign in to QQ Music to play this track.'],
  qqUnavailable: ['QQ 音乐未提供可用的播放地址，请检查登录状态和歌曲权限。', 'QQ Music did not supply a playable stream. Check your sign-in and track access.'],
  neteaseWeb: ['网易云音乐网页连接失败，请检查网络后重试。', 'Could not connect to NetEase Music. Check your network and retry.'],
  neteaseUnavailable: ['网易云音乐未提供可用的播放地址，请检查账号和歌曲权限。', 'NetEase Music did not provide a playable stream for this account.'],
  expired: ['本次登录已超时，请重新登录。', 'Sign-in timed out. Please try again.'],
  login: ['登录已失效，请重新登录。', 'Please sign in again.'],
  engine: ['Aurora 内置音频引擎不可用，请检查应用文件是否完整。', 'The built-in audio engine is unavailable. Check the Aurora installation.'],
  unavailable: ['该内容暂不可用，请检查账号权限或重新搜索。', 'Unavailable. Check your account permissions or search again.'],
  timeout: ['音乐平台响应超时，请稍后再试。', 'The music service timed out. Try again later.'],
  response: ['无法读取音乐平台返回的数据。', 'Unable to read the music service response.'],
  failed: ['操作未完成，请检查网络和登录状态。', 'Check your connection and sign-in status.']
}
export function issueOf(error: unknown): MusicIssue {
  return error instanceof Error && Object.hasOwn(errors, error.message) ? error.message as MusicIssue : 'failed'
}
export const musicError = (issue: MusicIssue, zh: boolean) => errors[issue][zh ? 0 : 1]
export function musicAccessLabel(access: MusicEntry['access'], zh: boolean) {
  if (access === 'vipQuality') return zh ? 'VIP 音质' : 'VIP audio'
  if (access === 'paid') return zh ? '付费' : 'Paid'
  return access === 'vip' ? 'VIP' : ''
}

export function onlinePlaybackError(message: string | null, zh: boolean) {
  if (!message || !Object.hasOwn(errors, message)) return null
  return musicError(message as MusicIssue, zh)
}

// Negative IDs only live in the current queue. Never insert temporary songs or
// expiring media locations into the library or playback history.
export type OnlineEntry = MusicEntry & { mediaId: number }
export function onlinePlan(song: OnlineEntry): PlayPlan {
  const url = song.platform + '://song/' + song.id
  return {
    ok: true, result: 'ready', kind: 'audio', url, resumePosition: 0, onlineId: song.id,
    item: {
      id: song.mediaId, url, fileName: song.title, title: song.title, album: song.album, artist: song.artist,
      isAudio: true, isImage: false, coverPath: song.cover || null, duration: song.seconds,
      sourceId: null, remotePath: null, protocol: song.platform, sourceName: song.platform === 'qq' ? 'QQ 音乐' : '网易云音乐', sourceAvailable: true,
      favorite: false, addedAt: 0, lastPlayedAt: 0, lastPosition: 0, metaProbed: true
    }
  }
}

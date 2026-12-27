import { randomUUID } from 'node:crypto'
import { attachSpectrum, ownedPlayer } from './liveSpectrum'
import { ipcMain, type BrowserWindow } from 'electron'
import type { MpvMain } from 'electron-mpv-video/main'
import { I } from '../../shared/channels'
import type { MusicPlatform, MusicProfile, MusicRequest, MusicResponse } from '../../shared/onlineMusic'
import type { Db } from '../library/db'
import { musicHistory } from './history'
import { NeteaseWeb } from './netease'
import { QQWeb } from './qqWeb'
import { MusicError, type MusicProvider } from './provider'

export function registerOnlineMusic(getWindow: () => BrowserWindow | null, native: MpvMain | null, db: Db) {
  const history = musicHistory(db)
  const providers = new Map<MusicPlatform, MusicProvider>([
    ['netease', new NeteaseWeb(getWindow)], ['qq', new QQWeb(getWindow)]
  ])
  let closing = false
  type Playback = {
    platform: MusicPlatform
    playerId: string
    account: string
    songId: string
    recorded?: boolean
    request: AbortController
    stopMeter?: () => void
  }
  let active: Playback | undefined
  function release() {
    active?.request.abort()
    active?.stopMeter?.()
    active = undefined
  }

  ipcMain.handle(I.onlineMusic, async (event, platform: MusicPlatform, input: MusicRequest): Promise<MusicResponse<unknown>> => {
    const owner = getWindow()?.webContents
    const provider = providers.get(platform)
    if (closing || !owner || event.sender !== owner || event.senderFrame !== owner.mainFrame || !provider || !input) {
      return { ok: false, issue: 'unavailable' }
    }
    try {
      if (input.action === 'browse' && input.collection === 'search') {
        const query = typeof input.query === 'string' ? input.query.trim() : ''
        if (!query || query.length > 100 || query.includes('\0')) throw new MusicError('searchFailed')
        input = { ...input, query }
      }
      if (input.action === 'profile' || input.action === 'login') {
        const profile = await provider.request(input) as MusicProfile
        return { ok: true, data: { ...profile, historyCount: history.count(platform, provider.userId) } }
      }
      if (input.action === 'history') return { ok: true, data: history.page(platform, provider, input.offset) }
      if (input.action === 'played') {
        const song = provider.songs.get(input.id)
        if (!active || active.recorded || active.platform !== platform || active.playerId !== input.playerId ||
            active.songId !== input.id || !active.account || active.account !== provider.userId || !song?.playable) {
          throw new MusicError('unavailable')
        }
        const count = history.record(active.account, song)
        active.recorded = true
        return { ok: true, data: count }
      }
      if (input.action === 'release') {
        if (active?.platform === platform && active.playerId === input.playerId) release()
        return { ok: true, data: undefined }
      }
      if (input.action === 'logout' && active?.platform === platform) release()
      if (input.action !== 'play') return { ok: true, data: await provider.request(input) }

      const player = ownedPlayer(native, event, input.playerId)
      release()
      const current: Playback = {
        platform, playerId: input.playerId, songId: input.id, account: provider.userId, request: new AbortController()
      }
      active = current
      try {
        const url = await provider.resolveTrack(input.id, current.request.signal)
        if (active !== current || closing || ownedPlayer(native, event, input.playerId) !== player) {
          throw new MusicError('engine')
        }
        if (!current.account) current.account = provider.userId
        if (process.platform === 'win32') {
          const pipe = '\\\\.\\pipe\\aurora-music-' + randomUUID()
          try { current.stopMeter = attachSpectrum(player, pipe, event, input.playerId) }
          catch { /* A missing meter must not prevent playback. */ }
        }
        player.open(url)
        return { ok: true, data: undefined }
      } catch (error) {
        if (active === current) release()
        throw error instanceof MusicError ? error : new MusicError('unavailable')
      }
    } catch (error) {
      return { ok: false, issue: error instanceof MusicError ? error.issue : 'failed' }
    }
  })
  return async (quit = false) => {
    if (quit) closing = true
    release()
    for (const provider of providers.values()) provider.dispose()
  }
}

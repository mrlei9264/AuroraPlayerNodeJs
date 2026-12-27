import { BrowserWindow, session, type Session } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { parseLrc } from '../media/lyrics'
import { MUSIC_PAGE_SIZE as pageSize, type MusicCollection, type MusicDetails, type MusicEntry, type MusicPageResult, type MusicProfile, type MusicRequest } from '../../shared/onlineMusic'
import { MusicError, type MusicProvider } from './provider'

const origin = 'https://music.163.com/'
const partition = 'persist:aurora-netease'
type Row = Record<string, unknown>
const object = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
const rows = (value: unknown) => Array.isArray(value) ? value.map(object) : []
const label = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 240) : ''
const numberId = (value: unknown) => /^[1-9]\d{0,15}$/.test(String(value)) ? String(value) : ''

function mediaUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 8192 || !URL.canParse(value)) return ''
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password ||
      !/^[\w.-]+\.music\.126\.net$/.test(url.hostname)) return ''
  url.protocol = 'https:'
  return url.href
}

function track(row: Row, privilege = object(row.privilege)): MusicEntry {
  const album = object(row.al ?? row.album)
  const fee = Number(row.fee ?? privilege.fee)
  return {
    platform: 'netease', kind: 'song', id: numberId(row.id), title: label(row.name),
    artist: rows(row.ar ?? row.artists).map(item => label(item.name)).filter(Boolean).join(' / '),
    cover: mediaUrl(album.picUrl), album: label(album.name), seconds: Number(row.dt ?? row.duration) / 1000 || 0,
    access: fee === 1 ? 'vip' : fee === 8 ? 'vipQuality' : fee === 4 ? 'paid' : undefined,
    playable: !(Number(privilege.st) < 0 || row.noCopyrightRcmd || row.status === -1)
  }
}

export class NeteaseWeb implements MusicProvider {
  private browser?: Session
  private loginWindow?: BrowserWindow
  private lifetime = new AbortController()
  private browseTask?: AbortController
  private detailTask?: AbortController
  private uid = ''
  private playlists = new Set<string>()
  private previousLists?: { offset: number; ids: string }
  private trackIndex?: { key: string; ids: string[]; total: number }
  readonly songs = new Map<string, MusicEntry>()
  get userId() { return this.uid }

  constructor(private owner: () => BrowserWindow | null) {}

  private get web() {
    if (!this.browser) {
      this.browser = session.fromPartition(partition)
      this.browser.setPermissionCheckHandler(() => false)
      this.browser.setPermissionRequestHandler((_wc, _permission, respond) => respond(false))
      this.browser.on('will-download', event => event.preventDefault())
    }
    return this.browser
  }

  private async api(path: string, params: Record<string, string> = {}, task?: AbortSignal) {
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(12000), ...(task ? [task] : [])])
    try {
      const response = await this.web.fetch(origin + 'api/' + path, {
        method: 'POST', credentials: 'include', redirect: 'error', referrer: origin,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(params).toString(), signal
      })
      if (response.status === 401) throw new MusicError('login')
      if (!response.ok) throw new MusicError('neteaseWeb')
      const data = object(await response.json())
      signal.throwIfAborted()
      if (data.code === 301 || data.code === 401 || data.code === -462) throw new MusicError('login')
      if (data.code !== 200) throw new MusicError(path === 'song/enhance/player/url' ? 'neteaseUnavailable' : 'unavailable')
      return data
    } catch (error) {
      if (error instanceof MusicError) throw error
      throw new MusicError(signal.reason?.name === 'TimeoutError' ? 'timeout' : 'neteaseWeb')
    }
  }

  private async profile(): Promise<MusicProfile> {
    const data = await this.api('nuser/account/get')
    const user = object(data.profile)
    const uid = numberId(user.userId ?? object(data.account).id)
    if (!uid) throw new MusicError('login')
    if (this.uid !== uid) {
      this.resetLibrary()
      this.uid = uid
    }
    return { nickname: label(user.nickname) || uid, avatar: mediaUrl(user.avatarUrl), vip: Number(user.vipType) > 0 }
  }

  private async login() {
    this.loginWindow?.destroy()
    const win = this.loginWindow = new BrowserWindow({
      width: 1080, height: 750, autoHideMenuBar: true, title: '网易云音乐', parent: this.owner() ?? undefined,
      webPreferences: { session: this.web, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true }
    })
    const wc = win.webContents
    wc.setAudioMuted(true)
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    const allowed = (url: string) => URL.canParse(url) && new URL(url).origin === 'https://music.163.com'
    wc.on('will-navigate', event => { if (!allowed(event.url)) event.preventDefault() })
    wc.on('will-redirect', event => { if (event.isMainFrame && !allowed(event.url)) event.preventDefault() })
    let accountChanged = false
    const changed = (_event: Electron.Event, cookie: Electron.Cookie, _cause: string, removed: boolean) => {
      if (!removed && cookie.name === 'MUSIC_U') accountChanged = true
    }
    this.web.cookies.on('changed', changed)
    try {
      await win.loadURL(origin)
      if (!allowed(wc.getURL())) throw new MusicError('neteaseWeb')
      await wc.executeJavaScriptInIsolatedWorld(1001, [{
        code: 'document.querySelector(".m-tophead .link, a[data-action=login]")?.click()'
      }], true).catch(() => {})
      const deadline = Date.now() + 180000
      while (!win.isDestroyed() && this.loginWindow === win) {
        if (Date.now() >= deadline) throw new MusicError('expired')
        const signedIn = await wc.executeJavaScriptInIsolatedWorld(1001, [{
          code: '!!document.querySelector(".m-tophead .head img, .m-tophead a[href*=\\\"/user/home\\\"]")'
        }]).catch(() => false)
        if (win.isDestroyed() || this.loginWindow !== win) break
        if (signedIn || accountChanged) {
          accountChanged = false
          try { return await this.profile() }
          catch (error) { if (!(error instanceof MusicError && error.issue === 'login')) throw error }
        }
        await delay(900)
      }
      throw new MusicError('login')
    } catch (error) {
      if (win.isDestroyed()) throw new MusicError('login')
      throw error
    } finally {
      this.web.cookies.off('changed', changed)
      if (this.loginWindow === win) this.loginWindow = undefined
      if (!win.isDestroyed()) win.destroy()
    }
  }

  private resetLibrary() {
    this.browseTask?.abort()
    this.detailTask?.abort()
    this.previousLists = undefined
    this.trackIndex = undefined
    this.playlists.clear()
    this.songs.clear()
  }

  private async userLists(offset: number, signal: AbortSignal) {
    const data = await this.api('user/playlist', {
      uid: this.uid, offset: String(offset), limit: String(pageSize)
    }, signal)
    if (!Array.isArray(data.playlist)) throw new MusicError('response')
    const lists = rows(data.playlist).slice(0, pageSize)
    const more = data.more == null ? lists.length === pageSize : data.more === true || Number(data.more) === 1
    for (const row of lists) {
      const id = numberId(row.id)
      if (id) this.playlists.add(id)
    }
    return { lists, nextOffset: more && lists.length ? offset + lists.length : undefined }
  }

  private mine(row: Row) {
    return numberId(row.userId ?? object(row.creator).userId) === this.uid
  }

  private async playlistPage(collection: 'created' | 'collected', offset: number, signal: AbortSignal): Promise<MusicPageResult> {
    // The service mixes owned and saved lists. Advance by source rows, not the filtered count.
    const { lists, nextOffset } = await this.userLists(offset, signal)
    // A repeated page can be entirely hidden by the ownership filter.
    const ids = lists.map(row => numberId(row.id)).join(',')
    if (this.previousLists && offset > this.previousLists.offset && ids && ids === this.previousLists.ids) {
      return { entries: [], limited: true }
    }
    this.previousLists = { offset, ids }
    const entries = lists.filter(row => numberId(row.id) && Number(row.specialType) !== 5 &&
      this.mine(row) === (collection === 'created')).map((row): MusicEntry => ({
      platform: 'netease', id: numberId(row.id), kind: 'playlist', title: label(row.name),
      artist: label(object(row.creator).nickname), cover: mediaUrl(row.coverImgUrl),
      album: '', seconds: 0, playable: false
    }))
    return { entries, nextOffset }
  }

  private async tracksPage(key: string, offset: number, signal: AbortSignal): Promise<MusicPageResult> {
    // NetEase returns ordered IDs alongside the first tracks. Keep just this
    // index for subsequent pages, and resolve at most one page of IDs at a time.
    let index = this.trackIndex
    let first: Row[] = []
    let permissions: Row[] = []
    if (!offset || index?.key !== key) {
      let id = key
      if (key === 'liked') {
        const { lists } = await this.userLists(0, signal)
        const liked = lists.find(row => this.mine(row) && Number(row.specialType) === 5)
        if (!liked) return { entries: [], total: 0 }
        id = numberId(liked.id)
      }
      if (!this.playlists.has(id)) throw new MusicError('unavailable')
      const data = await this.api('v6/playlist/detail', { id, n: String(pageSize), s: '0' }, signal)
      const list = object(data.playlist)
      if (!Array.isArray(list.trackIds) && !Array.isArray(list.tracks)) throw new MusicError('response')
      first = rows(list.tracks).slice(0, pageSize)
      permissions = rows(data.privileges)
      const ordered = rows(list.trackIds)
      const ids = (ordered.length ? ordered : first).map(row => numberId(row.id)).filter(Boolean)
      index = this.trackIndex = { key, ids, total: Math.max(ids.length, Number(list.trackCount) || 0) }
    }

    const ids = index.ids.slice(offset, offset + pageSize)
    const songs = new Map(first.map(row => [numberId(row.id), row]))
    const missing = ids.filter(id => !songs.has(id))
    if (missing.length) {
      const data = await this.api('v3/song/detail', {
        c: JSON.stringify(missing.map(id => ({ id: Number(id) })))
      }, signal)
      if (!Array.isArray(data.songs)) throw new MusicError('response')
      for (const row of rows(data.songs)) songs.set(numberId(row.id), row)
      permissions.push(...rows(data.privileges))
    }
    const privileges = new Map(permissions.map(row => [numberId(row.id), row]))
    const entries: MusicEntry[] = []
    for (const id of ids) {
      const row = songs.get(id)
      if (row && label(row.name)) entries.push(track(row, privileges.get(id)))
    }
    const next = offset + ids.length
    return {
      entries, total: index.total, nextOffset: next < index.ids.length ? next : undefined,
      limited: next >= index.ids.length && index.total > index.ids.length
    }
  }

  private async search(query: string, offset: number, signal: AbortSignal): Promise<MusicPageResult> {
    const data = await this.api('cloudsearch/pc', {
      s: query, type: '1', offset: String(offset), limit: String(pageSize), total: 'true'
    }, signal)
    const result = object(data.result)
    const count = Number(result.songCount)
    if (!Array.isArray(result.songs) && count !== 0) throw new MusicError('searchFailed')
    const raw = rows(result.songs).slice(0, pageSize)
    const privileges = new Map(rows(result.privileges).map(row => [numberId(row.id), row]))
    const entries = raw.map(row => track(row, privileges.get(numberId(row.id)))).filter(item => item.id && item.title)
    const total = Number.isSafeInteger(count) && count >= 0 ? count : undefined
    const next = offset + raw.length
    const more = raw.length > 0 && (total == null ? raw.length === pageSize : next < total)
    return { entries, total, nextOffset: more ? next : undefined }
  }

  private async browse(collection: MusicCollection, playlistId = '', offset = 0, query = ''): Promise<MusicPageResult> {
    if (!this.uid && collection !== 'search') throw new MusicError('login')
    if (!Number.isSafeInteger(offset) || offset < 0) throw new MusicError('unavailable')
    this.browseTask?.abort()
    const { signal } = this.browseTask = new AbortController()
    let page: MusicPageResult
    if (collection === 'search') {
      page = await this.search(query, offset, signal)
    } else if (collection === 'created' || collection === 'collected') {
      return this.playlistPage(collection, offset, signal)
    } else {
      if (collection !== 'liked' && !this.playlists.has(playlistId)) throw new MusicError('unavailable')
      page = await this.tracksPage(collection === 'liked' ? 'liked' : playlistId, offset, signal)
    }
    signal.throwIfAborted()
    for (const item of page.entries) this.songs.set(item.id, item)
    return page
  }

  private song(id: string) {
    const song = this.songs.get(id)
    if (!this.uid || !song?.playable) throw new MusicError('neteaseUnavailable')
    return song
  }

  async resolveTrack(id: string, signal: AbortSignal) {
    this.song(id)
    const data = await this.api('song/enhance/player/url', { ids: JSON.stringify([Number(id)]), br: '320000' }, signal)
    const entry = rows(data.data).find(row => numberId(row.id) === id)
    const url = mediaUrl(entry?.url)
    if (!url || entry?.code !== 200) throw new MusicError('neteaseUnavailable')
    return url
  }

  private async details(id: string): Promise<MusicDetails> {
    const { title, artist, album, cover, seconds } = this.song(id)
    this.detailTask?.abort()
    const { signal } = this.detailTask = new AbortController()
    const data = await this.api('song/lyric', { id, lv: '-1', tv: '-1' }, signal)
    const raw = object(data.lrc).lyric
    const lyrics = typeof raw === 'string' && raw.length < 700000 ? parseLrc(raw) : undefined
    return { title, artist, album, cover, seconds, lyrics }
  }

  async request(input: MusicRequest): Promise<unknown> {
    switch (input.action) {
      case 'profile': return this.profile()
      case 'login': return this.login()
      case 'logout':
        this.dispose()
        return this.web.clearStorageData()
      case 'browse': return this.browse(input.collection, input.playlistId, input.offset, input.query)
      case 'details': return this.details(input.id)
      default: throw new MusicError('unavailable')
    }
  }

  dispose() {
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.loginWindow?.destroy()
    this.loginWindow = undefined
    this.uid = ''
    this.resetLibrary()
  }
}

import { BrowserWindow, session } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import type { MusicCollection, MusicEntry, MusicPageResult, MusicProfile, MusicRequest } from '../../shared/onlineMusic'
import { accountId, qqDetails, qqLibraryPage, qqSearch, resolveQQTrack } from './qqMusic'
import { MusicError, pageOf, type MusicProvider } from './provider'

const home = 'https://y.qq.com/'
const site = home + 'n/ryqq_v2/'
const partition = 'persist:aurora-qqmusic'
const preferences = {
  partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
  webviewTag: false, disableDialogs: true
}
const personalPages = { liked: 'profile/like/song', created: 'profile/create', collected: 'profile/like/playlist' }
const playlistId = /^\d{1,20}$/
const songId = /^[a-zA-Z0-9]{6,32}$/
const text = (v: unknown) => typeof v === 'string' ? v.trim().slice(0, 200) : ''
function image(value: unknown) {
  if (typeof value !== 'string' || value.length > 1024 || !URL.canParse(value)) return ''
  const url = new URL(value)
  if (url.protocol === 'http:') url.protocol = 'https:'
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    /^(?:y\.qq\.com|y\.gtimg\.cn|(?:[\w-]+\.)*qpic\.cn|(?:[\w-]+\.)*qlogo\.cn)$/.test(url.hostname) ? url.href : ''
}

function allowed(raw: string, login: boolean) {
  if (!URL.canParse(raw)) return false
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false
  return url.hostname === 'y.qq.com' || (login && /^(?:[\w-]+\.)?(?:ptlogin2|connect|open|weixin|graph)\.qq\.com$/.test(url.hostname))
}

// Read only the public page UI in an isolated JS world. No Aurora preload,
// cookies, network interception or media URLs are exposed to either side.
async function page<T>(win: BrowserWindow, expression: string, gesture = false): Promise<T> {
  if (win.isDestroyed() || !allowed(win.webContents.getURL(), false)) throw new MusicError('qqWeb')
  return win.webContents.executeJavaScriptInIsolatedWorld(1001, [{
    code: '(() => { if (location.origin !== "https://y.qq.com") throw Error(); ' + expression + ' })()'
  }], gesture)
}

async function navigate(win: BrowserWindow, url: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  // Only retry a closed connection on the initial GET. Never replay a login or player action.
  async function load() {
    for (let attempt = 0; ; attempt++) {
      try { return await win.loadURL(url) }
      catch (error) {
        const failure = error as { code?: string; errno?: number }
        if (win.isDestroyed() || (failure.code !== 'ERR_CONNECTION_CLOSED' && failure.errno !== -100)) throw error
        if (attempt) throw new MusicError('qqConnectionClosed')
        await delay(450)
        if (win.isDestroyed()) throw new MusicError('qqWeb')
      }
    }
  }
  try {
    await Promise.race([
      load(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new MusicError('qqWeb')), 12000)
      })
    ])
  } finally { clearTimeout(timer) }
}

const profileUI = String.raw`
  const name = document.querySelector('.profile__name')?.textContent?.trim()
  const avatar = document.querySelector('img.profile__cover') ||
    document.querySelector('img.top_login__cover, .top_login__cover img, .mod_top_login img[src*="qlogo"]')
  if (!name && !avatar) return null
  const badge = document.querySelector('.profile__tit img.lv_icon')
  return { nickname: name || '', avatar: avatar?.currentSrc || avatar?.src || '', badgeUrl: badge?.currentSrc || badge?.src || '' }
`
const playlistsUI = String.raw`
  const result = []
  for (const a of document.querySelectorAll('a[href*="/playlist/"]')) {
    const id = a.pathname.match(/^\/n\/ryqq(?:_v2)?\/playlist\/(\d{1,20})\/?$/)?.[1]
    const row = a.closest('.playlist__item,li,.playlist__item_box')
    if (!id || !row || result.some(e => e.id === id)) continue
    const title = row.querySelector('.playlist__title_txt, .playlist__title')?.innerText.trim()
      || a.innerText.trim() || a.title
    if (!title || title === '播放') continue
    const cover = row.querySelector('img')
    result.push({ id, title, artist: row.querySelector('.playlist__author')?.innerText,
      cover: cover?.dataset.original || cover?.dataset.src || cover?.src })
  }
  return result
`
const songsUI = String.raw`
  const result = []
  const root = document.querySelector('.mod_songlist')
  if (!root) return []
  for (const a of root.querySelectorAll('a[href*="/songDetail/"]')) {
    const row = a.closest('li') || a.closest('.songlist__item')
    const id = a.pathname.split('/').filter(Boolean).at(-1)
    if (!row || !id || !a.innerText.trim() || result.some(e => e.id === id)) continue
    const time = row.innerText.match(/\b(\d{1,3}):(\d{2})\b/)
    const album = row.querySelector('a[href*="/albumDetail/"]')
    const albumId = album?.pathname.split('/').filter(Boolean).at(-1)
    const cover = /^[a-zA-Z0-9]{6,32}$/.test(albumId || '') ?
      'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + albumId + '.jpg' : row.querySelector('img')?.src
    result.push({ id, title: a.innerText, access: row.querySelector('.songlist__icon--vip, .icon_vip') ? 'vip' : undefined,
      playable: !row.querySelector('.songlist__item--disable') &&
      !row.matches('.songlist__item--disable,[aria-disabled="true"]'), artist: [...row.querySelectorAll('a[href*="/singer/"]')].map(x => x.innerText).join(' / '),
      album: album?.innerText, cover,
      seconds: time ? +time[1]*60 + +time[2] : 0 })
  }
  return result
`

export class QQWeb implements MusicProvider {
  private isolated?: Electron.Session
  private windows = new Set<BrowserWindow>()
  private loginWindow?: BrowserWindow
  private browseWindow?: BrowserWindow
  private browseTask?: AbortController
  private previewList?: { key: string; items: MusicEntry[] }
  private detailRequest?: AbortController
  userId = ''
  readonly songs = new Map<string, MusicEntry>()
  private playlists = new Set<string>()

  constructor(private owner: () => BrowserWindow | null) {}

  private window(mode: 'login' | 'read') {
    const login = mode === 'login'
    if (!this.isolated) {
      this.isolated = session.fromPartition(partition)
      this.isolated.setPermissionRequestHandler((_wc, _permission, respond) => respond(false))
      this.isolated.setPermissionCheckHandler(() => false)
      this.isolated.on('will-download', event => event.preventDefault())
      this.isolated.webRequest.onErrorOccurred({ urls: ['https://*/*'] }, details => {
        if (details.error === 'net::ERR_CONNECTION_CLOSED') {
          // Log no path, query parameters, headers or account data.
          console.warn('[QQ Music] ERR_CONNECTION_CLOSED', details.resourceType, new URL(details.url).hostname)
        }
      })
    }
    const win = new BrowserWindow({
      show: login, width: 1080, height: 750, autoHideMenuBar: true, title: 'QQ 音乐',
      parent: login ? this.owner() ?? undefined : undefined, webPreferences: preferences
    })
    const protect = (w: BrowserWindow) => {
      this.windows.add(w)
      w.once('closed', () => { this.windows.delete(w) })
      const wc = w.webContents
      wc.setAudioMuted(true)
      wc.on('will-navigate', event => { if (!allowed(event.url, login)) event.preventDefault() })
      wc.on('will-redirect', event => { if (event.isMainFrame && !allowed(event.url, login)) event.preventDefault() })
      wc.setWindowOpenHandler(({ url }) => {
        if (w !== win || mode === 'read' || !allowed(url, login)) return { action: 'deny' }
        return { action: 'allow', overrideBrowserWindowOptions: {
          show: login, autoHideMenuBar: true, webPreferences: preferences
        } }
      })
      wc.on('did-create-window', child => {
        protect(child)
        w.once('closed', () => { if (!child.isDestroyed()) child.destroy() })
      })
    }
    protect(win)
    return win
  }

  private library(id: string) {
    if (!this.isolated || !songId.test(id) || !this.songs.get(id)?.playable) throw new MusicError('qqUnavailable')
    return this.isolated
  }

  // The address is consumed only by the main process, never returned via request().
  async resolveTrack(id: string, signal: AbortSignal) {
    const session = this.library(id)
    const uid = await accountId(session)
    signal.throwIfAborted()
    if (this.userId && this.userId !== uid) throw new MusicError('qqLogin')
    this.userId = uid
    return resolveQQTrack(session, id, signal, uid)
  }

  async request(input: MusicRequest): Promise<unknown> {
    try {
      switch (input.action) {
        case 'profile':
        case 'login': {
          const profile = await this.account(input.action === 'login')
          // A web preview may have a nickname before the numeric ID is available.
          const id = this.isolated ? await accountId(this.isolated).catch(() => '') : ''
          if (id !== this.userId) {
            this.songs.clear()
            this.playlists.clear()
            this.previewList = undefined
            this.userId = id
          }
          return profile
        }
        case 'logout':
          this.dispose()
          await session.fromPartition(partition).clearStorageData()
          return
        case 'browse': return await this.browse(input.collection, text(input.collection === 'search' ? input.query : input.playlistId), input.offset)
        case 'details': {
          const session = this.library(input.id)
          this.detailRequest?.abort()
          const pending = this.detailRequest = new AbortController()
          try {
            const data = await qqDetails(session, input.id, pending.signal)
            if (pending.signal.aborted) throw new MusicError('qqUnavailable')
            return data
          } finally { if (this.detailRequest === pending) this.detailRequest = undefined }
        }
        default: throw new MusicError('unavailable')
      }
    } catch (error) {
      if (error instanceof MusicError) throw error
      throw new MusicError('qqWeb')
    }
  }

  private async account(login: boolean): Promise<MusicProfile> {
    if (login) this.cancelLogin()
    const win = this.window(login ? 'login' : 'read')
    if (login) this.loginWindow = win
    try {
      await navigate(win, site + 'profile/like/song')
      if (login) await page(win, 'document.querySelector(".top_login__link, .profile_unlogin__btn")?.click()', true).catch(() => {})
      const deadline = Date.now() + (login ? 180000 : 6500)
      let reloadAfterLogin = login
      let avatarSeen = 0
      while (!win.isDestroyed()) {
        const profile = await page<MusicProfile | null>(win, profileUI).catch(() => null)
        if (profile?.nickname) return { nickname: text(profile.nickname), avatar: image(profile.avatar), badgeUrl: image(profile.badgeUrl) }
        if (profile?.avatar) {
          if (reloadAfterLogin) {
            reloadAfterLogin = false
            await navigate(win, site + 'profile/like/song')
            continue
          }
          if (++avatarSeen >= 5) return { nickname: '', avatar: image(profile.avatar) }
        } else if (!login && await page<boolean>(win, "return !!document.querySelector('.mod_profile_unlogin')").catch(() => false)) {
          throw new MusicError('login')
        }
        if (Date.now() >= deadline) throw new MusicError(login ? 'expired' : 'login')
        await delay(login ? 850 : 300)
      }
      throw new MusicError('login')
    } finally {
      if (win === this.loginWindow) this.loginWindow = undefined
      if (!win.isDestroyed()) win.destroy()
    }
  }

  private async browse(collection: MusicCollection, query: string, offset = 0): Promise<MusicPageResult> {
    if (!this.isolated || !Number.isSafeInteger(offset) || offset < 0) throw new MusicError('qqLibrary')
    if (collection === 'tracks' && (!playlistId.test(query) || !this.playlists.has(query))) throw new MusicError('qqLibrary')
    this.browseTask?.abort()
    this.browseWindow?.destroy()
    const key = collection + '/' + query
    if (offset && this.previewList?.key === key) return { ...pageOf(this.previewList.items, offset), limited: true }
    this.previewList = undefined
    const task = this.browseTask = new AbortController()
    try {
      const result = collection === 'search'
        ? await qqSearch(this.isolated, query, offset, task.signal)
        : await qqLibraryPage(this.isolated, collection, query, offset, task.signal)
      task.signal.throwIfAborted()
      for (const item of result.entries) {
        if (item.kind === 'playlist') this.playlists.add(item.id)
        else if (item.playable) this.songs.set(item.id, item)
      }
      return result
    } catch (error) {
      if (task.signal.aborted || error instanceof MusicError && error.issue === 'qqLogin') throw error
      if (collection === 'search') throw new MusicError('searchFailed')
      // The HTML view is only useful as an initial preview. Never append page one on failure.
      if (offset > 0) throw new MusicError('qqLibrary')
      const items = await this.preview(collection, query)
      task.signal.throwIfAborted()
      this.previewList = { key, items }
      return { ...pageOf(items, 0), limited: true }
    } finally {
      if (this.browseTask === task) this.browseTask = undefined
    }
  }

  private async preview(collection: MusicCollection, query: string) {
    const lists = collection === 'created' || collection === 'collected'
    let url: string
    switch (collection) {
      case 'liked': case 'created': case 'collected':
        url = site + personalPages[collection]
        break
      case 'tracks':
        url = site + 'playlist/' + query
        break
      default: throw new MusicError('unavailable')
    }
    const win = this.browseWindow = this.window('read')
    try {
      await navigate(win, url)
      for (let attempt = 0; attempt < 16; attempt++) {
        const rows = await page<MusicEntry[]>(win, lists ? playlistsUI : songsUI)
        const entries: MusicEntry[] = []
        for (const item of rows) {
          if (!(lists ? playlistId : songId).test(item.id) || !text(item.title)) continue
          const playable = !lists && item.playable !== false
          if (lists) this.playlists.add(item.id)
          entries.push({ platform: 'qq', id: item.id, kind: lists ? 'playlist' : 'song',
            title: text(item.title), artist: text(item.artist), album: text(item.album),
            seconds: Number(item.seconds) || 0, cover: image(item.cover), playable,
            access: item.access === 'vip' ? 'vip' : undefined })
        }
        if (entries.length) {
          for (const item of entries) if (item.playable) this.songs.set(item.id, item)
          return entries
        }
        if (attempt >= 4) {
          const status = await page<string>(win, `
            if (document.querySelector('.mod_profile_unlogin')) return 'login'
            const content = document.querySelector('.main--profile, .main')?.innerText || ''
            return /暂无歌曲|暂无歌单|还没有(?:喜欢|收藏|创建)|还没有任何|歌单为空/.test(content) ? 'empty' : ''
          `)
          if (status === 'login') throw new MusicError('login')
          if (status === 'empty') return []
        }
        await delay(300)
      }
      throw new MusicError('qqLibrary')
    } finally {
      if (this.browseWindow === win) this.browseWindow = undefined
      if (!win.isDestroyed()) win.destroy()
    }
  }

  cancelLogin() { this.loginWindow?.destroy(); this.loginWindow = undefined }

  dispose() {
    this.detailRequest?.abort()
    this.detailRequest = undefined
    this.browseTask?.abort()
    this.browseTask = undefined
    this.previewList = undefined
    this.browseWindow = undefined
    this.loginWindow = undefined
    for (const win of this.windows) if (!win.isDestroyed()) win.destroy()
    this.userId = ''
    this.songs.clear()
    this.playlists.clear()
  }
}

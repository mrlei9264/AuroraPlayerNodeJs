import { isMusicPlatform, type MusicCollection, type MusicEntry, type MusicPageResult, type MusicPlatform } from '../../shared/onlineMusic'

export type MusicTab = Exclude<MusicCollection, 'tracks'> | 'history'

interface PlaylistPosition {
  id: string
  index: number
  top: number
}

export interface BrowserState extends MusicPageResult {
  tab: MusicTab
  query?: string
  historyRevision?: number
  playlist?: MusicEntry
  parent?: BrowserState
  resumePlaylist?: PlaylistPosition
  scrollTop: number
  loaded: boolean
}

export function emptyList(tab: MusicTab): BrowserState {
  return { tab, entries: [], scrollTop: 0, loaded: false }
}

const key = 'aurora.onlineMusic.'
function readPlatform(): MusicPlatform {
  try {
    const value = localStorage.getItem(key + 'platform')
    if (value && isMusicPlatform(value)) return value
  } catch { /* Storage is optional. */ }
  return 'qq'
}

let activePlatform = readPlatform()
export const lastPlatform = () => activePlatform

// Only persist navigation coordinates. Rebuild the list from the signed-in
// provider so the main process knows each playlist and playable track.
function readPosition(platform: MusicPlatform): BrowserState {
  try {
    const { tab, top, detail } = JSON.parse(localStorage.getItem(key + platform) || '{}')
    if (tab === 'liked' || tab === 'history' || tab === 'created' || tab === 'collected') {
      const list = emptyList(tab)
      if (Number.isFinite(top) && top >= 0) list.scrollTop = top
      if ((tab === 'created' || tab === 'collected') && typeof detail?.id === 'string' && /^\d{1,20}$/.test(detail.id)
        && Number.isSafeInteger(detail.index) && detail.index >= 0 && Number.isFinite(detail.top) && detail.top >= 0) {
        list.resumePlaylist = detail
      }
      return list
    }
  } catch { /* Ignore missing or malformed preferences. */ }
  return emptyList('liked')
}

function createBrowser(platform: MusicPlatform) {
  let current = readPosition(platform)
  // Retain one view per tab, including the parent grid for an open playlist.
  const tabs = new Map<MusicTab, BrowserState>([[current.tab, current]])
  const playlistTops = new Map<string, number>()
  function remember(view: BrowserState) {
    current = view
    if (view.playlist && view.loaded) playlistTops.set(view.playlist.id, view.scrollTop)
    if (view.tab !== 'search') tabs.set(view.tab, view)
  }
  function persist() {
    if (!current.loaded || current.tab === 'search' || current.resumePlaylist) return
    const { tab, playlist, parent, scrollTop } = current
    const detail = playlist && parent ? {
      id: playlist.id, index: parent.entries.findIndex(item => item.id === playlist.id), top: scrollTop
    } : undefined
    try {
      localStorage.setItem(key + platform, JSON.stringify({ tab, top: parent?.scrollTop ?? scrollTop, detail }))
    } catch { /* Keep in-memory positions when storage is unavailable. */ }
  }
  return {
    get current() { return current },
    getTab: (tab: MusicTab) => tabs.get(tab) ?? emptyList(tab),
    playlistTop: (id: string) => playlistTops.get(id) ?? 0,
    remember,
    persist,
    activate() {
      activePlatform = platform
      try { localStorage.setItem(key + 'platform', platform) } catch { /* Session only. */ }
    },
    reset() {
      tabs.clear()
      playlistTops.clear()
      current = emptyList('liked')
      try { localStorage.removeItem(key + platform) } catch { /* Session only. */ }
    }
  }
}

export const musicBrowsers = { qq: createBrowser('qq'), netease: createBrowser('netease') }

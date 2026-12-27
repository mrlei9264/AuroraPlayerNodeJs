import type { NavState, Section, SessionState } from '../../shared/types'

export const PAGE_ENTER = { duration: 0.18, ease: [0.2, 0.85, 0.25, 1] as const }
export const PAGE_EXIT = { opacity: 0, transition: { duration: 0.075, ease: 'easeIn' as const } }

// Match dock order. Nested destinations move forward within their parent.
const order: Record<Section, number> = {
  home: 0, library: 1, videos: 2, music: 3, playlists: 4,
  onlineMusic: 5, remote: 6, downloads: 7, settings: 8, player: 9
}
const networkDepth = { sources: 0, browser: 1, config: 2, downloads: 2 }

function depth(nav: NavState) {
  switch (nav.section) {
    case 'library': return Number(nav.mediaId != null)
    case 'playlists': return Number(nav.playlistId != null)
    case 'remote': return networkDepth[nav.remoteTab ?? 'sources']
    default: return 0
  }
}

export function pageDirection(from: NavState, to: NavState) {
  if (from.section === 'player' || to.section === 'player') return 0
  return Math.sign(order[to.section] - order[from.section] || depth(to) - depth(from))
}

export function pageKey(nav: NavState, playerKind: SessionState['kind']) {
  switch (nav.section) {
    case 'library': return nav.mediaId == null ? 'library' : `library:${nav.mediaId}`
    case 'playlists': return nav.playlistId == null ? 'playlists' : `playlists:${nav.playlistId}`
    case 'remote': return `remote:${nav.remoteTab ?? 'sources'}:${nav.sourceId ?? ''}:${nav.remoteProtocol ?? ''}`
    case 'player': return `player:${playerKind}`
    default: return nav.section
  }
}

import { MUSIC_PAGE_SIZE, type MusicEntry, type MusicPageResult, type MusicPlatform } from '../../shared/onlineMusic'
import type { Db } from '../library/db'
import { MusicError, type MusicProvider } from './provider'

export function musicHistory(db: Db) {
  const countRows = db.prepare('SELECT COUNT(*) AS total FROM online_music_history WHERE platform = ? AND account_id = ?')
  const recent = db.prepare(`
    SELECT song_id, song_json, played_at FROM online_music_history
    WHERE platform = ? AND account_id = ?
    ORDER BY played_at DESC, song_id LIMIT ? OFFSET ?
  `)
  const upsert = db.prepare(`
    INSERT INTO online_music_history (platform, account_id, song_id, played_at, song_json)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(platform, account_id, song_id) DO UPDATE SET
      played_at = excluded.played_at, song_json = excluded.song_json
  `)

  function count(platform: MusicPlatform, account: string) {
    return account ? Number(countRows.get(platform, account)?.total) : 0
  }

  function record(account: string, song: MusicEntry) {
    const { platform, id, title, artist, album, seconds, cover, access } = song
    upsert.run(platform, account, id, Date.now(), JSON.stringify({ title, artist, album, seconds, cover, access }))
    return count(platform, account)
  }

  function page(platform: MusicPlatform, provider: MusicProvider, offset = 0): MusicPageResult {
    const account = provider.userId
    if (!account || !Number.isSafeInteger(offset) || offset < 0) throw new MusicError('unavailable')
    const total = count(platform, account)
    const entries = recent.all(platform, account, MUSIC_PAGE_SIZE, offset).map(row => {
      const id = String(row.song_id)
      // Only restore metadata for this account. The provider still checks
      // current permissions and obtains a fresh stream on every playback.
      let song = provider.songs.get(id)
      if (!song) {
        song = { ...JSON.parse(String(row.song_json)), id, platform, kind: 'song', playable: true } as MusicEntry
        provider.songs.set(id, song)
      }
      return { ...song, playedAt: Number(row.played_at) }
    })
    const next = offset + entries.length
    return { entries, total, nextOffset: next < total ? next : undefined }
  }

  return { count, record, page }
}

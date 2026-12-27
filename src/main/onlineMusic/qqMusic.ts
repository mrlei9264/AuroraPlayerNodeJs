import type { Session } from 'electron'
import { randomInt } from 'node:crypto'
import { parseLrc } from '../media/lyrics'
import { MUSIC_PAGE_SIZE as pageSize, type MusicCollection, type MusicDetails, type MusicEntry, type MusicPageResult } from '../../shared/onlineMusic'
import { MusicError } from './provider'

const endpoint = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
const origin = 'https://y.qq.com/'
type RecordValue = Record<string, unknown>
const object = (v: unknown): RecordValue => v && typeof v === 'object' && !Array.isArray(v) ? v as RecordValue : {}
const label = (v: unknown) => typeof v === 'string' ? v.trim().slice(0, 240) : ''

// Only use the numeric account identifier. Session credentials are managed by
// Chromium and are never copied into the player, renderer, logs or media URLs.
export async function accountId(session: Session) {
  const value = async (name: string) => (await session.cookies.get({ url: origin, name }))[0]?.value
  const names = await value('login_type') === '2' ? ['wxuin', 'uin', 'p_uin'] : ['uin', 'qqmusic_uin', 'wxuin', 'p_uin']
  for (const name of names) {
    const id = (await value(name))?.replace(/^o?0*/, '')
    if (id && /^\d{1,20}$/.test(id)) return id
  }
  throw new MusicError('qqLogin')
}

async function request(session: Session, fields: RecordValue, signal: AbortSignal) {
  try {
    const response = await session.fetch(endpoint, {
      method: 'POST', credentials: 'include', redirect: 'error', referrer: origin,
      headers: { 'Content-Type': 'application/json;charset=UTF-8', Accept: 'application/json' },
      body: JSON.stringify(fields), signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])
    })
    if (response.status === 401) throw new MusicError('qqLogin')
    if (response.status === 403) throw new MusicError('qqUnavailable')
    if (!response.ok || Number(response.headers.get('content-length')) > 2_000_000) throw new MusicError('qqWeb')
    const json = object(await response.json())
    if (json.code !== 0) throw new MusicError('qqUnavailable')
    return json
  } catch (error) {
    if (error instanceof MusicError) throw error
    throw new MusicError('qqWeb')
  }
}

// Use only the requested track's playable path returned for this account.
// Do not construct filenames, probe alternate qualities or follow other sources.
export async function resolveQQTrack(session: Session, id: string, signal: AbortSignal, uin: string) {
  const response = await request(session, {
    comm: { uin, format: 'json', ct: 24, cv: 0 },
    req_0: {
      module: 'vkey.GetVkeyServer', method: 'CgiGetVkey',
      param: { guid: String(randomInt(10000000, 100000000)), songmid: [id], songtype: [0], uin, loginflag: 1, platform: '20' }
    }
  }, signal)
  const result = object(response.req_0)
  const data = object(result.data)
  const track = object(Array.isArray(data.midurlinfo) && data.midurlinfo[0])
  const path = track.purl
  if (result.code !== 0 || (track.songmid && track.songmid !== id) || (track.result != null && track.result !== 0) ||
      typeof path !== 'string' || !path || path.length > 8192 || /[\s\\#]/.test(path) || !Array.isArray(data.sip)) {
    throw new MusicError('qqUnavailable')
  }
  for (const server of data.sip) {
    if (typeof server !== 'string' || !URL.canParse(server) || !URL.canParse(path, server)) continue
    const url = new URL(path, server)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
        !/^([\w-]+\.)*stream\.qqmusic\.qq\.com$/.test(url.hostname) || url.pathname === '/') continue
    url.protocol = 'https:'
    return url.href
  }
  throw new MusicError('qqUnavailable')
}

function lyrics(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 700000) return
  const raw = value.includes('[') ? value : Buffer.from(value, 'base64').toString('utf8')
  if (raw.includes('\uFFFD') || !/\[\d+:\d{2}/.test(raw)) return
  const parsed = parseLrc(raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&'))
  return parsed.lines.length ? parsed : undefined
}

export async function qqDetails(session: Session, id: string, signal: AbortSignal): Promise<MusicDetails> {
  const response = await request(session, {
    comm: { format: 'json', ct: 24, cv: 0 },
    detail: { module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq', param: { song_mid: id } },
    lyric: { module: 'music.musichallSong.PlayLyricInfo', method: 'GetPlayLyricInfo', param: { songMID: id } }
  }, signal)
  const info = object(object(object(response.detail).data).track_info)
  const album = object(info.album)
  const albumId = label(album.mid)
  const result: MusicDetails = {}
  if (!info.mid || info.mid === id) {
    result.access = songAccess(info)
    result.title = label(info.title) || label(info.name)
    result.artist = Array.isArray(info.singer) ? info.singer.map(s => label(object(s).name)).filter(Boolean).join(' / ') : ''
    result.album = label(album.name) || label(album.title)
    if (/^[a-zA-Z0-9]{6,32}$/.test(albumId)) result.cover = 'https://y.gtimg.cn/music/photo_new/T002R500x500M000' + albumId + '.jpg'
    if (typeof info.interval === 'number' && info.interval > 0) result.seconds = info.interval
  }
  const lyric = object(response.lyric)
  if (lyric.code === 0) result.lyrics = lyrics(object(lyric.data).lyric)
  return result
}

function songAccess(song: RecordValue): MusicEntry['access'] {
  const pay = object(song.pay)
  if (Number(song.is_vip) === 1) return 'vip'
  if (Number(pay.pay_play ?? pay.payplay) !== 1) return undefined
  return Number(pay.pay_month ?? pay.paymonth) === 1 ? 'vip' : 'paid'
}

function songEntry(value: unknown): MusicEntry | undefined {
  const row = object(value)
  const song = object(row.track_info ?? row.songInfo ?? row.songinfo ?? row.song ?? row)
  const id = label(song.mid ?? song.songmid)
  const title = label(song.title ?? song.name ?? song.songname)
  if (!/^[a-zA-Z0-9]{6,32}$/.test(id) || !title) return
  const album = object(song.album)
  const mid = label(album.mid ?? song.albummid)
  const singers = song.singer ?? song.singers
  const artists = Array.isArray(singers) ? singers.map(item => label(object(item).name)).filter(Boolean) : []
  return {
    platform: 'qq', kind: 'song', id, title, artist: artists.join(' / ') || label(song.singername),
    album: label(album.name ?? album.title ?? song.albumname), seconds: Number(song.interval) || 0,
    cover: /^[a-zA-Z0-9]{6,32}$/.test(mid) ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + mid + '.jpg' : '',
    access: songAccess(song), playable: song.playable !== false
  }
}

export async function qqSearch(session: Session, query: string, offset: number, signal: AbortSignal): Promise<MusicPageResult> {
  const result = await request(session, {
    comm: { ct: 19, cv: 0, format: 'json' },
    req_0: {
      module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicDesktop',
      param: { query, search_type: 0, page_num: Math.floor(offset / pageSize) + 1, num_per_page: pageSize }
    }
  }, signal)
  const block = object(result.req_0)
  const data = object(block.data)
  const song = object(object(data.body).song)
  const count = Number(song.sum ?? object(data.meta).sum)
  if (block.code !== 0 || (!Array.isArray(song.list) && count !== 0)) throw new MusicError('searchFailed')
  const raw = Array.isArray(song.list) ? song.list.slice(0, pageSize) : []
  const entries = raw.map(songEntry).filter((entry): entry is MusicEntry => !!entry)
  if (raw.length && !entries.length) throw new MusicError('searchFailed')
  const total = Number.isSafeInteger(count) && count >= 0 ? count : undefined
  const next = offset + pageSize
  const more = raw.length > 0 && (total == null ? raw.length === pageSize : next < total)
  return { entries, total, nextOffset: more ? next : undefined }
}

function playlistEntry(value: unknown): MusicEntry | undefined {
  const row = object(value)
  const id = String(row.dissid || row.tid || row.disstid || row.id || row.diss_id || '')
  const title = label(row.diss_name ?? row.dissname ?? row.name ?? row.title)
  if (!/^[1-9]\d{0,19}$/.test(id) || !title || Number(row.dirid ?? row.dir_id) === 201) return
  const raw = label(row.diss_cover || row.logo || row.picurl || row.cover)
  const url = URL.canParse(raw, origin) && raw ? new URL(raw, origin) : undefined
  const cover = url && /^(?:y\.qq\.com|y\.gtimg\.cn|[\w.-]+\.qpic\.cn|[\w.-]+\.qlogo\.cn)$/.test(url.hostname)
    && /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.port ? url.href.replace(/^http:/, 'https:') : ''
  return {
    platform: 'qq', kind: 'playlist', id, title, cover,
    artist: label(row.hostname ?? row.nick ?? row.creator), album: '', seconds: 0, playable: false
  }
}

async function playlistPage(session: Session, created: boolean, offset: number, signal: AbortSignal) {
  const uin = await accountId(session)
  const url = new URL(created ? 'https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss'
    : 'https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg')
  const params = new URLSearchParams({ format: 'json', platform: 'yqq.json', sin: String(offset), inCharset: 'utf8', outCharset: 'utf-8' })
  if (created) {
    params.set('hostUin', '0')
    params.set('hostuin', uin)
    params.set('loginUin', uin)
    params.set('size', String(pageSize))
  } else {
    params.set('userid', uin)
    params.set('ct', '20')
    params.set('cid', '205360956')
    params.set('reqtype', '3')
    params.set('ein', String(offset + pageSize - 1))
  }
  url.search = params.toString()
  const response = await session.fetch(url.href, {
    credentials: 'include', referrer: origin, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])
  })
  if (response.status === 401) throw new MusicError('qqLogin')
  if (!response.ok) throw new MusicError('qqLibrary')
  const body = object(await response.json())
  if (Number(body.code) !== 0) throw new MusicError('qqLibrary')
  return object(body.data)
}

export async function qqLibraryPage(session: Session, collection: MusicCollection, playlistId: string,
  offset: number, signal: AbortSignal): Promise<MusicPageResult> {
  let raw: unknown
  let total: number
  let hasMore: boolean | undefined
  const lists = collection === 'created' || collection === 'collected'
  if (lists) {
    const data = await playlistPage(session, collection === 'created', offset, signal)
    raw = collection === 'created' ? data.disslist : data.cdlist
    total = Number(data.total ?? data.sum ?? data.dissnum)
    hasMore = data.hasmore == null ? undefined : !!Number(data.hasmore)
  } else {
    // 201 is the signed-in user's "Liked songs" directory, not a public playlist ID.
    const directory = collection === 'liked' ? { dirid: 201, disstid: 0 } : { disstid: Number.isSafeInteger(Number(playlistId)) ? Number(playlistId) : playlistId }
    const result = await request(session, {
      comm: { ct: 24, cv: 0, format: 'json' },
      req_0: {
        module: 'music.srfDissInfo.DissInfo', method: 'CgiGetDiss',
        param: { ...directory, tag: 1, song_begin: offset, song_num: pageSize, userinfo: 1, orderlist: 1 }
      }
    }, signal)
    const block = object(result.req_0)
    const data = object(block.data)
    const code = Number(block.code) || Number(data.code) || Number(data.subcode)
    if (code === 301 || code === 1000 || code === 104003) throw new MusicError('qqLogin')
    if (code) throw new MusicError('qqLibrary')
    raw = data.songlist
    total = Number(data.total_song_num ?? object(data.dirinfo).song_cnt)
    hasMore = data.hasmore == null ? undefined : !!Number(data.hasmore)
  }
  if (!Array.isArray(raw) || (!raw.length && total > offset)) throw new MusicError('qqLibrary')
  // A provider may return the entire collection even when given an offset.
  const fullList = raw.length > pageSize && !(total > raw.length)
  const start = fullList ? offset : 0
  const part = raw.slice(start, start + pageSize)
  const entries = part.map(lists ? playlistEntry : songEntry).filter((entry): entry is MusicEntry => !!entry)
  if (part.length && !entries.length && (!lists || part.length > 1)) throw new MusicError('qqLibrary')
  // Advance by source records, even if a row was unavailable or filtered out.
  const next = offset + part.length
  const knownTotal = fullList ? raw.length : Number.isSafeInteger(total) && total > 0 ? total : undefined
  // Some responses are shorter than the requested size without an end marker.
  const more = part.length > 0 && (offset === 0 || entries.length > 0) &&
    (knownTotal ? next < knownTotal : hasMore ?? true)
  return { entries, total: lists ? undefined : knownTotal, nextOffset: more ? next : undefined }
}

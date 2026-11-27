import path from 'node:path'
import type { Readable } from 'node:stream'
import type { Chapter } from '../../shared/types'
import { discCoverTimes, type VideoCoverFrame } from '../../shared/videoCover'
import type { IRemoteAdapter } from '../remote/adapters'
import type { RemoteSourceManager } from '../remote/manager'

const ticksPerSecond = 45_000
export const maxPlaylistBytes = 1024 * 1024

interface PlayItem {
  clip: string
  inTime: number
  outTime: number
  offset: number
}

interface DiscPlaylist {
  items: PlayItem[]
  duration: number
  chapterTimes: number[]
}

function repeatsSameSegment({ items }: DiscPlaylist): boolean {
  // Reusing a clip at a different in/out point is a normal edit. Menus
  // often repeat an identical window to manufacture a very long playlist.
  const occurrences = new Map<string, number>()
  for (const { clip, inTime, outTime } of items) {
    const key = `${clip}:${inTime}:${outTime}`
    const count = (occurrences.get(key) ?? 0) + 1
    if (count > 2) return true
    occurrences.set(key, count)
  }
  return false
}

export async function selectDiscPlaylist(
  filenames: string[],
  clipNames: Map<string, string>,
  read: (filename: string) => Promise<DiscPlaylist | null>,
): Promise<DiscPlaylist | null> {
  let main: DiscPlaylist | null = null
  let repeatingFallback: DiscPlaylist | null = null
  for (const file of filenames.sort()) {
    const candidate = await read(file)
    if (!candidate || !candidate.items.every((item) => clipNames.has(item.clip))) continue
    if (repeatsSameSegment(candidate)) {
      if (!repeatingFallback || candidate.duration > repeatingFallback.duration) repeatingFallback = candidate
      continue
    }
    if (!main || candidate.duration > main.duration) main = candidate
  }
  return main ?? repeatingFallback
}

export interface DiscPlaybackPlan {
  url: string
  discChapters: Chapter[]
  duration: number
  coverFrames: VideoCoverFrame[]
}

export function discPlaybackPlan(disc: DiscPlaylist, sourceForClip: (clip: string) => string): DiscPlaybackPlan {
  const { items, chapterTimes, duration } = disc
  const sources = items.map(({ clip }) => sourceForClip(clip))
  const segments = items.map(({ inTime, outTime }, index) => {
    const source = sources[index]
    return `file=%${Buffer.byteLength(source)}%${source},start=${(inTime / ticksPerSecond).toFixed(6)},length=${((outTime - inTime) / ticksPerSecond).toFixed(6)}`
  })
  const discChapters = chapterTimes.map((time, index) => ({
    title: String(index + 1),
    time: time / ticksPerSecond,
    duration: ((chapterTimes[index + 1] ?? duration) - time) / ticksPerSecond,
  }))
  const coverFrames = discCoverTimes(duration / ticksPerSecond).map((seconds): VideoCoverFrame => {
    const ticks = seconds * ticksPerSecond
    const index = items.findIndex(({ offset, inTime, outTime }) => ticks < offset + outTime - inTime)
    const item = items[index]
    // MPLS in/out values are clip PTS, while FFmpeg's default seek is relative to the demuxer start.
    return { input: sources[index], time: (item.inTime + ticks - item.offset) / ticksPerSecond, absoluteTimestamp: true }
  })
  return { url: `edl://!no_chapters;${segments.join(';')}`, discChapters, duration: duration / ticksPerSecond, coverFrames }
}

export function parseBlurayPlaylist(data: Buffer): DiscPlaylist | null {
  if (data.length < 20 || data.toString('ascii', 0, 4) !== 'MPLS') return null
  const list = data.readUInt32BE(8)
  const marks = data.readUInt32BE(12)
  if (list < 20 || list + 10 > data.length) return null
  const listEnd = list + 4 + data.readUInt32BE(list)
  const count = data.readUInt16BE(list + 6)
  if (!count || listEnd > data.length || list + 10 + count * 22 > listEnd) return null
  const items: PlayItem[] = []
  let duration = 0
  let cursor = list + 10
  for (let index = 0; index < count; index++) {
    if (cursor + 22 > listEnd) return null
    const size = data.readUInt16BE(cursor)
    cursor += 2
    if (size < 20 || cursor + size > listEnd) return null
    const clip = data.toString('ascii', cursor, cursor + 5)
    const codec = data.toString('ascii', cursor + 5, cursor + 9)
    const inTime = data.readUInt32BE(cursor + 12)
    const outTime = data.readUInt32BE(cursor + 16)
    if (!/^\d{5}$/.test(clip) || codec !== 'M2TS' || outTime <= inTime) return null
    items.push({ clip, inTime, outTime, offset: duration })
    duration += outTime - inTime
    cursor += size
  }

  const chapterTimes = new Set<number>()
  if (marks >= listEnd && marks + 6 <= data.length) {
    const markEnd = marks + 4 + data.readUInt32BE(marks)
    const markCount = data.readUInt16BE(marks + 4)
    if (markEnd <= data.length && marks + 6 + markCount * 14 <= markEnd) {
      for (let index = 0; index < markCount; index++) {
        const start = marks + 6 + index * 14
        const item = items[data.readUInt16BE(start + 2)]
        if (!item || data[start + 1] !== 1) continue
        const mark = data.readUInt32BE(start + 4)
        if (mark >= item.inTime && mark < item.outTime) chapterTimes.add(item.offset + mark - item.inTime)
      }
    }
  }
  return { items, duration, chapterTimes: [...chapterTimes].sort((a, b) => a - b) }
}

async function readPlaylist(adapter: IRemoteAdapter, file: string, signal?: AbortSignal): Promise<DiscPlaylist | null> {
  signal?.throwIfAborted()
  const stream = (await adapter.openStream(file)).stream as Readable
  const chunks: Buffer[] = []
  let bytes = 0
  const timeout = setTimeout(() => stream.destroy(new Error('Blu-ray playlist read timed out')), 15_000)
  const abort = () => { stream.destroy() }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    signal?.throwIfAborted()
    for await (const value of stream) {
      const chunk = Buffer.from(value)
      bytes += chunk.length
      if (bytes > maxPlaylistBytes) return null
      chunks.push(chunk)
    }
    signal?.throwIfAborted()
    return parseBlurayPlaylist(Buffer.concat(chunks, bytes))
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
    stream.destroy()
  }
}

/** Select the main playlist and leave range reads of M2TS files to mpv. */
export async function prepareRemoteBluray(
  remote: Pick<RemoteSourceManager, 'withIsolatedAdapter' | 'playbackUrl'>,
  sourceId: number,
  indexPath: string,
  signal?: AbortSignal,
): Promise<DiscPlaybackPlan | null> {
  const root = path.posix.dirname(indexPath)
  return remote.withIsolatedAdapter(sourceId, async (adapter) => {
    signal?.throwIfAborted()
    const entries = await adapter.browse(root)
    const playlist = entries.find((entry) => entry.isDirectory && /^playlist$/i.test(entry.name))
    const stream = entries.find((entry) => entry.isDirectory && /^stream$/i.test(entry.name))
    if (!playlist || !stream) return null
    const streamPath = path.posix.join(root, stream.name)
    const clips = new Map((await adapter.browse(streamPath))
      .filter((entry) => !entry.isDirectory && /^\d{5}\.m2ts$/i.test(entry.name))
      .map((entry) => [entry.name.slice(0, 5), entry.name]))
    const playlistPath = path.posix.join(root, playlist.name)
    const files = (await adapter.browse(playlistPath))
      .filter((entry) => !entry.isDirectory && /^\d{5}\.mpls$/i.test(entry.name) && entry.size <= maxPlaylistBytes)
      .map((file) => file.name)
    const main = await selectDiscPlaylist(files, clips, (file) => readPlaylist(adapter, path.posix.join(playlistPath, file), signal))
    signal?.throwIfAborted()
    if (!main) return null
    return discPlaybackPlan(main, (clip) => remote.playbackUrl(sourceId, path.posix.join(streamPath, clips.get(clip)!), true))
  })
}

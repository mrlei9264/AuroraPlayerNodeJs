import { open } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import type { RemoteSourceManager } from '../remote/manager'
import { readBlurayImage, sliceImageExtents, type ImageFile } from './blurayUdf'
import { discPlaybackPlan, maxPlaylistBytes, parseBlurayPlaylist, selectDiscPlaylist, type DiscPlaybackPlan } from './remoteBluray'

type RemoteReader = Pick<RemoteSourceManager, 'openDownloadStream'>

async function* readRemoteRange(
  remote: RemoteReader, sourceId: number, remotePath: string, offset: number, length: number, signal: AbortSignal,
): AsyncGenerator<Buffer> {
  signal.throwIfAborted()
  const result = await remote.openDownloadStream(sourceId, remotePath, offset, offset + length - 1)
  if (!result) throw new Error('Remote disc image is unavailable')
  const stream = result.stream as Readable
  const abort = () => stream.destroy()
  signal.addEventListener('abort', abort, { once: true })
  let remaining = length
  try {
    signal.throwIfAborted()
    for await (const value of stream) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
      const size = Math.min(remaining, chunk.length)
      remaining -= size
      yield chunk.subarray(0, size)
      if (!remaining) return
    }
    signal.throwIfAborted()
    throw new Error('Incomplete read from remote disc image')
  } finally {
    signal.removeEventListener('abort', abort)
    stream.destroy()
  }
}

async function* streamImageExtents(
  file: ImageFile,
  start: number, length: number, signal: AbortSignal,
  readRange: (offset: number, length: number) => AsyncIterable<Buffer>,
): AsyncGenerator<Buffer> {
  for (const extent of sliceImageExtents(file.extents, start, length)) {
    signal.throwIfAborted()
    if (extent.offset !== null) {
      yield* readRange(extent.offset, extent.length)
    } else {
      let remaining = extent.length
      while (remaining > 0) {
        signal.throwIfAborted()
        const size = Math.min(64 * 1024, remaining)
        yield Buffer.alloc(size)
        remaining -= size
      }
    }
  }
}

export function streamImageFile(
  remote: RemoteReader, sourceId: number, remotePath: string, file: ImageFile,
  start: number, length: number, signal: AbortSignal,
): AsyncGenerator<Buffer> {
  return streamImageExtents(file, start, length, signal, (offset, count) => readRemoteRange(remote, sourceId, remotePath, offset, count, signal))
}

export async function* streamLocalImageFile(
  imagePath: string, file: ImageFile, start: number, length: number, signal: AbortSignal,
): AsyncGenerator<Buffer> {
  signal.throwIfAborted()
  const image = await open(imagePath, 'r')
  try {
    yield* streamImageExtents(file, start, length, signal, async function* (offset, count) {
      let remaining = count
      let position = offset
      while (remaining > 0) {
        signal.throwIfAborted()
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, remaining))
        const { bytesRead } = await image.read(chunk, 0, chunk.length, position)
        if (!bytesRead) throw new Error('Incomplete read from local disc image')
        position += bytesRead
        remaining -= bytesRead
        yield chunk.subarray(0, bytesRead)
      }
    })
  } finally {
    await image.close()
  }
}

export type ImageClipUrls = ((clip: string) => string) & { dispose?: () => void }
export type TemporaryImageClipUrls = ImageClipUrls & { dispose: () => void }
type RegisterImageClips = (sourceId: number, remotePath: string, clips: Map<string, ImageFile>) => ImageClipUrls
type ImagePlaybackPlan = DiscPlaybackPlan & { dispose?: () => void }

async function prepareImage(
  size: number,
  readAt: (offset: number, length: number) => Promise<Buffer>,
  register: (clips: Map<string, ImageFile>) => ImageClipUrls,
  signal?: AbortSignal,
): Promise<ImagePlaybackPlan | null> {
  signal?.throwIfAborted()
  const disc = await readBlurayImage(size, readAt)
  if (!disc) return null
  const clipsById = new Map(disc.clips.map((filename) => [filename.slice(0, 5), filename]))
  const main = await selectDiscPlaylist(disc.playlists, clipsById, async (filename) => {
    signal?.throwIfAborted()
    const data = await disc.readPlaylist(filename, maxPlaylistBytes)
    return data && parseBlurayPlaylist(data)
  })
  if (!main) return null
  const clips = new Map<string, ImageFile>()
  for (const clip of new Set(main.items.map((item) => item.clip))) {
    signal?.throwIfAborted()
    const file = await disc.clipFile(clipsById.get(clip)!)
    if (!file) return null
    clips.set(clip, file)
  }
  signal?.throwIfAborted()
  const urls = register(clips)
  try {
    const plan = discPlaybackPlan(main, urls)
    return urls.dispose ? { ...plan, dispose: urls.dispose } : plan
  } catch (error) {
    urls.dispose?.()
    throw error
  }
}

export async function prepareLocalBlurayImage(
  imagePath: string,
  registerClips: (imagePath: string, clips: Map<string, ImageFile>) => TemporaryImageClipUrls,
  signal?: AbortSignal,
): Promise<(DiscPlaybackPlan & { dispose: () => void }) | null> {
  signal?.throwIfAborted()
  const image = await open(imagePath, 'r')
  try {
    const { size } = await image.stat()
    const plan = await prepareImage(size, async (offset, length) => {
      signal?.throwIfAborted()
      if (offset < 0 || length < 0 || offset + length > size) throw new Error('UDF descriptor points outside the image')
      const bytes = Buffer.allocUnsafe(length)
      let copied = 0
      while (copied < length) {
        const { bytesRead } = await image.read(bytes, copied, length - copied, offset + copied)
        signal?.throwIfAborted()
        if (!bytesRead) throw new Error('Incomplete read from local disc image')
        copied += bytesRead
      }
      return bytes
    }, (clips) => registerClips(imagePath, clips), signal)
    return plan?.dispose ? { ...plan, dispose: plan.dispose } : null
  } finally {
    await image.close()
  }
}

export async function prepareRemoteBlurayImage(
  remote: RemoteReader & Pick<RemoteSourceManager, 'statIsolated'>,
  registerClips: RegisterImageClips,
  sourceId: number,
  remotePath: string,
  signal?: AbortSignal,
): Promise<ImagePlaybackPlan | null> {
  signal?.throwIfAborted()
  const size = (await remote.statIsolated(sourceId, remotePath))?.size ?? 0
  // A page cache keeps metadata discovery from opening a connection for each sector.
  const pageSize = 64 * 1024
  const pages = new Map<number, Buffer>()
  const readAt = async (offset: number, length: number) => {
    const output = Buffer.alloc(length)
    let copied = 0
    while (copied < length) {
      signal?.throwIfAborted()
      const position = offset + copied
      const pageStart = Math.floor(position / pageSize) * pageSize
      let data = pages.get(pageStart)
      if (!data) {
        const requested = Math.min(pageSize, size - pageStart)
        if (requested <= 0) throw new Error('UDF descriptor points outside the image')
        const chunks: Buffer[] = []
        const timeout = AbortSignal.timeout(25_000)
        const readSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
        for await (const chunk of readRemoteRange(remote, sourceId, remotePath, pageStart, requested, readSignal)) chunks.push(chunk)
        data = Buffer.concat(chunks, requested)
        if (pages.size === 128) pages.delete(pages.keys().next().value!)
        pages.set(pageStart, data)
      }
      const start = position - pageStart
      const transferred = data.copy(output, copied, start, Math.min(start + length - copied, data.length))
      if (!transferred) throw new Error('UDF descriptor points outside the image')
      copied += transferred
    }
    return output
  }

  return prepareImage(size, readAt, (clips) => registerClips(sourceId, remotePath, clips), signal)
}

import { inspectCache } from './previewCache'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { app, ipcMain } from 'electron'
import { I } from '../../shared/channels'
import { isBlurayMedia, type MediaItem } from '../../shared/types'
import type { LibraryRepository } from '../library/repository'
import type { Logger } from '../system/diagnostics'
import { resolveMediaCommand } from './commands'

const execute = promisify(execFile)
// Old versions generated six- and thirty-frame contact sheets. Only read these
// existing cache files for seek previews; never generate new sheets.
const LEGACY_FULL_COUNT = 30
type LegacyPreviewFrame = { time: number }

export class VideoPreviewService {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private repo: LibraryRepository,
    private logger: Logger,
    private directory: string,
    private localCopy: (item: MediaItem) => string | null,
    private limit: () => number = () => 512
  ) {}

  private maintain(action: 'inspect' | 'trim' | 'clear', source?: number) {
    const task = this.queue.catch(() => {}).then(() => inspectCache(this.directory, this.repo, this.limit(), action, source))
    this.queue = task
    return task
  }

  init(): void {
    ipcMain.handle(I.cacheManage, (_, action, source) => this.maintain(action === 'clear' ? 'clear' : action === 'trim' ? 'trim' : 'inspect', source))
    const trim = () => void this.maintain('trim').catch(error => this.logger.warn('cache', 'Preview trim failed', error))
    const initial = setTimeout(trim, 15000)
    const maintenance = setInterval(trim, 30 * 60 * 1000)
    app.once('before-quit', () => { clearTimeout(initial); clearInterval(maintenance) })
    let hover: AbortController | undefined
    ipcMain.handle(I.mediaSeekPreview, async (_, mediaId: number, seconds: number | null) => {
      if (!Number.isSafeInteger(mediaId) || (seconds !== null && (!Number.isFinite(seconds) || seconds < 0))) return null
      hover?.abort()
      if (seconds === null) return null
      const controller = new AbortController()
      hover = controller
      try {
        return await this.seekPreview(mediaId, seconds, controller.signal)
      } catch {
        return null
      } finally {
        if (hover === controller) hover = undefined
      }
    })
    app.once('before-quit', () => {
      hover?.abort()
    })
  }

  private async cacheFolder(item: MediaItem, localPath: string | null) {
    const stat = localPath ? await fs.promises.stat(localPath) : null
    if (stat && !stat.isFile()) throw new Error('Video file is missing')
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify([item.url, localPath, stat?.size ?? item.fileSize, stat?.mtimeMs])).digest('hex').slice(0, 20)
    return path.join(this.directory, String(item.id), fingerprint)
  }

  // Hover requests never start a contact sheet, open a remote stream or compete
  // with one another. Only a local file may be decoded on a cache miss.
  private async seekPreview(mediaId: number, seconds: number, signal: AbortSignal): Promise<string | null> {
    const item = this.repo.findById(mediaId)
    if (!item || item.isAudio || item.isImage || isBlurayMedia(item)) return null
    const localPath = item.protocol === 'local' ? item.url : this.localCopy(item)
    const folder = await this.cacheFolder(item, localPath)
    if (signal.aborted) return null
    let image: Buffer | undefined
    for (const candidate of [folder,folder+'-small']) {
      if (signal.aborted || image) break
      try {
        const frames = JSON.parse(await fs.promises.readFile(path.join(candidate, 'frames.json'), 'utf8')) as LegacyPreviewFrame[]
        if (Array.isArray(frames) && frames.length === (candidate === folder ? LEGACY_FULL_COUNT : 6) && frames.every(f => Number.isFinite(f.time))) {
          const index = frames.reduce((n, f, i) => Math.abs(f.time - seconds) < Math.abs(frames[n].time - seconds) ? i : n, 0)
          // Never accept arbitrary paths from the manifest.
          image = await fs.promises.readFile(path.join(candidate, index + '.jpg'))
        }
      } catch { /* No finished sheet for this source. */ }
    }
    if (!image && localPath && !signal.aborted) {
      const { stdout } = await execute(resolveMediaCommand('ffmpeg'), [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '1', '-noaccurate_seek',
        '-protocol_whitelist', 'file,pipe', '-ss', seconds.toFixed(2), '-i', localPath,
        '-map', '0:V:0', '-frames:v', '1', '-an', '-sn', '-vf', 'scale=320:-2',
        '-threads', '1', '-c:v', 'mjpeg', '-q:v', '5', '-f', 'image2pipe', 'pipe:1'
      ], { encoding: 'buffer', windowsHide: true, timeout: 3500, maxBuffer: 512 * 1024, signal })
      image = stdout
    }
    return !signal.aborted && image?.length ? 'data:image/jpeg;base64,' + image.toString('base64') : null
  }

}

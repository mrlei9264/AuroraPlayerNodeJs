import { inspectCache } from './previewCache'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { app, ipcMain } from 'electron'
import { I, E } from '../../shared/channels'
import { isBlurayMedia, type MediaItem, type VideoPreviewFrame, type VideoPreviewResult } from '../../shared/types'
import type { LibraryRepository } from '../library/repository'
import type { RemoteSourceManager } from '../remote/manager'
import type { Logger } from '../system/diagnostics'
import { openPreviewInput, PreviewReadLimitError } from './previewInput'
import { MediaToolMissingError, resolveMediaCommand } from './commands'

const execute = promisify(execFile)
const COUNT = 30

type Job = { mediaId: number; requestId: string; senderId: number; controller: AbortController }

export class VideoPreviewService {
  private current: Job | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private repo: LibraryRepository,
    private remote: RemoteSourceManager,
    private logger: Logger,
    private directory: string,
    private localCopy: (item: MediaItem) => string | null,
    private broadcast: (channel: string, payload: unknown) => void,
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
    ipcMain.handle(I.mediaVideoPreviews, (event, mediaId: number, requestId: string, refresh = false, small = false) => {
      if (!Number.isSafeInteger(mediaId) || typeof requestId !== 'string' || !/^[\w-]{1,100}$/.test(requestId)) throw new Error('Invalid preview request')
      this.current?.controller.abort()
      const job: Job = { mediaId, requestId, senderId: event.sender.id, controller: new AbortController() }
      this.current = job
      const task = this.queue.catch(() => {}).then(() => this.generate(job, refresh === true, small === true ? 6 : COUNT))
      this.queue = task
      return task.finally(() => { if (this.current === job) this.current = null })
    })
    ipcMain.handle(I.mediaVideoPreviewsCancel, (event, requestId: string) => {
      if (this.current?.requestId === requestId && this.current.senderId === event.sender.id) this.current.controller.abort()
    })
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
      this.current?.controller.abort()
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
        const frames = JSON.parse(await fs.promises.readFile(path.join(candidate, 'frames.json'), 'utf8')) as VideoPreviewFrame[]
        if (Array.isArray(frames) && frames.length === (candidate === folder ? COUNT : 6) && frames.every(f => Number.isFinite(f.time))) {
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

  private async generate(job: Job, refresh: boolean, total: number): Promise<VideoPreviewResult> {
    const { mediaId, requestId, controller } = job
    const frames: VideoPreviewFrame[] = []
    let imagePath: string | undefined
    let errorReason: VideoPreviewResult['error']
    const result = (status: VideoPreviewResult['status']): VideoPreviewResult => ({ mediaId, requestId, frames: [...frames], imagePath, total, status, error: errorReason })
    if (controller.signal.aborted) return result('cancelled')
    const item = this.repo.findById(mediaId)
    if (!item || item.isAudio || item.isImage || isBlurayMedia(item)) return result('error')
    let remoteInput: Awaited<ReturnType<typeof openPreviewInput>> | null = null
    try {
      const localPath = item.protocol === 'local' ? item.url : this.localCopy(item)
      if (!localPath && !item.sourceAvailable) return result('error')
      const folder = (await this.cacheFolder(item, localPath)) + (total === 6 ? '-small' : '')
      const manifest = path.join(folder, 'frames.json')
      if (!refresh) {
        try {
          const cached = JSON.parse(await fs.promises.readFile(manifest, 'utf8')) as VideoPreviewFrame[]
          if (Array.isArray(cached) && cached.length === total && cached.every((frame, index) => Number.isFinite(frame.time) && frame.path === path.join(folder, `${index}.jpg`) && fs.existsSync(frame.path))) {
            frames.push(...cached)
          }
        } catch { /* Missing or incomplete cache is regenerated. */ }
        if (frames.length === total) {
          await fs.promises.utimes(folder, new Date(), new Date()).catch(() => {})
          const sheet = path.join(folder, total === 6 ? 'contact-3x2.jpg' : 'contact-10x3.jpg')
          imagePath = fs.existsSync(sheet) && fs.statSync(sheet).size > 0 ? sheet : await this.compose(folder, controller.signal, total)
          return result('ready')
        }
      }
      if (controller.signal.aborted) return result('cancelled')
      let input = localPath ?? ''
      if (!localPath) {
        remoteInput = await openPreviewInput(this.remote, item, controller.signal, { maxBytes: 256 * 1024 * 1024 })
        input = remoteInput.url
      }
      let duration = item.duration
      if (!(duration > 0 && Number.isFinite(duration))) {
        const { stdout } = await execute(resolveMediaCommand('ffprobe'), [
          '-v', 'error', '-select_streams', 'V:0', '-show_entries', 'format=duration:stream=duration', '-of', 'json', input
        ], { windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024, signal: controller.signal })
        const parsed = JSON.parse(stdout) as { format?: { duration?: string }; streams?: Array<{ duration?: string }> }
        duration = Number(parsed.format?.duration ?? parsed.streams?.[0]?.duration)
      }
      if (!(duration > 0 && Number.isFinite(duration))) throw new Error('Unknown video duration')
      await fs.promises.mkdir(folder, { recursive: true })
      const batchSize = localPath ? 3 : 1
      const plans = Array.from({length:total}, (_, index)=>({
        time: duration * (index + .5) / total,
        path: path.join(folder,index+'.jpg'),
        temporary: path.join(folder,index+'-'+requestId+'.tmp.jpg')
      }))
      // Six midpoint samples align exactly with positions 2,7,...,27 of the full sheet.
      const missing = []
      for (const [index, frame] of plans.entries()) {
        const other = total === 6 ? folder.slice(0,-6) : folder+'-small'
        const position = total === 6 ? index*5+2 : (index-2)/5
        if (!refresh && Number.isInteger(position)) {
          try {
            const source = path.join(other,position+'.jpg')
            if ((await fs.promises.stat(source)).size > 0) {
              await fs.promises.copyFile(source,frame.path)
              frames.push({time:frame.time,path:frame.path})
              continue
            }
          } catch { /* Other sheet is not cached. */ }
        }
        missing.push(frame)
      }
      for (let index = 0; index < missing.length; index += batchSize) {
        if (controller.signal.aborted) return result('cancelled')
        const batch = missing.slice(index,index+batchSize)
        try {
          await execute(resolveMediaCommand('ffmpeg'), [
            '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-filter_threads', '1',
            ...batch.flatMap(frame => ['-threads', '1', ...(remoteInput ? ['-noaccurate_seek'] : []), '-ss', frame.time.toFixed(3), '-i', input]),
            ...batch.flatMap((frame, n) => ['-map', n + ':V:0', '-frames:v', '1', '-an', '-sn', '-threads', '1',
              '-vf', 'scale=320:-2:out_range=full,format=yuvj420p', '-color_range', 'pc', '-q:v', '4', frame.temporary])
          ], { windowsHide: true, timeout: remoteInput ? 45000 : 30000, maxBuffer: 1024 * 1024, signal: controller.signal })
          for (const frame of batch) {
            if (!(await fs.promises.stat(frame.temporary)).size) throw new Error('Empty preview frame')
            await fs.promises.rename(frame.temporary, frame.path)
            frames.push({ time: frame.time, path: frame.path })
          }
        } finally {
          await Promise.all(batch.map(frame => fs.promises.rm(frame.temporary, { force: true }).catch(() => {})))
        }
        this.broadcast(E.mediaVideoPreviewsProgress, result('generating'))
      }
      frames.sort((a,b)=>a.time-b.time)
      await fs.promises.writeFile(manifest, JSON.stringify(frames))
      imagePath = await this.compose(folder, controller.signal, total)
      return result('ready')
    } catch (error) {
      if (controller.signal.aborted) return result('cancelled')
      const readFailure = remoteInput?.failure()
      const reason = error instanceof PreviewReadLimitError ? error : readFailure instanceof PreviewReadLimitError ? readFailure : null
      const processError = error as { stderr?: string; code?: string | number; killed?: boolean }
      const stderr = processError.stderr?.trim()
      const detail = reason?.message ?? readFailure?.message ?? stderr ?? (error instanceof Error ? error.message : String(error))
      this.logger.warn('previews', `preview generation stopped media=${mediaId} frames=${frames.length}/${total} remoteBytes=${remoteInput?.bytesRead() ?? 0} code=${processError.code ?? '-'} killed=${processError.killed ?? false} :: ${detail}${stderr && stderr !== detail ? `\n${stderr}` : ''}`)
      // A complete download is a separate user-confirmed action, never a fallback here.
      const missingTool = error instanceof MediaToolMissingError || (error as NodeJS.ErrnoException)?.code === 'ENOENT'
      if (missingTool) errorReason = 'tool-missing'
      else if (reason) errorReason = reason.reason
      return result(!missingTool && frames.length < total && item.protocol !== 'local' && reason ? 'needs-download' : 'error')
    } finally {
      remoteInput?.close()
    }
  }

  private async compose(folder: string, signal: AbortSignal, total: number): Promise<string> {
    const output = path.join(folder, total === 6 ? 'contact-3x2.jpg' : 'contact-10x3.jpg')
    const temporary = path.join(folder, `contact-${crypto.randomUUID()}.tmp.jpg`)
    try {
      await execute(resolveMediaCommand('ffmpeg'), [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-framerate', '1', '-start_number', '0', '-i', path.join(folder, '%d.jpg'),
        '-vf', 'scale=320:180:force_original_aspect_ratio=decrease:out_range=full,format=yuvj420p,pad=320:180:(ow-iw)/2:(oh-ih)/2,setsar=1,tile=' + (total === 6 ? '3x2' : '10x3') + ':nb_frames=' + total + ':padding=2:margin=2:color=black',
        '-frames:v', '1', '-color_range', 'pc', '-q:v', '3', temporary
      ], { windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024, signal })
      if (!fs.existsSync(temporary) || !fs.statSync(temporary).size) throw new Error('Contact sheet is empty')
      await fs.promises.rename(temporary, output)
      return output
    } finally {
      await fs.promises.rm(temporary, { force: true }).catch(() => {})
    }
  }
}

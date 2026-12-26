import { BrowserWindow, dialog, ipcMain, nativeImage } from 'electron'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { I } from '../../shared/channels'
import type { MediaArtwork, MediaItem } from '../../shared/types'
import type { LibraryRepository } from '../library/repository'
import { writeFileAtomically } from '../system/atomicFile'

const extensions = ['jpg', 'jpeg', 'png', 'webp']
type Directory = Map<string, string>
const directories = new Map<string, { until: number; files: Promise<Directory> }>()

// Only visible videos request artwork. Share the in-flight listing between
// neighbours and retain just the poster and backdrop names for a short time.
async function artworkFiles(folder: string) {
  const known = directories.get(folder)
  if (known && known.until > Date.now()) return known.files
  const files = fs.readdir(folder, { withFileTypes: true }).then(entries => {
    const images: Directory = new Map()
    for (const entry of entries) {
      if (entry.isFile() && /(?:^|[-.])(poster|fanart)\.(jpe?g|png|webp)$/i.test(entry.name)) {
        images.set(entry.name.toLowerCase(), path.join(folder, entry.name))
      }
    }
    return images
  }).catch(() => new Map<string, string>())
  if (directories.size >= 64) directories.delete(directories.keys().next().value!)
  directories.set(folder, { until: Date.now() + 15000, files })
  return files
}

export async function resolveArtwork(item: MediaItem, customFile: string): Promise<MediaArtwork> {
  const custom = await fs.stat(customFile).catch(() => null)
  const local = item.protocol === 'local' && item.sourceAvailable && path.isAbsolute(item.url)
  const files = local ? await artworkFiles(path.dirname(item.url)) : null
  const stem = path.parse(item.url).name.toLowerCase()
  function find(kind: 'poster' | 'fanart') {
    if (!files) return null
    for (const prefix of [stem + '-', stem + '.', '']) {
      for (const ext of extensions) {
        const file = files.get(prefix + kind + '.' + ext)
        if (file) return file
      }
    }
    return null
  }
  return {
    poster: custom?.isFile() ? customFile : find('poster'),
    fanart: find('fanart'),
    custom: !!custom?.isFile(),
    revision: custom?.mtimeMs ?? 0
  }
}

export function registerMediaArtwork(repo: LibraryRepository, root: string) {
  ipcMain.handle(I.mediaArtwork, async (event, id: number, action: 'lookup' | 'choose' | 'reset' = 'lookup') => {
    if (!Number.isSafeInteger(id)) return null
    const item = repo.findById(id)
    if (!item || item.isAudio || item.isImage) return null
    const key = createHash('sha256').update(item.url).digest('hex')
    const file = path.join(root, 'posters', key + '.jpg')
    if (action === 'choose') {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return null
      const result = await dialog.showOpenDialog(win, {
        properties: ['openFile'], filters: [{ name: 'JPEG / PNG / WebP', extensions }]
      })
      if (result.canceled || !result.filePaths[0]) return null
      const source = result.filePaths[0]
      if ((await fs.stat(source)).size > 24 * 1024 * 1024) throw new Error('Poster exceeds 24 MiB')
      const image = nativeImage.createFromBuffer(await fs.readFile(source))
      if (image.isEmpty()) throw new Error('Invalid poster')
      const { width, height } = image.getSize()
      const scale = Math.min(1, 1600 / Math.max(width, height))
      const poster = scale === 1 ? image : image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) })
      writeFileAtomically(file, poster.toJPEG(92))
    } else if (action === 'reset') {
      // This is always our own copy, never the input or a sidecar.
      await fs.rm(file, { force: true })
    }
    return resolveArtwork(item, file)
  })
}

import fs from 'fs'
import path from 'path'
import { ipcMain } from 'electron'
import { I, E } from '../../shared/channels'
import { isMediaExt } from '../../shared/types'
import type { MediaItem } from '../../shared/types'
import { LibraryRepository, type MediaRowInput } from './repository'
import { Logger } from '../system/diagnostics'
import { pickFolder } from '../system/settings'

export interface FolderState {
  path: string
  lastScanned: number
  scanning: boolean
  found: number
}

export class ManagedFolderController {
  private scanning = new Set<string>()

  constructor(
    private repo: LibraryRepository,
    private logger: Logger,
    private broadcast: (channel: string, payload: unknown) => void
  ) {}

  init(scanOnStartup = true): void {
    ipcMain.handle(I.foldersList, () => this.list())
    ipcMain.handle(I.folderAdd, async (e) => {
      const win = require('electron').BrowserWindow.fromWebContents(e.sender)
      const dir = await pickFolder(win)
      if (!dir) return false
      this.repo.addManagedFolder(dir)
      this.emitChanged()
      void this.scanFolder(dir)
      return true
    })
    ipcMain.handle(I.folderRemove, (_e, folderPath: string) => {
      this.repo.removeManagedFolder(folderPath)
      this.emitChanged()
    })
    ipcMain.handle(I.folderScan, (_e, folderPath: string) => this.scanFolder(folderPath))
    ipcMain.handle(I.folderScanAll, () => this.scanAll())
    if (scanOnStartup) setImmediate(() => void this.scanAll())
  }

  private async scanAll(): Promise<void> {
    for (const folder of this.repo.loadManagedFolders()) await this.scanFolder(folder.path)
  }

  list(): FolderState[] {
    return this.repo
      .loadManagedFolders()
      .map((f) => ({ path: f.path, lastScanned: f.lastScanned, scanning: this.scanning.has(f.path), found: 0 }))
  }

  importPaths(paths: string[]): void {
    if (!paths.length) return
    this.repo.addManagedFolders(paths)
    this.emitChanged()
  }

  private emitChanged(): void {
    this.broadcast(E.foldersChanged, this.list())
  }

  private async scanFolder(folderPath: string): Promise<void> {
    if (this.scanning.has(folderPath)) return Promise.resolve()
    this.scanning.add(folderPath)
    this.emitChanged()
    let found = 0
    try {
      const result = await this.walk(folderPath)
      found = result.found
      this.repo.markFolderScanned(folderPath)
      this.broadcast(E.folderScanProgress, { folder: folderPath, phase: 'done', found })
      this.logger.info('managed-folder', `scan ${folderPath}: found=${found} added=${result.added}`)
      if (result.added > 0) this.broadcast(E.libraryChanged, this.snapshot())
    } catch (error) {
      this.logger.warn('managed-folder', `scan failed: ${folderPath}`, error as Error)
      this.broadcast(E.folderScanProgress, { folder: folderPath, phase: 'error', found })
    } finally {
      this.scanning.delete(folderPath)
      try { this.emitChanged() } catch { void 0 }
    }
  }

  private async walk(root: string): Promise<{ found: number; added: number }> {
    const knownUrls = this.repo.loadUrlSet()
    let added = 0
    let found = 0
    const stack = [root]
    let guard = 0
    while (stack.length && guard < 60000) {
      guard++
      const cur = stack.pop()!
      let entries: fs.Dirent[]
      try {
        entries = await fs.promises.readdir(cur, { withFileTypes: true })
      } catch {
        continue
      }
      const additions: MediaRowInput[] = []
      for (const ent of entries) {
        const full = path.join(cur, ent.name)
        if (ent.isDirectory()) {
          if (!ent.name.startsWith('.') && !ent.name.startsWith('$')) stack.push(full)
        } else if (ent.isFile() && isMediaExt(ent.name)) {
          found++
          if (knownUrls.has(full)) continue
          knownUrls.add(full)
          additions.push({
            url: full,
            fileName: ent.name,
            isAudio: this.mediaKind(ent.name) === 'audio',
            isImage: false,
            sourceId: null,
            remotePath: null,
            protocol: 'local',
            sourceName: '',
            sourceAvailable: true
          })
        }
      }
      for (let offset = 0; offset < additions.length; offset += 256) {
        added += this.repo.insertMany(additions.slice(offset, offset + 256))
      }
      if (guard % 8 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
    }
    return { found, added }
  }

  private mediaKind(fileName: string): 'audio' | 'video' {
    const ext = path.extname(fileName).slice(1).toLowerCase()
    const audio = ['mp3', 'flac', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'opus', 'wma', 'ape', 'mka']
    if (audio.includes(ext)) return 'audio'
    return 'video'
  }

  private snapshot(): MediaItem[] {
    return this.repo.loadAll().filter((item) => !item.isImage)
  }
}

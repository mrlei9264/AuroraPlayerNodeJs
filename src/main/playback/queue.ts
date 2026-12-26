import { ipcMain } from 'electron'
import { I, E } from '../../shared/channels'
import { displayMediaTitle, type QueueEntry, type Playlist, type MediaItem } from '../../shared/types'
import { LibraryRepository } from '../library/repository'
import { Logger } from '../system/diagnostics'

function toEntry(item: MediaItem | null | undefined): QueueEntry | null {
  if (!item || item.isImage) return null
  return {
    position: 0,
    mediaId: item.id,
    title: displayMediaTitle(item.title, item.fileName),
    artist: item.artist,
    duration: item.duration,
    isAudio: item.isAudio,
    isImage: item.isImage
  }
}

export class PlaylistController {
  constructor(
    private repo: LibraryRepository,
    private logger: Logger,
    private broadcast: (channel: string, payload: unknown) => void
  ) {}

  init(): void {
    ipcMain.handle(I.playlistsGet, () => this.snapshot())
    ipcMain.handle(I.playlistCreate, (_e, name: string) => {
      const id = this.repo.createPlaylist(name || 'New Playlist')
      this.emit()
      return id
    })
    ipcMain.handle(I.playlistRename, (_e, id: number, name: string) => {
      this.repo.renamePlaylist(id, name)
      this.emit()
    })
    ipcMain.handle(I.playlistRemove, (_e, id: number) => {
      this.repo.removePlaylist(id)
      this.emit()
    })
    ipcMain.handle(I.playlistAddMedia, (_e, playlistId: number, mediaIds: number[]) => {
      const rows = this.repo.loadPlaylists().find((p) => p.id === playlistId)
      if (!rows) throw new Error('Playlist not found')
      const known = new Set(rows.mediaIds)
      let added = 0
      for (const mid of mediaIds) {
        if (known.has(mid)) continue
        this.repo.addPlaylistEntry(playlistId, mid, known.size)
        known.add(mid)
        added++
      }
      if (added) this.emit()
      return added
    })
    ipcMain.handle(I.playlistRemoveEntry, (_e, playlistId: number, mediaId: number) => {
      this.repo.removePlaylistEntry(playlistId, mediaId)
      this.emit()
    })
    ipcMain.handle(I.playlistMoveEntry, (_e, playlistId: number, from: number, to: number) => {
      this.repo.movePlaylistEntry(playlistId, from, to)
      this.emit()
    })
  }

  snapshot(): Playlist[] {
    const playlists = this.repo.loadPlaylists()
    const items = new Map(this.repo.findByIds(playlists.flatMap((p) => p.mediaIds)).map((item) => [item.id, item]))
    return playlists.map((p) => ({
      id: p.id,
      name: p.name,
      createdAt: p.createdAt,
      entries: p.mediaIds
        .map((id) => toEntry(items.get(id)))
        .filter((e): e is QueueEntry => !!e)
        .map((e, i) => ({ ...e, position: i }))
    }))
  }

  referencesForMediaId(mediaId: number): { playlistId: number; playlistName: string }[] {
    return this.repo.referencesForMediaId(mediaId)
  }

  removeMediaIdFromAll(mediaId: number): void {
    for (const p of this.repo.loadPlaylists()) {
      if (p.mediaIds.includes(mediaId)) {
        this.repo.removePlaylistEntry(p.id, mediaId)
      }
    }
    this.emit()
  }

  mediaRemovedFromLibrary(): void {
    this.emit()
  }

  private emit(): void {
    this.broadcast(E.playlistsChanged, this.snapshot())
  }
}

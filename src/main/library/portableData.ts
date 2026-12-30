import fs from 'fs'
import path from 'path'
import { DOWNLOAD_FILE_NOT_IN_BACKUP, isMediaExt } from '../../shared/types'
import type { Db } from './db'

const mediaFields = {
  id: 'id', url: 'text', file_name: 'text', is_audio: 'flag', is_image: 'flag', source_id: 'source?',
  remote_path: 'text?', protocol: 'text', source_name: 'text', source_available: 'flag', title: 'text', artist: 'text', album: 'text',
  favorite: 'flag', added_at: 'integer', file_size: 'integer', last_played_at: 'integer', last_position: 'number', duration: 'number',
  cover_path: 'text?', meta_probed: 'flag'
} as const
const downloadFields = {
  id: 'id', source_id: 'source?', source_name: 'text', remote_path: 'text', file_name: 'text', local_path: 'text',
  bytes_total: 'integer', bytes_done: 'integer', speed_bps: 'integer', status: 'text', error: 'text?', created_at: 'integer',
  thread_count: 'integer', speed_limit_mbps: 'number', segments_json: 'text'
} as const
// Preserve older playlist data in backups without loading it into the live renderer.
const playlistFields = { id: 'id', name: 'text', created_at: 'integer' } as const
const entryFields = { playlist_id: 'id', media_id: 'id', position: 'integer' } as const
const queueFields = { media_id: 'id', position: 'integer' } as const
const folderFields = { path: 'text', last_scanned: 'integer' } as const
const sequenceFields = { name: 'text', seq: 'integer' } as const
type Field = 'id' | 'integer' | 'flag' | 'number' | 'text' | 'text?' | 'source?'
type Fields = Record<string, Field>
type Row<T extends Fields> = { -readonly [K in keyof T]: T[K] extends 'text' ? string : T[K] extends 'text?' ? string | null : T[K] extends 'source?' ? number | null : number }
type Asset = { id: string; target: string }
type BackupFile = Asset & { path: string }

export interface PortableData {
  media: Row<typeof mediaFields>[]
  downloads: Row<typeof downloadFields>[]
  playlists: Row<typeof playlistFields>[]
  entries: Row<typeof entryFields>[]
  queue: Row<typeof queueFields>[]
  folders: Row<typeof folderFields>[]
  sequences: Row<typeof sequenceFields>[]
  assets: Asset[]
  directories: string[]
  localLocations?: { id: number; file: string }[]
}

export class UnavailableBackupFileError extends Error {
  constructor(readonly filePath: string) {
    super('Cannot read backup file: ' + filePath)
  }
}

const sidecarExtensions = new Set(['yrc', 'krc', 'qrc', 'ttml', 'lrc', 'ass', 'ssa', 'srt', 'vtt', 'txt', 'sub', 'idx', 'sup', 'smi'])
const missingDownload = 'Downloaded file is missing'

export async function collectPortableData(db: Db, options: { downloadRoot: string; coversDir: string; includeLocalMedia: boolean }): Promise<{ data: PortableData; files: BackupFile[] }> {
  const rows = <T extends Fields>(table: string, fields: T, order: string) =>
    db.prepare('SELECT ' + Object.keys(fields).join(', ') + ' FROM ' + table + ' ORDER BY ' + order).all() as unknown as Row<T>[]
  const data: PortableData = {
    media: rows('media', mediaFields, 'id'),
    downloads: rows('downloads', downloadFields, 'id'),
    playlists: rows('playlists', playlistFields, 'id'),
    entries: rows('playlist_entries', entryFields, 'playlist_id, position'),
    queue: rows('queue', queueFields, 'position'),
    folders: rows('managed_folders', folderFields, 'length(path), path'),
    sequences: db.prepare("SELECT name, seq FROM sqlite_sequence WHERE name IN ('media', 'playlists') ORDER BY name").all() as Row<typeof sequenceFields>[],
    assets: [], directories: []
  }
  const files = new Map<string, BackupFile>()
  const directories = new Set<string>()
  const localLocations: PortableData['localLocations'] = options.includeLocalMedia ? undefined : []
  const mappedFolders: { original: string; relocated: string }[] = []
  const walkedDiscs = new Set<string>()
  const sidecarFolders = new Map<string, Promise<fs.Dirent[]>>()
  const downloadTargets = new Map<string, string>()
  const downloadPayloads = new Set<string>()
  for (const task of data.downloads) {
    const original = task.local_path
    const key = localPathKey(original)
    const relative = relativeUnder(options.downloadRoot, original)
    const target = downloadTargets.get(key) ?? (relative ? targetPath('downloads', relative) : targetPath('downloads/imported/' + task.id, path.basename(original)))
    if (!safeTarget(target)) throw new UnavailableBackupFileError(original)
    downloadTargets.set(key, target)
    downloadPayloads.add(key)
    downloadPayloads.add(localPathKey(original + '.part'))
    downloadPayloads.add(localPathKey(original + '.' + task.id + '.part'))
    task.local_path = target
    task.bytes_done = 0
    task.speed_bps = 0
    task.segments_json = '[]'
  }

  const add = async (file: string, target: string, required: boolean): Promise<boolean> => {
    if (downloadPayloads.has(localPathKey(file))) return false
    const key = target.toLowerCase()
    const existing = files.get(key)
    if (existing) {
      if (path.relative(existing.path, file) !== '') throw new Error('Conflicting backup paths: ' + target)
      return true
    }
    if (!safeTarget(target)) throw new UnavailableBackupFileError(file)
    let stat: fs.Stats
    try { stat = await fs.promises.stat(file) }
    catch (error) {
      if (!required && isMissing(error)) return false
      throw new UnavailableBackupFileError(file)
    }
    if (!stat.isFile()) throw new UnavailableBackupFileError(file)
    await fs.promises.access(file, fs.constants.R_OK).catch(() => { throw new UnavailableBackupFileError(file) })
    if (!existing) files.set(key, { id: 'file-' + (files.size + 1), path: file, target })
    return true
  }

  const addSidecars = async (file: string, target: string) => {
    const sourceFolder = path.dirname(file)
    const targetFolder = path.posix.dirname(target)
    const stem = path.parse(file).name.toLowerCase()
    let entries = sidecarFolders.get(sourceFolder)
    if (!entries) {
      entries = fs.promises.readdir(sourceFolder, { withFileTypes: true })
        .catch(() => { throw new UnavailableBackupFileError(sourceFolder) })
      sidecarFolders.set(sourceFolder, entries)
    }
    for (const entry of await entries) {
      if (!entry.isFile() && !entry.isSymbolicLink()) continue
      const parsed = path.parse(entry.name)
      const name = parsed.name.toLowerCase()
      if ((name === stem || name.startsWith(stem + '.')) && sidecarExtensions.has(parsed.ext.slice(1).toLowerCase())) {
        await add(path.join(sourceFolder, entry.name), targetPath(targetFolder, entry.name), true)
      }
    }
  }

  const managedPath = (file: string) => {
    const downloadPath = relativeUnder(options.downloadRoot, file)
    if (downloadPath !== null) return targetPath('downloads', downloadPath)
    for (const folder of mappedFolders) {
      const relative = relativeUnder(folder.original, file)
      if (relative !== null) return targetPath(folder.relocated, relative)
    }
    return null
  }

  const scan = async (original: string, relocated: string, scope: 'all' | 'media') => {
    const stack = [{ original, relocated }]
    while (stack.length) {
      const current = stack.pop()!
      const entries = await fs.promises.readdir(current.original, { withFileTypes: true }).catch((error: unknown) => {
        if (scope === 'media') return []
        throw new UnavailableBackupFileError(current.original)
      })
      directories.add(current.relocated)
      for (const entry of entries) {
        const from = path.join(current.original, entry.name)
        const to = targetPath(current.relocated, entry.name)
        if (entry.isDirectory()) {
          if (scope === 'media' && /^[.$]/.test(entry.name)) continue
          if (!safeTarget(to)) throw new UnavailableBackupFileError(from)
          stack.push({ original: from, relocated: to })
        } else if (entry.isFile() || (scope === 'all' && entry.isSymbolicLink())) {
          if (scope === 'all' || isMediaExt(entry.name) || /\.iso$/i.test(entry.name)) {
            await add(from, to, true)
            if (scope === 'media') await addSidecars(from, to)
          }
        }
      }
    }
  }

  for (const [index, folder] of data.folders.entries()) {
    const original = folder.path
    const existing = managedPath(original)
    const relocated = existing ?? targetPath('media/folders/' + (index + 1), path.basename(original))
    if (!safeTarget(relocated)) throw new UnavailableBackupFileError(original)
    if (!existing) {
      mappedFolders.push({ original, relocated })
      if (options.includeLocalMedia) await scan(original, relocated, 'media')
    }
    folder.path = relocated
    directories.add(relocated)
  }

  for (const item of data.media) {
    let downloaded = false
    if (item.protocol === 'local') {
      const original = item.url
      const fallback = 'media/items/' + item.id
      const downloadTarget = downloadTargets.get(localPathKey(original))
      if (downloadTarget) {
        downloaded = true
        item.url = downloadTarget
        item.source_available = 0
      } else if (localLocations) {
        if (safeLocalLocation(original)) localLocations.push({ id: item.id, file: original })
        item.url = managedPath(original) ?? targetPath(fallback, path.basename(original))
        item.source_available = 0
      } else if (/(?:^|[/\\])BDMV[/\\]index\.bdmv$/i.test(original)) {
        const bdmv = path.dirname(original)
        const disc = path.dirname(bdmv)
        const destination = managedPath(disc) ?? targetPath(fallback, path.basename(disc))
        const destinationBdmv = targetPath(destination, path.basename(bdmv))
        item.url = targetPath(destinationBdmv, path.basename(original))
        if (await add(original, item.url, item.source_available === 1) && !walkedDiscs.has(destination)) {
          await scan(bdmv, destinationBdmv, 'all')
          const names = await fs.promises.readdir(disc).catch(() => { throw new UnavailableBackupFileError(disc) })
          const certificate = names.find((name) => name.toLowerCase() === 'certificate')
          if (certificate) await scan(path.join(disc, certificate), targetPath(destination, certificate), 'all')
          walkedDiscs.add(destination)
        }
      } else {
        item.url = managedPath(original) ?? targetPath(fallback, path.basename(original))
        if (await add(original, item.url, item.source_available === 1)) await addSidecars(original, item.url)
      }
    }
    if (localLocations) {
      item.cover_path = null
      item.meta_probed = 0
    } else if (item.cover_path) {
      const relative = relativeUnder(options.coversDir, item.cover_path)
      const target = relative ? targetPath('temp', relative) : targetPath('temp/imported/' + item.id, path.basename(item.cover_path))
      if (await add(item.cover_path, target, !downloaded)) item.cover_path = target
      else {
        item.cover_path = null
        item.meta_probed = 0
      }
    }
  }

  data.assets = [...files.values()].map(({ id, target }) => ({ id, target }))
  data.localLocations = localLocations
  data.directories = [...directories]
  return { data, files: [...files.values()] }
}

export function parsePortableData(value: unknown, downloadRecordsOnly = false): PortableData {
  const raw = asRecord(value)
  const media = parseRows(raw.media, mediaFields)
  const downloads = parseRows(raw.downloads, downloadFields)
  const playlists = parseRows(raw.playlists, playlistFields)
  const entries = parseRows(raw.entries, entryFields)
  const queue = parseRows(raw.queue, queueFields)
  const folders = parseRows(raw.folders, folderFields)
  const sequences = parseRows(raw.sequences, sequenceFields)
  const localLocations = raw.localLocations === undefined ? undefined : parseRows(raw.localLocations, { id: 'id', file: 'text' } as const)
  const assets = parseRows(raw.assets, { id: 'text', target: 'text' } as const)
  const directories = parseList(raw.directories).map((item) => {
    if (typeof item !== 'string' || !safeTarget(item) || !/^(?:downloads|media)(?:\/|$)/.test(item)) throw new Error('Invalid backed up directory')
    return item
  })
  assertUnique(media.map((row) => row.id))
  assertUnique(media.map((row) => row.url))
  assertUnique(downloads.map((row) => row.id))
  assertUnique(playlists.map((row) => row.id))
  assertUnique(entries.map((row) => String(row.playlist_id) + ':' + row.position))
  assertUnique(queue.map((row) => row.position))
  assertUnique(assets.map((asset) => asset.id))
  assertUnique(assets.map((asset) => asset.target.toLowerCase()))
  assertUnique(folders.map((folder) => folder.path))
  assertUnique(sequences.map(({ name }) => name))
  if (sequences.some(({ name }) => name !== 'media' && name !== 'playlists')) throw new Error('Invalid database sequence')

  const targets = new Set(assets.map(({ target }) => target.toLowerCase()))
  if (localLocations) {
    if (!downloadRecordsOnly || assets.length) throw new Error('Unexpected media files in a records-only backup')
    assertUnique(localLocations.map(({ id }) => id))
    assertUnique(localLocations.map(({ file }) => file))
    const downloadedPaths = new Set(downloads.map(({ local_path }) => local_path.toLowerCase()))
    const localMediaIds = new Set(media.filter((item) => item.protocol === 'local' && !downloadedPaths.has(item.url.toLowerCase())).map(({ id }) => id))
    if (localLocations.some(({ id, file }) => !localMediaIds.has(id) || !safeLocalLocation(file))) throw new Error('Invalid original media path')
  }
  for (const asset of assets) {
    if (!/^file-[1-9]\d*$/.test(asset.id) || !safeTarget(asset.target) || !/^(?:downloads|media|temp)\//.test(asset.target)) throw new Error('Invalid backed up file')
    const parts = asset.target.toLowerCase().split('/')
    while (parts.length > 1) {
      parts.pop()
      if (targets.has(parts.join('/'))) throw new Error('Conflicting backed up paths')
    }
  }
  const directorySet = new Set(directories)
  for (const folder of folders) {
    if (!directorySet.has(folder.path) || targets.has(folder.path.toLowerCase())) throw new Error('Invalid managed directory')
  }
  for (const row of media) {
    if (row.protocol === 'local') {
      if (row.source_id !== null || !safeTarget(row.url) || !/^(?:downloads|media)\//.test(row.url)
        || (row.source_available === 1 && !targets.has(row.url.toLowerCase()))) throw new Error('Invalid local media reference')
    } else if (row.source_id === null ? !/^https?:\/\//i.test(row.url) : !row.remote_path) {
      throw new Error('Invalid remote media reference')
    }
    if (row.cover_path !== null && (!safeTarget(row.cover_path) || !row.cover_path.startsWith('temp/') || !targets.has(row.cover_path.toLowerCase()))) throw new Error('Invalid cover reference')
  }
  for (const task of downloads) {
    if (task.source_id === null || !task.remote_path || !safeTarget(task.local_path) || !task.local_path.startsWith('downloads/')
      || !['queued', 'running', 'paused', 'completed', 'cancelled', 'error'].includes(task.status)
      || (downloadRecordsOnly && (targets.has(task.local_path.toLowerCase()) || targets.has((task.local_path + '.part').toLowerCase()) || targets.has((task.local_path + '.' + task.id + '.part').toLowerCase())))
      || (!downloadRecordsOnly && task.status === 'completed' && !targets.has(task.local_path.toLowerCase()))
      || (!downloadRecordsOnly && task.bytes_done > 0 && task.status !== 'completed' && task.error !== missingDownload && !targets.has((task.local_path + '.part').toLowerCase()))
      || !validSegments(task.segments_json, task.bytes_total)) throw new Error('Invalid download record')
  }
  return { media, downloads, playlists, entries, queue, folders, sequences, assets, directories, localLocations }
}

export function validatePortableAssets(data: PortableData, fileIds: ReadonlySet<string>): ReadonlyMap<string, string> {
  if (fileIds.size !== data.assets.length || data.assets.some(({ id }) => !fileIds.has(id))) throw new Error('Backup file inventory does not match its records')
  return new Map(data.assets.map(({ id, target }) => [id, target]))
}

export function downloadsToRestore(data: PortableData, sourceIds: ReadonlySet<number>): number[] {
  const downloads = data.downloads.filter((task) => task.source_id !== null && sourceIds.has(task.source_id) && canRedownload(task))
  downloads.sort((a, b) => Number(b.status === 'completed') - Number(a.status === 'completed') || b.created_at - a.created_at || b.id - a.id)
  const paths = new Set<string>()
  return downloads.flatMap((task) => {
    const key = task.local_path.toLowerCase()
    if (paths.has(key)) return []
    paths.add(key)
    return [task.id]
  })
}

function canRedownload(task: PortableData['downloads'][number]): boolean {
  return task.status !== 'cancelled' && (task.status !== 'error' || task.error === missingDownload)
}

export function restorePortableData(db: Db, data: PortableData, options: { directory: string; downloadRecordsOnly?: boolean }): void {
  const resolve = (target: string) => path.join(options.directory, ...target.split('/'))
  for (const directory of data.directories) fs.mkdirSync(resolve(directory), { recursive: true })
  const localLocations = new Map(data.localLocations?.map(({ id, file }) => [id, file]))
  const media = data.media.map((row) => ({
    ...row, url: row.protocol === 'local' ? localLocations.get(row.id) ?? resolve(row.url) : row.url,
    source_available: Number(row.source_available || availableFileAtOriginalPath(localLocations.get(row.id), row.file_size)),
    cover_path: row.cover_path ? resolve(row.cover_path) : null
  }))
  const downloads = data.downloads.map((row) => {
    const task = { ...row, local_path: resolve(row.local_path) }
    if (options.downloadRecordsOnly) {
      task.bytes_done = 0
      task.speed_bps = 0
      task.segments_json = '[]'
      if (canRedownload(task)) {
        task.status = 'paused'
        task.error = DOWNLOAD_FILE_NOT_IN_BACKUP
      }
    }
    return task
  })
  const folders = data.folders.map((row) => ({ ...row, path: resolve(row.path) }))
  const write = <T extends Fields>(table: string, fields: T, rows: Row<T>[]) => {
    const columns = Object.keys(fields) as (keyof T)[]
    const insert = db.prepare('INSERT INTO ' + table + ' (' + columns.join(', ') + ') VALUES (' + columns.map(() => '?').join(', ') + ')')
    for (const row of rows) insert.run(...columns.map((column) => row[column] as string | number | null))
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec('DELETE FROM queue; DELETE FROM playlist_entries; DELETE FROM playlists; DELETE FROM downloads; DELETE FROM managed_folders; DELETE FROM media;')
    write('media', mediaFields, media)
    write('playlists', playlistFields, data.playlists)
    write('playlist_entries', entryFields, data.entries)
    write('queue', queueFields, data.queue)
    write('downloads', downloadFields, downloads)
    write('managed_folders', folderFields, folders)
    db.exec("DELETE FROM sqlite_sequence WHERE name IN ('media', 'playlists')")
    write('sqlite_sequence', sequenceFields, data.sequences)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function availableFileAtOriginalPath(file: string | undefined, expectedBytes: number): boolean {
  return file !== undefined && availableFile(file, expectedBytes)
}

function safeLocalLocation(file: string): boolean {
  return (process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(file) : /^\/(?!\/)/.test(file)) && !file.includes('\0')
}

function localPathKey(file: string): string {
  const absolute = path.resolve(file)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

export function availableFile(file: string, expectedBytes = 0): boolean {
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    return !!stat?.isFile() && stat.size > 0 && (expectedBytes <= 0 || expectedBytes === stat.size)
  } catch { return false }
}

function relativeUnder(root: string, file: string): string | null {
  const relative = path.relative(root, file)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) ? relative : null
}

function targetPath(base: string, child: string): string {
  return child ? base + '/' + child.split(path.sep).join('/') : base
}

function safeTarget(file: string): boolean {
  return file.split('/').every((part) => !!part && part !== '.' && part !== '..' && !/[\\<>:"|?*\u0000-\u001f]/.test(part)
    && !/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function parseRows<T extends Fields>(value: unknown, fields: T): Row<T>[] {
  return parseList(value).map((item) => {
    const row = asRecord(item)
    const result: Record<string, unknown> = {}
    for (const [column, field] of Object.entries(fields)) {
      const cell = row[column]
      if (!validField(cell, field)) throw new Error('Invalid record field: ' + column)
      result[column] = cell
    }
    return result as Row<T>
  })
}

function validField(value: unknown, field: Field): boolean {
  if (field === 'text' || field === 'text?') return (field === 'text?' && value === null) || typeof value === 'string'
  if (field === 'source?' && value === null) return true
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  if (field === 'number') return value >= 0
  if (field === 'flag') return value === 0 || value === 1
  if (!Number.isSafeInteger(value)) return false
  return field === 'source?' ? value !== 0 : field === 'id' ? value > 0 : value >= 0
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid record')
  return value as Record<string, unknown>
}

function parseList(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Invalid record list')
  return value
}

function assertUnique(values: (number | string)[]): void {
  if (new Set(values).size !== values.length) throw new Error('Duplicate backup records')
}

function validSegments(json: string, size: number): boolean {
  try {
    const segments: { start: number; end: number; done: number }[] = JSON.parse(json)
    if (!Array.isArray(segments) || segments.length > 64) return false
    if (!segments.length) return true
    let position = 0
    for (const segment of segments) {
      if (!segment || segment.start !== position || !Number.isSafeInteger(segment.end) || !Number.isSafeInteger(segment.done)
        || segment.end < position || segment.done < 0 || segment.done > segment.end - position + 1) return false
      position = segment.end + 1
    }
    return position === size
  } catch { return false }
}

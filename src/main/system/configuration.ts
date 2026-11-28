import { BrowserWindow, dialog, ipcMain } from 'electron'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt } from 'crypto'
import fs from 'fs'
import path from 'path'
import { I } from '../../shared/channels'
import type { ConfigurationExportResult, ConfigurationImportResult, InterfacePreferences } from '../../shared/configuration'
import { DEFAULT_APP_SETTINGS } from '../../shared/settings'
import type { DownloadOptions, NotificationRecord, RemoteSource } from '../../shared/types'
import type { ManagedFolderController } from '../library/managedFolders'
import { openDatabase, type Db } from '../library/db'
import { collectPortableData, downloadsToRestore, parsePortableData, restorePortableData, validatePortableAssets, UnavailableBackupFileError, type PortableData } from '../library/portableData'
import { CredentialStore } from '../remote/credentials'
import type { DownloadManager } from '../remote/downloads'
import { normalizeHost, type RemoteSourceManager, type SourceConfiguration } from '../remote/manager'
import { appIconDirectory, appIconPath } from '../util'
import { writeFileAtomically } from './atomicFile'
import { sanitizeSettings, type AppSettings, type AppSettingsData, type SettingsStore } from './settings'
import { createMigrationProfile, restartForMigration, type AppDataPaths } from './dataPaths'
import { openMigrationArchive, writeMigrationArchive } from './migrationArchive'
import { isNotificationRecord, type NotificationHistoryStore } from './notifications'

const FORMAT = 'aurora-player-configuration'
const VERSION = 4
const MAX_BACKUP_BYTES = 128 * 1024 * 1024
const BACKGROUND_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']
const ICON_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.ico']

function imageMatchesExtension(bytes: Buffer, extension: string): boolean {
  switch (extension) {
    case '.png': return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    case '.jpg':
    case '.jpeg': return bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
    case '.webp': return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    case '.bmp': return bytes.toString('ascii', 0, 2) === 'BM'
    case '.gif': return ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))
    case '.ico': return bytes.subarray(0, 4).equals(Buffer.from('00000100', 'hex'))
    default: return false
  }
}

type Asset = { extension: string; data: string }
type ParsedAsset = { extension: string; bytes: Buffer }
type Configuration = {
  settings: Omit<AppSettingsData, 'backgroundImage' | 'proxyPassword'>
  sources: SourceConfiguration[]
  folders: string[]
  downloadOptions: DownloadOptions
  preferences: InterfacePreferences
  background: Asset | null
  icon: Asset | null
  data: PortableData
  notifications: NotificationRecord[]
  credentials?: { proxy: string; sources: [number, string][]; sessionSources: [number, string][]; privateKeys: [number, string][] }
}

export function registerConfigurationIpc(deps: {
  settings: SettingsStore
  appSettings: AppSettings
  credentials: CredentialStore
  remote: RemoteSourceManager
  downloads: DownloadManager
  folders: ManagedFolderController
  backgroundsDir: string
  db: Db
  notifications: NotificationHistoryStore
  dataPaths: AppDataPaths
  flushPlayback: (window: BrowserWindow) => Promise<void>
}): void {
  const { settings, appSettings, credentials, remote, downloads, folders, backgroundsDir, db, notifications, dataPaths, flushPlayback } = deps
  let pending = Promise.resolve()
  const pendingImports = new WeakMap<Electron.WebContents, { file: string; confirmedMetadata?: string }>()
  const run = <T,>(transfer: () => Promise<T>): Promise<T> => {
    const operation = pending.then(transfer)
    pending = operation.then(() => undefined, () => undefined)
    return operation
  }

  ipcMain.handle(I.configurationPreferencesGet, () => {
    const file = dataPaths.migrationPreferencesFile
    return fs.existsSync(file) ? parsePreferences(JSON.parse(fs.readFileSync(file, 'utf8'))) : null
  })
  ipcMain.handle(I.configurationPreferencesApplied, () => {
    fs.rmSync(dataPaths.migrationPreferencesFile, { force: true })
  })

  ipcMain.handle(I.configurationExport, (event, rawPreferences: unknown, rawPassword: unknown, includeLocalMedia: unknown) => run<ConfigurationExportResult>(async () => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return { status: 'cancelled' }
    const zh = settings.get('language') === 'zh'
    const { proxyPassword, backgroundImage, ...snapshot } = settings.all()
    const sources = remote.listSources().map((source) => ({ ...source }))
    const password = typeof rawPassword === 'string' ? rawPassword : ''
    const secretsResult = await collectCredentials(sources, proxyPassword, credentials)
    if (secretsResult.unreadable.length) return { status: 'unavailableCredentials', sources: secretsResult.unreadable }
    const { protectedData } = secretsResult
    const directLinks = db.prepare("SELECT url FROM media WHERE source_id IS NULL AND protocol <> 'local'").all()
    if (!password && (proxyPassword || protectedData.sources.length || protectedData.sessionSources.length || protectedData.privateKeys.length
      || directLinks.some((media) => isSensitiveUrl(String(media.url))))) {
      return { status: 'passwordRequired' }
    }
    const selected = await dialog.showSaveDialog(window, {
      title: zh ? '导出迁移备份' : 'Export migration backup',
      defaultPath: 'aurora-player.aurora-backup',
      filters: [{ name: 'Aurora Player Backup', extensions: ['aurora-backup'] }]
    })
    if (selected.canceled || !selected.filePath) return { status: 'cancelled' }

    const destination = selected.filePath
    await flushPlayback(window)
    try {
      downloads.flush()
      const { data, files } = await collectPortableData(db, {
        downloadRoot: dataPaths.downloads, coversDir: dataPaths.covers, includeLocalMedia: includeLocalMedia !== false
      })
      parsePortableData(data, true)
      const iconFile = appIconPath(snapshot.appIcon)
      const configuration: Configuration = {
        settings: snapshot,
        sources: sources.map(({ hasPassword: _hasPassword, ...source }) => ({ ...source, privateKeyPath: undefined })),
        folders: folders.list().map((folder) => folder.path),
        downloadOptions: downloads.getOptions(),
        preferences: parsePreferences(rawPreferences),
        background: readAsset(backgroundImage, backgroundsDir, BACKGROUND_EXTENSIONS),
        icon: iconFile ? readAsset(iconFile, path.dirname(iconFile), ICON_EXTENSIONS) : null,
        data,
        notifications: notifications.snapshot(),
        credentials: password ? protectedData : undefined
      }
      const sealed = password ? await sealConfiguration(configuration, password) : null
      const metadata = Buffer.from(JSON.stringify({ format: FORMAT, version: VERSION, encrypted: !!sealed, content: sealed?.content ?? configuration }))
      if (metadata.length > MAX_BACKUP_BYTES) throw new Error('Configuration metadata is too large')
      await writeMigrationArchive(destination, metadata, files, sealed ? { payloadKey: sealed.payloadKey } : undefined)
      return { status: 'exported' }
    } catch (error) {
      if (error instanceof UnavailableBackupFileError) return { status: 'unavailableFiles', files: [error.filePath] }
      throw error
    }
  }))

  ipcMain.handle(I.configurationImport, (event, rawPassword: unknown, choice: unknown) => run<ConfigurationImportResult>(async () => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return { status: 'cancelled' }
    const zh = settings.get('language') === 'zh'
    const pendingImport = pendingImports.get(event.sender)
    pendingImports.delete(event.sender)
    if (rawPassword === null) return { status: 'cancelled' }
    if (choice !== undefined && ((choice !== 'restore' && choice !== 'redownload') || !pendingImport?.confirmedMetadata)) return { status: 'invalid' }
    let file = pendingImport?.file
    if (rawPassword === undefined && choice === undefined) {
      const selected = await dialog.showOpenDialog(window, {
        title: zh ? '导入备份' : 'Import backup',
        properties: ['openFile'],
        filters: [{ name: 'Aurora Player Backup', extensions: ['aurora-backup', 'json'] }]
      })
      if (selected.canceled) return { status: 'cancelled' }
      file = selected.filePaths[0]
    }
    if (!file) return { status: 'cancelled' }
    let archive: Awaited<ReturnType<typeof openMigrationArchive>> = null
    try {
      archive = await openMigrationArchive(file)
    } catch {
      return { status: 'invalid' }
    }
    try {
      let backup: ReturnType<typeof parseConfiguration>
      let payloadKey: Buffer | undefined
      let targets: ReadonlyMap<string, string> | undefined
      let downloadRecordsOnly = false
      let metadataDigest: string
      try {
        const stat = archive ? null : await fs.promises.stat(file)
        if (stat && (!stat.isFile() || stat.size > MAX_BACKUP_BYTES)) return { status: 'invalid' }
        const metadata = archive?.metadata ?? await fs.promises.readFile(file)
        metadataDigest = createHash('sha256').update(metadata).digest('hex')
        if (choice !== undefined && pendingImport?.confirmedMetadata !== metadataDigest) return { status: 'invalid' }
        const envelope = record(JSON.parse(metadata.toString('utf8').replace(/^\uFEFF/, '')))
        if (envelope.format !== FORMAT || (archive ? ![2, 3, VERSION].includes(envelope.version as number) : envelope.version !== 1)
          || typeof envelope.encrypted !== 'boolean') return { status: 'invalid' }
        downloadRecordsOnly = envelope.version === 3 || envelope.version === VERSION
        if (archive && envelope.encrypted !== archive.encrypted) return { status: 'invalid' }
        let content = envelope.content
        if (envelope.encrypted) {
          const sealed = parseSealedConfiguration(content)
          if (typeof rawPassword !== 'string' || !rawPassword) {
            pendingImports.set(event.sender, { file })
            return { status: 'password' }
          }
          try {
            const unsealed = await unsealConfiguration(sealed, rawPassword)
            content = unsealed.content
            payloadKey = unsealed.payloadKey
          } catch {
            pendingImports.set(event.sender, { file })
            return { status: 'password' }
          }
        }
        backup = parseConfiguration(content, envelope.encrypted, !archive, downloadRecordsOnly)
        if (archive && backup.data) targets = validatePortableAssets(backup.data, await archive.getFileIds(payloadKey))
      } catch { return { status: 'invalid' } }

      const redownloadIds = downloadRecordsOnly && backup.data ? downloadsToRestore(backup.data, new Set(backup.sources.map((source) => source.id))) : []
      if (choice === undefined) {
        pendingImports.set(event.sender, { file, confirmedMetadata: metadataDigest })
        return {
          status: 'confirmation', legacy: !archive, redownloadCount: redownloadIds.length,
          localMediaRecordsOnly: backup.data?.localLocations !== undefined
        }
      }
      if (choice === 'redownload' && !redownloadIds.length) return { status: 'invalid' }

      if (archive && backup.data && targets) {
        const profile = createMigrationProfile()
        try {
          await archive.extract(profile.paths.root, targets, payloadKey)
          await restoreProfile(profile.paths, backup, backup.data, downloadRecordsOnly, choice === 'redownload' ? redownloadIds : [])
          profile.activate()
        } finally { profile.discard() }
        restartForMigration()
        return { status: 'restartPending' }
      }

      const backgroundImage = backup.background ? restoreAsset(backup.background, backgroundsDir, 'background') : ''
      const appIcon = backup.icon ? path.basename(restoreAsset(backup.icon, appIconDirectory(), 'aurora-imported')) : backup.settings.appIcon
      const sourceIds = await remote.importConfiguration(backup.sources, new Map(backup.credentials?.sources))
      folders.importPaths(backup.folders)
      await downloads.setOptions(backup.downloadOptions)
      const current = settings.all()
      const sameProxy = (['proxyType', 'proxyServer', 'proxyPort', 'proxyUsername'] as const)
        .every((key) => backup.settings[key] === current[key])
      const applied = await appSettings.applyPatch({
        ...backup.settings, backgroundImage, appIcon,
        proxyPassword: backup.credentials?.proxy ?? (sameProxy ? current.proxyPassword : '')
      }, true)
      const missingAuthentication = backup.sources.flatMap((source) => {
        const id = sourceIds.get(source.id)
        const restored = id === undefined ? undefined : remote.getSource(id)
        return (source.authMode === 'privateKey' ? !readPrivateKey(restored?.privateKeyPath) : !!source.username && !restored?.hasPassword) ? [source.name] : []
      })
      return { status: 'imported', settings: applied, preferences: backup.preferences, legacy: true, missingMedia: 0, missingDownloads: 0, missingAuthentication }
    } finally { await archive?.close() }
  }))
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid configuration object')
  return value as Record<string, unknown>
}

async function collectCredentials(sources: RemoteSource[], proxy: string, credentials: CredentialStore) {
  const protectedData: NonNullable<Configuration['credentials']> = { proxy, sources: [], sessionSources: [], privateKeys: [] }
  const unreadable = new Set<string>()
  for (const source of sources) {
    const key = `aurora:source:${source.id}`
    const session = await credentials.read(key, false)
    const saved = source.hasPassword ? await credentials.readPersistent(key) : null
    if (saved) protectedData.sources.push([source.id, saved])
    else if (source.hasPassword) unreadable.add(source.name)
    if (session && session !== saved) protectedData.sessionSources.push([source.id, session])
    if (source.authMode === 'privateKey') {
      const privateKey = readPrivateKey(source.privateKeyPath)
      if (privateKey) protectedData.privateKeys.push([source.id, privateKey])
      else unreadable.add(source.name)
    }
  }
  return { protectedData, unreadable: [...unreadable] }
}

export async function restoreMigrationSessionCredentials(paths: AppDataPaths, credentials: CredentialStore): Promise<void> {
  const file = paths.migrationSessionCredentialsFile
  if (!fs.existsSync(file)) return
  const identifiers = JSON.parse(fs.readFileSync(file, 'utf8')) as number[]
  if (!Array.isArray(identifiers)) throw new Error('Invalid migration credential list')
  for (const id of identifiers) {
    if (!Number.isSafeInteger(id) || id <= 0) continue
    const key = `aurora:migration:source:${id}`
    const password = await credentials.readPersistent(key)
    if (password) await credentials.write(`aurora:source:${id}`, password, false)
    await credentials.remove(key)
  }
  fs.rmSync(file, { force: true })
}

function isSensitiveUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return !!(url.username || url.password || url.search || url.hash)
  } catch { return false }
}

function privateKeyBytesValid(bytes: Buffer): boolean {
  return bytes.length <= 1024 * 1024 && /^-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----\r?$/m.test(bytes.toString('utf8'))
}

function readPrivateKey(file?: string): string | null {
  if (!file) return null
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > 1024 * 1024) return null
    const bytes = fs.readFileSync(file)
    return privateKeyBytesValid(bytes) ? bytes.toString('base64') : null
  } catch { return null }
}

function parsePrivateKeys(value: unknown, sources: SourceConfiguration[]): [number, string][] {
  if (!Array.isArray(value)) throw new Error('Invalid private key list')
  const required = new Set(sources.filter((source) => source.authMode === 'privateKey').map((source) => source.id))
  const keys = value.map((entry: unknown): [number, string] => {
    if (!Array.isArray(entry) || entry.length !== 2 || !required.delete(entry[0]) || typeof entry[1] !== 'string'
      || entry[1].length > 1400000) throw new Error('Invalid private key')
    const bytes = Buffer.from(entry[1], 'base64')
    if (!privateKeyBytesValid(bytes) || bytes.toString('base64') !== entry[1]) throw new Error('Invalid private key')
    return [entry[0], entry[1]]
  })
  if (required.size) throw new Error('Missing private key')
  return keys
}

function parseNotificationHistory(value: unknown): NotificationRecord[] {
  if (!Array.isArray(value) || value.length > 500 || !value.every(isNotificationRecord)) throw new Error('Invalid notification history')
  return value.map(({ id, kind, title, message, createdAt }) => ({ id, kind, title, message, createdAt }))
}

async function restoreProfile(paths: AppDataPaths, backup: ReturnType<typeof parseConfiguration>, data: PortableData, downloadRecordsOnly: boolean, redownloadIds: number[]): Promise<void> {
  const database = openDatabase(paths.databaseFile)
  try {
    restorePortableData(database, data, { directory: paths.root, downloadRecordsOnly })
    const { threadCount, speedLimitMbps } = backup.downloadOptions
    database.prepare('INSERT OR REPLACE INTO download_settings (id, thread_count, speed_limit_mbps) VALUES (1, ?, ?)').run(threadCount, speedLimitMbps)
  } finally { database.close() }

  const targetCredentials = new CredentialStore(paths.credentialsFile)
  const saveCredential = async (key: string, password: string) => {
    await targetCredentials.write(key, password, true)
    if (await targetCredentials.readPersistent(key) !== password) throw new Error('Cannot restore protected credentials')
  }
  const sourcePasswords = new Map(backup.credentials?.sources)
  const privateKeys = new Map(backup.credentials?.privateKeys)
  const sources: RemoteSource[] = []
  for (const { privateKeyPath: _excludedPath, ...source } of backup.sources) {
    const password = sourcePasswords.get(source.id)
    const key = privateKeys.get(source.id)
    const privateKeyPath = key ? restoreAsset({ extension: '.key', bytes: Buffer.from(key, 'base64') }, paths.security, 'sftp') : undefined
    if (password) await saveCredential(`aurora:source:${source.id}`, password)
    sources.push({ ...source, privateKeyPath, hasPassword: !!password })
  }
  if (backup.credentials?.proxy) await saveCredential('aurora:proxy', backup.credentials.proxy)
  if (backup.credentials?.sessionSources.length) {
    const identifiers: number[] = []
    for (const [id, password] of backup.credentials.sessionSources) {
      await saveCredential(`aurora:migration:source:${id}`, password)
      identifiers.push(id)
    }
    writeFileAtomically(paths.migrationSessionCredentialsFile, JSON.stringify(identifiers))
  }

  const backgroundImage = backup.background ? restoreAsset(backup.background, paths.backgrounds, 'background') : ''
  let appIcon = backup.settings.appIcon
  if (backup.icon) {
    const directory = path.join(paths.root, 'icons')
    if (appIcon && path.extname(appIcon).toLowerCase() === backup.icon.extension
      && !/[<>:"/\\|?*\u0000-\u001f]/.test(appIcon) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(appIcon)) {
      writeFileAtomically(path.join(directory, appIcon), backup.icon.bytes)
    } else {
      appIcon = path.basename(restoreAsset(backup.icon, directory, 'aurora-imported'))
    }
  }

  writeFileAtomically(paths.settingsFile, JSON.stringify({ ...backup.settings, backgroundImage, appIcon }, null, 2))
  writeFileAtomically(paths.sourcesFile, JSON.stringify(sources, null, 2))
  writeFileAtomically(paths.notificationsFile, JSON.stringify([...backup.notifications].reverse(), null, 2))
  writeFileAtomically(paths.migrationPreferencesFile, JSON.stringify(backup.preferences))
  if (redownloadIds.length) writeFileAtomically(paths.migrationDownloadsFile, JSON.stringify(redownloadIds))
}

function parsePreferences(value: unknown): InterfacePreferences {
  const raw = record(value)
  const preferences: InterfacePreferences = {}
  if (raw.libraryView === 'grid' || raw.libraryView === 'list') preferences.libraryView = raw.libraryView
  if (typeof raw.librarySort === 'string') {
    try {
      const sort = JSON.parse(raw.librarySort)
      if (sort && ['added', 'played', 'name', 'size', 'duration'].includes(sort.sortBy) && ['asc', 'desc'].includes(sort.sortDirection)) {
        preferences.librarySort = JSON.stringify({ sortBy: sort.sortBy, sortDirection: sort.sortDirection })
      }
    } catch { /* Invalid stored preferences fall back to the default order. */ }
  }
  if (typeof raw.networkSidebarWidth === 'string') {
    const width = Number(raw.networkSidebarWidth)
    if (Number.isFinite(width)) preferences.networkSidebarWidth = String(Math.min(440, Math.max(160, width)))
  }
  if (typeof raw.libraryCollections === 'string') {
    try {
      const collections = record(JSON.parse(raw.libraryCollections))
      if (Array.isArray(collections.manual) && Array.isArray(collections.excludedAutoIds)) {
        const manual = collections.manual.flatMap((item: unknown) => {
          const collection = record(item)
          return typeof collection.id === 'string' && typeof collection.title === 'string' && Array.isArray(collection.mediaIds)
            && collection.mediaIds.every((id: unknown) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)
            ? [{ id: collection.id, title: collection.title, mediaIds: collection.mediaIds }] : []
        })
        preferences.libraryCollections = JSON.stringify({ manual, excludedAutoIds: collections.excludedAutoIds.filter((id) => typeof id === 'string') })
      }
    } catch { /* Omit invalid collection preferences. */ }
  }
  if (typeof raw.libraryBrowse === 'string') {
    try {
      const { kind, query, source, grouped } = record(JSON.parse(raw.libraryBrowse))
      if ((kind === 'audio' || kind === 'video' || kind === 'all' || kind === 'favorite') && typeof query === 'string'
        && (source === 'all' || source === 'local' || source === 'remote' || source === 'unavailable') && typeof grouped === 'boolean') {
        preferences.libraryBrowse = JSON.stringify({ kind, query, source, grouped })
      }
    } catch { /* Omit invalid browse state. */ }
  }
  if (typeof raw.libraryScroll === 'string') {
    const offset = Number(raw.libraryScroll)
    if (Number.isFinite(offset) && offset >= 0) preferences.libraryScroll = String(offset)
  }
  if (typeof raw.playbackControls === 'string') {
    try {
      const { speed, muted, repeatMode, shuffle } = record(JSON.parse(raw.playbackControls))
      if (typeof speed === 'number' && speed >= 0.25 && speed <= 4 && typeof muted === 'boolean'
        && (repeatMode === 'none' || repeatMode === 'one' || repeatMode === 'all') && typeof shuffle === 'boolean') {
        preferences.playbackControls = JSON.stringify({ speed, muted, repeatMode, shuffle })
      }
    } catch { /* Omit invalid playback preferences. */ }
  }
  return preferences
}

function parseConfiguration(value: unknown, encrypted: boolean, legacy: boolean, downloadRecordsOnly: boolean) {
  const raw = record(value)
  const publicSettings = record(raw.settings)
  const { backgroundImage: _backgroundPath, proxyPassword: _password, ...settings } = sanitizeSettings(publicSettings)
  for (const [key, defaultValue] of Object.entries(DEFAULT_APP_SETTINGS)) {
    if (key === 'backgroundImage' || key === 'proxyPassword') continue
    if (typeof publicSettings[key] !== typeof defaultValue || !Object.hasOwn(settings, key)) throw new Error('Invalid app settings')
  }
  if (settings.appIcon !== undefined && path.basename(settings.appIcon) !== settings.appIcon) throw new Error('Invalid app icon')
  if (!Array.isArray(raw.sources) || !Array.isArray(raw.folders)) throw new Error('Invalid sources or folders')
  const sources = raw.sources.map(parseSource)
  const sourceIds = new Set(sources.map((source) => source.id))
  if (sourceIds.size !== sources.length) throw new Error('Duplicate source ID')
  const folders = raw.folders.map((folder: unknown) => {
    if (typeof folder !== 'string' || !path.isAbsolute(folder) || folder.includes('\0')) throw new Error('Invalid folder path')
    return path.normalize(folder)
  })
  const { threadCount, speedLimitMbps } = record(raw.downloadOptions)
  if (typeof threadCount !== 'number' || ![1, 2, 4, 8].includes(threadCount)
    || typeof speedLimitMbps !== 'number' || !Number.isFinite(speedLimitMbps) || speedLimitMbps < 0 || speedLimitMbps > 10240) {
    throw new Error('Invalid download preferences')
  }
  let credentials: Configuration['credentials']
  if (encrypted) {
    const { proxy, sources: passwords, sessionSources, privateKeys } = record(raw.credentials)
    if (typeof proxy !== 'string') throw new Error('Invalid credentials')
    credentials = {
      proxy,
      sources: parseSourcePasswords(passwords, sourceIds),
      sessionSources: legacy ? [] : parseSourcePasswords(sessionSources, sourceIds),
      privateKeys: legacy ? [] : parsePrivateKeys(privateKeys, sources)
    }
  } else if (!legacy && sources.some((source) => source.authMode === 'privateKey')) {
    throw new Error('Private keys require an encrypted backup')
  }
  return {
    settings, sources, folders, credentials,
    downloadOptions: { threadCount, speedLimitMbps },
    preferences: parsePreferences(raw.preferences),
    data: legacy ? null : parsePortableData(raw.data, downloadRecordsOnly),
    notifications: legacy ? [] : parseNotificationHistory(raw.notifications),
    background: parseAsset(raw.background, BACKGROUND_EXTENSIONS),
    icon: parseAsset(raw.icon, ICON_EXTENSIONS)
  }
}

function parseSourcePasswords(value: unknown, sourceIds: ReadonlySet<number>): [number, string][] {
  if (!Array.isArray(value)) throw new Error('Invalid source credentials')
  const unseen = new Set(sourceIds)
  return value.map((entry: unknown): [number, string] => {
    if (!Array.isArray(entry) || entry.length !== 2 || !unseen.delete(entry[0]) || typeof entry[1] !== 'string' || !entry[1]) throw new Error('Invalid source credentials')
    return [entry[0], entry[1]]
  })
}

function parseSource(value: unknown): SourceConfiguration {
  const { id, name, protocol, host, port, username, basePath, secure, tlsMode, domain, authMode, privateKeyPath, autoReconnect, createdAt } = record(value)
  const normalizedHost = typeof host === 'string' ? normalizeHost(host).host : ''
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || typeof name !== 'string'
    || !['http', 'ftp', 'ftps', 'webdav', 'smb', 'sftp'].includes(protocol as string)
    || typeof host !== 'string' || !normalizedHost || normalizedHost !== host
    || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535
    || typeof username !== 'string' || typeof basePath !== 'string' || typeof createdAt !== 'number' || !Number.isFinite(createdAt)
    || (secure !== undefined && typeof secure !== 'boolean') || (autoReconnect !== undefined && typeof autoReconnect !== 'boolean')
    || (tlsMode !== undefined && tlsMode !== 'none' && tlsMode !== 'implicit' && tlsMode !== 'explicit')
    || (authMode !== undefined && authMode !== 'password' && authMode !== 'privateKey')
    || (domain !== undefined && typeof domain !== 'string') || (privateKeyPath !== undefined && typeof privateKeyPath !== 'string')) {
    throw new Error('Invalid remote source')
  }
  return { id, name, protocol: protocol as RemoteSource['protocol'], host, port, username, basePath, secure, tlsMode, domain, authMode, privateKeyPath, autoReconnect, createdAt }
}

function readAsset(file: string, directory: string, extensions: string[]): Asset | null {
  const extension = path.extname(file).toLowerCase()
  if (!file || path.relative(directory, path.dirname(file)) !== '' || !extensions.includes(extension)) return null
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile()) return null
  if (stat.size > MAX_BACKUP_BYTES) throw new Error('Configuration image is too large')
  const bytes = fs.readFileSync(file)
  return imageMatchesExtension(bytes, extension) ? { extension, data: bytes.toString('base64') } : null
}

function parseAsset(value: unknown, extensions: string[]): ParsedAsset | null {
  if (value === null) return null
  const { extension, data } = record(value)
  if (typeof extension !== 'string' || !extensions.includes(extension) || typeof data !== 'string' || !data) throw new Error('Invalid configuration image')
  const bytes = Buffer.from(data, 'base64')
  if (!imageMatchesExtension(bytes, extension) || bytes.toString('base64') !== data) throw new Error('Invalid configuration image data')
  return { extension, bytes }
}

function restoreAsset(asset: ParsedAsset, directory: string, prefix: string): string {
  const hash = createHash('sha256').update(asset.bytes).digest('hex').slice(0, 24)
  const file = path.join(directory, `${prefix}-${hash}${asset.extension}`)
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile() || !fs.readFileSync(file).equals(asset.bytes)) {
    writeFileAtomically(file, asset.bytes)
  }
  return file
}

async function sealConfiguration(configuration: Configuration, password: string) {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await deriveBackupKey(password, salt)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(JSON.stringify(configuration), 'utf8'), cipher.final()])
  return {
    content: { salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') },
    payloadKey: derivePayloadKey(key)
  }
}

function parseSealedConfiguration(value: unknown) {
  const { salt, iv, tag, data } = record(value)
  if (typeof salt !== 'string' || typeof iv !== 'string' || typeof tag !== 'string' || typeof data !== 'string') throw new Error('Invalid encrypted configuration')
  const result = { salt: Buffer.from(salt, 'base64'), iv: Buffer.from(iv, 'base64'), tag: Buffer.from(tag, 'base64'), data: Buffer.from(data, 'base64') }
  if (result.salt.length !== 16 || result.iv.length !== 12 || result.tag.length !== 16 || !result.data.length) throw new Error('Invalid encrypted configuration')
  return result
}

async function unsealConfiguration(sealed: ReturnType<typeof parseSealedConfiguration>, password: string): Promise<{ content: unknown; payloadKey: Buffer }> {
  const key = await deriveBackupKey(password, sealed.salt)
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.iv)
  decipher.setAuthTag(sealed.tag)
  return {
    content: JSON.parse(Buffer.concat([decipher.update(sealed.data), decipher.final()]).toString('utf8')),
    payloadKey: derivePayloadKey(key)
  }
}

function derivePayloadKey(key: Buffer): Buffer {
  return createHmac('sha256', key).update('Aurora Player migration archive payload v2').digest()
}

function deriveBackupKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

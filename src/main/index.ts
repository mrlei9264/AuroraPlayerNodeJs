import crypto from 'node:crypto'
import { registerMediaArtwork } from './media/artwork'
import { mediaAvailable } from './library/availability'
import { app, BrowserWindow, dialog, ipcMain, nativeImage } from 'electron'
import type { MpvMain } from 'electron-mpv-video/main'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { pathToFileURL } from 'url'
import { E, I } from '../shared/channels'
import { isBlurayMedia, type MediaItem } from '../shared/types'
import { openDatabase } from './library/db'
import { LibraryRepository } from './library/repository'
import { LibraryController } from './library/controller'
import { ManagedFolderController } from './library/managedFolders'
import { PlaylistController } from './playback/queue'
import { PlaybackLaunchPlanner } from './playback/planner'
import { blurayDevicePath } from './playback/bluray'
import { prepareRemoteBluray } from './playback/remoteBluray'
import { prepareLocalBlurayImage, prepareRemoteBlurayImage } from './playback/remoteBlurayImage'
import { SettingsStore } from './system/settings'
import { AppSettings } from './system/settings'
import { registerConfigurationIpc, restoreMigrationSessionCredentials } from './system/configuration'
import { Logger, DiagnosticsController, UpdateChecker } from './system/diagnostics'
import { PerformanceMonitor, DisplaySyncMonitor } from './system/performance'
import { TrayController } from './platform/tray'
import { ApplicationBridge } from './platform/bridge'
import { CredentialStore } from './remote/credentials'
import { RemoteSourceManager, readRemoteTags } from './remote/manager'
import { RemoteStreamProxy } from './remote/proxy'
import { DownloadManager } from './remote/downloads'
import { MediaProbeService } from './media/probe'
import { LyricsService } from './media/lyrics'
import { PlaybackIpc, makePlannerDeps, setBackgroundsDir } from './ipc'
import { makeAppIcon } from './util'
import { LocalMediaServer } from './media/localMediaServer'
import { AudioSpectrumService } from './media/audioSpectrum'
import { registerOnlineMusic } from './onlineMusic/service'
import { VideoPreviewService } from './media/videoPreviews'
import type { AppSettingsData } from './system/settings-types'
import { initializeAppDataPaths, type AppDataPaths } from './system/dataPaths'
import { NotificationHistoryStore } from './system/notifications'
import { colorThemeAt } from '../shared/colorThemes'
import { applyNetworkProxy, installProxyAuthentication } from './system/networkProxy'
import electronMpvPackage from 'electron-mpv-video/package.json'

let mainWindow: BrowserWindow | null = null
let mpvMain: MpvMain | null = null
let stopOnlineMusic: ReturnType<typeof registerOnlineMusic>
let mediaServer: LocalMediaServer
let isQuitting = false
let quitCleanupComplete = false
let quitCleanupPromise: Promise<void> | null = null
let windowCleanupPromise: Promise<void> | null = null
let playbackIpc: PlaybackIpc | null = null
let audioSpectrum: AudioSpectrumService | null = null
let bridge: ApplicationBridge
let settingsStore: SettingsStore
let logger: Logger
let repo: LibraryRepository
let library: LibraryController
let folders: ManagedFolderController
let playlistsCtrl: PlaylistController
let planner: PlaybackLaunchPlanner
let remote: RemoteSourceManager
let proxy: RemoteStreamProxy
let downloads: DownloadManager
let probe: MediaProbeService
let lyrics: LyricsService
let perfMonitor: PerformanceMonitor
let displaySync: DisplaySyncMonitor
let tray: TrayController
let updateChecker: UpdateChecker
let hudEnabled = false
let dataPaths: AppDataPaths

const broadcast = (channel: string, payload: unknown) => {
  if (channel === E.settingsChanged && perfMonitor) {
    const nextEnabled = Boolean((payload as AppSettingsData).performanceHudEnabled)
    if (nextEnabled !== hudEnabled) {
      hudEnabled = nextEnabled
      perfMonitor.setEnabled(nextEnabled)
    }
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

// Give the renderer time to release its last frame. If it stops responding,
// closing the window lets mpv finish cleanup through the document teardown.
async function waitForMpvShutdown(cleanup: Promise<void> | undefined): Promise<void> {
  if (!cleanup) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      cleanup,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out waiting for mpv to release video frames')), 3000)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

function createWindow(): void {
  const colorTheme = colorThemeAt(settingsStore.get('accentIndex'))
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 940,
    minHeight: 600,
    show: false,
    frame: false,
    backgroundColor: colorTheme.windowBackground,
    icon: nativeImage.createFromBuffer(makeAppIcon(256)),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      autoplayPolicy: 'no-user-gesture-required',
      webSecurity: true
    }
  })

  bridge.attachWindow(mainWindow)
  mpvMain?.attachWindow(mainWindow)
  const releaseOnlineMusic = () => { void stopOnlineMusic() }
  mainWindow.webContents.on('did-navigate', releaseOnlineMusic)
  mainWindow.webContents.on('render-process-gone', releaseOnlineMusic)
  mainWindow.once('closed', releaseOnlineMusic)

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
    mainWindow?.focus()
  })

  mainWindow.on('maximize', () => mainWindow?.webContents.send(E.winState, { maximized: true, fullscreen: false }))
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send(E.winState, { maximized: false, fullscreen: false }))
  mainWindow.on('enter-full-screen', () => mainWindow?.webContents.send(E.winState, { maximized: mainWindow?.isMaximized() ?? false, fullscreen: true }))
  mainWindow.on('leave-full-screen', () => mainWindow?.webContents.send(E.winState, { maximized: mainWindow?.isMaximized() ?? false, fullscreen: false }))

  const windowToClose = mainWindow
  let closeCleanupComplete = false
  windowCleanupPromise = null
  mainWindow.on('close', (event) => {
    if (quitCleanupComplete || closeCleanupComplete) return
    event.preventDefault()
    if (windowCleanupPromise) return

    windowCleanupPromise = (async () => {
      try {
        await playbackIpc?.flushPlaybackBeforeClose(windowToClose)
        await waitForMpvShutdown(mpvMain?.detachWindow(windowToClose))
      } catch (error) {
        logger.error('playback', `libmpv window shutdown failed: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        closeCleanupComplete = true
        if (!windowToClose.isDestroyed()) windowToClose.close()
      }
    })()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  const devUrl = process.env.AURORA_DEV_URL
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'renderer', 'index.html'))
  }
}

function sourceUrlForItem(item: MediaItem): string {
  let sourceUrl: string
  if (item.protocol === 'local') {
    // libmpv opens local video via a proper file:// URL (pathToFileURL
    // yields file:///D:/... with correct escaping). Audio still uses the
    // loopback range server because Chromium cannot load filesystem paths.
    const localUrl = pathToFileURL(item.url).href
    sourceUrl = !item.isAudio
      ? localUrl
      : `http://127.0.0.1:${mediaServer.port}/media?t=${mediaServer.token}&p=${encodeURIComponent(item.url)}`
  } else if (item.sourceId !== null && item.remotePath) {
    sourceUrl = remote.playbackUrl(item.sourceId, item.remotePath)
  } else {
    sourceUrl = item.url
  }
  return sourceUrl
}

function urlForItem(item: MediaItem): string {
  if (item.protocol === 'local' && isBlurayMedia(item)) return `bd://longest/${blurayDevicePath(item.url)}`
  return sourceUrlForItem(item)
}

async function bootstrap(): Promise<void> {
  app.setName('Aurora Player')
  app.setAppUserModelId('com.aurora.player')

  dataPaths = initializeAppDataPaths()
  settingsStore = new SettingsStore(dataPaths.settingsFile)
  logger = new Logger(dataPaths.logs)
  logger.install()
  const notifications = new NotificationHistoryStore(dataPaths.notificationsFile)
  notifications.init()

  bridge = new ApplicationBridge()
  bridge.install()
  if (!bridge.isPrimary) {
    app.quit()
    return
  }

  mediaServer = new LocalMediaServer()
  mediaServer.onRequest = (line) => logger.debug('protocol', `http ${line}`)
  await mediaServer.portReady
  logger.info('protocol', `media server ready http://127.0.0.1:${mediaServer.port}`)
  ipcMain.handle(I.mediaBase, () => `http://127.0.0.1:${mediaServer.port}/media?t=${mediaServer.token}&p=`)

  await app.whenReady()
  installProxyAuthentication()
  try {
    const { createMpvMain } = await import('electron-mpv-video/main')
    mpvMain = createMpvMain()
  } catch (error) {
    logger.error('playback', `libmpv initialization failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  const db = openDatabase(dataPaths.databaseFile)
  repo = new LibraryRepository(db)
  repo.migrateCoverPaths(dataPaths.covers)
  const migrated = await repo.migrateLegacyLibrary(path.join(dataPaths.database, 'library.json'))
  if (migrated) logger.info('app', `migrated ${migrated} legacy items`)
  // Also normalize databases created before disabling resume cleared progress.
  if (!settingsStore.get('resumePlayback')) repo.clearPlaybackProgress()

  const credentials = new CredentialStore(dataPaths.credentialsFile)
  await restoreMigrationSessionCredentials(dataPaths, credentials)
  const legacyProxyPassword = settingsStore.get('proxyPassword')
  const protectedProxyPassword = await credentials.read('aurora:proxy', true)
  if (!protectedProxyPassword && legacyProxyPassword) await credentials.write('aurora:proxy', legacyProxyPassword, true)
  settingsStore.setTransient('proxyPassword', protectedProxyPassword ?? legacyProxyPassword)
  await credentials.remove('aurora:metadata:tmdb')
  await applyNetworkProxy(settingsStore.all())
  remote = new RemoteSourceManager(dataPaths.sourcesFile, credentials, logger, broadcast)
  remote.init()

  proxy = new RemoteStreamProxy(remote, logger)
  await proxy.start()
  ipcMain.handle(I.networkStats, () => proxy.bytesRead())
  perfMonitor = new PerformanceMonitor(broadcast, () => proxy.bytesRead() + netBytesLocal())

  displaySync = new DisplaySyncMonitor(broadcast)
  displaySync.init()

  probe = new MediaProbeService(
    repo,
    logger,
    broadcast,
    dataPaths.covers,
    (item) => readRemoteTags(remote, item),
    sourceUrlForItem,
    async (item, signal) => {
      if (item.protocol === 'local') {
        if (!/\.iso$/i.test(item.url)) return null
        try {
          return await prepareLocalBlurayImage(item.url, proxy.registerLocalImageClips.bind(proxy), signal)
        } catch (error) {
          signal.throwIfAborted()
          logger.warn('probe', 'Could not read the local Blu-ray image structure', error)
          return null
        }
      }
      if (item.sourceId == null || !item.remotePath) return null
      return /\.iso$/i.test(item.remotePath)
        ? prepareRemoteBlurayImage(remote, proxy.registerTemporaryImageClips.bind(proxy), item.sourceId, item.remotePath, signal)
        : prepareRemoteBluray(remote, item.sourceId, item.remotePath, signal)
    }
  )
  probe.init()
  repo.onMediaAdded = (ids) => {
    for (const item of repo.findByIds(ids)) {
      if (!item.isAudio && !item.isImage && item.sourceAvailable && !item.coverPath) probe.request(item.id)
    }
  }
  audioSpectrum = new AudioSpectrumService(repo, sourceUrlForItem)
  audioSpectrum.init()
  ipcMain.handle(I.probeRegenerateCover, (_event, mediaId: number) => probe.regenerateCover(mediaId))
  library = new LibraryController(repo, logger, broadcast, (items) => {
    for (const item of items) {
      probe.forgetMedia(item.id)
      probe.removeTemporaryCover(item.coverPath)
    }
    playlistsCtrl?.mediaRemovedFromLibrary()
  }, () => undefined, (item) => {
    probe.forgetMedia(item.id)
  }, (item) => mediaAvailable(item, remote))
  library.init()
  playlistsCtrl = new PlaylistController(repo, logger, broadcast)
  playlistsCtrl.init()
  folders = new ManagedFolderController(repo, logger, broadcast)
  folders.init(!fs.existsSync(dataPaths.migrationPreferencesFile))

  planner = new PlaybackLaunchPlanner(
    makePlannerDeps({
      repo,
      remote,
      settings: settingsStore,
      urlFor: urlForItem,
      fileExists: fs.existsSync
    })
  )
  lyrics = new LyricsService(
    async (sourceId, remotePath) => {
      const result = await remote.openStream(sourceId, remotePath, 0, 256 * 1024)
      if (!result || !result.stream) return null
      try {
        const limit = 256 * 1024
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of result.stream as AsyncIterable<Buffer>) {
          const bytes = chunk.subarray(0, limit - size)
          chunks.push(bytes)
          size += bytes.length
          if (size >= limit) break
        }
        return Buffer.concat(chunks, size)
      } catch {
        return null
      }
    }
  )
  lyrics.init()

  tray = new TrayController(() => mainWindow, (title, msg) => logger.info('tray', `${title}: ${msg}`))
  tray.init()

  updateChecker = new UpdateChecker(broadcast)
  updateChecker.init()

  const appSettings = new AppSettings(settingsStore, broadcast, credentials, async (settings, changedKeys) => {
    if (changedKeys.some((key) => key.startsWith('proxy'))) {
      await applyNetworkProxy(settings)
      remote.reloadNetworkSettings()
    }
    if (changedKeys.includes('resumePlayback')) {
      if (!settings.resumePlayback) repo.clearPlaybackProgress()
      broadcast(E.libraryChanged, library.snapshot())
    }
  })
  appSettings.init()

  const diagnostics = new DiagnosticsController(logger, dataPaths.root, dataPaths.diagnosticsTemp, dataPaths.diagnostics, dataPaths.settingsFile, dataPaths.databaseFile, broadcast)
  diagnostics.init()

  playbackIpc = new PlaybackIpc({
    repo,
    library,
    playlists: playlistsCtrl,
    planner,
    remote,
    streamProxy: proxy,
    probe,
    settings: settingsStore,
    logger,
    broadcast,
    onPlay: () => {
      void 0
    },
    urlFor: urlForItem
  })
  setBackgroundsDir(dataPaths.backgrounds)
  playbackIpc.init()
  registerMediaArtwork(repo, dataPaths.root)
  ipcMain.handle(I.libraryPickCover, async (_, id: number) => {
    if (!mainWindow || !Number.isSafeInteger(id) || !repo.findById(id)) return false
    const picked = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'], filters: [{ name: 'Cover', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]
    })
    if (picked.canceled || !picked.filePaths.length) return false
    const image = nativeImage.createFromPath(picked.filePaths[0])
    if (image.isEmpty()) throw new Error('Invalid cover')
    const file = path.join(dataPaths.covers, id + '-' + crypto.randomUUID() + '.jpg')
    const small = image.getSize().width > 1400 ? image.resize({ width: 1400 }) : image
    await fs.promises.writeFile(file, small.toJPEG(90), { flag: 'wx' })
    repo.updateFields(id, { coverPath: file })
    library.publishItems([id])
    return true
  })

  downloads = new DownloadManager(remote, logger, broadcast, dataPaths.downloads, db, (file) => {
    const item = repo.findByUrl(file)
    if (!item || item.protocol !== 'local' || item.sourceAvailable) return
    repo.updateFields(item.id, { sourceAvailable: true })
    library.publishItems([item.id])
  })
  downloads.init()
  registerConfigurationIpc({
    settings: settingsStore, appSettings, credentials, remote, downloads, folders, backgroundsDir: dataPaths.backgrounds,
    db, notifications, dataPaths,
    flushPlayback: (window) => playbackIpc?.flushPlaybackBeforeClose(window) ?? Promise.resolve()
  })
  new VideoPreviewService(repo, remote, logger, path.join(dataPaths.temp, 'video-previews'),
    (item) => downloads.completedFile(item.sourceId, item.remotePath), broadcast, () => settingsStore.get('previewLimitMB')).init()

  registerWindowIpc()
  stopOnlineMusic = registerOnlineMusic(() => mainWindow, mpvMain, db)

  hudEnabled = settingsStore.get('performanceHudEnabled')
  perfMonitor.setEnabled(hudEnabled)

  createWindow()

  if (fs.existsSync(dataPaths.migrationDownloadsFile)) {
    try {
      const ids: unknown = JSON.parse(fs.readFileSync(dataPaths.migrationDownloadsFile, 'utf8'))
      if (Array.isArray(ids)) downloads.queueRestoredDownloads(ids.filter((id): id is number => Number.isSafeInteger(id) && id > 0))
      fs.rmSync(dataPaths.migrationDownloadsFile, { force: true })
    } catch (error) { logger.warn('download', 'cannot start restored downloads', error as Error) }
  }

  const startup = bridge.startupFiles()
  if (startup.files.length) {
    mainWindow?.webContents.once('did-finish-load', () => {
      mainWindow?.webContents.send(E.openFiles, startup.files)
    })
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

  app.on('before-quit', (event) => {
    isQuitting = true
    if (quitCleanupComplete) return

    event.preventDefault()
    if (quitCleanupPromise) return

    quitCleanupPromise = (async () => {
      try {
        if (mainWindow) await playbackIpc?.flushPlaybackBeforeClose(mainWindow)
        await stopOnlineMusic(true)
        probe?.dispose()
        downloads?.shutdown()
        audioSpectrum?.dispose()
        mediaServer.dispose()
        settingsStore.flush()
        await windowCleanupPromise
        await waitForMpvShutdown(mpvMain?.dispose())
      } catch (error) {
        logger.error('playback', `libmpv shutdown failed: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        settingsStore.flush()
        quitCleanupComplete = true
        app.quit()
      }
    })()
  })

  app.on('will-quit', () => {
    try {
      db.close()
    } catch {
      void 0
    }
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      if (!isQuitting) {
        isQuitting = true
        app.quit()
      }
    }
  })
}

let localBytes = 0
function netBytesLocal(): number {
  return localBytes
}

function registerWindowIpc(): void {
  ipcMain.handle(I.winMinimize, () => mainWindow?.minimize())
  ipcMain.handle(I.winMaximizeToggle, () => {
    if (!mainWindow) return false
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize()
    return mainWindow.isMaximized()
  })
  ipcMain.handle(I.winClose, () => {
    isQuitting = true
    app.quit()
  })
  ipcMain.handle(I.winState, () => {
    const win = mainWindow
    return win ? { maximized: win.isMaximized(), fullscreen: win.isFullScreen() } : { maximized: false, fullscreen: false }
  })
  ipcMain.handle(I.appGetInfo, () => ({
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    mediaEngine: `libmpv via electron-mpv-video ${electronMpvPackage.version}`,
    homeDir: os.homedir(),
    userData: dataPaths.runtime,
    dataRoot: dataPaths.root,
    dataDirectories: {
      config: dataPaths.config,
      database: dataPaths.database,
      security: dataPaths.security,
      logs: dataPaths.logs,
      temp: dataPaths.temp,
      downloads: dataPaths.downloads,
      backgrounds: dataPaths.backgrounds,
      diagnostics: dataPaths.diagnostics,
      runtime: dataPaths.runtime
    },
    refreshRate: displaySync?.refreshRate() ?? 0
  }))
  ipcMain.handle(I.appQuit, () => {
    isQuitting = true
    app.quit()
  })
}

process.env.AURORA_SMOKE === '1' &&
  app.whenReady().then(() => {
    setTimeout(() => {
      console.log('AURORA-SMOKE-OK')
      app.quit()
    }, 6000)
  })

app.on('render-process-gone', (_e, _wc, details) => {
  logger.error('app', `renderer gone: ${details.reason}`)
})

void bootstrap()





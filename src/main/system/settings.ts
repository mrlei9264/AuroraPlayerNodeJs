import { BrowserWindow, shell, ipcMain } from 'electron'
import { execFile } from 'child_process'
import { promisify } from 'util'
import fs from 'fs'
import path from 'path'
import { E, I } from '../../shared/channels'
import { MEDIA_EXTS } from '../../shared/types'
import { DEFAULT_APP_SETTINGS, type AppSettingsData } from '../../shared/settings'
import { colorThemeAt, normalizeColorThemeIndex } from '../../shared/colorThemes'
import type { CredentialStore } from '../remote/credentials'
import { writeFileAtomically } from './atomicFile'

export type { AppSettingsData }

const execFileAsync = promisify(execFile)

async function getAvailableFontFamilies(): Promise<string[]> {
  try {
    if (process.platform === 'win32') {
      const command = [
        'Add-Type -AssemblyName System.Drawing',
        '$fontCollection = New-Object System.Drawing.Text.InstalledFontCollection',
        '$fontCollection.Families.Name | Sort-Object -Unique | ConvertTo-Json -Compress'
      ].join('; ')
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true })
      const parsed = JSON.parse(stdout.trim() || '[]') as string | string[]
      return (Array.isArray(parsed) ? parsed : [parsed]).filter(Boolean)
    }
    const { stdout } = await execFileAsync('fc-list', [':', 'family'], { windowsHide: true })
    return [...new Set(stdout.split(/\r?\n/).flatMap((line) => line.split(',')).map((font) => font.trim()).filter(Boolean))].sort()
  } catch {
    return ['Arial', 'Microsoft YaHei UI', 'Segoe UI', 'Segoe UI Variable', 'Tahoma', 'Times New Roman']
  }
}

export class SettingsStore {
  private data: AppSettingsData
  private file: string
  private saveTimer: ReturnType<typeof setTimeout> | null = null

  constructor(settingsFile: string) {
    this.file = settingsFile
    this.data = { ...DEFAULT_APP_SETTINGS }
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      this.data = {
        ...DEFAULT_APP_SETTINGS,
        ...sanitizeSettings(raw),
        // Preserve an explicit opt-out from either legacy switch. Persisting
        // this normalized shape below removes the retired setting from disk.
        resumePlayback: raw.rememberPlaybackPosition === false ? false : typeof raw.resumePlayback === 'boolean' ? raw.resumePlayback : DEFAULT_APP_SETTINGS.resumePlayback,
        accentIndex: normalizeColorThemeIndex(raw.accentIndex)
      }
    } catch {
      this.data = { ...DEFAULT_APP_SETTINGS }
    }
    // Rewrite the normalized public settings shape so removed legacy fields and
    // plaintext proxy credentials do not remain in the configuration file.
    this.persist(true)
  }

  get<T extends keyof AppSettingsData>(key: T): AppSettingsData[T] {
    return this.data[key]
  }

  all(): AppSettingsData {
    return { ...this.data }
  }

  setTransient<K extends keyof AppSettingsData>(key: K, value: AppSettingsData[K]): void {
    this.data[key] = value
  }

  patch(partial: Partial<AppSettingsData>, immediate = false): void {
    const next = { ...this.data, ...sanitizeSettings(partial) }
    if (immediate) {
      this.writeSnapshot(next)
      if (this.saveTimer) clearTimeout(this.saveTimer)
      this.saveTimer = null
    } else if ((Object.keys(next) as (keyof AppSettingsData)[]).some((key) => next[key] !== this.data[key])) {
      this.persist()
    }
    this.data = next
  }

  flush(): void {
    if (!this.saveTimer) return
    clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.writeToDisk()
  }

  private persist(immediate = false): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null

    if (immediate) {
      this.writeToDisk()
      return
    }

    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.writeToDisk()
    }, 250)
  }

  private writeToDisk(): void {
    try {
      this.writeSnapshot(this.data)
    } catch (err) {
      console.error('[settings] save failed', err)
    }
  }

  private writeSnapshot(settings: AppSettingsData): void {
    const { proxyPassword: _protectedCredential, ...persisted } = settings
    writeFileAtomically(this.file, JSON.stringify(persisted, null, 2))
  }
}

export class AppSettings {
  private pendingChange = Promise.resolve()

  constructor(
    private store: SettingsStore,
    private broadcast: (channel: string, payload: unknown) => void,
    private credentials: CredentialStore,
    private onSettingsChanged: (settings: AppSettingsData, changedKeys: (keyof AppSettingsData)[]) => void | Promise<void>
  ) {}

  init(): void {
    ipcMain.handle(I.settingsGet, () => this.store.all())
    ipcMain.handle(I.fontsList, () => getAvailableFontFamilies())
    ipcMain.handle(I.settingsPatch, (_e, partial: Partial<AppSettingsData>) => this.applyPatch(partial, true))
    this.applySystemEffects('accentIndex')
  }

  applyPatch(partial: Partial<AppSettingsData>, immediate = false): Promise<AppSettingsData> {
    const saved = this.pendingChange.then(async () => {
      const safe = sanitizeSettings(partial)
      const keys = Object.keys(safe) as (keyof AppSettingsData)[]
      const changedKeys = immediate ? keys.filter((key) => safe[key] !== this.store.get(key)) : keys
      const previousPassword = this.store.get('proxyPassword')
      const password = safe.proxyPassword
      const passwordChanged = password !== undefined && password !== previousPassword
      if (passwordChanged) await this.persistProxyPassword(password)
      try {
        this.store.patch(safe, immediate)
      } catch (error) {
        if (passwordChanged) await this.persistProxyPassword(previousPassword)
        throw error
      }
      const snapshot = this.store.all()
      this.broadcast(E.settingsChanged, snapshot)
      for (const key of changedKeys) this.applySystemEffects(key)
      await this.onSettingsChanged(snapshot, changedKeys)
      return snapshot
    })
    this.pendingChange = saved.then(() => undefined, () => undefined)
    return saved
  }

  private applySystemEffects(key: keyof AppSettingsData): void {
    if (key === 'accentIndex') {
      const win = BrowserWindow.getAllWindows()[0]
      win?.setBackgroundColor(colorThemeAt(this.store.get('accentIndex')).windowBackground)
    }
  }

  private async persistProxyPassword(password: string): Promise<void> {
    if (password) await this.credentials.write('aurora:proxy', password, true)
    else await this.credentials.remove('aurora:proxy')
  }

}

export function sanitizeSettings(input: unknown): Partial<AppSettingsData> {
  if (!input || typeof input !== 'object') return {}
  const raw = input as Record<string, unknown>
  const result: Partial<AppSettingsData> = {}
  if (raw.language === 'en' || raw.language === 'zh') result.language = raw.language
  if (['full', 'simple', 'quick'].includes(String(raw.startupMode))) result.startupMode = raw.startupMode as AppSettingsData['startupMode']
  if (typeof raw.accentOverride === 'string' && (!raw.accentOverride || /^#[a-f0-9]{6}$/i.test(raw.accentOverride))) result.accentOverride = raw.accentOverride
  if (typeof raw.audioLanguage === 'string') result.audioLanguage = raw.audioLanguage.slice(0, 20)
  for (const key of ['shortcutPlay', 'shortcutMute', 'shortcutFullscreen'] as const) {
    const code = raw[key]
    if (typeof code === 'string' && /^[a-z0-9]$/i.test(code)) result[key] = code.toLowerCase()
  }
  if (Number.isFinite(raw.backgroundStrength)) result.backgroundStrength = Math.max(10, Math.min(80, Number(raw.backgroundStrength)))
  if ([128, 256, 512, 1024, 2048].includes(Number(raw.previewLimitMB))) result.previewLimitMB = Number(raw.previewLimitMB)
  if ([5,10,15,30,60].includes(Number(raw.seekStep))) result.seekStep = Number(raw.seekStep)
  if (raw.visualQuality === 'auto' || raw.visualQuality === 'high' || raw.visualQuality === 'balanced' || raw.visualQuality === 'saver') result.visualQuality = raw.visualQuality
  if (Number.isFinite(raw.accentIndex)) result.accentIndex = normalizeColorThemeIndex(Number(raw.accentIndex))
  if (typeof raw.backgroundImage === 'string') result.backgroundImage = raw.backgroundImage
  if (typeof raw.fontFamily === 'string') result.fontFamily = raw.fontFamily
  if ([12, 13, 14, 15, 16].includes(Number(raw.fontSize))) result.fontSize = Number(raw.fontSize) as AppSettingsData['fontSize']
  if (Number.isFinite(raw.playbackVolume)) result.playbackVolume = Math.max(0, Math.min(100, Math.round(Number(raw.playbackVolume))))
  for (const key of ['autoSubtitles', 'reducedMotion', 'reduceTransparency', 'startupAnimationEnabled', 'backgroundImageEnabled', 'resumePlayback', 'performanceHudEnabled', 'autoplayNextMedia', 'proxyEnabled', 'proxyBypassLocal'] as const) {
    if (typeof raw[key] === 'boolean') result[key] = raw[key]
  }
  if (raw.navigationPlayPrimaryAction === 'open-player' || raw.navigationPlayPrimaryAction === 'toggle-playback') result.navigationPlayPrimaryAction = raw.navigationPlayPrimaryAction
  if (raw.proxyType === 'http' || raw.proxyType === 'https' || raw.proxyType === 'socks5') result.proxyType = raw.proxyType
  for (const key of ['proxyServer', 'proxyPort', 'proxyUsername', 'proxyPassword'] as const) {
    if (typeof raw[key] === 'string') result[key] = raw[key]
  }
  return result
}

export function openInShell(p: string): void {
  void shell.openPath(p)
}

export async function pickMediaFiles(win: BrowserWindow): Promise<string[] | null> {
  const { dialog } = await import('electron')
  const res = await dialog.showOpenDialog(win, {
    title: 'Add Media',
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Media',
        extensions: [...MEDIA_EXTS, 'iso']
      },
      { name: 'All Files', extensions: ['*'] }
    ]
  })
  return res.canceled ? null : res.filePaths
}

export async function pickFolder(win: BrowserWindow): Promise<string | null> {
  const { dialog } = await import('electron')
  const res = await dialog.showOpenDialog(win, {
    title: 'Choose Folder',
    properties: ['openDirectory']
  })
  return res.canceled ? null : res.filePaths[0] ?? null
}

const BACKGROUND_IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif']

export async function pickBackgroundImage(win: BrowserWindow, backgroundsDir: string): Promise<string | null> {
  const { dialog } = await import('electron')
  const res = await dialog.showOpenDialog(win, {
    title: 'Choose Background Image',
    properties: ['openFile'],
    filters: [
      { name: 'Images', extensions: BACKGROUND_IMAGE_EXTS },
      { name: 'All Files', extensions: ['*'] }
    ]
  })
  const source = res.canceled ? null : res.filePaths[0] ?? null
  if (!source) return null
  try {
    fs.mkdirSync(backgroundsDir, { recursive: true })
    const ext = (path.extname(source).toLowerCase() || '.png').replace(/[^a-z0-9.]/g, '')
    const name = `background_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`
    const dest = path.join(backgroundsDir, name)
    fs.copyFileSync(source, dest)
    return dest
  } catch {
    return null
  }
}


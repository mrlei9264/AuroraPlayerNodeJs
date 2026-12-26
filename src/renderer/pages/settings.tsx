import { StartupAnimation } from '../shell/startupAnimation'
import { useSystemReducedMotion } from '../core/systemMotion'
import { useVisualQuality } from '../core/visualQuality'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { LayoutGroup, motion } from 'motion/react'
import { DEFAULT_APP_SETTINGS, type AppSettingsData } from '../../shared/settings'
import type { ConfigurationImportChoice, ConfigurationImportConfirmation } from '../../shared/configuration'
import { COLOR_THEMES } from '../../shared/colorThemes'
import { Icon, type IconName } from '../core/icons'
import { p, useRuntime } from '../core/runtime'
import { I } from '../../shared/channels'
import { applyTypographySettings } from '../core/appearance'
import bundledAppIconUrl from '../assets/icon/app_icon.png'
import { MEDIA_AUDIO_EXTS, MEDIA_VIDEO_EXTS, type UpdateStatus } from '../../shared/types'
import { SETTINGS_COPY, type SettingsCopy } from './settingsCopy'
import { SettingRow, SettingsSelect, SettingsGroup, SettingsSwitch, SegmentedControl } from './settingsControls'
import { Extras, ThemeOptions, keywords, defaultsFor } from './settingsExtras'
import { LiquidGlass } from '../shared/liquidGlass'
import { PAGE_ENTER } from '../core/pageMotion'
import { TabHighlight } from '../shared/tabMotion'

type SettingsCategory = keyof SettingsCopy['categories']
type DraftUpdater<T> = (update: (draft: T) => T) => void
type BackupDialogRequest = { operation: 'export' | 'import'; issue?: string; includeLocalMedia?: boolean }
type BackupDialogValue = { password: string; includeLocalMedia: boolean }
type BackupDialogState =
  | { kind: 'options'; request: BackupDialogRequest; close: (value: BackupDialogValue | null) => void }
  | { kind: 'confirmation'; details: ConfigurationImportConfirmation; close: (choice: ConfigurationImportChoice | null) => void }

// Keep the last settings panel in renderer memory only. It is restored when
// navigating back during this app launch, but naturally resets after restart.
let lastSettingsCategory: SettingsCategory = 'general'

interface GeneralDraft {
  language: AppSettingsData['language']
  navigationPlayPrimaryAction: AppSettingsData['navigationPlayPrimaryAction']
  performanceHudEnabled: boolean
}

interface ProxyDraft {
  enabled: boolean
  type: AppSettingsData['proxyType']
  server: string
  port: string
  username: string
  password: string
  bypassLocal: boolean
}

interface AppearanceDraft {
  fontFamily: string
  fontSize: AppSettingsData['fontSize']
  backgroundImageEnabled: boolean
  backgroundImage: string
}

const CATEGORIES: { key: SettingsCategory; icon: IconName }[] = [
  { key: 'general', icon: 'sliders' },
  { key: 'playback', icon: 'play' },
  { key: 'audio', icon: 'volume' },
  { key: 'appearance', icon: 'paintbrush' },
  { key: 'motion', icon: 'bolt' },
  { key: 'shortcuts', icon: 'settings' },
  { key: 'storage', icon: 'hardDrive' },
  { key: 'proxy', icon: 'language' },
  { key: 'about', icon: 'info' }
]

const defaultGeneral = generalFrom(DEFAULT_APP_SETTINGS)
const defaultProxy = proxyFrom(DEFAULT_APP_SETTINGS)
const defaultAppearance = appearanceFrom(DEFAULT_APP_SETTINGS)

function generalFrom(settings: AppSettingsData): GeneralDraft {
  return {
    language: settings.language,
    navigationPlayPrimaryAction: settings.navigationPlayPrimaryAction,
    performanceHudEnabled: settings.performanceHudEnabled
  }
}

function proxyFrom(settings: AppSettingsData): ProxyDraft {
  return {
    enabled: settings.proxyEnabled,
    type: settings.proxyType,
    server: settings.proxyServer,
    port: settings.proxyPort,
    username: settings.proxyUsername,
    password: settings.proxyPassword,
    bypassLocal: settings.proxyBypassLocal
  }
}

function appearanceFrom(settings: AppSettingsData): AppearanceDraft {
  return {
    fontFamily: settings.fontFamily,
    fontSize: settings.fontSize,
    backgroundImageEnabled: settings.backgroundImageEnabled,
    backgroundImage: settings.backgroundImage
  }
}

export function SettingsPage() {
  const { t, settings, patchSettings, exportConfiguration, importConfiguration, toast, appInfo, updateStatus, checkUpdate, openUpdatePage, openPath } = useRuntime('t', 'settings', 'patchSettings', 'exportConfiguration', 'importConfiguration', 'toast', 'appInfo', 'updateStatus', 'checkUpdate', 'openUpdatePage', 'openPath')
  const copy = SETTINGS_COPY[settings.language]
  const [category, setCategory] = useState<SettingsCategory>(() => lastSettingsCategory)
  const [general, setGeneral] = useState<GeneralDraft>(() => generalFrom(settings))
  const [proxy, setProxy] = useState<ProxyDraft>(() => proxyFrom(settings))
  const [appearance, setAppearance] = useState<AppearanceDraft>(() => appearanceFrom(settings))
  const [showProxyPassword, setShowProxyPassword] = useState(false)
  const [checkingUpdates, setCheckingUpdates] = useState(false)
  const [backupDialog, setBackupDialog] = useState<BackupDialogState | null>(null)
  const cancelBackupDialog = useRef<(() => void) | null>(null)
  const [configurationOperation, setConfigurationOperation] = useState<'export' | 'import' | 'restart' | null>(null)
  const [configurationIssue, setConfigurationIssue] = useState<{ message: string; items: string[] } | null>(null)
  const [categoryDirection, setCategoryDirection] = useState(0)
  const [restoreCycle, setRestoreCycle] = useState(0)
  const [restoreCategory, setRestoreCategory] = useState<SettingsCategory | null>(null)
  const systemReducedMotion = useSystemReducedMotion()
  const reduceMotion = settings.reducedMotion || systemReducedMotion

  const [search,setSearch] = useState('')
  const matches = (q:string) => CATEGORIES.filter(({key}) => [key,copy.categories[key],keywords[key]].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
  const visible = matches(search)
  const [failed,setFailed] = useState<Partial<AppSettingsData> | null>(null)
  const revision = useRef(0)
  const pendingPatchRef = useRef<Partial<AppSettingsData> | null>(null)
  const pendingErrorRef = useRef<string>(copy.generalError)
  const patchTimerRef = useRef<number | null>(null)
  const flushPatch = async () => {
    if (patchTimerRef.current !== null) {
      window.clearTimeout(patchTimerRef.current)
      patchTimerRef.current = null
    }
    const pending = pendingPatchRef.current
    if (!pending) return
    pendingPatchRef.current = null
    const id = revision.current
    try {
      await patchSettings(pending)
      if (revision.current === id) setFailed(null)
    } catch (error) {
      if (revision.current === id) setFailed(pending)
      throw error
    }
  }
  const flushPatchRef = useRef(() => {})
  flushPatchRef.current = () => {
    const message = pendingErrorRef.current
    void flushPatch().catch(() => toast('error', message))
  }
  const queuePatch = (partial: Partial<AppSettingsData>, errorMessage: string, immediate = false) => {
    revision.current++
    pendingPatchRef.current = { ...pendingPatchRef.current, ...partial }
    pendingErrorRef.current = errorMessage
    if (immediate) {
      flushPatchRef.current()
      return
    }
    if (patchTimerRef.current !== null) window.clearTimeout(patchTimerRef.current)
    patchTimerRef.current = window.setTimeout(() => {
      patchTimerRef.current = null
      flushPatchRef.current()
    }, 300)
  }
  useEffect(() => () => flushPatchRef.current(), [])

  const updateGeneral: DraftUpdater<GeneralDraft> = (update) => {
    const next = update(general)
    setGeneral(next)
    queuePatch({
      language: next.language,
      navigationPlayPrimaryAction: next.navigationPlayPrimaryAction,
      performanceHudEnabled: next.performanceHudEnabled
    }, copy.generalError)
  }

  const updateProxy: DraftUpdater<ProxyDraft> = (update) => {
    const next = update(proxy)
    setProxy(next)
    queuePatch({
      proxyEnabled: next.enabled,
      proxyType: next.type,
      proxyServer: next.server.trim(),
      proxyPort: next.port.trim(),
      proxyUsername: next.username.trim(),
      proxyPassword: next.password,
      proxyBypassLocal: next.bypassLocal
    }, copy.proxyError)
  }

  const updateAppearance: DraftUpdater<AppearanceDraft> = (update) => {
    const next = update(appearance)
    setAppearance(next)
    applyTypographySettings(next)
    queuePatch({
      fontFamily: next.fontFamily.trim(),
      fontSize: next.fontSize,
      backgroundImageEnabled: next.backgroundImageEnabled,
      backgroundImage: next.backgroundImage
    }, copy.appearanceError, true)
  }

  const change = (partial: Partial<AppSettingsData>) => queuePatch(partial, settings.language==='zh'?'设置保存失败':'Could not save settings', true)
  useEffect(() => {
    if (pendingPatchRef.current) return
    setGeneral(generalFrom(settings))
    setProxy(proxyFrom(settings))
    setAppearance(appearanceFrom(settings))
    applyTypographySettings(settings)
  }, [failed,settings])

  const selectColorTheme = (accentIndex: number) => {
    if (accentIndex === settings.accentIndex && !settings.accentOverride) return
    change({ accentIndex, accentOverride: '' })
  }

  const restoreCurrentCategory = () => {
    const defaults = defaultsFor(category)
    if (defaults) change(defaults)
    if (category === 'general') updateGeneral(() => defaultGeneral)
    if (category === 'proxy') updateProxy(() => defaultProxy)
    if (category === 'appearance') {
      setAppearance(defaultAppearance)
      applyTypographySettings(defaultAppearance)
      queuePatch({ ...defaultAppearance, accentOverride: '', backgroundStrength: DEFAULT_APP_SETTINGS.backgroundStrength, accentIndex: DEFAULT_APP_SETTINGS.accentIndex }, copy.restoreError, true)
    }
  }

  const selectCategory = (nextCategory: SettingsCategory) => {
    const currentIndex = CATEGORIES.findIndex((item) => item.key === category)
    const nextIndex = CATEGORIES.findIndex((item) => item.key === nextCategory)
    if (currentIndex !== nextIndex) setCategoryDirection(nextIndex > currentIndex ? 1 : -1)
    if (nextCategory !== category) setRestoreCategory(null)
    lastSettingsCategory = nextCategory
    setCategory(nextCategory)
  }

  const restoreWithAnimation = () => {
    setRestoreCategory(category)
    setRestoreCycle((cycle) => cycle + 1)
    restoreCurrentCategory()
  }

  const transferConfiguration = async (operation: 'export' | 'import') => {
    setConfigurationOperation(operation)
    setConfigurationIssue(null)
    try {
      if (operation === 'export') {
        let input = await requestBackupOptions({ operation })
        if (!input) return
        await flushPatch()
        let result = await exportConfiguration(input.password, input.includeLocalMedia)
        while (result.status === 'passwordRequired') {
          input = await requestBackupOptions({ operation, issue: copy.configurationPasswordRequired, includeLocalMedia: input.includeLocalMedia })
          if (!input) return
          result = await exportConfiguration(input.password, input.includeLocalMedia)
        }
        if (result.status === 'exported') {
          toast('success', copy.configurationExported, { persist: false })
        } else if (result.status === 'unavailableCredentials') {
          setConfigurationIssue({ message: copy.configurationUnavailableCredentials, items: result.sources })
        } else if (result.status === 'unavailableFiles') {
          setConfigurationIssue({ message: copy.configurationUnavailableFiles, items: result.files })
        }
        return
      }
      await flushPatch()
      let result = await importConfiguration()
      let password: string | undefined
      let issue: string | undefined
      while (result.status === 'password' || result.status === 'confirmation') {
        if (result.status === 'password') {
          const input = await requestBackupOptions({ operation, issue })
          if (!input) {
            await importConfiguration(null)
            return
          }
          password = input.password
          result = await importConfiguration(password)
          issue = copy.configurationPasswordError
          continue
        }
        const confirmation = result
        const choice = await requestBackupDialog<ConfigurationImportChoice>((close) => ({ kind: 'confirmation', details: confirmation, close }))
        if (!choice) {
          await importConfiguration(null)
          return
        }
        result = await importConfiguration(password, choice)
      }
      if (result.status === 'restartPending') {
        setConfigurationOperation('restart')
      } else if (result.status === 'imported') {
        setGeneral(generalFrom(result.settings))
        setProxy(proxyFrom(result.settings))
        setAppearance(appearanceFrom(result.settings))
        setShowProxyPassword(false)
        const importedCopy = SETTINGS_COPY[result.settings.language]
        toast(result.legacy ? 'info' : 'success', result.legacy ? importedCopy.configurationLegacyImported : importedCopy.configurationImported)
        if (result.missingAuthentication.length) {
          setConfigurationIssue({ message: importedCopy.configurationMissingAuthentication, items: result.missingAuthentication })
        }
      } else if (result.status !== 'cancelled') {
        toast('error', copy.configurationInvalid)
      }
    } catch {
      toast('error', operation === 'export' ? copy.configurationExportError : copy.configurationImportError)
    } finally {
      setConfigurationOperation((current) => current === 'restart' ? current : null)
    }
  }

  function requestBackupDialog<T>(create: (close: (value: T | null) => void) => BackupDialogState): Promise<T | null> {
    return new Promise((resolve) => {
      cancelBackupDialog.current = () => resolve(null)
      setBackupDialog(create((value) => {
        cancelBackupDialog.current = null
        setBackupDialog(null)
        resolve(value)
      }))
    })
  }

  const requestBackupOptions = (request: BackupDialogRequest) => requestBackupDialog<BackupDialogValue>((close) => ({ kind: 'options', request, close }))

  useEffect(() => () => {
    cancelBackupDialog.current?.()
    cancelBackupDialog.current = null
  }, [])

  const configurationStatus = configurationOperation === 'export' ? copy.configurationExporting
    : configurationOperation === 'import' ? copy.configurationImporting
    : configurationOperation === 'restart' ? copy.configurationRestarting : null

  const panel = CATEGORIES.find((item) => item.key === category)!
  const panelTitle = copy.categories[category]

  return (
    <main className="settings-page">
      <header className="prism-page-heading"><h1>{t('settings')}</h1></header>
      <div className="settings-workspace">
        <div className="settings-sidebar">
          <input className="input" type="search" placeholder={t('search')} aria-label={t('search')} value={search} onChange={event=>{
            const value = event.target.value
            setSearch(value)
            const results = matches(value)
            if (results.length && !results.some(item=>item.key===category)) selectCategory(results[0].key)
          }}/>
          {!visible.length && <p role="status">{settings.language==='zh'?'没有匹配的设置':'No matches'}</p>}
        <LayoutGroup id="settings-category-selection">
          <nav className="settings-tabs library-tab-dock" role="tablist" aria-label={copy.categoriesLabel} aria-orientation="vertical">
            {visible.map((item) => (
              <button
                type="button"
                key={item.key}
                className={`settings-tab ${category === item.key ? 'active' : ''}`}
                role="tab"
                id={`settings-tab-${item.key}`}
                aria-controls={`settings-panel-${item.key}`}
                aria-selected={category === item.key}
                tabIndex={category === item.key ? 0 : -1}
                onKeyDown={(event) => {
                  const index = visible.findIndex((candidate) => candidate.key === item.key)
                  const nextIndex = event.key === 'ArrowDown' ? (index + 1) % visible.length
                    : event.key === 'ArrowUp' ? (index - 1 + visible.length) % visible.length
                    : event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : -1
                  if (nextIndex < 0) return
                  event.preventDefault()
                  const next = visible[nextIndex].key
                  selectCategory(next)
                  document.getElementById(`settings-tab-${next}`)?.focus()
                }}
                onClick={() => selectCategory(item.key)}
              >
                {category === item.key && <TabHighlight reducedMotion={!!reduceMotion} />}
                <Icon name={item.icon} size={16} strokeWidth={1.8} />
                <span>{copy.categories[item.key]}</span>
              </button>
            ))}
            <LiquidGlass pane />
          </nav>
        </LayoutGroup>
        </div>

        {!visible.length ? <section className="settings-detail-panel settings-no-results"><Icon name="search" size={34}/><p>{settings.language==='zh'?'试试搜索“字幕”“缓存”或“主题”':'Try subtitles, cache or theme'}</p></section> : <section className="settings-detail-panel" role="tabpanel" id={`settings-panel-${category}`} aria-labelledby="settings-panel-title" tabIndex={0}>
          <LiquidGlass pane />
          <div className="settings-panel-title">
            <span className="settings-panel-icon"><Icon name={category === 'general' ? 'settings' : panel.icon} size={22} strokeWidth={1.65} /></span>
            <h2 id="settings-panel-title">{panelTitle}</h2>
            {failed && <button className="settings-button" onClick={()=>change(failed)}>{settings.language==='zh'?'保存失败，重试':'Save failed · Retry'}</button>}
          </div>

          <motion.div
            className={`settings-detail-content settings-panel-scroll ${restoreCycle > 0 && restoreCategory === category ? `settings-restore-${restoreCycle % 2 ? 'a' : 'b'}` : ''}`}
            key={category}
            initial={reduceMotion || !categoryDirection ? false : { opacity: 0.4, y: categoryDirection * 9 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduceMotion ? { duration: 0 } : PAGE_ENTER}
          >
            <Extras category={category} change={change} copy={copy}/>
            {category === 'motion' && <MotionPanel value={settings} copy={copy} change={change}/>}
            {category === 'general' && (
              <GeneralPanel value={general} onChange={updateGeneral} copy={copy}>
                <SettingRow label={copy.configurationBackup} description={copy.configurationBackupDescription}>
                  <div className="settings-backup-controls">
                    <div className="settings-configuration-actions">
                      <button type="button" className="settings-button" disabled={configurationOperation !== null} onClick={() => void transferConfiguration('export')}>{copy.exportConfiguration}</button>
                      <button type="button" className="settings-button" disabled={configurationOperation !== null} onClick={() => void transferConfiguration('import')}>{copy.importConfiguration}</button>
                    </div>
                    {configurationStatus && <p role="status">{configurationStatus}</p>}
                    {configurationIssue && <details open>
                      <summary>{configurationIssue.message}</summary>
                      <ul>{[...new Set(configurationIssue.items)].map((item) => <li key={item}>{item}</li>)}</ul>
                    </details>}
                  </div>
                </SettingRow>
              </GeneralPanel>
            )}
            {category === 'proxy' && (
              <ProxyPanel
                value={proxy}
                onChange={updateProxy}
                copy={copy}
                showPassword={showProxyPassword}
                onTogglePassword={() => setShowProxyPassword((visible) => !visible)}
              />
            )}
            {category === 'appearance' && <AppearancePanel change={change} value={appearance} onChange={updateAppearance} onSelectTheme={selectColorTheme} copy={copy} />}
            {category === 'about' && (
              <AboutPanel
                application={appInfo?.name ?? 'Aurora Player'}
                version={appInfo?.version ?? '-'}
                platform={formatPlatform(appInfo?.platform, appInfo?.arch)}
                runtime={`Electron ${appInfo?.electron ?? '-'} · Chromium ${appInfo?.chrome ?? '-'}`}
                engine={appInfo?.mediaEngine ?? 'libmpv'}
                updateStatus={updateStatus}
                checking={checkingUpdates}
                copy={copy}
                dataRoot={appInfo?.dataRoot ?? ''}
                dataDirectories={appInfo?.dataDirectories ?? null}
                onOpenData={() => appInfo?.dataRoot && void openPath(appInfo.dataRoot)}
                onCheck={async () => {
                  setCheckingUpdates(true)
                  try {
                    await checkUpdate()
                  } finally {
                    setCheckingUpdates(false)
                  }
                }}
                onOpenUpdate={() => void openUpdatePage()}
              />
            )}
            {category !== 'about' && (
              <footer className="settings-panel-footer">
                <button type="button" className="settings-button settings-button-ghost" onClick={restoreWithAnimation}>{copy.restoreDefaults}</button>
              </footer>
            )}
          </motion.div>
        </section>}
      </div>
      {backupDialog?.kind === 'options' && <BackupOptionsDialog request={backupDialog.request} copy={copy} cancelLabel={t('cancel')} onClose={backupDialog.close} />}
      {backupDialog?.kind === 'confirmation' && <BackupConfirmationDialog details={backupDialog.details} copy={copy} cancelLabel={t('cancel')} onClose={backupDialog.close} />}
    </main>
  )
}

function BackupOptionsDialog({ request, copy, cancelLabel, onClose }: {
  request: BackupDialogRequest; copy: SettingsCopy; cancelLabel: string; onClose: (value: BackupDialogValue | null) => void
}) {
  const [password, setPassword] = useState('')
  const [includeLocalMedia, setIncludeLocalMedia] = useState(request.includeLocalMedia ?? true)
  const exporting = request.operation === 'export'
  const passwordRequired = !exporting || !!request.issue
  const title = exporting ? copy.exportConfiguration : copy.importConfiguration
  return <BackupDialog title={title} onCancel={() => onClose(null)}>
    <form onSubmit={(event) => { event.preventDefault(); onClose({ password, includeLocalMedia }) }}>
      <p className="dialog-message">{exporting ? copy.configurationExportPasswordDescription : copy.configurationImportPasswordDescription}</p>
      {request.issue && <p className="settings-backup-dialog-error" role="alert">{request.issue}</p>}
      <label className="settings-backup-dialog-password">
        {passwordRequired ? copy.configurationPassword : copy.configurationPasswordOptional}
        <input data-backup-autofocus className="input" type="password" autoComplete={exporting ? 'new-password' : 'current-password'}
          required={passwordRequired} value={password} onChange={(event) => setPassword(event.target.value)} />
      </label>
      {exporting && <label className="settings-backup-dialog-option">
        <input type="checkbox" checked={includeLocalMedia} onChange={(event) => setIncludeLocalMedia(event.target.checked)} />
        <span>{copy.configurationIncludeLocalMedia}<small>{copy.configurationIncludeLocalMediaDescription}</small></span>
      </label>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={() => onClose(null)}>{cancelLabel}</button>
        <button type="submit" className="btn btn-primary">{title}</button>
      </div>
    </form>
  </BackupDialog>
}

function BackupConfirmationDialog({ details, copy, cancelLabel, onClose }: {
  details: ConfigurationImportConfirmation; copy: SettingsCopy; cancelLabel: string; onClose: (choice: ConfigurationImportChoice | null) => void
}) {
  const canRedownload = details.redownloadCount > 0
  const restoreLabel = canRedownload ? copy.configurationRestoreLater : details.legacy ? copy.configurationRestoreSettings : copy.configurationRestoreRestart
  return <BackupDialog title={copy.configurationConfirmTitle} onCancel={() => onClose(null)}>
    <div className="dialog-message settings-backup-confirmation-copy">
      <p>{details.legacy ? copy.configurationConfirmLegacy : copy.configurationConfirmRestore}</p>
      {canRedownload && <p>{copy.configurationConfirmDownloads(details.redownloadCount)}</p>}
      {details.localMediaRecordsOnly && <p>{copy.configurationConfirmLocalPaths}</p>}
    </div>
    <div className="dialog-actions">
      <button type="button" className="btn" data-backup-autofocus={canRedownload ? undefined : ''} onClick={() => onClose(null)}>{cancelLabel}</button>
      {canRedownload && <button type="button" className="btn" onClick={() => onClose('redownload')}>{copy.configurationRestoreRedownload}</button>}
      <button type="button" className="btn btn-primary" data-backup-autofocus={canRedownload ? '' : undefined} onClick={() => onClose('restore')}>{restoreLabel}</button>
    </div>
  </BackupDialog>
}

function BackupDialog({ title, onCancel, children }: { title: string; onCancel: () => void; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    element.querySelector<HTMLElement>('[data-backup-autofocus]')?.focus()
    return () => element.close()
  }, [])

  return <dialog ref={dialog} className="dialog settings-backup-dialog" aria-label={title}
    onCancel={(event) => { event.preventDefault(); onCancel() }}>
    <div className="dialog-title">{title}</div>
    {children}
  </dialog>
}

function GeneralPanel({ value, onChange, copy, children }: { value: GeneralDraft; onChange: DraftUpdater<GeneralDraft>; copy: SettingsCopy; children: React.ReactNode }) {
  return (
    <div className="settings-rows settings-general-rows">
      <SettingRow label={copy.language}>
        <SettingsSelect
          label={copy.language}
          value={value.language}
          options={[{ value: 'en', label: copy.english }, { value: 'zh', label: copy.chinese }]}
          onChange={(language) => onChange((draft) => ({ ...draft, language: language as AppSettingsData['language'] }))}
        />
      </SettingRow>
      <SettingRow label={copy.navigationPlayButton} description={copy.navigationPlayButtonDescription}>
        <SegmentedControl
          label={copy.navigationPlayButton}
          options={[
            { value: 'open-player', label: copy.openPlayerAndResume },
            { value: 'toggle-playback', label: copy.togglePlayback }
          ]}
          selected={value.navigationPlayPrimaryAction}
          onSelect={(selected) => onChange((draft) => ({ ...draft, navigationPlayPrimaryAction: selected as AppSettingsData['navigationPlayPrimaryAction'] }))}
        />
      </SettingRow>
      <SettingRow label={copy.performanceHud} description={copy.performanceHudDescription}>
        <SettingsSwitch checked={value.performanceHudEnabled} label={copy.performanceHud} onChange={(checked) => onChange((draft) => ({ ...draft, performanceHudEnabled: checked }))} />
      </SettingRow>
      {children}
    </div>
  )
}

function ProxyPanel({
  value,
  onChange,
  copy,
  showPassword,
  onTogglePassword
}: {
  value: ProxyDraft
  onChange: DraftUpdater<ProxyDraft>
  copy: SettingsCopy
  showPassword: boolean
  onTogglePassword: () => void
}) {
  const field = (key: keyof Pick<ProxyDraft, 'server' | 'port' | 'username' | 'password'>, next: string) => {
    onChange((draft) => ({ ...draft, [key]: next }))
  }

  return (
    <div className="settings-rows settings-proxy-rows">
      <SettingRow label={copy.enableProxy}>
        <SettingsSwitch checked={value.enabled} label={copy.enableProxy} onChange={(checked) => onChange((draft) => ({ ...draft, enabled: checked }))} />
      </SettingRow>
      <SettingRow label={copy.proxyType}>
        <SettingsSelect
          label={copy.proxyType}
          value={value.type}
          options={[{ value: 'http', label: 'HTTP' }, { value: 'https', label: 'HTTPS' }, { value: 'socks5', label: 'SOCKS5' }]}
          onChange={(type) => onChange((draft) => ({ ...draft, type: type as ProxyDraft['type'] }))}
        />
      </SettingRow>
      <SettingRow label={copy.server}>
        <input className="settings-input" aria-label={copy.server} placeholder={copy.serverPlaceholder} value={value.server} onChange={(event) => field('server', event.target.value)} />
      </SettingRow>
      <SettingRow label={copy.port}>
        <input className="settings-input" aria-label={copy.port} inputMode="numeric" placeholder={copy.portPlaceholder} value={value.port} onChange={(event) => field('port', event.target.value.replace(/\D/g, ''))} />
      </SettingRow>
      <SettingRow label={copy.username}>
        <input className="settings-input" aria-label={copy.username} placeholder={copy.optional} value={value.username} onChange={(event) => field('username', event.target.value)} />
      </SettingRow>
      <SettingRow label={copy.password}>
        <div className="settings-password-field">
          <input className="settings-input" aria-label={copy.password} type={showPassword ? 'text' : 'password'} placeholder={copy.optional} value={value.password} onChange={(event) => field('password', event.target.value)} />
          <button type="button" onClick={onTogglePassword} aria-label={showPassword ? copy.hidePassword : copy.showPassword} data-tooltip={showPassword ? copy.hidePassword : copy.showPassword}>
            <Icon name="eye" size={21} />
          </button>
        </div>
      </SettingRow>
      <SettingRow label={copy.bypassLocal} description={copy.bypassLocalDescription}>
        <SettingsSwitch checked={value.bypassLocal} label={copy.bypassLocal} onChange={(checked) => onChange((draft) => ({ ...draft, bypassLocal: checked }))} />
      </SettingRow>
    </div>
  )
}

function AppearancePanel({ change, value, onChange, onSelectTheme, copy }: {
  value: AppearanceDraft
  onChange: DraftUpdater<AppearanceDraft>
  change: (patch:Partial<AppSettingsData>)=>void
  onSelectTheme: (accentIndex: number) => void
  copy: SettingsCopy
}) {
  const { toast, settings } = useRuntime('toast', 'settings')
  const fontSizes: AppSettingsData['fontSize'][] = [12, 13, 14, 15, 16]
  const [fontFamilies, setFontFamilies] = useState<string[]>([])
  const [pickingBackground, setPickingBackground] = useState(false)
  const selectableFontFamilies = useMemo(() => {
    const families = new Map<string, string>()
    for (const font of [value.fontFamily, ...fontFamilies]) {
      const name = font.trim()
      if (name) families.set(name.toLocaleLowerCase(), name)
    }
    return [...families.values()].sort((a, b) => a.localeCompare(b))
  }, [fontFamilies, value.fontFamily])

  useEffect(() => {
    let active = true
    void p<string[]>(I.fontsList).then((families) => {
      if (active) setFontFamilies([...new Set(families)].sort((a, b) => a.localeCompare(b)))
    }).catch(() => {
      if (active) setFontFamilies([])
    })
    return () => { active = false }
  }, [])

  const pickBackground = async () => {
    setPickingBackground(true)
    try {
      const picked = await p<string | null>(I.backgroundsPick)
      if (picked) onChange((draft) => ({ ...draft, backgroundImage: picked, backgroundImageEnabled: true }))
    } catch {
      toast('error', copy.appearanceError)
    } finally {
      setPickingBackground(false)
    }
  }

  return (
    <div className="settings-rows settings-appearance-rows">
      <SettingsGroup title={copy.appearanceThemeGroup}>
        <div className="settings-row theme-row">
          <div className="settings-row-copy">
            <span className="settings-row-label">{copy.colorTheme}</span>
            <small>{copy.colorThemeDescription}</small>
          </div>
          <div className="theme-picker" role="radiogroup" aria-label={copy.colorTheme}>
            {COLOR_THEMES.map(theme => (
              <label key={theme.id} className="theme-choice" style={{
                '--sample-bg': theme.palette.bg0, '--sample-surface': theme.palette.bg3,
                '--sample-start': theme.start, '--sample-end': theme.end
              } as React.CSSProperties}>
                <input type="radio" name="color-theme" checked={settings.accentIndex === theme.index}
                  value={theme.index} onChange={() => onSelectTheme(theme.index)} />
                <span className="theme-landscape" aria-hidden="true">
                  <span className="theme-sun" />
                  <span className="theme-check"><Icon name="check" size={13} strokeWidth={2.6} /></span>
                </span>
                <span>{settings.language === 'zh' ? theme.nameZh : theme.name}</span>
              </label>
            ))}
          </div>
        </div>
        <ThemeOptions change={change}/>
        <SettingRow label={copy.backgroundImage} description={copy.backgroundImageDescription}>
          <div className="settings-background-controls">
            <SettingsSwitch
              checked={value.backgroundImageEnabled}
              label={copy.backgroundImage}
              onChange={(checked) => onChange((draft) => ({ ...draft, backgroundImageEnabled: checked }))}
            />
            <button
              type="button"
              className="settings-button"
              disabled={pickingBackground}
              onClick={() => { void pickBackground() }}
            >
              {copy.chooseBackground}
            </button>
            {value.backgroundImage && (
              <button
                type="button"
                className="settings-button settings-button-ghost"
                onClick={() => onChange((draft) => ({ ...draft, backgroundImage: '', backgroundImageEnabled: false }))}
              >
                {copy.backgroundClear}
              </button>
            )}
          </div>
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title={copy.appearanceTypographyGroup}>
        <SettingRow label={copy.applicationFont} description={copy.applicationFontDescription}>
          <div className="settings-font-picker">
            <FontFamilySelect
              fonts={selectableFontFamilies}
              value={value.fontFamily}
              copy={copy}
              onChange={(fontFamily) => onChange((draft) => ({ ...draft, fontFamily }))}
            />
            <small>{fontFamilies.length ? copy.installedFonts(fontFamilies.length) : copy.loadingFonts}</small>
          </div>
        </SettingRow>
        <SettingRow label={copy.fontSize} description={copy.fontSizeDescription}>
          <SettingsSelect
            label={copy.fontSize}
            value={String(value.fontSize)}
            options={fontSizes.map((size) => ({
              value: String(size), label: `${size} px${size === 13 ? ` (${copy.recommended})` : ''}`,
            }))}
            onChange={(fontSize) => onChange((draft) => ({ ...draft, fontSize: Number(fontSize) as AppSettingsData['fontSize'] }))}
          />
        </SettingRow>
      </SettingsGroup>
    </div>
  )
}

function FontFamilySelect({ fonts, value, onChange, copy }: { fonts: string[]; value: string; onChange: (font: string) => void; copy: SettingsCopy }) {
  return (
    <SettingsSelect
      label={copy.applicationFont}
      value={value}
      options={[
        { value: '', label: copy.systemDefault },
        ...fonts.map((font) => ({
          value: font,
          label: font === 'Space Grotesk Variable' ? `${font} (${copy.recommended})` : font,
          fontFamily: `"${font.replace(/["\\]/g, '\\$&')}"`
        }))
      ]}
      onChange={onChange}
    />
  )
}

function AboutPanel({
  application,
  version,
  platform,
  runtime,
  engine,
  updateStatus,
  checking,
  copy,
  dataRoot,
  dataDirectories,
  onOpenData,
  onCheck,
  onOpenUpdate
}: {
  application: string
  version: string
  platform: string
  runtime: string
  engine: string
  updateStatus: UpdateStatus
  checking: boolean
  copy: SettingsCopy
  dataRoot: string
  dataDirectories: Record<'config' | 'database' | 'security' | 'logs' | 'temp' | 'downloads' | 'backgrounds' | 'diagnostics' | 'runtime', string> | null
  onOpenData: () => void
  onCheck: () => Promise<void>
  onOpenUpdate: () => void
}) {
  const isChecking = checking || updateStatus.status === 'checking'
  const updateMessage = updateStatus.status === 'available'
    ? copy.updateAvailableFor(updateStatus.version ?? '-')
    : updateStatus.status === 'uptodate'
      ? copy.currentVersionIsLatest(updateStatus.version ?? version)
      : updateStatus.status === 'error'
        ? copy.updateCheckFailed
        : copy.updateDescription
  const updateButtonLabel = isChecking
    ? copy.checking
    : updateStatus.status === 'disabled'
      ? copy.checkUpdates
      : updateStatus.status === 'error'
        ? copy.retryUpdate
        : copy.checkAgain
  const rows = [
    [copy.application, application],
    [copy.version, version],
    [copy.platform, platform],
    [copy.runtime, runtime],
    [copy.mediaEngine, engine],
    [copy.applicationLicense, 'MIT']
  ]
  return (
    <div className="settings-about-content">
      <div className="settings-about-summary">
        <div className="settings-about-mark"><img src={bundledAppIconUrl} alt="Aurora Player" className="aurora-icon-animated" /></div>
        <div className="settings-about-list">
          {rows.map(([label, detail]) => (
            <div className="settings-about-row" key={label}>
              <span>{label}</span>
              <strong>{detail}</strong>
            </div>
          ))}
        </div>
      </div>
      <section className={`settings-update-section ${updateStatus.status}`} aria-live="polite">
        <div className="settings-update-copy">
          <span className="settings-update-icon" aria-hidden="true">
            <Icon name={updateStatus.status === 'available' ? 'download' : updateStatus.status === 'error' ? 'alert' : updateStatus.status === 'uptodate' ? 'check' : 'refresh'} size={20} />
          </span>
          <div>
            <h3>{copy.softwareUpdate}</h3>
            <p>{updateMessage}</p>
          </div>
        </div>
        <div className="settings-update-actions">
          <button
            type="button"
            className="settings-button settings-update-button"
            onClick={() => void onCheck()}
            disabled={isChecking}
          >
            <Icon name="refresh" size={17} />
            {updateButtonLabel}
          </button>
          {updateStatus.status === 'available' && (
            <button type="button" className="settings-button settings-button-primary settings-update-button" onClick={onOpenUpdate}>
              <Icon name="download" size={17} />
              {copy.getUpdate}
            </button>
          )}
        </div>
      </section>
      <section className="settings-format-section" aria-labelledby="settings-format-title">
        <div className="settings-format-heading">
          <h3 id="settings-format-title">{copy.supportedFormats}</h3>
          <p>{copy.supportedFormatsDescription}</p>
        </div>
        <div className="settings-format-groups">
          <FormatGroup label={copy.videoFormats} extensions={MEDIA_VIDEO_EXTS} />
          <FormatGroup label={copy.audioFormats} extensions={MEDIA_AUDIO_EXTS} />
        </div>
        <p className="settings-format-note">{copy.embeddedSubtitleSupport}</p>
      </section>
      <section className="settings-data-section" aria-labelledby="settings-data-title">
        <div className="settings-data-heading">
          <div>
            <h3 id="settings-data-title">{copy.dataStorage}</h3>
            <p>{copy.dataStorageDescription}</p>
          </div>
          <button type="button" className="settings-button settings-data-open" onClick={onOpenData} disabled={!dataRoot}>
            <Icon name="folder" size={18} />
            {copy.openDataFolder}
          </button>
        </div>
        <div className="settings-data-root">
          <span>{copy.dataRoot}</span>
          <code data-tooltip={dataRoot}>{dataRoot || '-'}</code>
        </div>
        <div className="settings-data-list">
          {dataDirectories && (Object.keys(copy.dataDirectories) as (keyof typeof copy.dataDirectories)[]).map((key) => (
            <div className="settings-data-row" key={key}>
              <div>
                <strong>{copy.dataDirectories[key][0]}</strong>
                <span>{copy.dataDirectories[key][1]}</span>
              </div>
              <code data-tooltip={dataDirectories[key]}>{`data/${key}`}</code>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}

function formatPlatform(platform?: string, arch?: string): string {
  const platformName = platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : platform || '-'
  return arch ? `${platformName} · ${arch}` : platformName
}

function FormatGroup({ label, extensions }: { label: string; extensions: readonly string[] }) {
  return (
    <div className="settings-format-group">
      <div className="settings-format-group-title">
        <strong>{label}</strong>
        <span>{extensions.length}</span>
      </div>
      <div className="settings-format-list">
        {extensions.map((extension) => <code key={extension}>.{extension.toUpperCase()}</code>)}
      </div>
    </div>
  )
}

function MotionPanel({value,copy,change}:{value:AppSettingsData;copy:SettingsCopy;change:(patch:Partial<AppSettingsData>)=>void}) {
  const quality = useVisualQuality()
  const systemReducedMotion = useSystemReducedMotion()
  const zh = value.language === 'zh'
  const preview = useRef<HTMLDialogElement>(null)
  const [previewing, setPreviewing] = useState(false)
  const previewLabel = zh ? '预览启动动画' : 'Preview intro'
  return <div className="settings-rows">
      <dialog ref={preview} className="startup-preview" aria-label={previewLabel}
        onClose={()=>setPreviewing(false)} onKeyDown={event=>event.stopPropagation()}>
        {previewing && <StartupAnimation enabled ready mode={quality === 'saver' ? 'quick' : value.startupMode}
          accent={value.accentOverride} accentIndex={value.accentIndex} fontFamily={value.fontFamily}
          fontSize={value.fontSize} reducedMotion={systemReducedMotion || value.reducedMotion}
          onFinished={()=>preview.current?.close()}/>}
      </dialog>
      <SettingsGroup title={copy.appearanceMotionGroup}>
        <SettingRow label={copy.quality} hint={value.visualQuality === 'auto'
          ? copy.qualityAuto(copy.qualityNames[quality])
          : copy.qualityHelp[value.visualQuality]}>
          <SettingsSelect
            label={copy.quality}
            value={value.visualQuality}
            options={(['auto', 'high', 'balanced', 'saver'] as const).map(mode => ({
              value: mode, label: copy.qualityNames[mode]
            }))}
            onChange={mode => change({ visualQuality: mode as AppSettingsData['visualQuality'] })}
          />
        </SettingRow>
        <SettingRow label={copy.reduceMotion} hint={systemReducedMotion ? copy.systemMotion : copy.motionHint}>
          <SettingsSwitch checked={value.reducedMotion} label={copy.reduceMotion}
            onChange={checked => change({ reducedMotion: checked })} />
        </SettingRow>
        <SettingRow label={copy.startupAnimation} hint={value.startupAnimationEnabled && (value.reducedMotion || systemReducedMotion) ? copy.staticIntro : copy.startupHint}>
          <div className="tool-line">
            <button type="button" className="settings-button intro-preview-button" aria-label={previewLabel}
              data-tooltip={previewLabel} onClick={()=>{preview.current?.showModal(); setPreviewing(true)}}>
              <Icon name="play" size={14}/>{zh?'预览':'Preview'}
            </button>
            <SettingsSwitch checked={value.startupAnimationEnabled} label={copy.startupAnimation}
              onChange={checked => change({ startupAnimationEnabled: checked })} />
          </div>
        </SettingRow>
        {value.startupAnimationEnabled && <SettingRow label={zh?'启动样式':'Intro style'}>
          <SettingsSelect label={copy.startupAnimation} value={value.startupMode} options={['quick','simple','full'].map((mode,i)=>({value:mode,label:zh?['快速','简洁','完整'][i]:['Quick','Simple','Full'][i]}))} onChange={mode=>change({startupMode:mode as AppSettingsData['startupMode']})}/>
        </SettingRow>}
        <SettingRow label={copy.reduceTransparency} hint={copy.transparencyHint}>
          <SettingsSwitch checked={value.reduceTransparency} label={copy.reduceTransparency}
            onChange={checked => change({ reduceTransparency: checked })} />
        </SettingRow>
      </SettingsGroup>
  </div>
}

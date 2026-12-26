import { runJob, useJobs, cancelJob } from '../core/jobs'
import { VirtualRows } from '../shared/virtualRows'
import { useSystemReducedMotion } from '../core/systemMotion'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LayoutGroup, motion } from 'motion/react'
import { useRuntime, p } from '../core/runtime'
import { I } from '../../shared/channels'
import { Icon, type IconName } from '../core/icons'
import { ResizableWorkspace } from '../shared/resizableWorkspace'
import { useItemRevealAnimation } from '../shared/tabMotion'
import { MediaFilterTabs } from '../shared/mediaFilterTabs'
import { LiquidGlass } from '../shared/liquidGlass'
import type { NavState, RemoteSource, RemoteSourceInput, RemoteEntry } from '../../shared/types'
import { formatBytes, MEDIA_EXTS } from '../../shared/types'
import { DownloadsPage } from './downloads'

const MEDIA_RE = new RegExp(`\\.(${MEDIA_EXTS.join('|')})$`, 'i')

type NetworkProtocol = 'http' | 'webdav' | 'smb' | 'ftp' | 'sftp'
type ProtocolFilter = 'all' | NetworkProtocol
type TestState = { kind: 'success' | 'error'; message: string } | null

const NETWORK_PROTOCOLS: Array<{ key: NetworkProtocol; label: string; port: number; icon: IconName; descriptionKey: string }> = [
  { key: 'http', label: 'HTTP/HTTPS', port: 443, icon: 'link', descriptionKey: 'protocolHttpDescription' },
  { key: 'webdav', label: 'WebDAV', port: 443, icon: 'language', descriptionKey: 'protocolWebdavDescription' },
  { key: 'smb', label: 'SMB', port: 445, icon: 'network', descriptionKey: 'protocolSmbDescription' },
  { key: 'ftp', label: 'FTP/FTPS', port: 21, icon: 'server', descriptionKey: 'protocolFtpDescription' },
  { key: 'sftp', label: 'SFTP', port: 22, icon: 'archive', descriptionKey: 'protocolSftpDescription' }
]

function protocolForSource(source: RemoteSource): NetworkProtocol {
  return source.protocol === 'ftps' ? 'ftp' : source.protocol as NetworkProtocol
}

function protocolInfo(protocol: NetworkProtocol) {
  return NETWORK_PROTOCOLS.find((item) => item.key === protocol) ?? NETWORK_PROTOCOLS[0]
}

function emptySourceInput(protocol: NetworkProtocol): RemoteSourceInput {
  return {
    name: '', protocol, host: '', port: 0, username: '', password: '', basePath: '',
    secure: protocol === 'http' || protocol === 'webdav',
    tlsMode: protocol === 'ftp' ? 'none' : undefined,
    domain: '', authMode: protocol === 'sftp' ? 'password' : undefined,
    privateKeyPath: '', rememberPassword: true, autoReconnect: true
  }
}

function sourceToInput(source: RemoteSource): RemoteSourceInput {
  return {
    name: source.name, protocol: source.protocol, host: source.host, port: source.port,
    username: source.username, password: '', basePath: source.basePath || '',
    secure: source.secure ?? ((source.protocol === 'http' || source.protocol === 'webdav') && source.port !== 80),
    tlsMode: source.protocol === 'ftps' ? source.tlsMode ?? 'explicit' : source.tlsMode ?? 'none',
    domain: source.domain || '', authMode: source.authMode ?? 'password',
    privateKeyPath: source.privateKeyPath || '', rememberPassword: source.hasPassword,
    autoReconnect: source.autoReconnect ?? true
  }
}

function sourceAddress(source: Pick<RemoteSource, 'protocol' | 'host' | 'port' | 'basePath' | 'secure' | 'tlsMode'>): string {
  const scheme = source.protocol === 'http' || source.protocol === 'webdav'
    ? (source.secure === false || source.port === 80 ? 'http' : 'https')
    : source.protocol === 'ftps' || source.tlsMode === 'explicit' || source.tlsMode === 'implicit' ? 'ftps' : source.protocol
  const port = new Set([80, 443, 445, 21, 22, 990]).has(source.port) ? '' : `:${source.port}`
  const path = source.basePath && source.basePath !== '/' ? `/${source.basePath.replace(/^\/+/, '')}` : ''
  return `${scheme}://${source.host}${port}${path}`
}

function fileIcon(name: string, media: boolean): IconName {
  if (!media) return 'file'
  if (/\.(mp3|flac|wav|ogg|m4a|aac|opus|wma)$/i.test(name)) return 'music'
  return 'video'
}

export function RemotePage({ nav }: { nav: NavState }) {
  const { navigate, sources } = useRuntime('navigate', 'sources')
  const tab = nav.remoteTab ?? 'sources'
  if (tab === 'config') {
    const source = nav.sourceId == null ? undefined : sources.find((item) => item.id === nav.sourceId)
    const initialProtocol = nav.remoteProtocol ?? 'http'
    return <NetworkConfigurationPage source={source} initialProtocol={initialProtocol} onClose={() => navigate({ section: 'remote', remoteTab: 'sources' })} />
  }
  if (tab === 'browser') return <BrowserPage sourceId={nav.sourceId} />
  if (tab === 'downloads') return <DownloadsPage networkContext onBack={() => navigate({ section: 'remote', remoteTab: 'sources' })} />
  return <NetworkSourcesPage />
}

function NetworkSourcesPage() {
  const { t, settings, sources, deleteSource, toast, confirm, navigate } = useRuntime('t', 'settings', 'sources', 'deleteSource', 'toast', 'confirm', 'navigate')
  const [filter, setFilter] = useState<ProtocolFilter>('all')
  const systemReducedMotion = useSystemReducedMotion()
  const reduceMotion = settings.reducedMotion || systemReducedMotion
  const contentRef = useRef<HTMLDivElement>(null)
  useItemRevealAnimation(filter, !!reduceMotion, contentRef)
  const visibleSources = useMemo(() => filter === 'all' ? sources : sources.filter((source) => protocolForSource(source) === filter), [filter, sources])

  const addConnection = (protocol: NetworkProtocol = filter === 'all' ? 'http' : filter) => {
    navigate({ section: 'remote', remoteTab: 'config', remoteProtocol: protocol })
  }
  const onDelete = async (source: RemoteSource) => {
    if (!await confirm(t('deleteConfirm'), source.name, { danger: true, confirmLabel: t('delete') })) return
    await deleteSource(source.id)
    toast('success', t('sourceDeletedNotification', { name: source.name }))
  }

  return (
    <main className="network-page network-sources-page library-page library-workspace" aria-label={t('networkMedia')}>
      <header className="prism-page-heading"><h1>{t('networkMedia')}</h1></header>
      <div className="library-files-head library-toolbar">
        <div className="library-organize-row">
          <MediaFilterTabs<ProtocolFilter>
            id="network-source-tab-selection"
            label={t('networkProtocol')}
            value={filter}
            tabs={[
              { value: 'all', label: t('all'), icon: 'grid', count: sources.length },
              ...NETWORK_PROTOCOLS.map(({ key, label, icon }) => ({
                value: key, label, icon,
                count: sources.filter((source) => protocolForSource(source) === key).length,
              })),
            ]}
            reducedMotion={!!reduceMotion}
            onChange={setFilter}
          />
          <div className="library-toolbar-spacer" />
          <div className="library-toolbar-actions" role="group" aria-label={t('networkMedia')}>
            <LiquidGlass pane />
            <button type="button" className="library-action icon" aria-label={t('manageDownloads')} data-tooltip={t('manageDownloads')} onClick={() => navigate({ section: 'remote', remoteTab: 'downloads' })}><Icon name="download" size={17} /></button>
            <button type="button" className="library-action icon" aria-label={t('addConnection')} data-tooltip={t('addConnection')} onClick={() => addConnection()}><Icon name="plus" size={17} /></button>
          </div>
        </div>
      </div>

      <div ref={contentRef} className="network-source-viewport library-file-viewport">
        {visibleSources.length > 0 ? (
          <div className="network-source-grid">
            {visibleSources.map((source) => (
              <NetworkSourceCard
                key={source.id}
                source={source}
                onOpen={() => navigate({ section: 'remote', remoteTab: 'browser', sourceId: source.id })}
                onEdit={() => navigate({ section: 'remote', remoteTab: 'config', sourceId: source.id })}
                onDelete={() => void onDelete(source)}
              />
            ))}
          </div>
        ) : (
          <div className="library-empty library-empty-state network-source-empty" data-item-reveal="empty">
            <span className="library-empty-icon"><Icon name={filter === 'all' ? 'server' : protocolInfo(filter).icon} size={32} /></span>
            <div><strong>{t('noLinksConfigured', { protocol: filter === 'all' ? t('networkMedia') : protocolInfo(filter).label })}</strong><p>{filter === 'all' ? t('addConnectionDescription') : t(protocolInfo(filter).descriptionKey)}</p></div>
            <button type="button" className="library-action primary" onClick={() => addConnection()}><Icon name="plus" size={17} />{t('addConnection')}</button>
          </div>
        )}
      </div>
    </main>
  )
}

function NetworkSourceCard({ source, onOpen, onEdit, onDelete }: { source: RemoteSource; onOpen: () => void; onEdit: () => void; onDelete: () => void }) {
  const { t } = useRuntime('t')
  const info = protocolInfo(protocolForSource(source))
  const address = sourceAddress(source)
  const status = [t('connectionReady'), source.hasPassword ? t('savedCredentials') : t('optionalField'), source.autoReconnect === false ? t('manualReconnect') : t('automaticReconnect')].join(' · ')
  return (
    <article className="network-source-card library-file-card" data-item-reveal={`source:${source.id}`}>
      <button type="button" className="library-file-open" onClick={onOpen} aria-label={`${t('openConnection')}: ${source.name}`}>
        <span className="network-source-art library-file-art" aria-hidden="true">
          <Icon name={info.icon} size={44} />
          <span className="network-source-protocol">{info.label}</span>
          <span className="library-card-play"><Icon name="chevronRight" size={23} /></span>
        </span>
        <span className="library-file-copy">
          <span className="library-file-title" data-tooltip={source.name}>{source.name}</span>
          <span className="library-file-meta" data-tooltip={address}><span className="library-file-meta-primary">{address}</span></span>
          <span className="library-file-meta network-source-status" data-tooltip={status}><Icon name="check" size={12} /><span>{status}</span></span>
        </span>
      </button>
      <div className="library-card-actions">
        <button type="button" data-tooltip={t('editConnection')} aria-label={`${t('editConnection')}: ${source.name}`} onClick={onEdit}><Icon name="edit" size={16} /></button>
        <button type="button" data-tooltip={t('deleteConnection')} aria-label={`${t('deleteConnection')}: ${source.name}`} onClick={onDelete}><Icon name="trash" size={16} /></button>
      </div>
    </article>
  )
}

function NetworkConfigurationPage({ source, initialProtocol, onClose }: { source?: RemoteSource; initialProtocol: NetworkProtocol; onClose: () => void }) {
  const { t, settings, saveSource, testSource, toast } = useRuntime('t', 'settings', 'saveSource', 'testSource', 'toast')
  const systemReducedMotion = useSystemReducedMotion()
  const reduceMotion = settings.reducedMotion || systemReducedMotion
  const [form, setForm] = useState<RemoteSourceInput>(() => source ? sourceToInput(source) : emptySourceInput(initialProtocol))
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [testState, setTestState] = useState<TestState>(null)
  const protocol = form.protocol === 'ftps' ? 'ftp' : form.protocol as NetworkProtocol
  const formRef = useRef<HTMLFormElement>(null)
  useItemRevealAnimation(protocol, !!reduceMotion, formRef)
  const info = protocolInfo(protocol)

  const selectProtocol = (next: NetworkProtocol) => {
    setForm((current) => ({ ...emptySourceInput(next), name: current.name }))
    setErrors({})
    setTestState(null)
    setShowPassword(false)
  }
  const change = (key: keyof RemoteSourceInput, value: string | number | boolean) => {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!current[key]) return current
      const next = { ...current }
      delete next[key]
      return next
    })
    setTestState(null)
  }
  const validate = () => {
    const next: Record<string, string> = {}
    if (!form.name.trim()) next.name = t('requiredField')
    if (!form.host.trim()) next.host = t('requiredField')
    if (form.port && (form.port < 1 || form.port > 65535)) next.port = '1-65535'
    if (protocol === 'smb' && !form.basePath.trim()) next.basePath = t('shareNameRequired')
    if (protocol === 'sftp' && form.authMode === 'privateKey' && !form.privateKeyPath?.trim()) next.privateKeyPath = t('privateKeyPathRequired')
    setErrors(next)
    return Object.keys(next).length === 0
  }
  const onTest = async () => {
    if (!validate()) {
      setTestState({ kind: 'error', message: t('testFailed') })
      return
    }
    setTesting(true)
    setTestState(null)
    try {
      const result = await testSource(form, source?.id)
      if (result?.ok && result.secure === false && form.secure !== false) {
        setForm((current) => ({ ...current, secure: false }))
        setTestState({ kind: 'success', message: t('connectionOkHttpDetected') })
      } else if (result?.ok) {
        setTestState({ kind: 'success', message: t('testSuccessful') })
      } else {
        const message = result?.errorKind ? t(`remoteError.${result.errorKind}`) : result?.error || t('testFailed')
        setTestState({ kind: 'error', message })
      }
    } catch (error) {
      setTestState({ kind: 'error', message: error instanceof Error ? error.message : t('connectionFailed') })
    } finally {
      setTesting(false)
    }
  }
  const onSave = async () => {
    if (!validate()) return
    setSaving(true)
    try {
      if (await saveSource(form, source?.id)) onClose()
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('connectionFailed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="network-page network-v2 network-config-v2" aria-labelledby="network-config-title">
      <header className="network-v2-header network-config-v2-header">
        <div className="network-v2-heading">
          <button type="button" className="network-back-button-v2" onClick={onClose}><Icon name="chevronLeft" size={17} />{t('backToConnections')}</button>
          <h1 id="network-config-title">{source ? t('editNetworkMedia') : t('addNetworkMedia')}</h1>
          <p>{source ? t('editConnectionDescription') : t('addConnectionDescription')}</p>
        </div>
        <span className="network-edit-state">{source ? t('editing') : t('newConnection')}</span>
      </header>

      <div className="network-config-workspace">
        <aside className="network-protocol-rail" aria-label={t('networkProtocol')}>
          <LiquidGlass pane />
          <div className="network-rail-heading">{t('networkProtocol')}</div>
          <LayoutGroup id="network-protocol-selection">
            {NETWORK_PROTOCOLS.map((entry) => (
              <button key={entry.key} type="button" className={protocol === entry.key ? 'active' : ''} aria-pressed={protocol === entry.key} onClick={() => selectProtocol(entry.key)}>
                {protocol === entry.key && (
                  <motion.span
                    className="network-protocol-active-motion"
                    layoutId="network-protocol-active"
                    transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 380, damping: 34, mass: 0.72 }}
                  />
                )}
                <span className="network-protocol-icon"><Icon name={entry.icon} size={19} /></span>
                <span className="network-protocol-copy"><strong>{entry.label}</strong><small>{t('defaultPort', { port: entry.port })}</small></span>
                <Icon name="chevronRight" size={14} />
              </button>
            ))}
          </LayoutGroup>
          <div className="network-protocol-note"><span><Icon name={info.icon} size={18} /></span><p>{t(info.descriptionKey)}</p></div>
        </aside>

        <form
          ref={formRef}
          key={protocol}
          className="network-config-form-v2"
          data-testing={testing ? 'true' : 'false'}
          onSubmit={(event) => { event.preventDefault(); void onSave() }}
        >
          <NetworkFormSection icon="edit" title={t('connectionIdentity')}>
            <NetworkField label={t('connectionName')} required error={errors.name}>
              <input aria-invalid={!!errors.name} value={form.name} onChange={(event) => change('name', event.target.value)} placeholder={t('connectionNamePlaceholder')} />
            </NetworkField>
          </NetworkFormSection>

          <NetworkFormSection icon="server" title={t('serverAndPath')}>
            <div className="network-field-grid network-field-grid-address">
              <NetworkField label={t('serverAddress')} required error={errors.host}>
                <input aria-invalid={!!errors.host} value={form.host} onChange={(event) => updateServerAddress(event.target.value, form, change)} placeholder={t('serverAddressPlaceholder')} />
              </NetworkField>
              <NetworkField label={t('port')} error={errors.port} hint={t('defaultPort', { port: info.port })}>
                <input aria-invalid={!!errors.port} type="number" min={1} max={65535} value={form.port || ''} onChange={(event) => change('port', Number(event.target.value))} placeholder={`${protocol === 'ftp' && form.tlsMode === 'implicit' ? 990 : info.port}`} />
              </NetworkField>
            </div>
            <NetworkField label={protocol === 'smb' ? t('shareName') : t('remotePath')} required={protocol === 'smb'} error={errors.basePath} hint={protocol === 'smb' ? t('shareNameRequired') : t('optionalField')}>
              <input aria-invalid={!!errors.basePath} value={form.basePath} onChange={(event) => change('basePath', event.target.value)} placeholder={protocol === 'smb' ? t('shareNamePlaceholder') : t('remotePathPlaceholder')} />
            </NetworkField>
            {(protocol === 'http' || protocol === 'webdav') && <NetworkOption checked={form.secure !== false} label={protocol === 'webdav' ? t('secureWebDav') : t('useHttps')} helper={protocol === 'webdav' ? t('secureWebDavDescription') : t('useHttpsDescription')} onChange={(checked) => updateSecureTransport(checked, form, change)} />}
            {protocol === 'ftp' && (
              <NetworkField label={t('encryption')}>
                <select value={form.tlsMode ?? 'none'} onChange={(event) => updateTlsMode(event.target.value, form, change)}>
                  <option value="none">{t('ftpUnencrypted')}</option>
                  <option value="explicit">{t('ftpExplicitTls')}</option>
                  <option value="implicit">{t('ftpImplicitTls')}</option>
                </select>
              </NetworkField>
            )}
          </NetworkFormSection>

          <NetworkFormSection icon="archive" title={t('credentialsAndAccess')}>
            {protocol === 'sftp' && (
              <NetworkField label={t('authentication')}>
                <select value={form.authMode ?? 'password'} onChange={(event) => change('authMode', event.target.value)}>
                  <option value="password">{t('passwordAuthentication')}</option>
                  <option value="privateKey">{t('privateKeyAuthentication')}</option>
                </select>
              </NetworkField>
            )}
            <div className="network-field-grid">
              <NetworkField label={t('username')} hint={t('optionalField')}><input value={form.username} onChange={(event) => change('username', event.target.value)} placeholder={t('usernamePlaceholder')} autoComplete="username" /></NetworkField>
              {protocol === 'smb' && <NetworkField label={t('domain')} hint={t('optionalField')}><input value={form.domain || ''} onChange={(event) => change('domain', event.target.value)} placeholder={t('domainPlaceholder')} /></NetworkField>}
            </div>
            {protocol === 'sftp' && form.authMode === 'privateKey' && <NetworkField label={t('privateKeyPath')} required error={errors.privateKeyPath}><input aria-invalid={!!errors.privateKeyPath} value={form.privateKeyPath || ''} onChange={(event) => change('privateKeyPath', event.target.value)} placeholder={t('privateKeyPathPlaceholder')} /></NetworkField>}
            <NetworkField label={protocol === 'sftp' && form.authMode === 'privateKey' ? t('privateKeyPassphrase') : t('password')} hint={source?.hasPassword && !form.password ? t('savedPasswordHint') : t('optionalField')}>
              <span className="network-password-input-v2">
                <input type={showPassword ? 'text' : 'password'} value={form.password} onChange={(event) => change('password', event.target.value)} placeholder={source?.hasPassword && !form.password ? t('savedPasswordPlaceholder') : t('passwordPlaceholder')} autoComplete="new-password" />
                <button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? t('hidePassword') : t('showPassword')}><Icon name="eye" size={18} /></button>
              </span>
            </NetworkField>
          </NetworkFormSection>

          <NetworkFormSection icon="sliders" title={t('connectionBehavior')} compact>
            <div className="network-option-grid-v2">
              <NetworkOption checked={form.rememberPassword !== false} label={t('rememberPassword')} helper={t('storeCredentials')} onChange={(checked) => change('rememberPassword', checked)} />
              <NetworkOption checked={form.autoReconnect !== false} label={t('autoReconnect')} helper={t('reconnectOnPlayback')} onChange={(checked) => change('autoReconnect', checked)} />
            </div>
          </NetworkFormSection>

          {testState && <div className={`network-test-result ${testState.kind}`} role={testState.kind === 'error' ? 'alert' : 'status'}><Icon name={testState.kind === 'success' ? 'check' : 'alert'} size={17} /><span>{testState.message}</span></div>}
          <footer className="network-form-footer-v2" data-item-reveal="footer">
            <button type="button" className="network-cancel-button-v2" onClick={onClose}>{t('cancel')}</button>
            <button type="button" className={`network-test-button-v2 ${testing ? 'testing' : ''}`} disabled={testing || saving} onClick={() => void onTest()}>
              {testing && <span className="network-handshake-signal" aria-hidden="true"><i /><i /><i /></span>}
              <span>{testing ? t('testingConnection') : t('testConnection')}</span>
            </button>
            <button type="submit" className="network-save-button-v2" disabled={testing || saving}>{t('saveConnection')}</button>
          </footer>
          <LiquidGlass pane />
        </form>
      </div>
    </main>
  )
}

function updateSecureTransport(checked: boolean, form: RemoteSourceInput, change: (key: keyof RemoteSourceInput, value: string | number | boolean) => void) {
  change('secure', checked)
  if (form.port === 80 || form.port === 443 || form.port === 0) change('port', checked ? 443 : 80)
}
function updateServerAddress(value: string, form: RemoteSourceInput, change: (key: keyof RemoteSourceInput, value: string | number | boolean) => void) {
  change('host', value)
  const match = value.trim().match(/^(https?):\/\//i)
  if (!match) return
  const secure = match[1].toLowerCase() === 'https'
  change('secure', secure)
  if (form.port === 0 || form.port === 80 || form.port === 443) change('port', secure ? 443 : 80)
}
function updateTlsMode(value: string, form: RemoteSourceInput, change: (key: keyof RemoteSourceInput, value: string | number | boolean) => void) {
  const tlsMode = value as 'none' | 'explicit' | 'implicit'
  change('tlsMode', tlsMode)
  change('protocol', tlsMode === 'none' ? 'ftp' : 'ftps')
  if (form.port === 21 || form.port === 990 || form.port === 0) change('port', tlsMode === 'implicit' ? 990 : 21)
}

function NetworkFormSection({ icon, title, compact = false, children }: { icon: IconName; title: string; compact?: boolean; children: React.ReactNode }) {
  return <section className={`network-form-section-v2 ${compact ? 'compact' : ''}`} data-item-reveal={`section:${icon}`}><header><span><Icon name={icon} size={17} /></span><h2>{title}</h2></header><div className="network-form-section-body">{children}</div></section>
}
function NetworkField({ label, hint, error, required = false, children }: { label: string; hint?: string; error?: string; required?: boolean; children: React.ReactNode }) {
  return <label className={`network-field-v2 ${error ? 'has-error' : ''}`}><span className="network-field-label"><strong>{label}</strong><small>{required ? '*' : hint}</small></span>{children}{error && <span className="network-field-error">{error}</span>}</label>
}
function NetworkOption({ checked, label, helper, onChange }: { checked: boolean; label: string; helper: string; onChange: (checked: boolean) => void }) {
  return <label className="network-option-v2"><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} /><span className="network-switch-v2"><span /></span><span><strong>{label}</strong><small>{helper}</small></span></label>
}

const browserPathMemory = new Map<number, string>()
type CollectedRemoteFile = { path: string; name: string; size: number; relativePath: string }

function BrowserPage({ sourceId }: { sourceId?: number }) {
  const { t, settings, sources, navigate, browseSource, addRemoteMedia, startDownload, toast, playRemoteEntry, confirm } = useRuntime('t', 'settings', 'sources', 'navigate', 'browseSource', 'addRemoteMedia', 'startDownload', 'toast', 'playRemoteEntry', 'confirm')
  const source = sources.find((item) => item.id === sourceId) ?? null
  const [path, setPath] = useState('/')
  const [entries, setEntries] = useState<RemoteEntry[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const systemReducedMotion = useSystemReducedMotion()
  const reduceMotion = settings.reducedMotion || systemReducedMotion
  const fileTableRef = useRef<HTMLDivElement>(null)
  useItemRevealAnimation(JSON.stringify([source?.id, path, query, loading]), !!reduceMotion, fileTableRef)
  const [rootExpanded, setRootExpanded] = useState(true)
  const [expandedTreePaths, setExpandedTreePaths] = useState<Set<string>>(new Set())
  const [treeDirectories, setTreeDirectories] = useState<Map<string, RemoteEntry[]>>(new Map())
  const [treeLoading, setTreeLoading] = useState<Set<string>>(new Set())
  const requestId = useRef(0)
  useEffect(() => {
    const ids = new Set(sources.map((item) => item.id))
    for (const id of browserPathMemory.keys()) {
      if (!ids.has(id)) browserPathMemory.delete(id)
    }
  }, [sources])
  useEffect(() => () => { requestId.current += 1 }, [])
  const dateFormatter = useMemo(() => new Intl.DateTimeFormat(settings?.language === 'zh' ? 'zh-CN' : 'en-US'), [settings?.language])

  const load = useCallback(async (targetPath: string) => {
    if (!source) return
    const currentRequest = ++requestId.current
    setLoading(true)
    setError(null)
    const result = await browseSource(source.id, targetPath)
    if (currentRequest !== requestId.current) return
    setLoading(false)
    if (result == null) {
      setError(t('sourceUnavailable'))
      return
    }
    setEntries(result)
    setPath(targetPath)
    browserPathMemory.set(source.id, targetPath)
    setTreeDirectories((current) => {
      const next = new Map(current)
      next.set(`${source.id}:${targetPath}`, result.filter((entry) => entry.isDirectory))
      return next
    })
    const pathParts = targetPath.split('/').filter(Boolean)
    if (pathParts.length > 1) {
      let ancestor = ''
      setExpandedTreePaths((current) => {
        const next = new Set(current)
        for (const part of pathParts.slice(0, -1)) { ancestor += `/${part}`; next.add(`${source.id}:${ancestor}`) }
        return next
      })
    }
    setSelected(new Set())
    setQuery('')
  }, [browseSource, source, t])

  useEffect(() => {
    requestId.current += 1
    setEntries(null)
    setPath('/')
    setSelected(new Set())
    if (source) {
      setRootExpanded(true)
      const rememberedPath = browserPathMemory.get(source.id) ?? '/'
      void load(rememberedPath)
      if (rememberedPath !== '/') void revealTreePath(source.id, rememberedPath)
    }
  }, [source?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const treeKey = (sourceId: number, targetPath: string) => `${sourceId}:${targetPath}`
  const loadTreeDirectories = useCallback(async (sourceId: number, targetPath: string) => {
    const key = treeKey(sourceId, targetPath)
    if (treeDirectories.has(key) || treeLoading.has(key)) return
    setTreeLoading((current) => new Set(current).add(key))
    const result = await browseSource(sourceId, targetPath)
    setTreeLoading((current) => { const next = new Set(current); next.delete(key); return next })
    if (result == null) return
    setTreeDirectories((current) => {
      const next = new Map(current)
      next.set(key, result.filter((entry) => entry.isDirectory))
      return next
    })
  }, [browseSource, treeDirectories, treeLoading])

  const revealTreePath = async (sourceId: number, targetPath: string) => {
    const parts = targetPath.split('/').filter(Boolean)
    let current = '/'
    await loadTreeDirectories(sourceId, current)
    for (const part of parts) {
      setExpandedTreePaths((paths) => new Set(paths).add(treeKey(sourceId, current)))
      current = current === '/' ? `/${part}` : `${current}/${part}`
      await loadTreeDirectories(sourceId, current)
    }
  }

  const toggleDirectoryTree = (sourceId: number, targetPath: string) => {
    const key = treeKey(sourceId, targetPath)
    const opening = !expandedTreePaths.has(key)
    setExpandedTreePaths((current) => { const next = new Set(current); if (opening) next.add(key); else next.delete(key); return next })
    if (opening) void loadTreeDirectories(sourceId, targetPath)
  }

  const filtered = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase()
    return normalized ? (entries ?? []).filter((entry) => entry.name.toLocaleLowerCase().includes(normalized)) : entries ?? []
  }, [entries, query])
  const dirs = useMemo(() => filtered.filter((entry) => entry.isDirectory), [filtered])
  const files = useMemo(() => filtered.filter((entry) => !entry.isDirectory), [filtered])
  const visibleRows = useMemo(() => [...dirs, ...files], [dirs, files])
  const allFiles = useMemo(() => (entries ?? []).filter((entry) => !entry.isDirectory), [entries])
  const selectedEntries = useMemo(() => filtered.filter((entry) => selected.has(entry.name)), [filtered, selected])
  const selectedDirectories = useMemo(() => selectedEntries.filter((entry) => entry.isDirectory), [selectedEntries])
  const selectedFiles = useMemo(() => selectedEntries.filter((entry) => !entry.isDirectory), [selectedEntries])
  const allSelected = filtered.length > 0 && filtered.every(entry => selected.has(entry.name))
  const selectedMedia = useMemo(() => selectedFiles.filter((entry) => MEDIA_RE.test(entry.name)), [selectedFiles])
  const entryPath = (name: string) => path.endsWith('/') ? path + name : `${path}/${name}`
  const navigatePath = (targetPath: string) => {
    void load(targetPath)
  }
  const enterDir = (directory: RemoteEntry) => navigatePath(entryPath(directory.name))
  const goUp = () => {
    if (path === '/') return
    const parts = path.split('/').filter(Boolean)
    parts.pop()
    navigatePath(parts.length ? `/${parts.join('/')}` : '/')
  }
  const toggleSelect = (name: string) => setSelected((current) => {
    const next = new Set(current)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    return next
  })
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(filtered.map(entry => entry.name)))
  const playBluray = (selection: string, image = false) => {
    if (!source) return
    const name = selection.split('/').filter(Boolean).at(-1) ?? source.name
    return playRemoteEntry(source.id, { path: selection, name, size: 0 }, image ? 'iso' : 'bdmv')
  }
  const blurayAction = (selection: string, image = false) => (
    <button type="button" data-tooltip={t('playRemoteBluray')} aria-label={t('playRemoteBluray')}
      onClick={(event) => { event.stopPropagation(); void playBluray(selection, image) }}><Icon name="play" size={15} /></button>
  )
  const playRemote = async (file: RemoteEntry) => {
    if (!source || !MEDIA_RE.test(file.name)) return
    await playRemoteEntry(source.id, { ...file, path: entryPath(file.name) })
  }
  const processEntries = async (selection: RemoteEntry[], download: boolean) => {
    if (!source || !selection.length) return
    const zh = settings.language === 'zh'
    const title = (download ? t('download') : t('addSelectedToLibrary')) + ' · ' + source.name
    const nested = selection.some(entry=>entry.isDirectory)
    if ((nested || selection.length>1) && !await confirm(title, [
      t('selectedCount',{count:selection.length}),
      nested ? (zh?'包含所选目录中的全部子目录和文件。':'Includes all files in selected folders and subfolders.') : '',
      download ? (zh?'已有文件会保留，同名文件自动编号。':'Existing files will be kept. Name conflicts are numbered.') : ''
    ].filter(Boolean).join('\n'))) return
    if (selection === selectedEntries) setSelected(new Set())
    const summary = await runJob(title, async (job, signal, update, fail) => {
      const pending = selection.map(entry => ({ entry, path: entryPath(entry.name), relative: entry.name }))
      const visited = new Set<string>()
      const batch: CollectedRemoteFile[] = []
      const commit = async () => {
        if (!batch.length || signal.aborted) return
        const rows = batch.splice(0)
        try {
          const added = await addRemoteMedia(source.id, rows, false)
          job.completed += added
          job.skipped += rows.length - added
        } catch (error) { for (const row of rows) fail(row.name+' · '+String(error)) }
      }
      for (let i = 0; i < pending.length && !signal.aborted; i++) {
        const { entry, path, relative } = pending[i]
        if (visited.has(path)) continue
        visited.add(path)
        job.scanned++
        try {
          if (entry.isDirectory) {
            const children = await browseSource(source.id, path)
            if (!children) fail(relative)
            else for (const child of children) {
              if (child.name === '.' || child.name === '..') continue
              pending.push({ entry: child, path: path + '/' + child.name, relative: relative + '/' + child.name })
            }
          } else if (download) {
            const result = await p<'added' | 'duplicate' | 'failed'>(I.downloadEnqueue, source.id, path, relative)
            if (result === 'added') job.completed++
            else if (result === 'duplicate') job.skipped++
            else fail(relative)
          } else if (MEDIA_RE.test(entry.name)) {
            batch.push({ path, relativePath: relative, name: entry.name, size: entry.size })
            if (batch.length >= 100) await commit()
          } else job.skipped++
        } catch (error) { fail(relative + ' · ' + String(error)) }
        update()
      }
      await commit()
    })
    const verb = download ? (zh ? '已入队' : 'Queued') : (zh ? '已导入' : 'Imported')
    toast(summary.failures ? 'error' : summary.completed ? 'success' : 'info',
      [summary.status === 'cancelled' ? (zh ? '已取消' : 'Cancelled') : '', verb + ' ' + summary.completed,
       (zh ? '跳过 ' : 'Skipped ') + summary.skipped, (zh ? '失败 ' : 'Failed ') + summary.failures].filter(Boolean).join(' · '))
  }
  const crumbs = useMemo(() => {
    const result: { label: string; path: string }[] = []
    let current = ''
    for (const part of path.split('/').filter(Boolean)) {
      current += `/${part}`
      result.push({ label: part, path: current })
    }
    return result
  }, [path])

  const renderTreeDirectories = (candidate: RemoteSource, parentPath: string, depth = 0): React.ReactNode => {
    const key = treeKey(candidate.id, parentPath)
    const directories = treeDirectories.get(key)
    if (treeLoading.has(key) && !directories) return <div className="network-tree-loading" style={{ '--tree-indent': `${Math.min(depth * 10, 40)}px` } as React.CSSProperties}>{t('loading')}</div>
    return directories?.map((directory) => {
      const directoryPath = parentPath === '/' ? `/${directory.name}` : `${parentPath}/${directory.name}`
      const directoryKey = treeKey(candidate.id, directoryPath)
      const expanded = expandedTreePaths.has(directoryKey)
      const active = candidate.id === source?.id && path === directoryPath
      return <React.Fragment key={directoryKey}>
        <div className={`network-tree-directory ${active ? 'active' : ''}`} style={{ '--tree-indent': `${Math.min(depth * 10, 40)}px` } as React.CSSProperties}>
          <button type="button" className="network-tree-expand" aria-label={t('expand')} aria-expanded={expanded} onClick={() => toggleDirectoryTree(candidate.id, directoryPath)}><Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={13} /></button>
          <button type="button" className="network-tree-open" onClick={() => navigatePath(directoryPath)}><Icon name="folder" size={16} /><span>{directory.name}</span></button>
        </div>
        {expanded && renderTreeDirectories(candidate, directoryPath, depth + 1)}
      </React.Fragment>
    })
  }

  if (!source) {
    return <main className="network-page network-v2 network-browser-v2"><div className="network-browser-empty"><Icon name="server" size={28} /><h2>{t('sourceUnavailable')}</h2><button type="button" className="network-primary-action" onClick={() => navigate({ section: 'remote', remoteTab: 'sources' })}>{t('backToConnections')}</button></div></main>
  }
  const info = protocolInfo(protocolForSource(source))
  return (
    <main className="network-page network-v2 network-browser-v2" aria-labelledby="network-browser-title">
      <header className="network-browser-header">
        <div className="network-browser-heading">
          <button type="button" className="page-back-button network-toolbar-button network-browser-back" data-tooltip={t('backToConnections')} aria-label={t('backToConnections')} onClick={() => navigate({ section: 'remote', remoteTab: 'sources' })}><Icon name="chevronLeft" size={19} /></button>
          <div className="network-browser-source">
            <span><Icon name={info.icon} size={21} /></span>
            <div>
              <div className="network-browser-source-title"><h1 id="network-browser-title" data-tooltip={source.name}>{source.name}</h1><span className="network-browser-protocol">{info.label}</span></div>
              <p data-tooltip={sourceAddress(source)}>{sourceAddress(source)}</p>
            </div>
          </div>
        </div>
        <button type="button" className="network-secondary-action" onClick={() => navigate({ section: 'remote', remoteTab: 'config', sourceId: source.id })}><Icon name="edit" size={16} />{t('editSettings')}</button>
      </header>

      <ResizableWorkspace label={t('resizeBrowserPanels')} sidebar={(
        <aside className="network-source-tree" aria-label={t('directoryStructure')}>
          <LiquidGlass pane />
          <div className="network-tree-caption"><Icon name="folder" size={15} />{t('directoryStructure')}</div>
          <div className="network-source-tree-scroll">
            <div className={`network-source-tree-link ${path === '/' ? 'active' : ''}`}>
              <div className="network-source-tree-link-row">
                <button type="button" className="network-tree-expand" aria-label={t('expand')} aria-expanded={rootExpanded} onClick={() => setRootExpanded((expanded) => !expanded)}><Icon name={rootExpanded ? 'chevronDown' : 'chevronRight'} size={13} /></button>
                <button type="button" className="network-tree-open" onClick={() => navigatePath('/')} data-tooltip={source.name} aria-current={path === '/' ? 'location' : undefined}><Icon name={info.icon} size={16} /><span>{source.name}</span></button>
              </div>
              {rootExpanded && <div className="network-source-current-path">{renderTreeDirectories(source, '/', 0)}</div>}
            </div>
          </div>
        </aside>
      )}>

      <section className="network-browser-shell" aria-label={t('remotePath')} aria-busy={loading}>
        <LiquidGlass pane />
        <div className="network-browser-toolbar">
          <div className="network-browser-location">
            <nav key={`${source.id}:${path}`} className="network-breadcrumbs" aria-label={t('remotePath')} ref={showCurrentBreadcrumb}>
              <button type="button" className="network-breadcrumb-root" aria-current={path === '/' ? 'location' : undefined} onClick={() => navigatePath('/')}><Icon name={info.icon} size={15} /><span>{source.name}</span></button>
              {crumbs.map((crumb, index) => (
                <React.Fragment key={crumb.path}>
                  <Icon name="chevronRight" size={12} />
                  <button type="button" data-tooltip={crumb.label} aria-current={index === crumbs.length - 1 ? 'location' : undefined} onClick={() => navigatePath(crumb.path)}><span>{crumb.label}</span></button>
                </React.Fragment>
              ))}
            </nav>
            <div className="network-browser-location-actions">
              <button type="button" className="network-toolbar-button" disabled={path === '/'} data-tooltip={t('up')} aria-label={t('up')} onClick={goUp}><Icon name="up" size={16} /></button>
              <button type="button" className={`network-toolbar-button ${loading ? 'is-loading' : ''}`} data-tooltip={t('refresh')} aria-label={t('refresh')} onClick={() => void load(path)}><Icon name="refresh" size={16} /></button>
            </div>
          </div>
          <label className="network-browser-search"><Icon name="search" size={16} /><input type="search" aria-label={t('browserSearchPlaceholder')} value={query} onChange={(event) => { setQuery(event.target.value); setSelected(new Set()); fileTableRef.current?.scrollTo(0, 0) }} placeholder={t('browserSearchPlaceholder')} /></label>
        </div>
        <div className="network-browser-summary">
          <BatchStatus />
          <span>{t('foldersCount', { count: (entries?.length ?? 0) - allFiles.length })}</span>
          <span>{t('filesCount', { count: allFiles.length })}</span>
          <button type="button" aria-pressed={allSelected} disabled={!filtered.length || loading || !!error} onClick={toggleAll}><Icon name={allSelected ? 'check' : 'plus'} size={14} />{t(allSelected ? 'deselectAll' : 'selectAll')}</button>
        </div>

        <div ref={fileTableRef} key={`${source.id}:${path}`} className="network-file-table">
          <div className="network-file-head"><span>{t('nameColumn')}</span><span>{t('sizeColumn')}</span><span>{t('modifiedColumn')}</span><span /></div>
          {loading && <NetworkBrowserSkeleton />}
          {!loading && error && (
            <div className="network-browser-error" role="alert">
              <span><Icon name="alert" size={22} /></span><div><strong>{error}</strong><p>{t('browserConnectionHint')}</p></div>
              <div className="network-browser-error-actions">
              <button type="button" className="network-secondary-action" onClick={() => void load(path)}>{t('retryConnection')}</button>
              <button type="button" className="network-quiet-action" onClick={() => navigate({ section: 'remote', remoteTab: 'config', sourceId: source.id })}>{t('editSettings')}</button>
              </div>
            </div>
          )}
          {!loading && !error && <VirtualRows items={visibleRows} viewport={fileTableRef} height={54} rowKey={row => row.name}>{file => {
            const directory = file
            if (directory.isDirectory) return (
            <div key={`d-${directory.name}`} data-item-reveal={`directory:${directory.name}`} className={`network-file-row directory ${selected.has(directory.name) ? 'selected' : ''}`} onClick={() => enterDir(directory)}>
              <span className="network-file-name"><button type="button" className="network-file-check" role="checkbox" aria-checked={selected.has(directory.name)} aria-label={`${t('selectItem')}: ${directory.name}`} onClick={(event) => { event.stopPropagation(); toggleSelect(directory.name) }} onDoubleClick={(event) => event.stopPropagation()}>{selected.has(directory.name) && <Icon name="check" size={11} />}</button><span className="network-file-icon"><Icon name="folder" size={20} /></span><strong data-tooltip={directory.name}>{directory.name}</strong></span><span>—</span><span>{directory.modifiedAt ? dateFormatter.format(new Date(directory.modifiedAt)) : '—'}</span>
              <span className="network-file-actions">
                {/^bdmv$/i.test(directory.name) ? blurayAction(entryPath(directory.name)) : (
                  <button type="button" data-tooltip={t('addDirectoryToLibrary')} aria-label={t('addDirectoryToLibrary')} onClick={(event) => { event.stopPropagation(); void processEntries([directory], false) }}><Icon name="library" size={15} /></button>
                )}
                <button type="button" data-tooltip={t('downloadDirectory')} aria-label={t('downloadDirectory')} onClick={(event) => { event.stopPropagation(); void processEntries([directory], true) }}><Icon name="download" size={15} /></button>
                <button type="button" data-tooltip={t('open')} aria-label={t('open')} onClick={(event) => { event.stopPropagation(); enterDir(directory) }}><Icon name="chevronRight" size={16} /></button>
              </span>
            </div>
            )
            const media = MEDIA_RE.test(file.name)
            const discIndex = /^index\.bdmv$/i.test(file.name)
            const discImage = /\.iso$/i.test(file.name)
            const disc = discIndex || discImage
            const checked = selected.has(file.name)
            return (
              <div key={`f-${file.name}`} data-item-reveal={`file:${file.name}`} className={`network-file-row ${media || disc ? 'media-file' : ''} ${checked ? 'selected' : ''}`} onDoubleClick={() => void (disc ? playBluray(discImage ? entryPath(file.name) : path, discImage) : playRemote(file))}>
                <span className="network-file-name">
                  <button type="button" className="network-file-check" role="checkbox" aria-checked={checked} aria-label={`${t('selectItem')}: ${file.name}`} onClick={(event) => { event.stopPropagation(); toggleSelect(file.name) }} onDoubleClick={(event) => event.stopPropagation()}>{checked && <Icon name="check" size={11} />}</button>
                  <span className="network-file-icon"><Icon name={disc ? 'disc' : fileIcon(file.name, media)} size={18} /></span><strong data-tooltip={file.name}>{file.name}</strong>
                </span>
                <span>{formatBytes(file.size)}</span><span>{file.modifiedAt ? dateFormatter.format(new Date(file.modifiedAt)) : '-'}</span>
                <span className="network-file-actions">
                  {discIndex && blurayAction(path)}
                  {discImage && blurayAction(entryPath(file.name), true)}
                  {media && <button type="button" data-tooltip={t('play')} aria-label={t('play')} onClick={(event) => { event.stopPropagation(); void playRemote(file) }}><Icon name="play" size={15} /></button>}
                  <button type="button" data-tooltip={t('download')} aria-label={t('download')} onClick={(event) => { event.stopPropagation(); void startDownload(source.id, entryPath(file.name)) }}><Icon name="download" size={15} /></button>
                </span>
              </div>
            )
          }}</VirtualRows>}
          {!loading && !error && entries?.length === 0 && <div className="network-file-empty"><Icon name="folder" size={24} /><strong>{t('emptySource')}</strong></div>}
          {!loading && !error && entries && entries.length > 0 && filtered.length === 0 && <div className="network-file-empty"><Icon name="search" size={24} /><strong>{t('noFolderMatches')}</strong></div>}
        </div>
      {selectedEntries.length > 0 && (
        <div className="network-selection-bar">
          <LiquidGlass pane />
          <span><Icon name="check" size={15} />{t('selectedCount', { count: selectedEntries.length })}</span>
          <button type="button" className="network-quiet-action" onClick={() => setSelected(new Set())}>{t('cancel')}</button>
          <button type="button" className="network-secondary-action" disabled={selectedMedia.length === 0 && selectedDirectories.length === 0} onClick={() => void processEntries(selectedEntries, false)}><Icon name="library" size={16} />{t('addSelectedToLibrary')}</button>
          <button type="button" className="network-primary-action" onClick={() => void processEntries(selectedEntries, true)}><Icon name="download" size={16} />{t('downloadSelected')}</button>
        </div>
      )}
      </section>
      </ResizableWorkspace>
    </main>
  )
}

function NetworkBrowserSkeleton() {
  return <div className="network-browser-skeleton" aria-hidden>{[0, 1, 2, 3, 4].map((item) => <div key={item}><span /><span /><span /></div>)}</div>
}

function showCurrentBreadcrumb(element: HTMLElement | null) {
  if (element) element.scrollLeft = element.scrollWidth
}

function BatchStatus() {
  const {t}=useRuntime('t')
  const jobs=useJobs()
  return <>{jobs.filter(job=>job.status==='running').map(job=>
    <button key={job.id} type="button" data-tooltip={job.title} onClick={()=>cancelJob(job.id)}>
      {job.completed} / {job.scanned} · {t('cancel')}
    </button>
  )}</>
}

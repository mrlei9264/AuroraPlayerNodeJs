import { PageBackButton } from '../shared/pageBackButton'
import { VirtualRows } from '../shared/virtualRows'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useRuntime } from '../core/runtime'
import { EmptyState } from '../shared/ui'
import { Icon } from '../core/icons'
import type { DownloadTask } from '../../shared/types'
import { DOWNLOAD_FILE_NOT_IN_BACKUP, formatBytes, formatBps } from '../../shared/types'
import { FloatingMenu } from '../shared/floatingMenu'
import { createPortal } from 'react-dom'
import { glassOverlayRoot, LiquidGlass } from '../shared/liquidGlass'

const STATUS_LABEL: Record<DownloadTask['status'], { labelKey: string; kind: 'info' | 'success' | 'danger' | 'warning' }> = {
  queued: { labelKey: 'queued', kind: 'info' },
  running: { labelKey: 'downloading', kind: 'info' },
  paused: { labelKey: 'paused', kind: 'warning' },
  completed: { labelKey: 'downloadCompleted', kind: 'success' },
  cancelled: { labelKey: 'downloadCancelled', kind: 'warning' },
  error: { labelKey: 'downloadError', kind: 'danger' }
}

type DownloadFilter = 'all' | 'running' | 'completed' | 'error'
let lastDownloadFilter: DownloadFilter = 'all'

export function DownloadsPage({ networkContext = false, onBack }: { networkContext?: boolean; onBack?: () => void } = {}) {
  const { t, toast, downloads, downloadOptions, updateDownloadOptions, pauseDownload, resumeDownload, removeDownload, retryDownload, openDownloadFolder, playDownloaded } = useRuntime('t', 'toast', 'downloads', 'downloadOptions', 'updateDownloadOptions', 'pauseDownload', 'resumeDownload', 'removeDownload', 'retryDownload', 'openDownloadFolder', 'playDownloaded')
  const [filter, setFilter] = useState(lastDownloadFilter)
  const [deleteTarget, setDeleteTarget] = useState<DownloadTask | null>(null)
  const [deleteLocalFile, setDeleteLocalFile] = useState(false)
  const [threadMenuOpen, setThreadMenuOpen] = useState(false)
  const [speedDraft, setSpeedDraft] = useState(String(downloadOptions.speedLimitMbps))
  const threadMenuRef = useRef<HTMLDivElement>(null)

  useEffect(() => setSpeedDraft(String(downloadOptions.speedLimitMbps)), [downloadOptions.speedLimitMbps])
  const commitSpeedLimit = () => {
    const next = Math.max(0, Number(speedDraft) || 0)
    setSpeedDraft(String(next))
    void updateDownloadOptions({ speedLimitMbps: next }).catch(error=>{
      setSpeedDraft(String(downloadOptions.speedLimitMbps))
      toast('error',String(error))
    })
  }

  const tasks = useMemo(() => {
    let list = downloads
    if (filter === 'running') list = list.filter((d) => d.status === 'running' || d.status === 'queued' || d.status === 'paused')
    if (filter === 'completed') list = list.filter((d) => d.status === 'completed')
    if (filter === 'error') list = list.filter((d) => d.status === 'error' || d.status === 'cancelled')
    return list
  }, [downloads, filter])

  const requestDelete = (task: DownloadTask) => {
    setDeleteLocalFile(false)
    setDeleteTarget(task)
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    const task = deleteTarget
    setDeleteTarget(null)
    await removeDownload(task.id, deleteLocalFile)
  }

  const content = (
    <>
      <div className={networkContext ? 'network-download-filters' : 'row gap-8'}>
        {[
          { key: 'all' as const, label: t('all') },
          { key: 'running' as const, label: t('downloading') },
          { key: 'completed' as const, label: t('downloadComplete') },
          { key: 'error' as const, label: t('downloadFailed') }
        ].map((opt) => (
          <button
            key={opt.key}
            className={networkContext ? (filter === opt.key ? 'active' : '') : `chip ${filter === opt.key ? 'active' : ''}`}
            onClick={() => {
              lastDownloadFilter = opt.key
              setFilter(opt.key)
            }}
          >
            {opt.label}
          </button>
        ))}
        <div className="network-download-controls">
          <div className="download-thread-select" ref={threadMenuRef} data-open={threadMenuOpen ? 'true' : 'false'}>
            <span>{t('downloadThreads')}</span>
            <button type="button" className="download-thread-trigger" aria-haspopup="listbox" aria-expanded={threadMenuOpen} onClick={() => setThreadMenuOpen((open) => !open)}>
              <strong>{downloadOptions.threadCount}</strong><Icon name={threadMenuOpen ? 'chevronUp' : 'chevronDown'} size={13} />
            </button>
            <FloatingMenu
              open={threadMenuOpen}
              anchorRef={threadMenuRef}
              onClose={() => setThreadMenuOpen(false)}
              className="download-thread-menu"
              role="listbox"
              ariaLabel={t('downloadThreads')}
              align="end"
              width={90}
            >
                {[1, 2, 4, 8].map((count) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={downloadOptions.threadCount === count}
                    className={downloadOptions.threadCount === count ? 'selected' : ''}
                    key={count}
                    onClick={() => { setThreadMenuOpen(false); void updateDownloadOptions({ threadCount: count }).catch(error=>toast('error',String(error))) }}
                  >
                    <span>{count}</span>{downloadOptions.threadCount === count && <Icon name="check" size={14} />}
                  </button>
                ))}
            </FloatingMenu>
          </div>
          <label className="download-speed-control"><span>{t('downloadSpeedLimit')}</span><input type="number" min="0" step="0.5" value={speedDraft} onChange={(event) => setSpeedDraft(event.target.value)} onBlur={commitSpeedLimit} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /><small>MB/s</small></label>
        </div>
      </div>

      {tasks.length === 0 ? (
        <EmptyState icon="download" title={t('noDownloads')} />
      ) : (
        <VirtualRows items={tasks} rowKey={task => task.id} height={86}>{task => {
          const st = STATUS_LABEL[task.status]
          const needsDownload = task.error === DOWNLOAD_FILE_NOT_IN_BACKUP
          const resumeLabel = t(needsDownload ? 'redownload' : 'resumeDownload')
          const pct = task.bytesTotal > 0 ? Math.min(100, (task.bytesDone / task.bytesTotal) * 100) : 0
          return (
            <div
              key={task.id}
              className={`dl-row ${task.bytesTotal > 0 ? 'has-progress' : ''} download-${task.status} ${networkContext ? 'network-download-row' : ''}`}
              style={{ '--download-progress': `${pct}%` } as React.CSSProperties}
              role={task.status === 'completed' ? 'button' : undefined}
              tabIndex={task.status === 'completed' ? 0 : undefined}
              onClick={(event) => {
                if (task.status === 'completed' && !(event.target as HTMLElement).closest('button')) void playDownloaded(task.id)
              }}
              onKeyDown={(event) => {
                if (event.target === event.currentTarget && task.status === 'completed' && (event.key === 'Enter' || event.key === ' ')) {
                  event.preventDefault()
                  void playDownloaded(task.id)
                }
              }}
            >
              <div className={`dl-icon ${st.kind}`}>
                <Icon name={st.kind === 'success' ? 'check' : task.status === 'paused' ? 'pause' : 'download'} size={18} />
              </div>
              <div className="dl-main">
                <div className="dl-title-line">
                  <div className="dl-name">{task.fileName}</div>
                  <strong className="dl-percent">{task.bytesTotal > 0 ? `${Math.round(pct)}%` : '--'}</strong>
                </div>
                <div className="dl-meta">
                  {task.sourceName} / {formatBytes(task.bytesDone)} / {formatBytes(task.bytesTotal)}
                  {task.status === 'running' && ` / ${formatBps(task.speedBps)}`}
                  {` / ${task.threadCount} ${t('threads')}`}
                  {task.speedLimitMbps > 0 && ` / ${t('limitedTo')} ${task.speedLimitMbps} MB/s`}
                  {task.error && ` / ${needsDownload ? t('downloadFileNotInBackup') : task.error}`}
                </div>
              </div>
              <span className={`badge ${st.kind}`}>
                {t(st.labelKey)}
              </span>
              <div className="dl-actions">
                {task.status === 'completed' && (
                  <button className="btn-icon" data-tooltip={t('openFolder')} aria-label={t('openFolder')} onClick={() => void openDownloadFolder(task.id)}>
                    <Icon name="folder" size={16} />
                  </button>
                )}
                {(task.status === 'error' || task.status === 'cancelled') && (
                  <button className="btn-icon" data-tooltip={t('retry')} aria-label={t('retry')} onClick={() => void retryDownload(task.id)}>
                    <Icon name="refresh" size={16} />
                  </button>
                )}
                {(task.status === 'running' || task.status === 'queued') && (
                  <button className="btn-icon" data-tooltip={t('pauseDownload')} aria-label={t('pauseDownload')} onClick={() => void pauseDownload(task.id)}>
                    <Icon name="pause" size={16} />
                  </button>
                )}
                {task.status === 'paused' && (
                  <button className="btn-icon" data-tooltip={resumeLabel} aria-label={resumeLabel} onClick={() => void resumeDownload(task.id)}>
                    <Icon name="play" size={16} />
                  </button>
                )}
                <button className="btn-icon dl-delete-button" data-tooltip={t('deleteDownloadRecord')} aria-label={t('deleteDownloadRecord')} onClick={() => requestDelete(task)}>
                  <Icon name="trash" size={16} />
                </button>
              </div>
            </div>
          )
        }}</VirtualRows>
      )}
    </>
  )

  const deleteDialog = deleteTarget && createPortal(
    <div className="dialog-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setDeleteTarget(null) }}>
      <div className="dialog download-delete-dialog" role="dialog" aria-modal="true" aria-labelledby="download-delete-title">
        <LiquidGlass pane />
        <div id="download-delete-title" className="dialog-title">{t('deleteDownloadRecord')}</div>
        <div className="dialog-message">{t('deleteDownloadRecordMessage', { name: deleteTarget.fileName })}</div>
        <label className="download-delete-local-option">
          <input type="checkbox" checked={deleteLocalFile} onChange={(event) => setDeleteLocalFile(event.target.checked)} />
          <span className="download-delete-checkbox"><Icon name="check" size={14} /></span>
          <span><strong>{t('deleteLocalFile')}</strong><small>{t('deleteLocalFileHint')}</small></span>
        </label>
        <div className="dialog-actions">
          <button className="btn" onClick={() => setDeleteTarget(null)}>{t('cancel')}</button>
          <button className="btn btn-danger" onClick={() => void confirmDelete()}>{t('delete')}</button>
        </div>
      </div>
    </div>,
    glassOverlayRoot()
  )

  if (!networkContext) return <><div className="col gap-12" style={{ maxWidth: 860 }}>{content}</div>{deleteDialog}</>

  return (
    <main className="network-page network-v2 network-download-page" aria-label={t('downloads')}>
      {onBack && <header className="network-v2-header">
        <PageBackButton label={t('backToConnections')} onBack={onBack}/>
      </header>}
      <section className="network-download-shell liquid-surface"><LiquidGlass pane />{content}</section>
      {deleteDialog}
    </main>
  )
}

import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { LiquidGlass } from '../shared/liquidGlass'
import { useRuntime } from '../core/runtime'
import { Icon, type IconName } from '../core/icons'
import { I } from '../../shared/channels'
import type { LocalImportResult, MediaItem, NavState, Section } from '../../shared/types'
import { coverUrl } from '../core/player'
import { displayMediaTitle, formatTime } from '../../shared/types'
import { ProgressSlider } from '../controls/controls'
import type { AppSettingsData } from '../../main/system/settings-types'
import bundledAppIconUrl from '../assets/icon/app_icon.png'

export function WindowChrome() {
  const { t, win, windowMinimize, windowMaximizeToggle, windowClose, settings, appIconUrl } = useRuntime()

  const reducedMotion = settings?.reducedMotion ?? false

  return (
    <motion.div
      className="titlebar"
      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -8 }}
      transition={reducedMotion ? { duration: 0.08 } : { duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className="tb-drag-strip" aria-hidden="true" />
      <div className="tb-brand">
        <img className="logo" src={appIconUrl ?? bundledAppIconUrl} alt="Aurora Player" />
        <span>Aurora Player</span>
      </div>
      <div className="tb-controls">
        <motion.button className="tb-btn minimize window-control-button" whileTap={{ scale: 0.92 }} data-tooltip={t('minimize')} aria-label={t('minimize')} onClick={windowMinimize}>
          <Icon name="minimize" size={15} />
        </motion.button>
        <motion.button className="tb-btn maximize window-control-button" whileTap={{ scale: 0.92 }} data-tooltip={win.maximized ? t('restore') : t('maximize')} aria-label={win.maximized ? t('restore') : t('maximize')} onClick={() => void windowMaximizeToggle()}>
          <Icon name={win.maximized ? 'restore' : 'maximize'} size={14} />
        </motion.button>
        <motion.button className="tb-btn close window-control-button" whileTap={{ scale: 0.92 }} data-tooltip={t('close')} aria-label={t('close')} onClick={windowClose}>
          <Icon name="close" size={16} />
        </motion.button>
        <LiquidGlass pane />
      </div>
    </motion.div>
  )
}

const NAV_SECTIONS: { section: Section; icon: IconName; key: string }[] = [
  { section: 'home', icon: 'home', key: 'home' },
  { section: 'library', icon: 'library', key: 'library' },
  { section: 'remote', icon: 'cast', key: 'remote' },
  { section: 'settings', icon: 'settings', key: 'settings' },
]

export function NavigationDock() {
  const { t, nav, navigate, settings } = useRuntime()
  const reducedMotion = settings?.reducedMotion ?? false
  return (
    <motion.div
      className="aurora-dock"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reducedMotion ? 0 : 0.18 }}
    >
      <nav className="aurora-nav liquid-surface" aria-label={t('navigation')}>
        <LiquidGlass />
        {NAV_SECTIONS.map(({ section, icon, key }) => {
          const active = nav.section === section
          const label = t(section === 'library' ? 'libraryTitle' : section === 'remote' ? 'networkMedia' : key)
          return (
            <button
              type="button"
              key={section}
              data-section={section}
              aria-current={active ? 'page' : undefined}
              onClick={() => navigate({ section })}
            >
              {active && (
                <motion.span
                  className="aurora-nav-selection"
                  layoutId={reducedMotion ? undefined : 'aurora-navigation-selection'}
                  transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                  aria-hidden="true"
                />
              )}
              <Icon name={icon} size={22} strokeWidth={1.8} />
              <span>{label}</span>
            </button>
          )
        })}
      </nav>
      <HomePlaybackStatus />
    </motion.div>
  )
}

function HomePlaybackStatus() {
  const { t, session, library, play, togglePlayPause, navigate, settings } = useRuntime()
  const previewItem = useMemo(() => {
    let best: MediaItem | null = null
    for (const entry of library) {
      if (entry.isImage || !entry.sourceAvailable) continue
      if (!best || entry.lastPlayedAt > best.lastPlayedAt || (entry.lastPlayedAt === best.lastPlayedAt && entry.addedAt > best.addedAt)) best = entry
    }
    return best
  }, [library])
  const idle = session.idle || session.mediaId == null
  const stateLabel = idle ? t('play') : session.paused ? t('paused') : t('playing')
  const primaryAction = settings?.navigationPlayPrimaryAction ?? 'open-player'

  const toggle = () => {
    if (idle) {
      if (previewItem) void play([previewItem.id], 0)
      return
    }
    togglePlayPause()
  }

  const openPlayer = () => {
    if (idle) {
      if (previewItem) void play([previewItem.id], 0)
      return
    }
    navigate({ section: 'player' })
  }

  const runAction = (action: AppSettingsData['navigationPlayPrimaryAction']) => {
    if (action === 'open-player') openPlayer()
    else toggle()
  }

  const secondaryAction = primaryAction === 'open-player' ? 'toggle-playback' : 'open-player'
  const primaryLabel = primaryAction === 'open-player'
    ? (idle ? t('play') : stateLabel)
    : (idle || session.paused ? t('play') : t('pause'))
  const primaryIcon: IconName = primaryAction === 'open-player' && !idle
    ? (session.kind === 'audio' ? 'music' : 'video')
    : (idle || session.paused ? 'play' : 'pause')
  const primaryTitle = primaryAction === 'open-player' ? t('openPlayer') : (idle || session.paused ? t('play') : t('pause'))
  const secondaryTitle = secondaryAction === 'open-player' ? t('openPlayer') : (idle || session.paused ? t('play') : t('pause'))

  const reducedMotion = settings?.reducedMotion ?? false

  return (
    <motion.div
      layout={!reducedMotion}
      className="home-playback-status liquid-surface"
      data-playback-state={idle ? 'idle' : session.paused ? 'paused' : 'playing'}
      data-primary-action={primaryAction}
    >
      <LiquidGlass />
      <motion.button
        type="button"
        className="home-playback-toggle"
        onClick={() => runAction(primaryAction)}
        onContextMenu={(event) => {
          event.preventDefault()
          runAction(secondaryAction)
        }}
        disabled={idle && !previewItem}
        data-tooltip={`${primaryTitle}; ${t('rightClick')}: ${secondaryTitle}`}
        aria-label={`${stateLabel}. ${primaryTitle}. ${t('rightClick')}: ${secondaryTitle}`}
        whileTap={{ scale: 0.96 }}
      >
        <span className="home-playback-icon">
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={primaryIcon} className="home-playback-icon-motion" initial={{ opacity: 0, scale: 0.82 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.82 }} transition={{ duration: reducedMotion ? 0.06 : 0.14 }}>
              <Icon name={primaryIcon} size={19} style={{ marginLeft: primaryIcon === 'play' ? 2 : 0 }} />
            </motion.span>
          </AnimatePresence>
        </span>
        <span className="home-playback-label">{primaryLabel}</span>
      </motion.button>
    </motion.div>
  )
}

export function DialogHost() {
  const { dialog, closeDialog } = useRuntime()
  if (!dialog) return null
  return <DialogContent dialog={dialog} onClose={closeDialog} />
}

function DialogContent({ dialog, onClose }: { dialog: NonNullable<ReturnType<typeof useRuntime>['dialog']>; onClose: (v: boolean | string | null) => void }) {
  const { t } = useRuntime()
  const [value, setValue] = useState(dialog.defaultValue ?? '')
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  if (dialog.type === 'prompt') {
    return (
      <div className="dialog-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(null) }}>
        <div className="dialog">
          <LiquidGlass pane />
          <div className="dialog-title">{dialog.title}</div>
          {dialog.message && <div className="dialog-message">{dialog.message}</div>}
          <input ref={inputRef} className="input" value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') onClose(value); if (e.key === 'Escape') onClose(null) }} />
          <div className="dialog-actions">
            <button className="btn" onClick={() => onClose(null)}>{dialog.cancelLabel ?? t('cancel')}</button>
            <button className="btn btn-primary" onClick={() => onClose(value)}>{dialog.confirmLabel ?? t('create')}</button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="dialog-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(false) }}>
      <div className="dialog">
        <LiquidGlass pane />
        <div className="dialog-title">{dialog.title}</div>
        {dialog.message && <div className="dialog-message">{dialog.message}</div>}
        <div className="dialog-actions">
          <button className="btn" onClick={() => onClose(false)}>{dialog.cancelLabel ?? t('cancel')}</button>
          <button className={`btn ${dialog.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => onClose(true)}>
            {dialog.confirmLabel ?? t('confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}

export function CtxMenuHost() {
  const { ctxMenu, closeCtxMenu } = useRuntime()
  useEffect(() => {
    if (!ctxMenu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeCtxMenu() }
    const onClick = (e: Event) => {
      const el = e.target as HTMLElement
      if (el.closest('.ctx-menu')) return
      closeCtxMenu()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('click', onClick, true)
    window.addEventListener('blur', onClick)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('click', onClick, true)
      window.removeEventListener('blur', onClick)
    }
  }, [ctxMenu, closeCtxMenu])

  if (!ctxMenu) return null
  const estimatedHeight = ctxMenu.items.reduce((height, item) => height + (item.divider ? 11 : 40), 10)
  const x = Math.max(8, Math.min(ctxMenu.x, window.innerWidth - 220))
  const y = Math.max(8, Math.min(ctxMenu.y, window.innerHeight - estimatedHeight - 8))
  return (
    <div className="ctx-menu" role="menu" style={{ left: x, top: y }}>
      <LiquidGlass pane />
      {ctxMenu.items.map((item, i) => {
        if (item.divider) return <div key={i} className="ctx-sep" />
        return (
          <button
            key={i}
            role="menuitem"
            className={`ctx-item ${item.danger ? 'danger' : ''} ${item.disabled ? 'disabled' : ''}`}
            disabled={item.disabled}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => {
              closeCtxMenu()
              item.onSelect?.()
            }}
          >
            {item.icon && (
              <span className="ctx-icon">
                <Icon name={item.icon as IconName} size={15} />
              </span>
            )}
            <span>{item.label}</span>
            {item.checked && (
              <span className="ctx-check">
                <Icon name="check" size={14} />
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

export function HudHost() {
  const { hud, settings } = useRuntime()
  return settings?.performanceHudEnabled ? <PerformanceHud hud={hud} /> : null
}

const PerformanceHud = React.memo(function PerformanceHud({ hud }: { hud: ReturnType<typeof useRuntime>['hud'] }) {
  const [rendererRefreshRate, setRendererRefreshRate] = useState(0)

  useEffect(() => {
    let frame = 0
    let frameCount = 0
    let sampledAt = performance.now()
    const sample = (now: number) => {
      frameCount += 1
      const elapsed = now - sampledAt
      if (elapsed >= 750) {
        setRendererRefreshRate(frameCount * 1000 / elapsed)
        frameCount = 0
        sampledAt = now
      }
      frame = requestAnimationFrame(sample)
    }
    const resetSample = () => {
      frameCount = 0
      sampledAt = performance.now()
    }
    frame = requestAnimationFrame(sample)
    document.addEventListener('visibilitychange', resetSample)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', resetSample)
    }
  }, [])

  const rows: [string, string][] = []
  rows.push(['CPU', hud && !hud.cpuUnavailable ? `${hud.cpu.toFixed(1)}%` : '--'])
  rows.push(['GPU', hud && !hud.gpuUnavailable ? `${hud.gpu.toFixed(1)}%` : '--'])
  rows.push(['RAM', hud ? `${hud.memoryMb.toFixed(0)} MB` : '--'])
  rows.push(['REFRESH', rendererRefreshRate > 0 ? `${rendererRefreshRate.toFixed(0)} Hz` : '--'])
  return (
    <div className="hud" role="group" aria-label="Application performance">
      <div className="hud-panel">
        <LiquidGlass pane />
        {rows.map(([k, v]) => (
          <div className="hud-row" key={k}>
            <span className="k">{k}</span>
            <span className="v">{v}</span>
          </div>
        ))}
      </div>
    </div>
  )
})

export function MiniPlayer({ surface = false }: { surface?: boolean } = {}) {
  const { session, library, nav, t, navigate, engine, playNext, playPrevious, togglePlayPause, setVolume, toggleMute, stopPlayback, setFullscreen, win, settings } = useRuntime()
  if (session.idle || session.mediaId == null) return null
  const item = library.find((i) => i.id === session.mediaId)
  const title = item ? displayMediaTitle(item.title, item.fileName) : t('appName')
  const artist = item?.artist || item?.album || ''
  const position = session.position
  const duration = session.duration
  const toggle = togglePlayPause
  const reducedMotion = settings?.reducedMotion ?? false
  const presence = {
    initial: reducedMotion ? { opacity: 0 } : { opacity: 0, y: 18, scale: 0.985 },
    animate: { opacity: 1, y: 0, scale: 1 },
    exit: reducedMotion ? { opacity: 0 } : { opacity: 0, y: 14, scale: 0.99 },
    transition: reducedMotion ? { duration: 0.08 } : { duration: 0.24, ease: [0.16, 1, 0.3, 1] as const }
  }

  if (surface || nav.section === 'home') {
    return (
      <motion.div className={`cinema-mini-player mini-player ${surface ? 'player-surface-controls' : ''}`} {...presence}>
        <LiquidGlass pane />
        <div className="mp-cover" onClick={() => navigate({ section: 'player' })}>
          {item?.coverPath ? <img src={coverUrl(item.coverPath)} alt="" /> : <Icon name={item?.isAudio ? 'music' : 'video'} size={21} />}
        </div>
        <div className="mp-info">
          <div className="mp-title" onClick={() => navigate({ section: 'player' })}>{title}</div>
          <div className="mp-sub">{artist || t('unknown')}</div>
        </div>
        <div className="mp-controls">
          <button className="btn-icon" onClick={() => void playPrevious()} data-tooltip={t('previous')} aria-label={t('previous')}><Icon name="prev" size={17} /></button>
          <button className="btn-icon" onClick={toggle} data-tooltip={session.paused ? t('play') : t('pause')} aria-label={session.paused ? t('play') : t('pause')}>
            <Icon name={session.paused ? 'play' : 'pause'} size={22} />
          </button>
          <button className="btn-icon" onClick={() => void playNext()} data-tooltip={t('next')} aria-label={t('next')}><Icon name="next" size={17} /></button>
        </div>
        <div className="mp-slider">
          <span className="mp-time">{formatTime(position)}</span>
          <ProgressSlider value={position} max={duration} onSeek={(v) => engine.seekTo(v)} disabled={false} />
          <span className="mp-time">{formatTime(duration)}</span>
        </div>
        <div className="mp-extra">
          <button className="btn-icon" onClick={toggleMute} data-tooltip={t('mute')} aria-label={t('mute')}>
            <Icon name={session.muted || session.volume === 0 ? 'volumeMute' : 'volume'} size={16} />
          </button>
          <input
            type="range"
            min={0}
            max={100}
            value={session.volume}
            style={{ '--volume-progress': `${session.volume}%` } as React.CSSProperties}
            onChange={(e) => setVolume(Number(e.target.value))}
          />
          <button className="btn-icon" onClick={() => navigate({ section: 'playlists' })} data-tooltip={t('playlists')} aria-label={t('playlists')}>
            <Icon name="playlist" size={18} />
          </button>
          <button className="btn-icon" onClick={() => navigate({ section: 'player' })} data-tooltip={t('subtitleTracks')} aria-label={t('subtitleTracks')}>
            <Icon name="subtitle" size={17} />
          </button>
          <button className="btn-icon" onClick={() => void setFullscreen(!win.fullscreen)} data-tooltip={t('fullscreen')} aria-label={t('fullscreen')}>
            <Icon name="fullscreen" size={17} />
          </button>
        </div>
      </motion.div>
    )
  }

  return (
    <motion.div className="mini-player" {...presence}>
      <div className="mp-cover" onClick={() => navigate({ section: 'player' })}>
        {item?.coverPath ? <img src={coverUrl(item.coverPath)} alt="" /> : <Icon name={item?.isAudio ? 'music' : 'video'} size={21} />}
      </div>
      <div className="mp-info">
        <div className="mp-title" onClick={() => navigate({ section: 'player' })}>{title}</div>
        <div className="mp-sub">{artist || t('unknown')}</div>
      </div>
      <div className="mp-controls">
        <button className="btn-icon" onClick={() => void playPrevious()} data-tooltip={t('previous')} aria-label={t('previous')}><Icon name="prev" size={17} /></button>
        <button className="btn-icon" onClick={toggle} data-tooltip={session.paused ? t('play') : t('pause')} aria-label={session.paused ? t('play') : t('pause')}>
          <Icon name={session.paused ? 'play' : 'pause'} size={19} />
        </button>
        <button className="btn-icon" onClick={() => void playNext()} data-tooltip={t('next')} aria-label={t('next')}><Icon name="next" size={17} /></button>
      </div>
      <div className="mp-slider">
        <span className="mp-time">{formatTime(position)}</span>
        <ProgressSlider value={position} max={duration} onSeek={(v) => engine.seekTo(v)} disabled={false} />
        <span className="mp-time">{formatTime(duration)}</span>
      </div>
      <div className="mp-extra">
        <button className="btn-icon" onClick={toggleMute} data-tooltip={t('mute')} aria-label={t('mute')}>
          <Icon name={session.muted || session.volume === 0 ? 'volumeMute' : 'volume'} size={16} />
        </button>
        <input type="range" min={0} max={100} value={session.volume} onChange={(e) => setVolume(Number(e.target.value))} />
        <button className="btn-icon" onClick={() => void setFullscreen(!win.fullscreen)} data-tooltip={t('fullscreen')} aria-label={t('fullscreen')}>
          <Icon name="fullscreen" size={16} />
        </button>
        <button className="btn-icon" onClick={stopPlayback} data-tooltip={t('stop')} aria-label={t('stop')}>
          <Icon name="stop" size={16} />
        </button>
      </div>
    </motion.div>
  )
}

export function GlobalShortcuts() {
  const { togglePlayPause, setVolume, session, engine, setFullscreen, win, nav } = useRuntime()
  const shortcutVolumeRef = useRef(session.volume)
  shortcutVolumeRef.current = session.volume
  const shortcutStateRef = useRef({ nav: nav.section, kind: session.kind, mediaId: session.mediaId, fullscreen: win.fullscreen })
  shortcutStateRef.current = { nav: nav.section, kind: session.kind, mediaId: session.mediaId, fullscreen: win.fullscreen }

  useEffect(() => {
    const textEntryTarget = (target: EventTarget | null) => {
      const element = target instanceof Element ? target : null
      const input = element?.closest('input') as HTMLInputElement | null
      if (input && input.type !== 'range') return true
      return Boolean(element?.closest('textarea, select, [contenteditable="true"]'))
    }
    const onKey = (e: KeyboardEvent) => {
      // The video player has richer, page-specific keyboard handling.
      // Avoid processing the same repeated keydown in both shortcut layers.
      const state = shortcutStateRef.current
      if (state.nav === 'player' && state.kind === 'video') return
      if (e.defaultPrevented) return
      if (textEntryTarget(e.target)) return
      if (e.altKey || e.ctrlKey || e.metaKey) return
      if (e.key === ' ') {
        e.preventDefault()
        togglePlayPause()
      } else if (e.key === 'ArrowRight' && state.mediaId != null) {
        e.preventDefault()
        engine.seekTo(engine.position() + 10)
      } else if (e.key === 'ArrowLeft' && state.mediaId != null) {
        e.preventDefault()
        engine.seekTo(engine.position() - 10)
      } else if (e.key === 'ArrowUp' && state.mediaId != null) {
        e.preventDefault()
        const nextVolume = Math.min(100, shortcutVolumeRef.current + 5)
        shortcutVolumeRef.current = nextVolume
        setVolume(nextVolume)
      } else if (e.key === 'ArrowDown' && state.mediaId != null) {
        e.preventDefault()
        const nextVolume = Math.max(0, shortcutVolumeRef.current - 5)
        shortcutVolumeRef.current = nextVolume
        setVolume(nextVolume)
      } else if (e.key === 'f' || e.key === 'F') {
        void setFullscreen(!state.fullscreen)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [togglePlayPause, setVolume, engine, setFullscreen])
  return null
}

export function DragDropImporter() {
  const { t, toast, play } = useRuntime()
  const [over, setOver] = useState(false)
  const dragDepth = useRef(0)
  const dropSequence = useRef(0)

  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return
      dragDepth.current++
      setOver(true)
    }
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setOver(false)
    }
    const onDrop = (e: DragEvent) => {
      dragDepth.current = 0
      setOver(false)
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (!files.length) return
      e.preventDefault()
      const paths = files.map((f) => window.aurora.pathForFile(f)).filter(Boolean)
      if (!paths.length) return
      const sequence = ++dropSequence.current
      void window.aurora.invoke(I.libraryImportPaths, paths).then((value) => {
        const { added, playableFileIds } = value as LocalImportResult
        if (added > 0) toast('success', t('filesImportedNotification', { count: added }), { title: t('notificationImportTitle') })
        if (playableFileIds.length && sequence === dropSequence.current) void play(playableFileIds, 0)
      }).catch(() => toast('error', t('dropImportFailed')))
    }
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [play, t, toast])

  if (!over) return null
  return (
    <div className="drop-overlay">
      <div className="drop-box">
        <div className="drop-icon">
          <Icon name="download" size={30} />
        </div>
        <div className="drop-text">{t('dropHint')}</div>
      </div>
    </div>
  )
}

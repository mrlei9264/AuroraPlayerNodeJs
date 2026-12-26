import { useSystemReducedMotion } from '../core/systemMotion'
import { useVisualQuality } from '../core/visualQuality'
import { useVideoArtwork } from '../shared/videoArtwork'
import { useArtworkTint } from '../shared/artworkTint'
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { p, useRuntime } from '../core/runtime'
import { Icon } from '../core/icons'
import { coverUrl } from '../core/player'
import { LiquidGlass, useLiquidGlassScene } from '../shared/liquidGlass'
import { displayMediaTitle, formatTime, type MediaItem, type MediaTrackCatalog } from '../../shared/types'
import { I } from '../../shared/channels'
import { getResumePosition, isPlaybackComplete } from '../../shared/playback'
import { AudioArtwork } from './mediaArtwork'
import { CoverGenerationIndicator } from '../shared/coverGenerationIndicator'

const shelfSize = () => typeof window === 'undefined' ? 4 : Math.max(3, Math.min(8, Math.floor(window.innerWidth / 280)))

export function HomePage() {
  const { t, library, session, settings, play, addMediaDialog, navigate } = useRuntime('t', 'library', 'session', 'settings', 'play', 'addMediaDialog', 'navigate')
  const { sceneRef, contentRef } = useLiquidGlassScene<HTMLElement, HTMLDivElement>()
  const resumeEnabled = settings?.resumePlayback ?? true
  const media = useMemo(() => library.filter((item) => !item.isImage), [library])
  const history = useMemo(() => media.filter((item) => item.lastPlayedAt > 0)
    .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt), [media])
  const recent = useMemo(() => [...media].sort((a, b) => b.addedAt - a.addedAt), [media])
  const featured = useMemo(() => {
    const current = media.find((item) => item.id === session.mediaId && item.sourceAvailable)
    const available = history.filter((item) => item.sourceAvailable)
    const resumable = resumeEnabled ? available.find((item) => !isPlaybackComplete(item)) : undefined
    return current ?? resumable ?? available[0] ?? recent.find((item) => item.sourceAvailable)
  }, [history, media, recent, resumeEnabled, session.mediaId])

  const { fanart } = useVideoArtwork(featured)
  const [badBackdrop, setBadBackdrop] = useState('')
  const artwork = fanart && badBackdrop !== fanart ? fanart : featured?.coverPath ? coverUrl(featured.coverPath) : null
  const tint = useArtworkTint(artwork)
  const openDetails = (item: MediaItem) => navigate({ section: 'library', mediaId: item.id, detailsOrigin: 'home' })
  const activate = (item: MediaItem) => {
    if (!item.sourceAvailable) openDetails(item)
    else if (!session.idle && session.loaded && session.mediaId === item.id) navigate({ section: 'player' })
    else void play([item.id], 0)
  }

  return (
    <main ref={sceneRef} className="home-page prism-home artwork-scene" style={tint.style} data-liquid-scene="">
      <div ref={contentRef} className="prism-home-canvas" aria-hidden="true">
        {artwork && <img key={artwork} crossOrigin="anonymous" onLoad={tint.onLoad} src={artwork} alt="" draggable={false} onError={(e) => { e.currentTarget.hidden = true; if (artwork === fanart) setBadBackdrop(fanart) }} />}
      </div>
      {featured && !featured.isAudio && <CoverGenerationIndicator mediaId={featured.id} />}
      {featured ? (
        <HeroMediaPanel key={featured.id} item={featured} onPlay={() => activate(featured)} onDetails={() => openDetails(featured)} />
      ) : media.length > 0 ? (
        <section className="prism-home-feature" aria-labelledby="home-unavailable-title">
          <h1 id="home-unavailable-title">{t('libraryUnavailable')}</h1>
          <p>{t('libraryUnavailableHint')}</p>
          <div className="home-actions">
            <button type="button" className="home-primary" onClick={() => navigate({ section: 'library' })}>
              <Icon name="library" size={20} />{t('openLibrary')}
            </button>
          </div>
        </section>
      ) : (
        <section className="prism-home-feature prism-home-empty" aria-labelledby="home-empty-title">
          <h1 id="home-empty-title">{t('emptyLibraryTitle')}</h1>
          <p>{t('emptyLibraryDesc')}</p>
          <div className="home-actions">
            <button type="button" className="home-primary" onClick={() => void addMediaDialog()}>
              <Icon name="plus" size={21} />{t('addMedia')}
            </button>
            <button type="button" className="liquid-surface" onClick={() => navigate({ section: 'remote' })}>
              <LiquidGlass /><Icon name="cast" size={19} />{t('networkMedia')}
            </button>
          </div>
          <small>{t('dropHint')}</small>
        </section>
      )}
      {media.length > 0 && <RecentMedia history={history} recent={recent} featuredId={featured?.id} onActivate={activate} />}
    </main>
  )
}

function RecentMedia({ history, recent, featuredId, onActivate }: {
  history: MediaItem[]
  recent: MediaItem[]
  featuredId?: number
  onActivate: (item: MediaItem) => void
}) {
  const { t, settings } = useRuntime('t', 'settings')
  const [pageSize, resize] = useState(shelfSize)
  useEffect(() => {
    const sync = () => resize(shelfSize())
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [])
  const [tab, select] = useState(0)
  const [page, setPage] = useState(0)
  const favorites = useMemo(() => recent.filter(row => row.favorite), [recent])
  const resume = useMemo(() => history.filter(row => row.sourceAvailable && getResumePosition(row, settings.resumePlayback) > 0), [history, settings.resumePlayback])
  const shelves = [history, recent, resume, favorites]
  const labels = [t('recentlyPlayed'), t('sortRecentlyAdded'), settings.language === 'zh' ? '继续播放' : 'Continue', t('favorites')]
  const activeTab = shelves[tab].length ? tab : 1
  const items = shelves[activeTab]
  const pages = Math.ceil(items.length / pageSize)
  const current = Math.min(page, pages - 1)
  const start = current * pageSize
  const shelf = useRef<HTMLDivElement>(null)
  const last = useRef({ activeTab, current })
  const reduced = useSystemReducedMotion()
  const quality = useVisualQuality()
  useLayoutEffect(() => {
    const before = last.current
    last.current = { activeTab, current }
    const direction = Math.sign(activeTab - before.activeTab || current - before.current)
    if (!direction || !shelf.current || reduced || settings.reducedMotion || quality === 'saver') return
    const animation = shelf.current.animate([
      { opacity: .45, transform: `translateX(${direction * 16}px)` },
      { opacity: 1, transform: 'none' }
    ], { duration: 190, easing: 'cubic-bezier(.2,.85,.25,1)' })
    return () => animation.cancel()
  }, [activeTab, current, reduced, settings.reducedMotion, quality])
  return (
    <section className="prism-recent" aria-label={labels[activeTab]}>
      <div className="recent-heading">
        <div className="recent-switch">
          {labels.map((label,i) => shelves[i].length > 0 && <button key={i} type="button" aria-pressed={activeTab===i} onClick={()=>{select(i);setPage(0)}}>{label}</button>)}
        </div>
        {pages > 1 && (
          <div className="recent-paging">
            <span aria-live="polite">{current + 1} / {pages}</span>
            <button type="button" aria-label={t('previousPage')} disabled={!current} onClick={() => setPage(current - 1)}><Icon name="chevronLeft" /></button>
            <button type="button" aria-label={t('nextPage')} disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}><Icon name="chevronRight" /></button>
          </div>
        )}
      </div>
      <div className="prism-recent-list" style={{ gridTemplateColumns: `repeat(${pageSize}, minmax(0,1fr))` }} ref={shelf}>
        {items.slice(start, start + pageSize).map((item) => (
          <CinemaCard key={item.id} item={item} onActivate={() => onActivate(item)} featured={item.id === featuredId} />
        ))}
      </div>
    </section>
  )
}

function HeroMediaPanel({ item, onPlay, onDetails }: { item: MediaItem; onPlay: () => void; onDetails: () => void }) {
  const { t, settings, session } = useRuntime('t', 'settings', 'session')
  const title = displayMediaTitle(item.title, item.fileName)
  const active = !session.idle && session.loaded && session.mediaId === item.id
  const position = active ? session.position : getResumePosition(item, settings?.resumePlayback ?? true)
  const duration = active && session.duration > 0 ? session.duration : item.duration
  const action = active ? t('openPlayer') : position > 0 ? t('resume') : t('play')

  return (
    <section className="prism-home-feature" aria-labelledby="home-feature-title">
      <div className="home-kicker">
        <Icon name={item.isAudio ? 'music' : 'video'} size={16} />
        {t(item.isAudio ? 'music' : 'video')}
        {active && <span>{session.paused ? t('paused') : t('playing')}</span>}
      </div>
      <h1 id="home-feature-title" data-tooltip={title}>{title}</h1>
      <MediaMetadata item={item} />
      {position > 0 && duration > 0 && (
        <div className="home-progress">
          <progress aria-label={t('playbackProgress')} value={Math.min(position, duration)} max={duration} />
          <span>{formatTime(position)} / {formatTime(duration)}</span>
        </div>
      )}
      <div className="home-actions">
        <button type="button" className="home-primary" onClick={onPlay}>
          <Icon name={active ? 'fullscreen' : 'play'} size={20} />{action}
        </button>
        <button type="button" className="liquid-surface" onClick={onDetails}>
          <LiquidGlass /><Icon name="info" size={19} />{t('mediaInfo')}
        </button>
      </div>
    </section>
  )
}

function MediaMetadata({ item }: { item: MediaItem }) {
  const { t } = useRuntime('t')
  const [catalog, setCatalog] = useState<MediaTrackCatalog | null>(null)
  useEffect(() => {
    let active = true
    setCatalog(null)
    // Reuse the existing catalogue; never infer technical labels from a title.
    void p<MediaTrackCatalog>(I.mediaTracks, item.id)
      .then((result) => { if (active) setCatalog(result) })
      .catch(() => { if (active) setCatalog(null) })
    return () => { active = false }
  }, [item.id])

  const duration = formatHomeDuration(item.duration, t('shortHour'), t('shortMinute'))
  const subtitle = item.artist || item.album || item.sourceName
  const extension = /\.([a-z0-9]{1,8})$/i.exec(item.fileName)?.[1].toUpperCase()
  const resolution = catalog && !item.isAudio
    ? catalog.width >= 7680 ? '8K' : catalog.width >= 3840 ? '4K' : catalog.height >= 1080 ? '1080p' : catalog.height >= 720 ? '720p' : null
    : null
  const hdr = !item.isAudio && catalog?.hdrType && catalog.hdrType.toUpperCase() !== 'SDR' ? catalog.hdrType : null
  const atmos = catalog?.audio.some((track) => track.atmos)
  return (
    <div className="cinema-meta">
      {duration && <span className="cinema-duration">{duration}</span>}
      {subtitle && <span className="cinema-subtitle" data-tooltip={subtitle}>{subtitle}</span>}
      {(resolution || hdr || atmos || extension) && <div className="cinema-tags">
        {resolution && <span className="cinema-tag">{resolution}</span>}
        {hdr && <span className="cinema-tag">{hdr}</span>}
        {atmos && <span className="cinema-tag cinema-tag-atmos">Dolby Atmos</span>}
        {extension && <span className="cinema-tag">{extension}</span>}
      </div>}
    </div>
  )
}

function CinemaCard({ item, onActivate, featured }: { item: MediaItem; onActivate: () => void; featured: boolean }) {
  const { settings, t, session } = useRuntime('settings', 't', 'session')
  const active = !session.idle && session.loaded && session.mediaId === item.id
  const position = active ? session.position : settings?.resumePlayback === false ? 0 : item.lastPosition
  const duration = active && session.duration > 0 ? session.duration : item.duration
  const progress = duration > 0 ? Math.min(100, Math.max(0, position / duration * 100)) : 0
  const title = displayMediaTitle(item.title, item.fileName)
  const [failedCover, setFailedCover] = useState<string | null>(null)
  const label = item.sourceAvailable ? title : `${title} · ${t('libraryUnavailable')}`
  return (
    <button type="button" className={`cinema-card ${featured ? 'is-featured' : ''}`} onClick={onActivate} data-tooltip={label} aria-label={active ? t('openPlayer') + ' · ' + label : label} aria-current={featured ? 'true' : undefined}>
      <div className={item.isAudio ? 'cinema-card-image audio-art' : 'cinema-card-image'}>
        {item.isAudio
          ? <AudioArtwork artwork={item.coverPath ? coverUrl(item.coverPath) : null} seed={item.id} thumbnail />
          : item.coverPath && failedCover !== item.coverPath
            ? <img src={coverUrl(item.coverPath)} alt="" decoding="async" onError={() => setFailedCover(item.coverPath)} />
            : <MediaArtworkFallback kind="video" compact />}
        {!item.isAudio && <CoverGenerationIndicator mediaId={item.id} compact />}
        {(!item.sourceAvailable || duration > 0) && <span className="cinema-card-time">{item.sourceAvailable ? formatTime(duration) : t('libraryUnavailable')}</span>}
        <div className="cinema-card-play"><Icon name={!item.sourceAvailable ? 'info' : active ? 'fullscreen' : 'play'} size={20} /></div>
        {progress > 0 && <div className="cinema-card-track" aria-hidden="true"><i style={{ width: `${progress}%` }} /></div>}
      </div>
      <span className="cinema-card-title">{title}</span>
    </button>
  )
}

export function MediaArtworkFallback({ kind, compact = false }: { kind: 'audio' | 'video'; compact?: boolean }) {
  return <span className={`media-artwork-fallback ${compact ? 'compact' : ''}`}><Icon name={kind === 'audio' ? 'music' : 'video'} size={compact ? 31 : 58} /></span>
}

function formatHomeDuration(seconds: number, hour: string, minute: string): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  if (seconds < 60) return formatTime(seconds)
  const total = Math.round(seconds / 60)
  const hours = Math.floor(total / 60)
  const minutes = total % 60
  return hours ? `${hours}${hour}${minutes ? ` ${minutes}${minute}` : ''}` : `${minutes}${minute}`
}

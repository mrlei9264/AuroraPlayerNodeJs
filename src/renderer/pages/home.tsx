import React, { useEffect, useMemo, useState } from 'react'
import { p, useRuntime } from '../core/runtime'
import { Icon } from '../core/icons'
import { coverUrl } from '../core/player'
import { LiquidGlass, useLiquidGlassScene } from '../shared/liquidGlass'
import { displayMediaTitle, type MediaItem, type MediaTrackCatalog } from '../../shared/types'
import { I } from '../../shared/channels'
import { getResumePosition, isPlaybackComplete } from '../../shared/playback'
import { AudioArtwork } from './mediaArtwork'
import { CoverGenerationIndicator } from '../shared/coverGenerationIndicator'

export function HomePage() {
  const { t, library, session, settings, play, addMediaDialog, navigate } = useRuntime()
  const { sceneRef, contentRef } = useLiquidGlassScene<HTMLDivElement, HTMLDivElement>()
  const resumeEnabled = settings?.resumePlayback ?? true

  const media = useMemo(() => library.filter((item) => !item.isImage), [library])
  const playbackHistory = useMemo(
    () => media
      .filter((item) => item.lastPlayedAt > 0)
      .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt),
    [media]
  )
  const recent = useMemo(() => [...media].sort((a, b) => b.addedAt - a.addedAt), [media])
  const featured = useMemo(() => {
    const current = media.find((item) => item.id === session.mediaId && item.sourceAvailable)
    const availableHistory = playbackHistory.filter((item) => item.sourceAvailable)
    const resumable = resumeEnabled ? availableHistory.find((item) => !isPlaybackComplete(item)) : undefined
    return current ?? resumable ?? availableHistory[0] ?? recent.find((item) => item.sourceAvailable) ?? null
  }, [playbackHistory, media, recent, resumeEnabled, session.mediaId])

  const railItems = playbackHistory.length ? playbackHistory.slice(0, 4) : recent.slice(0, 4)

  const artwork = featured?.coverPath ? coverUrl(featured.coverPath) : null
  return (
    <div ref={sceneRef} className="home-page prism-home" data-liquid-scene="">
      <div ref={contentRef} className="prism-home-canvas" aria-hidden="true">
        {artwork && <img src={artwork} alt="" draggable={false} />}
      </div>
      {featured && !featured.isAudio && <CoverGenerationIndicator mediaId={featured.id} />}

      {featured ? (
        <HeroMediaPanel key={featured.id} item={featured} onPlay={() => void play([featured.id], 0)} />
      ) : media.length > 0 ? (
        <section className="prism-home-feature" aria-labelledby="home-unavailable-title">
          <h1 id="home-unavailable-title">{t('libraryUnavailable')}</h1>
          <button type="button" className="prism-hero-action liquid-surface" onClick={() => navigate({ section: 'library' })}>
            <LiquidGlass />
            <Icon name="library" size={23} />
            {t('openLibrary')}
          </button>
        </section>
      ) : (
        <section className="prism-home-feature prism-home-empty" aria-labelledby="home-empty-title">
          <h1 id="home-empty-title">{t('libraryEmpty')}</h1>
          <p>{t('addMediaToStart')}</p>
          <button type="button" className="prism-hero-action liquid-surface" onClick={() => void addMediaDialog()}>
            <LiquidGlass />
            <Icon name="plus" size={23} />
            {t('addMedia')}
          </button>
        </section>
      )}

      {railItems.length > 0 && (
        <aside className="prism-recent" aria-labelledby="home-history-title">
          <h2 id="home-history-title">{t(playbackHistory.length ? 'recentlyPlayed' : 'recentArchives')}</h2>
          <div className="prism-recent-list">
            {railItems.map((item) => (
              <CinemaCard key={item.id} item={item} featured={item.id === featured?.id} onActivate={() => {
                if (item.sourceAvailable) void play([item.id], 0)
                else navigate({ section: 'library', mediaId: item.id })
              }} />
            ))}
          </div>
        </aside>
      )}
    </div>
  )
}

function HeroMediaPanel({ item, onPlay }: { item: MediaItem; onPlay: () => void }) {
  const { t, settings } = useRuntime()
  const title = displayMediaTitle(item.title, item.fileName)
  return (
    <section className="prism-home-feature" aria-labelledby="home-feature-title">
      <h1 id="home-feature-title" data-tooltip={title}>{title}</h1>
      <MediaMetadata item={item} />
      <button type="button" className="prism-hero-action liquid-surface" onClick={onPlay}>
        <LiquidGlass />
        <Icon name="play" size={23} />
        {getResumePosition(item, settings?.resumePlayback ?? true) > 0 ? t('resume') : t('play')}
      </button>
    </section>
  )
}

function MediaMetadata({ item }: { item: MediaItem }) {
  const { t } = useRuntime()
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
  const { settings, t } = useRuntime()
  const resumeEnabled = settings?.resumePlayback ?? true
  const progress = resumeEnabled && item.duration > 0 ? Math.min(100, Math.max(0, item.lastPosition / item.duration * 100)) : 0
  const title = displayMediaTitle(item.title, item.fileName)
  const label = item.sourceAvailable ? title : `${title} · ${t('libraryUnavailable')}`
  return (
    <button className={`cinema-card ${featured ? 'is-featured' : ''}`} onClick={onActivate} data-tooltip={label} aria-label={label} aria-current={featured ? 'true' : undefined}>
      <div className={item.isAudio ? 'cinema-card-image audio-art' : 'cinema-card-image'}>
        {item.isAudio
          ? <AudioArtwork artwork={item.coverPath ? coverUrl(item.coverPath) : null} seed={item.id} thumbnail />
          : item.coverPath
            ? <img src={coverUrl(item.coverPath)} alt="" />
            : <MediaArtworkFallback kind="video" compact />}
        {!item.isAudio && <CoverGenerationIndicator mediaId={item.id} compact />}
        <div className="cinema-card-play"><Icon name={item.sourceAvailable ? 'play' : 'info'} size={20} /></div>
        {resumeEnabled && <div className="cinema-card-track" aria-hidden="true"><i style={{ width: `${progress}%` }} /></div>}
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
  const total = Math.round(seconds / 60)
  const hours = Math.floor(total / 60)
  const minutes = total % 60
  return hours ? `${hours}${hour}${minutes ? ` ${minutes}${minute}` : ''}` : `${minutes}${minute}`
}

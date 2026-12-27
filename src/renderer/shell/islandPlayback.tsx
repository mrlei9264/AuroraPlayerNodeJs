import { isMusicPlatform } from '../../shared/onlineMusic'
import React, { useEffect, useId, useMemo, useRef } from 'react'
import { displayMediaTitle, formatTime } from '../../shared/types'
import { FilledIcon, Icon } from '../core/icons'
import { coverUrl } from '../core/player'
import { useRuntime } from '../core/runtime'
import { useSystemReducedMotion } from '../core/systemMotion'
import { useVisualQuality } from '../core/visualQuality'
import { useArtworkTint } from '../shared/artworkTint'
import { useVideoArtwork } from '../shared/videoArtwork'

function IslandWave({ audioPlayer }: { audioPlayer: boolean }) {
  const { engine, settings } = useRuntime('engine', 'settings')
  const quality = useVisualQuality()
  const reducedMotion = useSystemReducedMotion() || settings?.reducedMotion
  const bars = useRef<HTMLSpanElement>(null)
  // Keep the existing playing animation until real levels arrive. A live
  // subscription alone does not mean the decoder has delivered a frame.
  const live = audioPlayer && quality !== 'saver' && !reducedMotion
  useEffect(() => {
    if (!live || !bars.current) return
    const signal = bars.current
    const columns = Array.from(signal.querySelectorAll('i'))
    let stale = 0
    const unsubscribe = engine.onVisualizerFrame(({ samples, pulse }) => {
      if (signal.dataset.live !== 'true' && !samples.some(value => value > 0)) return
      signal.dataset.live = 'true'
      window.clearTimeout(stale)
      stale = window.setTimeout(() => { signal.dataset.live = 'false' }, 750)
      const width = samples.length / columns.length
      columns.forEach((column, index) => {
        const start = Math.round(index * width)
        const end = Math.round((index + 1) * width)
        let power = 0
        for (let i = start; i < end; i++) power += samples[i] ** 2
        const level = Math.sqrt(power / (end - start))
        column.style.setProperty('--bar-scale', String(Math.min(1, 0.12 + level * 1.1 + pulse * 0.18)))
      })
    })
    return () => {
      unsubscribe()
      window.clearTimeout(stale)
      signal.dataset.live = 'false'
    }
  }, [engine, live])

  return <span ref={bars} className="island-wave" data-live="false"><i /><i /><i /><i /><i /></span>
}

function IslandTimeline({ duration, position }: { duration: number; position: number }) {
  const { t, seek, beginSeek, commitSeek } = useRuntime('t', 'seek', 'beginSeek', 'commitSeek')
  const dragging = useRef(false)
  const finish = () => {
    if (!dragging.current) return
    dragging.current = false
    commitSeek()
  }
  // Closing the island with Escape can unmount the slider before pointerup.
  useEffect(() => () => {
    if (dragging.current) commitSeek()
  }, [commitSeek])

  const elapsed = formatTime(position)
  const total = duration > 0 ? formatTime(duration) : '—'
  return (
    <div className="island-timeline">
      <span>{elapsed}</span>
      <input type="range" min={0} max={duration || 1} step={0.1} disabled={!duration}
        value={position} aria-label={t('playbackProgress')} aria-valuetext={elapsed + ' / ' + total}
        style={{ '--elapsed': (duration ? position / duration * 100 : 0) + '%' } as React.CSSProperties}
        onPointerDown={() => { dragging.current = true; beginSeek() }}
        onPointerUp={finish} onPointerCancel={finish} onBlur={finish}
        onChange={(event) => seek(event.currentTarget.valueAsNumber)} />
      <span>{total}</span>
    </div>
  )
}

export function IslandPlayback({ expanded, onToggle, children }: React.PropsWithChildren<{
  expanded: boolean
  onToggle: () => void
}>) {
  const {
    t, settings, session, library, preparingPlayback, nav, navigate, engine, seek,
    togglePlayPause, playPrevious, playNext, retryPlayback
  } = useRuntime('t', 'settings', 'session', 'library', 'preparingPlayback', 'nav', 'navigate', 'engine', 'seek',
    'togglePlayPause', 'playPrevious', 'playNext', 'retryPlayback')
  const controlsId = useId()
  const currentItem = engine.currentItem
  const item = useMemo(() => preparingPlayback ? undefined : isMusicPlatform(currentItem?.protocol) ? currentItem : library.find(entry => entry.id === session.mediaId),
    [currentItem, library, preparingPlayback, session.mediaId])
  const audio = (preparingPlayback?.kind ?? session.kind) === 'audio'
  const title = useMemo(() => preparingPlayback?.title || (item && displayMediaTitle(item.title, item.fileName)) || t('unknown'),
    [preparingPlayback, item, t])
  const { poster } = useVideoArtwork(item)
  const artwork = poster || (item?.coverPath ? coverUrl(item.coverPath) : null)
  const tint = useArtworkTint(artwork)
  const failed = !preparingPlayback && session.phase === 'error'
  const ready = !preparingPlayback && session.loaded && !failed
  const busy = !ready || session.buffering || session.phase === 'buffering'
  const state = failed ? t('playbackError') : busy ? t(preparingPlayback?.label ?? 'buffering')
    : session.paused ? t('paused') : t('playing')
  const duration = ready ? session.duration || item?.duration || 0 : 0
  const position = Math.max(0, Math.min(session.position, duration))
  const step = settings?.seekStep ?? 10
  const toggleLabel = failed ? t('retry') : t(session.paused ? 'play' : 'pause')
  const skipLabel = (forward: boolean) => audio ? t(forward ? 'next' : 'previous')
    : t(forward ? 'forwardSeconds' : 'rewindSeconds', { seconds: step })
  const skip = (forward: boolean) => {
    if (audio) void (forward ? playNext() : playPrevious())
    else seek(engine.position() + (forward ? step : -step))
  }

  return (
    <div className="island-playback" style={tint.style}>
      <div className="island-header">
        <button type="button" className="island-track" onClick={onToggle}
          onPointerUp={event => event.currentTarget.blur()}
          aria-expanded={expanded} aria-controls={expanded ? controlsId : undefined}
          aria-label={[title, state, t(expanded ? 'collapsePlayback' : 'playbackControls')].join(' · ')}
          data-tooltip={expanded ? t('collapsePlayback') : title + ' · ' + state}>
          <span className="island-cover">
            <Icon name={audio ? 'music' : 'video'} size={expanded ? 23 : 15} />
            {artwork && <img key={artwork} src={artwork} alt="" draggable={false} crossOrigin="anonymous"
              referrerPolicy="no-referrer" onLoad={tint.onLoad} onError={tint.onError} />}
          </span>
          <span className="island-meta">
            <strong className="ellipsis">{title}</strong>
            {expanded && <span className="ellipsis">{audio && item?.artist ? item.artist + ' · ' : ''}{state}</span>}
          </span>
          <span className="island-signal" aria-hidden="true">
            {failed ? <Icon name="alert" /> : busy ? <Icon name="refresh" className="island-spinner" />
              : session.paused ? <FilledIcon name="pause" size={17} />
              : session.muted || !session.volume ? <Icon name="volumeMute" size={17} />
              : <IslandWave audioPlayer={audio && (nav.section === 'player' || isMusicPlatform(item?.protocol))} />}
          </span>
          {expanded && <Icon name="chevronUp" size={16} />}
        </button>
        {children}
      </div>
      {expanded && (
        <section className="island-controls" id={controlsId} aria-label={t('playbackControls')}>
          <IslandTimeline duration={duration} position={position} />
          <div className="island-transport">
            <button type="button" disabled={!ready || (!audio && !duration)} aria-label={skipLabel(false)}
              data-tooltip={skipLabel(false)} onClick={() => skip(false)}>
              {audio ? <FilledIcon name="prev" size={29} /> : <Icon name="rewind10" seekSeconds={step} size={28} />}
            </button>
            <button type="button" disabled={!ready && !failed} aria-label={toggleLabel} data-tooltip={toggleLabel}
              onClick={() => failed ? void retryPlayback() : togglePlayPause()}>
              {failed ? <Icon name="refresh" size={28} /> : <FilledIcon name={session.paused ? 'play' : 'pause'} size={38} />}
            </button>
            <button type="button" disabled={!ready || (!audio && !duration)} aria-label={skipLabel(true)}
              data-tooltip={skipLabel(true)} onClick={() => skip(true)}>
              {audio ? <FilledIcon name="next" size={29} /> : <Icon name="forward10" seekSeconds={step} size={28} />}
            </button>
            {nav.section !== 'player' && (
              <button type="button" className="island-open-player" aria-label={t('openPlayer')} data-tooltip={t('openPlayer')}
                onClick={() => { onToggle(); navigate({ section: 'player' }) }}>
                <Icon name="fullscreen" size={19} />
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  )
}

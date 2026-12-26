import { useSystemReducedMotion } from '../core/systemMotion'
import { useItemRevealAnimation } from '../shared/tabMotion'
import React, { useMemo, useRef, useState } from 'react'
import { LiquidGlass } from '../shared/liquidGlass'
import { useRuntime } from '../core/runtime'
import { MediaTile, MediaRow, EmptyState, PageHeader, SearchBox, FilterChips } from '../shared/ui'
import { Icon } from '../core/icons'
import { displayMediaTitle } from '../../shared/types'

export type BrowseKind = 'video' | 'audio'

export function BrowsePage({ kind }: { kind: BrowseKind }) {
  const { t, library, play, session, settings } = useRuntime('t', 'library', 'play', 'session', 'settings')
  const [query, setQuery] = useState('')
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [sort, setSort] = useState<'recent' | 'title' | 'artist' | 'duration'>('recent')
  const [filter, setFilter] = useState<'all' | 'favorites' | 'available' | 'missing'>('all')

  const itemsRef = useRef<HTMLDivElement>(null)
  const reducedMotion = useSystemReducedMotion() || settings.reducedMotion
  useItemRevealAnimation([view, sort, filter].join(':'), reducedMotion, itemsRef, ':scope > *')

  const items = useMemo(() => {
    let list = library.filter((i) => !i.isImage && (kind === 'video' ? !i.isAudio : i.isAudio))
    const q = query.trim().toLowerCase()
    if (q) {
      list = list.filter((i) => (i.title || '').toLowerCase().includes(q) || i.fileName.toLowerCase().includes(q) || i.artist.toLowerCase().includes(q))
    }
    if (filter === 'favorites') list = list.filter((i) => i.favorite)
    if (filter === 'available') list = list.filter((i) => i.sourceAvailable)
    if (filter === 'missing') list = list.filter((i) => !i.sourceAvailable)
    const sorted = [...list]
    if (sort === 'recent') sorted.sort((a, b) => b.addedAt - a.addedAt)
    else if (sort === 'title') sorted.sort((a, b) => displayMediaTitle(a.title, a.fileName).localeCompare(displayMediaTitle(b.title, b.fileName)))
    else if (sort === 'artist') sorted.sort((a, b) => a.artist.localeCompare(b.artist) || displayMediaTitle(a.title, a.fileName).localeCompare(displayMediaTitle(b.title, b.fileName)))
    else if (sort === 'duration') sorted.sort((a, b) => b.duration - a.duration)
    return sorted
  }, [library, kind, query, sort, filter])

  const title = kind === 'video' ? t('videos') : t('music')
  const icon = kind === 'video' ? 'video' as const : 'music' as const
  const allIds = items.map((i) => i.id)
  const unit = kind === 'video' ? t('collectionVideos') : t('collectionItems')

  return (
    <div className="col grow">
      <PageHeader title={title} subtitle={`${items.length} ${unit}`}>
        <SearchBox value={query} onChange={setQuery} placeholder={t('searchPlaceholder')} />
        <button
          className={`btn-icon ${view === 'grid' ? 'active' : ''}`}
          data-tooltip={t('grid')} aria-label={t('grid')}
          onClick={() => setView('grid')}
        >
          <Icon name="grid" size={17} />
        </button>
        <button
          className={`btn-icon ${view === 'list' ? 'active' : ''}`}
          data-tooltip={t('list')} aria-label={t('list')}
          onClick={() => setView('list')}
        >
          <Icon name="list" size={17} />
        </button>
        <button
          className="btn btn-primary"
          onClick={() => void play(allIds, 0)}
          disabled={!items.length}
        >
          <Icon name="play" size={15} />
          {t('playAll')}
        </button>
      </PageHeader>

      <div className="browse-toolbar">
        <LiquidGlass pane />
        <FilterChips
          value={filter}
          onChange={(v) => setFilter(v as typeof filter)}
          options={[
            { label: t('all'), value: 'all' },
            { label: t('favorites'), value: 'favorites' },
            { label: t('local'), value: 'available' },
            { label: t('missing'), value: 'missing' }
          ]}
        />
        <div className="spacer" />
        <select
          className="input"
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
        >
          <option value="recent">{t('sortRecentlyAdded')}</option>
          <option value="title">{t('sortTitle')}</option>
          <option value="artist">{t('sortArtist')}</option>
          <option value="duration">{t('sortDuration')}</option>
        </select>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={icon}
          title={query ? t('noResults') : t('emptyLibraryTitle')}
          description={query ? '' : t('emptyLibraryDesc')}
        />
      ) : view === 'grid' ? (
        <div ref={itemsRef} className={`grid browse-deferred ${kind === 'audio' ? 'cover' : ''}`}>
          {items.map((item, index) => (
            <MediaTile key={item.id} item={item} onPlay={() => void play(allIds, index)} />
          ))}
        </div>
      ) : (
        <div ref={itemsRef} className="media-list browse-deferred">
          {items.map((item, idx) => (
            <MediaRow
              key={item.id}
              item={item}
              index={idx}
              active={session.mediaId === item.id}
              onPlay={() => void play(allIds, idx)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

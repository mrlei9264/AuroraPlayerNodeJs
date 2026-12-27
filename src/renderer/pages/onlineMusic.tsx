import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isMusicPlatform, type MusicEntry, type MusicIssue, type MusicPageResult, type MusicPlatform } from '../../shared/onlineMusic'
import { formatTime } from '../../shared/types'
import { useRuntime } from '../core/runtime'
import { issueOf, musicAccessLabel, musicError, musicRequest, refreshAccount, useMusicAccount } from '../core/onlineMusic'
import { emptyList, lastPlatform, musicBrowsers, type BrowserState, type MusicTab as Tab } from '../core/onlineMusicBrowser'
import { SettingsSelect } from './settingsControls'
import { FilledIcon, Icon, type IconName } from '../core/icons'
import { EmptyState } from '../shared/ui'
import { MediaFilterTabs } from '../shared/mediaFilterTabs'
import '../styles/pages/onlineMusic.css'

function Cover({ item }: { item: MusicEntry }) {
  return <span className="online-cover">
    <Icon name={item.kind === 'playlist' ? 'playlist' : 'music'} size={22} />
    {item.cover && <img key={item.cover} src={item.cover} referrerPolicy="no-referrer" loading="lazy" alt=""
      onError={event => { event.currentTarget.hidden = true }} />}
  </span>
}

export default function OnlineMusicPage() {
  const [platform, setPlatform] = useState(lastPlatform)
  return <MusicPage key={platform} platform={platform} choose={setPlatform} />
}

function MusicPage({ platform, choose }: { platform: MusicPlatform; choose: (platform: MusicPlatform) => void }) {
  const qq = platform === 'qq'
  const { t, settings, activeOnlineMediaId, playOnline, onlineQueue, navigate, openCtxMenu, confirm, logoutOnline } = useRuntime(
    't', 'settings', 'activeOnlineMediaId', 'playOnline', 'onlineQueue', 'navigate', 'openCtxMenu', 'confirm', 'logoutOnline'
  )
  const account = useMusicAccount(platform)
  const { profile, historyRevision } = account
  const lastProfile = useRef(profile)
  const zh = settings?.language === 'zh'
  const L = (cn: string, en: string) => zh ? cn : en
  const provider = qq ? L('QQ 音乐', 'QQ Music') : L('网易云音乐', 'NetEase Music')
  const playedTime = useMemo(() => new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', {
    dateStyle: 'short', timeStyle: 'short'
  }), [zh])
  const tabs: { value: Tab; label: string; icon: IconName; count?: number }[] = [
    { value: 'liked', label: L('我喜欢', 'Liked songs'), icon: 'heart' },
    { value: 'created', label: L('我的歌单', 'My playlists'), icon: 'playlist' },
    { value: 'collected', label: L('收藏歌单', 'Saved playlists'), icon: 'star' },
    { value: 'history', label: L('播放历史', 'History'), icon: 'history', count: profile?.historyCount || undefined }
  ]

  const browser = musicBrowsers[platform]
  const [view, setView] = useState(browser.current)
  const [draft, setDraft] = useState(view.query ?? '')
  const searchInput = useRef<HTMLInputElement>(null)
  const searching = view.tab === 'search'
  const canBrowse = !!profile || searching
  const [signingOut, setSigningOut] = useState(false)
  const [loading, setLoading] = useState(false)
  const [issue, setIssue] = useState<MusicIssue>()
  const [appending, setAppending] = useState(false)
  const moreButton = useRef<HTMLButtonElement>(null)
  const loadingPage = useRef(false)
  const results = useRef<HTMLDivElement>(null)
  const generation = useRef(0)
  const history = view.tab === 'history'
  const entries = view.entries
  const lists = entries[0]?.kind === 'playlist'
  const available = entries.filter(item => item.playable)
  const activeId = onlineQueue.find(entry => entry.platform === platform && entry.mediaId === activeOnlineMediaId)?.id
  const show = (next: BrowserState) => { browser.remember(next); setView(next) }
  const login = () => { setIssue(undefined); void refreshAccount(platform, true) }

  function cancelLoading() {
    ++generation.current
    loadingPage.current = false
    setAppending(false)
    setLoading(false)
    setIssue(undefined)
  }

  async function browse(next: BrowserState, append = false) {
    const { tab, playlist } = next
    if (tab === 'history' && next.historyRevision !== historyRevision) {
      next = { ...emptyList(tab), scrollTop: next.scrollTop, historyRevision }
      append = false
    }
    if (append && (loadingPage.current || next.nextOffset == null || !canBrowse || signingOut)) return
    if (!append) {
      cancelLoading()
      setDraft(next.query ?? '')
      show(next)
      if (next.loaded) return
    }
    if (!profile && tab !== 'search') return
    const version = ++generation.current
    loadingPage.current = true
    setIssue(undefined)
    if (append) setAppending(true)
    else setLoading(true)
    try {
      const page = await musicRequest<MusicPageResult>(tab === 'history' ? {
        action: 'history', offset: next.nextOffset
      } : {
        action: 'browse', collection: playlist ? 'tracks' : tab, playlistId: playlist?.id, query: next.query, offset: next.nextOffset
      }, platform)
      if (generation.current !== version) return
      const seen = new Set(next.entries.map(item => item.id))
      const fresh = page.entries.filter(item => {
        if (seen.has(item.id)) return false
        seen.add(item.id)
        return true
      })
      // Stop if the server ignores the offset and sends the first page again.
      const repeated = append && !fresh.length && page.entries.length > 0
      const nextOffset = !repeated && page.nextOffset != null && page.nextOffset > (next.nextOffset ?? 0)
        ? page.nextOffset : undefined
      show({
        ...browser.current, entries: next.entries.concat(fresh), loaded: true, nextOffset,
        total: page.total ?? next.total, limited: repeated || page.limited
      })
    } catch (error) {
      if (generation.current === version && issueOf(error) !== 'login') setIssue(issueOf(error))
    } finally {
      if (generation.current === version) {
        loadingPage.current = false
        setLoading(false)
        setAppending(false)
      }
    }
  }

  function refresh() {
    void browse({ ...emptyList(view.tab), playlist: view.playlist, parent: view.parent, query: view.query })
  }

  function goBack() {
    void browse(view.parent ?? emptyList('liked'))
  }

  function openPlaylist(playlist: MusicEntry, parent: BrowserState, scrollTop = browser.playlistTop(playlist.id)) {
    void browse({ ...emptyList(parent.tab), playlist, parent, scrollTop })
  }

  function clearSearch() {
    setDraft('')
    if (searching) goBack()
    searchInput.current?.focus()
  }

  useLayoutEffect(() => {
    browser.activate()
    window.addEventListener('pagehide', browser.persist)
    return () => {
      ++generation.current
      loadingPage.current = false
      window.removeEventListener('pagehide', browser.persist)
      browser.persist()
    }
  }, [browser])

  useLayoutEffect(() => {
    const root = results.current
    if (!root || !view.loaded) return
    const { resumePlaylist, ...list } = view
    if (resumePlaylist) {
      const playlist = list.entries.find(item => item.id === resumePlaylist.id)
      if (playlist) {
        openPlaylist(playlist, list, resumePlaylist.top)
        return
      }
      if (view.nextOffset != null && view.entries.length <= resumePlaylist.index) {
        root.scrollTop = root.scrollHeight
        return
      }
      // The playlist disappeared. Keep the user on its parent grid.
      show(list)
      return
    }
    // The existing bottom observer loads further pages until the saved
    // position fits. Never replace the target with an intermediate bottom.
    root.scrollTop = view.scrollTop
    browser.persist()
  }, [view])

  function rememberScroll(root: HTMLDivElement) {
    const current = browser.current
    if (!current.loaded || current.resumePlaylist || !root.clientHeight) return
    if (current.scrollTop === root.scrollTop) return
    if (current.nextOffset != null && current.scrollTop > root.scrollTop &&
        root.scrollTop + root.clientHeight >= root.scrollHeight - 1) return
    browser.remember({ ...current, scrollTop: root.scrollTop })
  }

  useEffect(() => {
    const target = moreButton.current
    const root = results.current
    if (!target || !root || issue || appending || signingOut || !canBrowse || !view.nextOffset) return
    const version = generation.current
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && version === generation.current) void browse(view, true)
    }, { root, rootMargin: '0px 0px 220px 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [view, appending, issue, signingOut, canBrowse])
  useEffect(() => {
    const previous = lastProfile.current
    lastProfile.current = profile
    if (previous && !profile) {
      cancelLoading()
      setDraft('')
      show(browser.current)
    } else if (searching && !previous && profile && view.loaded) {
      refresh()
    } else if (profile && history && view.historyRevision !== historyRevision) {
      void browse(browser.current)
    } else if ((profile || searching) && !view.loaded && !loading) {
      void browse(view)
    }
  }, [profile, historyRevision])

  async function logout() {
    const message = L('将清除 Aurora 中的网页登录状态，并停止该平台的播放。', 'Clear the web session in Aurora and stop playback for this service.')
    if (!await confirm(zh ? '退出' + provider + '？' : 'Sign out of ' + provider + '?', message, { confirmLabel: L('退出登录', 'Sign out') })) return
    cancelLoading()
    setSigningOut(true)
    try {
      await logoutOnline(platform)
    } catch (error) { setIssue(issueOf(error)) }
    finally { setSigningOut(false) }
  }

  function accountMenu(event: React.MouseEvent<HTMLButtonElement>) {
    if (!profile) { login(); return }
    const rect = event.currentTarget.getBoundingClientRect()
    openCtxMenu(rect.left, rect.bottom + 6, [
      { label: L('刷新账号信息', 'Refresh profile'), icon: 'refresh', onSelect: () => void refreshAccount(platform) },
      { divider: true },
      { label: L('退出登录', 'Sign out'), icon: 'logout', onSelect: () => void logout() }
    ])
  }

  function select(item: MusicEntry) {
    if (item.kind === 'playlist') { openPlaylist(item, browser.current); return }
    if (!item.playable) return
    if (!profile && searching) {
      if (!account.loading) login()
      return
    }
    if (activeId === item.id) navigate({ section: 'player' })
    else void playOnline(available, available.indexOf(item))
  }

  const searchLabel = zh ? '搜索' + provider + '的歌曲或歌手' : 'Search ' + provider + ' for songs or artists'
  const warning = issue ?? (account.issue !== 'login' ? account.issue : undefined)
  const name = signingOut ? L('正在退出…', 'Signing out…') : profile
    ? profile.nickname || L('昵称暂不可用', 'Name unavailable')
    : account.loading ? L('读取账号…', 'Loading…') : L('网页登录', 'Sign in')
  const status = profile ? provider + L(' · 已登录', ' · Signed in') : provider

  return <main className="page online-page">
    <header className="prism-page-heading online-header">
      <div className="online-heading">
        <h1>{t('onlineMusic')}</h1>
        <SettingsSelect className="online-platform" label={L('音乐平台', 'Music provider')} value={platform}
          options={[
            { value: 'qq', label: L('QQ 音乐', 'QQ Music') },
            { value: 'netease', label: L('网易云音乐', 'NetEase Music') }
          ]}
          onChange={value => { if (isMusicPlatform(value)) choose(value) }} />
      </div>
      <button className="online-account" onClick={accountMenu} disabled={account.loading || signingOut}
        aria-haspopup={profile ? 'menu' : undefined} aria-label={name + ' · ' + status + (profile?.vip ? ' · VIP' : '')} title={name}>
        <span className="online-avatar">
          {profile?.nickname ? Array.from(profile.nickname)[0] : <Icon name="user" size={18} />}
          {profile?.avatar && <img src={profile.avatar} key={profile.avatar} alt="" referrerPolicy="no-referrer"
            onError={e => { e.currentTarget.hidden = true }} />}
        </span>
        <span className="online-account-text">
          <span className="online-title-line">
            <strong className="ellipsis">{name}</strong>
            {profile?.vip && <span className="online-badge">VIP</span>}
            {profile?.badgeUrl && <img className="online-member-icon" alt={L('会员徽章', 'Membership badge')}
              key={profile.badgeUrl} src={profile.badgeUrl} referrerPolicy="no-referrer" onError={e => { e.currentTarget.hidden = true }} />}
          </span>
          <small>{status}</small>
        </span>
        <Icon name={profile ? 'chevronDown' : 'chevronRight'} size={15} />
      </button>
    </header>
    <div className="online-toolbar" inert={signingOut || undefined}>
      <MediaFilterTabs<Tab> id="online-music" label={t('onlineMusic')} tabs={tabs} value={view.tab}
        reducedMotion={!!settings?.reducedMotion} onChange={tab => {
          if (tab !== view.tab) void browse(browser.getTab(tab))
          else if (view.playlist) goBack()
          else if (issue) refresh()
        }} />
      <form className="online-search library-query-field" role="search" aria-label={searchLabel}
        onSubmit={event => {
          event.preventDefault()
          if (draft.trim()) void browse({ ...emptyList('search'), query: draft.trim(),
            parent: searching ? view.parent : browser.current })
          else searchInput.current?.focus()
        }}>
        <button type="submit" aria-label={t('search')} data-tooltip={t('search')}><Icon name="search" size={16} /></button>
        <input ref={searchInput} type="search" value={draft} maxLength={100} autoComplete="off"
          placeholder={L('搜索歌曲或歌手', 'Search songs or artists')} aria-label={searchLabel}
          onChange={event => {
            const value = event.currentTarget.value
            if (!value && searching && !(event.nativeEvent as InputEvent).isComposing) clearSearch()
            else setDraft(value)
          }}
          onKeyDown={event => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); clearSearch() }
          }} />
        {(draft || searching) && <button type="button" aria-label={t('libraryClearSearch')} data-tooltip={t('libraryClearSearch')}
          onClick={clearSearch}><Icon name="close" size={15} /></button>}
      </form>
    </div>
    {warning && <div className="online-warning" role="alert">{musicError(warning, zh)}</div>}
    {(canBrowse || entries.length > 0) && <div className="online-summary">
      {view.playlist || searching ? <button className="online-back" onClick={goBack}>
        <Icon name="chevronLeft" size={17} /><span className="ellipsis">
          {searching ? (zh ? '“' + view.query + '” 的搜索结果' : 'Results for “' + view.query + '”') : view.playlist?.title}
        </span>
      </button>
      : <span className="ellipsis">{tabs.find(tab => tab.value === view.tab)?.label}</span>}
      {!!entries.length && <small>
        {entries.length}{view.total != null && view.total > entries.length ? ' / ' + view.total : ''}
        {lists ? L(' 个歌单', ' playlists') : L(' 首', ' tracks')}
      </small>}
      {searching && !profile && !account.loading && <small>{L('登录后播放', 'Sign in to play')}</small>}
      {view.limited && <small>{L('仅获取到部分内容，可刷新重试', 'Partial results. Refresh to retry.')}</small>}
      {canBrowse && <button className="online-tool" disabled={loading} aria-label={t('refresh')} data-tooltip={t('refresh')}
        onClick={refresh}><Icon name="refresh" size={16} /></button>}
    </div>}
    <div ref={results} className="online-content" onScroll={event => rememberScroll(event.currentTarget)}
      onScrollEnd={browser.persist} aria-busy={loading || appending || signingOut} inert={signingOut || undefined}>
      {!canBrowse ? account.loading
        ? <div className="online-loading" role="status">{L('正在读取账号…', 'Loading account…')}</div>
        : <EmptyState icon="user" title={zh ? '登录' + provider : 'Sign in to ' + provider}
          description={L('登录后即可查看喜欢的歌曲、自建歌单和收藏歌单。', 'Sign in to browse your liked songs and playlists.')}
          action={{ label: L('网页登录', 'Web sign-in'), onClick: login }} />
      : loading ? <div className="online-loading" role="status">{L('正在加载…', 'Loading…')}</div>
      : lists ? <div className="online-playlists">
        {entries.map(item => <button key={item.id} onClick={() => select(item)}>
          <Cover item={item} />
          <strong className="ellipsis">{item.title}</strong>
          {item.artist && <span className="ellipsis">{item.artist}</span>}
        </button>)}
      </div>
      : entries.length ? <div className="online-rows">
        <div className="online-columns" aria-hidden="true">
          <span className="online-num">#</span><span>{L('歌曲', 'Song')}</span><span>{history ? L('播放时间', 'Last played') : t('album')}</span><span>{t('duration')}</span>
        </div>
        {entries.map((item, index) => {
          const active = activeId === item.id
          const lastPlayed = history && item.playedAt ? playedTime.format(item.playedAt) : undefined
          return <button className="online-row" key={item.id + ':' + index} aria-current={active || undefined}
            title={lastPlayed} disabled={!item.playable} onClick={() => select(item)}>
            <span className="online-num">{active ? <Icon name="music" size={16} /> : String(index + 1).padStart(2, '0')}</span>
            <Cover item={item} />
            <span className="online-name">
              <span className="online-title-line">
                <strong className="ellipsis">{item.title}</strong>
                {item.access && <span className={'online-badge ' + item.access}>{musicAccessLabel(item.access, zh)}</span>}
              </span>
              <span className="ellipsis">{item.artist}</span>
            </span>
            <span className="online-album ellipsis">{lastPlayed ?? item.album}</span>
            <span className="online-time">{!item.playable ? L('不可播放', 'Unavailable') : item.seconds ? formatTime(item.seconds) : '—'}</span>
            <FilledIcon name="play" size={17} />
          </button>
        })}
      </div>
      : !issue && !view.nextOffset && (history ? <EmptyState icon="history" title={L('暂无播放历史', 'No listening history')}
        description={L('在此平台播放过的歌曲会显示在这里。', 'Songs you play on this service will appear here.')} />
      : searching ? <EmptyState icon="search" title={L('未找到相关歌曲', 'No matching songs')}
        description={L('试试其他歌名或歌手。', 'Try another song title or artist.')} />
      : <EmptyState icon={view.tab === 'liked' ? 'heart' : 'playlist'}
        title={!view.playlist && (view.tab === 'created' || view.tab === 'collected')
          ? L('暂无歌单', 'No playlists yet') : L('暂无歌曲', 'No songs yet')} />)}
      {canBrowse && view.nextOffset != null && <button className="online-more" ref={moreButton}
        disabled={appending} onClick={() => void browse(view, true)}>
        {appending ? L('正在加载更多…', 'Loading more…') : issue ? L('重试加载', 'Retry') : L('加载更多', 'Load more')}
      </button>}
    </div>
  </main>
}

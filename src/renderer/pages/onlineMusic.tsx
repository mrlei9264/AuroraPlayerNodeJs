import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MusicCollection, MusicEntry, MusicIssue, MusicPageResult, MusicPlatform } from '../../shared/onlineMusic'
import { formatTime } from '../../shared/types'
import { useRuntime } from '../core/runtime'
import { issueOf, musicError, musicRequest, refreshAccount, useMusicAccount } from '../core/onlineMusic'
import { FilledIcon, Icon, type IconName } from '../core/icons'
import { EmptyState } from '../shared/ui'
import { MediaFilterTabs } from '../shared/mediaFilterTabs'
import '../styles/pages/onlineMusic.css'

type Tab = Exclude<MusicCollection, 'tracks'> | 'queue'

function Cover({ item }: { item: MusicEntry }) {
  return <span className="online-cover">
    <Icon name={item.kind === 'playlist' ? 'playlist' : 'music'} size={22} />
    {item.cover && <img key={item.cover} src={item.cover} referrerPolicy="no-referrer" loading="lazy" alt=""
      onError={event => { event.currentTarget.hidden = true }} />}
  </span>
}

interface BrowserState extends MusicPageResult {
  tab: Tab
  playlist?: MusicEntry
  parent?: BrowserState
  scrollTop?: number
  loaded: boolean
}
const empty: BrowserState = { tab: 'liked', entries: [], loaded: false }
const saved: Record<MusicPlatform, BrowserState> = { netease: empty, qq: empty }
let lastPlatform: MusicPlatform = 'netease'

export default function OnlineMusicPage() {
  const [platform, setPlatform] = useState(lastPlatform)
  return <MusicPage key={platform} platform={platform} choose={value => { lastPlatform = value; setPlatform(value) }} />
}

function MusicPage({ platform, choose }: { platform: MusicPlatform; choose: (platform: MusicPlatform) => void }) {
  const qq = platform === 'qq'
  const { t, settings, activeOnlineMediaId, playOnline, onlineQueue, navigate, openCtxMenu, confirm, logoutOnline } = useRuntime(
    't', 'settings', 'activeOnlineMediaId', 'playOnline', 'onlineQueue', 'navigate', 'openCtxMenu', 'confirm', 'logoutOnline'
  )
  const account = useMusicAccount(platform)
  const { profile } = account
  const zh = settings?.language === 'zh'
  const L = (cn: string, en: string) => zh ? cn : en
  const provider = qq ? L('QQ 音乐', 'QQ Music') : L('网易云音乐', 'NetEase Music')
  const queue = onlineQueue.filter(song => song.platform === platform)
  const tabs: { value: Tab; label: string; icon: IconName; count?: number }[] = [
    { value: 'liked', label: L('我喜欢', 'Liked songs'), icon: 'heart' },
    { value: 'created', label: L('我的歌单', 'My playlists'), icon: 'playlist' },
    { value: 'collected', label: L('收藏歌单', 'Saved playlists'), icon: 'star' },
    { value: 'queue', label: L('播放队列', 'Queue'), icon: 'list', count: queue.length || undefined }
  ]
  if (!qq) tabs.splice(1, 0, { value: 'daily', label: L('每日推荐', 'Daily mix'), icon: 'calendar' })

  const [view, setView] = useState(saved[platform])
  const [signingOut, setSigningOut] = useState(false)
  const [loading, setLoading] = useState(false)
  const [issue, setIssue] = useState<MusicIssue>()
  const [appending, setAppending] = useState(false)
  const moreButton = useRef<HTMLButtonElement>(null)
  const loadingPage = useRef(false)
  const results = useRef<HTMLDivElement>(null)
  const generation = useRef(0)
  const entries = view.tab === 'queue' ? queue : view.entries
  const lists = entries[0]?.kind === 'playlist'
  const available = entries.filter(item => item.playable)
  const activeId = queue.find(entry => entry.mediaId === activeOnlineMediaId)?.id
  const set = (next: BrowserState) => { saved[platform] = next; setView(next) }
  const login = () => { setIssue(undefined); void refreshAccount(platform, true) }

  function cancelLoading() {
    ++generation.current
    loadingPage.current = false
    setAppending(false)
    setLoading(false)
    setIssue(undefined)
  }

  async function browse(tab: Tab, playlist?: MusicEntry, append = false) {
    if (append && (loadingPage.current || view.nextOffset == null || !profile || signingOut)) return
    const parent = playlist ? view.parent ?? { ...view, scrollTop: results.current?.scrollTop } : undefined
    const next: BrowserState = append ? view : { ...empty, tab, playlist, parent }
    if (!append) {
      cancelLoading()
      results.current?.scrollTo(0, 0)
      set(next)
    }
    if (tab === 'queue' || !profile) return
    const version = ++generation.current
    loadingPage.current = true
    setIssue(undefined)
    if (append) setAppending(true)
    else setLoading(true)
    try {
      const page = await musicRequest<MusicPageResult>({
        action: 'browse', collection: playlist ? 'tracks' : tab, playlistId: playlist?.id, offset: next.nextOffset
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
      set({
        ...next, entries: next.entries.concat(fresh), loaded: true, nextOffset,
        total: page.total ?? next.total, limited: repeated || page.limited,
        scrollTop: results.current?.scrollTop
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

  useLayoutEffect(() => {
    const root = results.current
    if (root) root.scrollTop = saved[platform].scrollTop ?? 0
    return () => {
      ++generation.current
      loadingPage.current = false
      if (root) saved[platform] = { ...saved[platform], scrollTop: root.scrollTop }
    }
  }, [platform])

  useEffect(() => {
    const target = moreButton.current
    const root = results.current
    if (!target || !root || issue || appending || signingOut || !profile || !view.nextOffset) return
    const version = generation.current
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && version === generation.current) void browse(view.tab, view.playlist, true)
    }, { root, rootMargin: '0px 0px 220px 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [view, appending, issue, signingOut, profile])
  useEffect(() => {
    if (!profile) {
      cancelLoading()
      if (!account.loading) set({ ...empty, tab: view.tab })
    } else if (view.tab !== 'queue' && !view.loaded && !loading) {
      void browse(view.tab, view.playlist)
    }
  }, [profile])

  async function logout() {
    const message = L('将清除 Aurora 中的网页登录状态，并停止该平台的播放。', 'Clear the web session in Aurora and stop playback for this service.')
    if (!await confirm(zh ? '退出' + provider + '？' : 'Sign out of ' + provider + '?', message, { confirmLabel: L('退出登录', 'Sign out') })) return
    cancelLoading()
    setSigningOut(true)
    try {
      await logoutOnline(platform)
      set(empty)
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
    if (item.kind === 'playlist') { void browse(view.tab, item); return }
    if (!item.playable) return
    if (activeId === item.id) navigate({ section: 'player' })
    else void playOnline(available, available.indexOf(item))
  }

  const canRefresh = !!profile && view.tab !== 'queue'
  const warning = issue ?? (account.issue !== 'login' ? account.issue : undefined)
  const name = signingOut ? L('正在退出…', 'Signing out…') : profile
    ? profile.nickname || L('昵称暂不可用', 'Name unavailable')
    : account.loading ? L('读取账号…', 'Loading…') : L('网页登录', 'Sign in')
  const status = profile ? provider + L(' · 已登录', ' · Signed in') : provider

  return <main className="page online-page">
    <header className="prism-page-heading online-header">
      <div className="online-heading">
        <h1>{t('onlineMusic')}</h1>
        <div className="online-platforms" role="group" aria-label={L('音乐平台', 'Music provider')}>
          <button aria-pressed={!qq} onClick={() => choose('netease')}>{L('网易云音乐', 'NetEase Music')}</button>
          <button aria-pressed={qq} onClick={() => choose('qq')}>{L('QQ 音乐', 'QQ Music')}</button>
        </div>
      </div>
      <button className="online-account" onClick={accountMenu} disabled={account.loading || signingOut}
        aria-haspopup={profile ? 'menu' : undefined} aria-label={name + ' · ' + status} title={name}>
        <span className="online-avatar">
          {profile?.nickname ? Array.from(profile.nickname)[0] : <Icon name="user" size={18} />}
          {profile?.avatar && <img src={profile.avatar} key={profile.avatar} alt="" referrerPolicy="no-referrer"
            onError={e => { e.currentTarget.hidden = true }} />}
        </span>
        <span className="online-account-text"><strong className="ellipsis">{name}</strong><small>{status}</small></span>
        <Icon name={profile ? 'chevronDown' : 'chevronRight'} size={15} />
      </button>
    </header>
    <div className="online-toolbar" inert={signingOut || undefined}>
      <MediaFilterTabs<Tab> id="online-music" label={t('onlineMusic')} tabs={tabs} value={view.tab}
        reducedMotion={!!settings?.reducedMotion} onChange={tab => {
          if (tab !== view.tab || view.playlist || issue) void browse(tab)
        }} />
    </div>
    {warning && <div className="online-warning" role="alert">{musicError(warning, zh)}</div>}
    {(canRefresh || entries.length > 0) && <div className="online-summary">
      {view.playlist ? <button className="online-back" onClick={() => {
        cancelLoading()
        const parent = view.parent ?? empty
        set(parent)
        requestAnimationFrame(() => results.current?.scrollTo(0, parent.scrollTop ?? 0))
      }}><Icon name="chevronLeft" size={17} /><span className="ellipsis">{view.playlist.title}</span></button>
      : <span className="ellipsis">{tabs.find(tab => tab.value === view.tab)?.label}</span>}
      {!!entries.length && <small>
        {entries.length}{view.total != null && view.total > entries.length ? ' / ' + view.total : ''}
        {lists ? L(' 个歌单', ' playlists') : L(' 首', ' tracks')}
      </small>}
      {view.limited && <small>{L('仅获取到部分内容，可刷新重试', 'Partial results. Refresh to retry.')}</small>}
      {canRefresh && <button className="online-tool" disabled={loading} aria-label={t('refresh')} data-tooltip={t('refresh')}
        onClick={() => void browse(view.tab, view.playlist)}><Icon name="refresh" size={16} /></button>}
    </div>}
    <div ref={results} className="online-content" aria-busy={loading || appending || signingOut} inert={signingOut || undefined}>
      {!profile && view.tab !== 'queue' ? account.loading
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
          <span className="online-num">#</span><span>{L('歌曲', 'Song')}</span><span>{t('album')}</span><span>{t('duration')}</span>
        </div>
        {entries.map((item, index) => {
          const active = activeId === item.id
          return <button className="online-row" key={item.id + ':' + index} aria-current={active || undefined}
            disabled={!item.playable} onClick={() => select(item)}>
            <span className="online-num">{active ? <Icon name="music" size={16} /> : String(index + 1).padStart(2, '0')}</span>
            <Cover item={item} />
            <span className="online-name"><strong className="ellipsis">{item.title}</strong><span className="ellipsis">{item.artist}</span></span>
            <span className="online-album ellipsis">{item.album}</span>
            <span className="online-time">{!item.playable ? L('不可播放', 'Unavailable') : item.seconds ? formatTime(item.seconds) : '—'}</span>
            <FilledIcon name="play" size={17} />
          </button>
        })}
      </div>
      : !issue && !view.nextOffset && (view.tab === 'queue' ? <EmptyState icon="list" title={L('播放队列为空', 'Queue is empty')}
        description={L('播放一首在线歌曲后，队列会显示在这里。', 'Play a song to start a queue.')} />
      : <EmptyState icon={view.tab === 'liked' ? 'heart' : 'playlist'}
        title={!view.playlist && (view.tab === 'created' || view.tab === 'collected')
          ? L('暂无歌单', 'No playlists yet') : L('暂无歌曲', 'No songs yet')} />)}
      {profile && view.nextOffset != null && <button className="online-more" ref={moreButton}
        disabled={appending} onClick={() => void browse(view.tab, view.playlist, true)}>
        {appending ? L('正在加载更多…', 'Loading more…') : issue ? L('重试加载', 'Retry') : L('加载更多', 'Load more')}
      </button>}
    </div>
  </main>
}

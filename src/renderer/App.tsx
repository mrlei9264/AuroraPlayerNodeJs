import React, { useCallback, useEffect, useRef, lazy, Suspense } from 'react'
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion/react'
import { RuntimeProvider, useRuntime, type PlaybackPreparation } from './core/runtime'
import type { NavState, SessionState } from '../shared/types'
import { WindowChrome, NavigationDock, DialogHost, CtxMenuHost, HudHost, MiniPlayer, GlobalShortcuts, DragDropImporter } from './shell/shell'
import { glassOverlayId, useLiquidGlassScene } from './shared/liquidGlass'
import { useScrollbarVisibility } from './shared/scrollbarVisibility'
import { ToastHost } from './shell/notifications'
const HomePage = lazy(() => import('./pages/home').then((module) => ({ default: module.HomePage })))
const BrowsePage = lazy(() => import('./pages/browse').then((module) => ({ default: module.BrowsePage })))
const LibraryPage = lazy(() => import('./pages/library').then((module) => ({ default: module.LibraryPage })))
const PlaylistsPage = lazy(() => import('./pages/playlists').then((module) => ({ default: module.PlaylistsPage })))
const RemotePage = lazy(() => import('./pages/remote').then((module) => ({ default: module.RemotePage })))
const DownloadsPage = lazy(() => import('./pages/downloads').then((module) => ({ default: module.DownloadsPage })))
const SettingsPage = lazy(() => import('./pages/settings').then((module) => ({ default: module.SettingsPage })))
const VideoPlayerPage = lazy(() => import('./pages/playerVideo').then((module) => ({ default: module.VideoPlayerPage })))
const MusicPlayerPage = lazy(() => import('./pages/playerMusic').then((module) => ({ default: module.MusicPlayerPage })))
const MediaDetailsPage = lazy(() => import('./pages/mediaDetails').then((module) => ({ default: module.MediaDetailsPage })))
import { applyBackgroundImage, applyTypographySettings } from './core/appearance'
import { StartupAnimation } from './shell/startupAnimation'
const MotionLabPage = lazy(() => import('./pages/motionLab').then((module) => ({ default: module.MotionLabPage })))
import { TooltipHost } from './shared/tooltip'

// AnimatePresence retains the exiting element. Keep its route in props so a
// context update cannot mount the incoming player inside the outgoing stage.
function MainView({ nav, playerKind, preparation }: {
  nav: NavState
  playerKind: SessionState['kind']
  preparation: PlaybackPreparation | null
}) {
  const { playerScreenShown } = useRuntime()
  useEffect(() => {
    if (nav.section !== 'player' || !preparation) return
    // Suspense must have resolved and the loading screen must have had a paint opportunity.
    let afterPaint = 0
    const beforePaint = requestAnimationFrame(() => {
      afterPaint = requestAnimationFrame(() => playerScreenShown(preparation))
    })
    return () => {
      cancelAnimationFrame(beforePaint)
      cancelAnimationFrame(afterPaint)
    }
  }, [nav.section, preparation, playerScreenShown])

  switch (nav.section) {
    case 'home':
      return <HomePage />
    case 'videos':
      return <BrowsePage kind="video" />
    case 'music':
      return <BrowsePage kind="audio" />
    case 'playlists':
      return <PlaylistsPage />
    case 'remote':
      return <RemotePage nav={nav} />
    case 'downloads':
      return <DownloadsPage />
    case 'settings':
      return <SettingsPage />
    case 'library':
      if (nav.mediaId != null) return <MediaDetailsPage mediaId={nav.mediaId} />
      return <LibraryPage />
    case 'player':
      if (playerKind === 'audio') return <MusicPlayerPage />
      return <VideoPlayerPage />
    default:
      return <HomePage />
  }
}

function RouteLoading({ label }: { label: string }) {
  return (
    <div className="route-loading" role="status">
      <span className="route-loading-wave" aria-hidden="true">
        <span /><span /><span /><span /><span />
      </span>
      <span>{label}</span>
    </div>
  )
}

function ShellInner() {
  const { nav, settings, booted, session, preparingPlayback, t } = useRuntime()
  const playerKind = preparingPlayback?.kind ?? (session.idle ? 'video' : session.kind)
  const hiddenHostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!settings) return
    applyTypographySettings(settings)
    applyBackgroundImage(settings)
  }, [settings?.fontFamily, settings?.fontSize, settings?.backgroundImageEnabled, settings?.backgroundImage])

  useEffect(() => {
    if (!settings) return
    document.documentElement.lang = settings.language === 'zh' ? 'zh-CN' : 'en'
  }, [settings?.language])

  useEffect(() => {
    if (!settings) return
    document.documentElement.classList.toggle('reduce-motion', settings.reducedMotion)
    document.documentElement.classList.toggle('reduce-transparency', settings.reduceTransparency)
    return () => {
      document.documentElement.classList.remove('reduce-motion', 'reduce-transparency')
    }
  }, [settings?.reducedMotion, settings?.reduceTransparency])

  const enhancedAntialiasing = settings?.enhancedAntialiasing ?? false
  useEffect(() => {
    document.documentElement.classList.toggle('enhanced-antialiasing', enhancedAntialiasing)
    return () => { document.documentElement.classList.remove('enhanced-antialiasing') }
  }, [enhancedAntialiasing])

  const isPlayer = nav.section === 'player'
  const { sceneRef, contentRef } = useLiquidGlassScene<HTMLDivElement, HTMLDivElement>()
  const isHome = nav.section === 'home'
  const pageGlass = !isPlayer && !isHome
  const { sceneRef: pageSceneRef, contentRef: wallpaperRef } = useLiquidGlassScene<HTMLDivElement, HTMLDivElement>(pageGlass)

  const attachMain = useCallback((element: HTMLDivElement | null) => {
    contentRef.current = element
    pageSceneRef.current = element
  }, [contentRef, pageSceneRef])
  const isLibrary = nav.section === 'library'
  const isNetwork = nav.section === 'remote'
  const isNetworkWorkspace = isNetwork && ['sources', 'browser'].includes(nav.remoteTab ?? 'sources')
  const isSettings = nav.section === 'settings'
  const loadingLabel = isNetworkWorkspace
    ? t('loadingNetworkMedia')
    : settings?.language === 'zh' ? '正在加载…' : 'Loading…'
  const isCinema = !isPlayer
  const reducedMotion = settings?.reducedMotion ?? true
  const systemReducedMotion = useReducedMotion() ?? false
  const motionReduced = reducedMotion || systemReducedMotion
  const routeKey = nav.section === 'library' && nav.mediaId != null
    ? `library:${nav.mediaId}`
    : nav.section === 'playlists' && nav.playlistId != null
      ? `playlists:${nav.playlistId}`
      : nav.section === 'remote'
        ? `remote:${nav.remoteTab ?? 'sources'}:${nav.sourceId ?? ''}:${nav.remoteProtocol ?? ''}`
        : nav.section === 'player'
          ? `player:${playerKind}`
          : nav.section
  const routeTransition = reducedMotion
    ? { duration: 0.1, ease: 'linear' as const }
    : { duration: 0.24, ease: [0.16, 1, 0.3, 1] as const }

  useEffect(() => {
    document.body.classList.toggle('home-mode', isCinema)
    document.body.classList.toggle('library-mode', isLibrary)
    document.body.classList.toggle('network-mode', isNetwork)
    document.body.classList.toggle('settings-mode', isSettings)
    return () => {
      document.body.classList.remove('home-mode')
      document.body.classList.remove('library-mode')
      document.body.classList.remove('network-mode')
      document.body.classList.remove('settings-mode')
    }
  }, [isCinema, isLibrary, isNetwork, isSettings])

  return (
    <MotionConfig reducedMotion={motionReduced ? 'always' : 'never'}>
      <div id={glassOverlayId} className="aurora-frame" ref={sceneRef} data-liquid-scene="">
        {settings == null
          ? <div className="startup-animation" aria-hidden="true" />
          : settings.startupAnimationEnabled
            ? <StartupAnimation
                ready={booted}
                reducedMotion={settings.reducedMotion}
                fontFamily={settings.fontFamily}
                fontSize={settings.fontSize}
              />
            : null}
        <AnimatePresence initial={false}>
          {!isPlayer && <WindowChrome key="window-chrome" />}
        </AnimatePresence>
        <motion.div
          layout={reducedMotion || isPlayer ? false : 'position'}
          className={`shell ${isCinema ? 'home-shell prism-shell' : ''} ${isHome ? 'cinema-home-shell' : ''} ${isLibrary ? 'library-shell' : ''} ${isLibrary || isNetworkWorkspace ? 'cinema-library-shell' : ''} ${isNetwork ? 'network-shell' : ''} ${isSettings ? 'settings-shell' : ''}`}
          transition={routeTransition}
        >
          <AnimatePresence initial={false}>
            {!isPlayer && <NavigationDock key="navigation" />}
          </AnimatePresence>
          <motion.div ref={attachMain} className="main" data-liquid-scene={pageGlass ? '' : undefined} layout={reducedMotion || isPlayer ? false : 'position'} transition={routeTransition}>
            {pageGlass && <div ref={wallpaperRef} className="glass-page-wallpaper" aria-hidden="true" />}
            {!isPlayer && !booted ? (
              <div className="center" style={{ flex: 1 }}>
                <div className="skeleton" style={{ width: 420, height: 120, borderRadius: 20 }} />
              </div>
            ) : (
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={routeKey}
                  className="route-stage"
                  initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
                  transition={routeTransition}
                >
                  <Suspense fallback={<RouteLoading label={loadingLabel} />}>
                    <MainView nav={nav} playerKind={playerKind} preparation={preparingPlayback} />
                  </Suspense>
                </motion.div>
              </AnimatePresence>
            )}
            <AnimatePresence initial={false}>
              {!isPlayer && !session.idle && !isHome && !isLibrary && !isNetwork && !isSettings && <MiniPlayer key="mini-player" />}
            </AnimatePresence>
          </motion.div>
          {!isPlayer && <ToastHost />}
          <div ref={hiddenHostRef} style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden', opacity: 0, pointerEvents: 'none' }} />
        </motion.div>
        <DialogHost />
        <CtxMenuHost />
        {!isPlayer && <HudHost />}
        <GlobalShortcuts />
        <DragDropImporter />
        <TooltipHost />
      </div>
    </MotionConfig>
  )
}

export default function App() {
  useScrollbarVisibility()
  if (new URLSearchParams(window.location.search).get('page') === 'motion-lab') {
    return <><MotionLabPage /><TooltipHost /></>
  }

  return (
    <RuntimeProvider>
      <ShellInner />
    </RuntimeProvider>
  )
}

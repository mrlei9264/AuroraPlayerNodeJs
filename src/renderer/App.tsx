import { ToolsHost } from './shell/tools'
import { PAGE_ENTER, PAGE_EXIT, pageDirection, pageKey } from './core/pageMotion'
import { useSystemReducedMotion } from './core/systemMotion'
import { VisualQualityProvider, useVisualQuality } from './core/visualQuality'
import React, { useCallback, useEffect, useRef, useLayoutEffect, useState, lazy, Suspense } from 'react'
import { AnimatePresence, MotionConfig, motion, useIsPresent } from 'motion/react'
import { RuntimeProvider, useRuntime, type PlaybackPreparation } from './core/runtime'
import type { NavState, SessionState } from '../shared/types'
import { WindowChrome, NavigationDock, DialogHost, CtxMenuHost, HudHost, GlobalShortcuts, DragDropImporter } from './shell/shell'
import { glassOverlayId, useLiquidGlassScene } from './shared/liquidGlass'
import { useScrollbarVisibility } from './shared/scrollbarVisibility'
import { DynamicIsland } from './shell/notifications'
const HomePage = lazy(() => import('./pages/home').then((module) => ({ default: module.HomePage })))
const BrowsePage = lazy(() => import('./pages/browse').then((module) => ({ default: module.BrowsePage })))
const LibraryPage = lazy(() => import('./pages/library').then((module) => ({ default: module.LibraryPage })))
const PlaylistsPage = lazy(() => import('./pages/playlists').then((module) => ({ default: module.PlaylistsPage })))
const RemotePage = lazy(() => import('./pages/remote').then((module) => ({ default: module.RemotePage })))
const DownloadsPage = lazy(() => import('./pages/downloads').then((module) => ({ default: module.DownloadsPage })))
const SettingsPage = lazy(() => import('./pages/settings').then((module) => ({ default: module.SettingsPage })))
const VideoPlayerPage = lazy(() => import('./pages/playerVideo').then((module) => ({ default: module.VideoPlayerPage })))
const MusicPlayerPage = lazy(() => import('./pages/playerMusic').then((module) => ({ default: module.MusicPlayerPage })))
const OnlineMusicPage = lazy(() => import('./pages/onlineMusic'))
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
  const { playerScreenShown } = useRuntime('playerScreenShown')
  useEffect(() => {
    if (nav.section !== 'player' || !preparation) return
    // Minimized windows can suspend animation frames during a queue change.
    if (document.hidden) {
      playerScreenShown(preparation)
      return
    }
    const onHidden = () => {
      if (document.hidden) playerScreenShown(preparation)
    }
    document.addEventListener('visibilitychange', onHidden)
    // Suspense must have resolved and the loading screen must have had a paint opportunity.
    let afterPaint = 0
    const beforePaint = requestAnimationFrame(() => {
      afterPaint = requestAnimationFrame(() => playerScreenShown(preparation))
    })
    return () => {
      document.removeEventListener('visibilitychange', onHidden)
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
    case 'onlineMusic':
      return <OnlineMusicPage />
    case 'playlists':
      return <PlaylistsPage playlistId={nav.playlistId} />
    case 'remote':
      return <RemotePage nav={nav} />
    case 'downloads':
      return <DownloadsPage />
    case 'settings':
      return <SettingsPage />
    case 'library':
      if (nav.mediaId != null) return <MediaDetailsPage mediaId={nav.mediaId} fromHome={nav.detailsOrigin === 'home'} />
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

function RouteStage({ nav, previous, onShown, reducedMotion, saver, children }: React.PropsWithChildren<{
  nav: NavState
  previous: NavState
  onShown: (nav: NavState) => void
  reducedMotion: boolean
  saver: boolean
}>) {
  const present = useIsPresent()
  // An interrupted navigation can skip a destination in wait mode. Measure
  // direction from the last mounted page, not from the last requested one.
  const [direction] = useState(() => pageDirection(previous, nav))
  useLayoutEffect(() => { onShown(nav) }, [nav, onShown])
  const fadeOnly = saver || !direction
  return (
    <motion.div
      className="route-stage"
      inert={!present}
      initial={reducedMotion ? false : { opacity: 0, x: fadeOnly ? 0 : direction * 14 }}
      animate={{ opacity: 1, x: 0 }}
      exit={reducedMotion ? { opacity: 1, transition: { duration: 0 } } : PAGE_EXIT}
      transition={reducedMotion ? { duration: 0 } : fadeOnly ? { duration: 0.13 } : PAGE_ENTER}
    >
      {children}
    </motion.div>
  )
}

function isNetworkWorkspacePage(nav: NavState) {
  return nav.section === 'remote' && ['sources', 'browser'].includes(nav.remoteTab ?? 'sources')
}

function ShellInner() {
  const { nav, settings, booted, playerRoute, preparingPlayback, t } = useRuntime('nav', 'settings', 'booted', 'playerRoute', 'preparingPlayback', 't')
  const playerKind = preparingPlayback?.kind ?? (playerRoute.idle ? 'video' : playerRoute.kind)
  const quality = useVisualQuality()
  const systemReducedMotion = useSystemReducedMotion()
  const reducedMotion = (settings?.reducedMotion ?? true) || systemReducedMotion
  const hiddenHostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!settings) return
    applyTypographySettings(settings)
    document.documentElement.style.setProperty('--wallpaper-shade', (100 - settings.backgroundStrength) + '%')
    applyBackgroundImage(settings)
  }, [settings?.fontFamily, settings?.fontSize, settings?.backgroundImageEnabled, settings?.backgroundImage, settings?.backgroundStrength])

  useEffect(() => {
    if (!settings) return
    document.documentElement.lang = settings.language === 'zh' ? 'zh-CN' : 'en'
  }, [settings?.language])

  useLayoutEffect(() => {
    if (!settings) return
    document.documentElement.classList.toggle('reduce-motion', reducedMotion)
    document.documentElement.classList.toggle('reduce-transparency', settings.reduceTransparency)
    return () => {
      document.documentElement.classList.remove('reduce-motion', 'reduce-transparency')
    }
  }, [reducedMotion, settings?.reduceTransparency])

  // Keep the shell's page-specific layout and glass until the old content has left.
  const [shownPage, setShownPage] = useState(nav)
  const isCinema = shownPage.section !== 'player'
  const showChrome = isCinema && nav.section !== 'player'
  const { sceneRef, contentRef } = useLiquidGlassScene<HTMLDivElement, HTMLDivElement>()
  const isHome = shownPage.section === 'home'
  const pageGlass = isCinema && !isHome
  const { sceneRef: pageSceneRef, contentRef: wallpaperRef } = useLiquidGlassScene<HTMLDivElement, HTMLDivElement>(pageGlass)

  const attachMain = useCallback((element: HTMLDivElement | null) => {
    contentRef.current = element
    pageSceneRef.current = element
  }, [contentRef, pageSceneRef])
  const isLibrary = shownPage.section === 'library'
  const isNetwork = shownPage.section === 'remote'
  const isNetworkWorkspace = isNetworkWorkspacePage(shownPage)
  const isSettings = shownPage.section === 'settings'
  const loadingLabel = isNetworkWorkspacePage(nav)
    ? t('loadingNetworkMedia')
    : settings?.language === 'zh' ? '正在加载…' : 'Loading…'

  useLayoutEffect(() => {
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
    <MotionConfig reducedMotion={reducedMotion ? 'always' : 'never'}>
      <div id={glassOverlayId} className="aurora-frame" data-quality={quality} ref={sceneRef} data-liquid-scene="">
        {settings == null
          ? <div className="startup-animation" aria-hidden="true" />
          : <StartupAnimation
            mode={quality === 'saver' ? 'quick' : settings.startupMode}
            accent={settings.accentOverride}
            enabled={settings.startupAnimationEnabled}
            accentIndex={settings.accentIndex}
            ready={booted}
            reducedMotion={reducedMotion}
            fontFamily={settings.fontFamily}
            fontSize={settings.fontSize}
          />}
        <AnimatePresence initial={false}>
          {showChrome && <WindowChrome key="window-chrome" />}
        </AnimatePresence>
        <div
          className={`shell ${isCinema ? 'home-shell prism-shell' : ''} ${isHome ? 'cinema-home-shell' : ''} ${isLibrary ? 'library-shell' : ''} ${isLibrary || isNetworkWorkspace ? 'cinema-library-shell' : ''} ${isNetwork ? 'network-shell' : ''} ${isSettings ? 'settings-shell' : ''}`}
        >
          <AnimatePresence initial={false}>
            {showChrome && <NavigationDock key="navigation" />}
          </AnimatePresence>
          <div ref={attachMain} className="main" data-liquid-scene={pageGlass ? '' : undefined}>
            {pageGlass && <div ref={wallpaperRef} className="glass-page-wallpaper" aria-hidden="true" />}
            {!booted ? (
              <div className="center" style={{ flex: 1 }}>
                <div className="skeleton" style={{ width: 420, height: 120, borderRadius: 20 }} />
              </div>
            ) : (
              <AnimatePresence mode="wait" initial={false}>
                <RouteStage
                  key={pageKey(nav, playerKind)}
                  nav={nav}
                  previous={shownPage}
                  onShown={setShownPage}
                  reducedMotion={reducedMotion}
                  saver={quality === 'saver'}
                >
                  <Suspense fallback={<RouteLoading label={loadingLabel} />}>
                    <MainView nav={nav} playerKind={playerKind} preparation={preparingPlayback} />
                  </Suspense>
                </RouteStage>
              </AnimatePresence>
            )}
          </div>
          <div ref={hiddenHostRef} style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden', opacity: 0, pointerEvents: 'none' }} />
        </div>
        <DynamicIsland />
        <DialogHost />
        <CtxMenuHost />
        {showChrome && <HudHost />}
        <GlobalShortcuts />
        <DragDropImporter />
        <ToolsHost />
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
      <VisualQualityProvider><ShellInner /></VisualQualityProvider>
    </RuntimeProvider>
  )
}

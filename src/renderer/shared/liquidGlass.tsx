import { useVisualQuality } from '../core/visualQuality'
import { useEffect, useRef } from 'react'
import type { GlassSceneController } from '@glass-sdk/liquid-glass/dom'
import { useRuntime } from '../core/runtime'

const solidMaterial = '(prefers-reduced-transparency: reduce), (forced-colors: active)'
const surfaceSelector = '[data-liquid-surface]'
const sceneSelector = '[data-liquid-scene]'
const glassMarkerSelector = surfaceSelector + ', ' + sceneSelector
const maxSceneSurfaces = 10
type GlassGpu = { requestAdapter(): Promise<{ isFallbackAdapter?: boolean; info?: { isFallbackAdapter?: boolean } } | null> }
type GlassNavigator = Navigator & { gpu?: GlassGpu }
type CreateScene = typeof import('@glass-sdk/liquid-glass/dom')['createGlassScene']
let adapterProbe: Promise<boolean> | undefined

function hasGlassAdapter(gpu: GlassGpu) {
  adapterProbe ??= gpu.requestAdapter().then(adapter => !!adapter && !adapter.isFallbackAdapter && !adapter.info?.isFallbackAdapter, () => false).then((available) => {
    if (!available) adapterProbe = undefined
    return available
  })
  return adapterProbe
}

function containsGlassMarker(node: Node) {
  return node instanceof HTMLElement && (node.matches(glassMarkerSelector) || node.querySelector(glassMarkerSelector) !== null)
}

export const glassOverlayId = 'aurora-glass-overlay'

export function glassOverlayRoot() {
  return document.getElementById(glassOverlayId) ?? document.body
}

/** Register decorative optical surfaces without changing the controls' DOM or hit areas. */
export function useLiquidGlassScene<Scene extends HTMLElement, Content extends HTMLElement>(enabled = true) {
  const { settings, playerRoute } = useRuntime('settings', 'playerRoute')
  const sceneRef = useRef<Scene>(null)
  const contentRef = useRef<Content>(null)
  const quality = useVisualQuality()
  const videoPlaying = !playerRoute.idle && playerRoute.kind === 'video'
  const allowsGlass = enabled && !videoPlaying && quality !== 'saver' && settings != null && !settings.reduceTransparency

  useEffect(() => {
    const root = sceneRef.current
    const content = contentRef.current
    const gpu = (navigator as GlassNavigator).gpu
    if (!allowsGlass || !root || !content || !window.isSecureContext || !gpu) return

    const preference = window.matchMedia(solidMaterial)
    const surfaces = new Map<HTMLElement, () => void>()
    let createScene: CreateScene | undefined
    let controller: GlassSceneController | undefined
    let active = true
    let generation = 0

    const disposeScene = () => {
      for (const [element, remove] of surfaces) {
        remove()
        delete element.dataset.liquidReady
      }
      surfaces.clear()
      controller?.dispose()
      controller = undefined
      delete root.dataset.glassReady
    }

    const syncSurfaces = () => {
      if (!createScene) return
      const current = new Set(Array.from(root.querySelectorAll<HTMLElement>(surfaceSelector))
        .filter((element) => element.closest(sceneSelector) === root)
        .slice(0, maxSceneSurfaces))
      if (!current.size) {
        if (controller) disposeScene()
        return
      }
      if (!controller) {
        controller = createScene(root, {
          maxSurfaces: maxSceneSurfaces,
          onDiagnostic({ error, maps, surfaces: count }) {
            if (!error && maps < count) return
            for (const element of surfaces.keys()) {
              element.toggleAttribute('data-liquid-ready', !error)
            }
          },
        })
        controller.setContent(content)
      }
      for (const [element, remove] of surfaces) {
        if (current.has(element)) continue
        remove()
        delete element.dataset.liquidReady
        surfaces.delete(element)
      }
      for (const element of current) {
        if (surfaces.has(element)) continue
        const style = getComputedStyle(element)
        const clear = element.dataset.liquidSurface === 'clear'
        const pane = element.classList.contains('liquid-pane-optics')
        surfaces.set(element, controller.addSurface(element, {
          appearance: clear ? 'light' : 'dark',
          material: clear ? 'clear' : 'regular',
          radius: parseFloat(style.borderTopLeftRadius) || 0,
          refraction: pane ? 32 : clear ? 58 : 42,
        }))
      }
    }
    const observer = new MutationObserver((mutations) => {
      if (mutations.some((mutation) => mutation.type === 'attributes' ||
        Array.from(mutation.addedNodes).some(containsGlassMarker) ||
        Array.from(mutation.removedNodes).some(containsGlassMarker))) {
        syncSurfaces()
      }
    })
    const stop = () => {
      observer.disconnect()
      createScene = undefined
      disposeScene()
    }
    const update = async () => {
      const request = ++generation
      stop()
      if (preference.matches || document.hidden) return
      try {
        const available = await hasGlassAdapter(gpu)
        if (!available || !active || request !== generation) return
        const { createGlassScene } = await import('@glass-sdk/liquid-glass/dom')
        if (!active || request !== generation) return
        createScene = createGlassScene
        syncSurfaces()
        observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-liquid-scene'] })
      } catch {
        if (active && request === generation) stop()
      }
    }

    void update()
    preference.addEventListener('change', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      active = false
      preference.removeEventListener('change', update)
      document.removeEventListener('visibilitychange', update)
      stop()
    }
  }, [allowsGlass])

  return { sceneRef, contentRef }
}

export function LiquidGlass({ material = 'clear', pane = false }: { material?: 'clear' | 'regular'; pane?: boolean }) {
  const quality = useVisualQuality()
  if (quality === 'saver' || (quality === 'balanced' && pane)) return null
  return <span className={pane ? 'liquid-optics liquid-pane-optics' : 'liquid-optics'} data-liquid-surface={material} aria-hidden="true" />
}

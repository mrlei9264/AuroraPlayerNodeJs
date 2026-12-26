import { colorThemeAt } from '../../shared/colorThemes'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import startupAnimationIconUrl from '../assets/icon/app_icon.png'
import { fontFamilyStack } from '../core/appearance'
import { startStartupScene } from './startupScene'

const TITLE = 'Welcome to Aurora'
const HANDOFF_MS = 760
const FADE_MS = 220
const REDUCED_EXIT_MS = 100
const MAX_WAIT_MS = 10000

type Exit = 'handoff' | 'fade'

interface StartupAnimationProps {
  mode: 'full' | 'simple' | 'quick'
  accent: string
  enabled: boolean
  accentIndex: number
  ready: boolean
  onFinished?: () => void
  reducedMotion: boolean
  fontFamily: string
  fontSize: number
}

export function StartupAnimation({ enabled, mode, accent, accentIndex, ready, onFinished, reducedMotion, fontFamily, fontSize }: StartupAnimationProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [introFinished, setIntroFinished] = useState(false)
  const [sceneFailed, setSceneFailed] = useState(false)
  const [exit, setExit] = useState<Exit | null>(null)
  // Preferences changed in Settings apply to the next launch only.
  const [visible, setVisible] = useState(enabled)
  const [theme] = useState(() => {
    const base = colorThemeAt(accentIndex)
    return accent ? { ...base, start: accent } : base
  })
  const [intro] = useState(mode)
  const finish = useCallback((mode: Exit) => setExit((current) => current ?? mode), [])
  const handoff = exit === 'handoff' && !reducedMotion
  const exitDuration = reducedMotion ? REDUCED_EXIT_MS : handoff ? HANDOFF_MS : FADE_MS
  const exitClass = handoff ? ' is-handing-off' : exit ? ' is-fading' : ''
  const staticLogo = reducedMotion || sceneFailed || intro !== 'full'

  useEffect(() => {
    const canvas = canvasRef.current
    if (!visible || staticLogo || !canvas) return

    const titleFont = `500 ${fontSize * 7}px ${fontFamilyStack(fontFamily)}`
    const image = new Image()
    image.src = startupAnimationIconUrl
    let active = true
    let stopScene: (() => void) | null = null
    Promise.all([image.decode(), document.fonts.load(titleFont, TITLE).catch(() => [])])
      .then(() => {
        if (!active) return
        stopScene = startStartupScene(canvas, image, TITLE, titleFont, theme, () => setIntroFinished(true))
        if (!stopScene) setSceneFailed(true)
      })
      .catch(() => {
        if (active) setSceneFailed(true)
      })
    return () => {
      active = false
      stopScene?.()
    }
  }, [visible, staticLogo, fontFamily, fontSize, theme])

  useEffect(() => {
    if (!visible || exit) return
    const timer = window.setTimeout(() => finish('fade'), MAX_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [visible, exit, finish])

  useEffect(() => {
    if (!visible || !ready) return
    if (reducedMotion || sceneFailed) finish('fade')
    else if (intro !== 'full') {
      const timer = window.setTimeout(() => finish('fade'), intro === 'quick' ? 120 : 1040)
      return () => window.clearTimeout(timer)
    } else if (introFinished) finish('handoff')
  }, [visible, intro, finish, introFinished, ready, reducedMotion, sceneFailed])

  useEffect(() => {
    if (!exit) return
    const timer = window.setTimeout(() => setVisible(false), exitDuration)
    return () => window.clearTimeout(timer)
  }, [exit, exitDuration])

  useEffect(() => {
    if (!visible || exit) return
    const skip = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      finish('fade')
    }
    window.addEventListener('keydown', skip, true)
    return () => window.removeEventListener('keydown', skip, true)
  }, [exit, finish, visible])

  useEffect(() => {
    if (!visible) onFinished?.()
  }, [visible, onFinished])

  if (!visible) return null

  return (
    <div
      data-intro={reducedMotion ? 'quick' : intro} className={`startup-sequence${exitClass}${staticLogo ? ' is-static' : ''}`}
      style={{ '--startup-exit-duration': `${exitDuration}ms` } as React.CSSProperties}
      role="status"
      aria-label={TITLE}
      onClick={() => finish('fade')}
    >
      <div className="startup-backdrop" aria-hidden="true" />
      {staticLogo
        ? <img className="startup-static-logo" src={startupAnimationIconUrl} alt="" draggable={false} />
        : <canvas className="startup-scene" ref={canvasRef} aria-hidden="true" />}
    </div>
  )
}

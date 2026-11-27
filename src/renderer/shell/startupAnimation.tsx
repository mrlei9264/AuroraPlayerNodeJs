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
  ready: boolean
  reducedMotion: boolean
  fontFamily: string
  fontSize: number
}

export function StartupAnimation({ ready, reducedMotion, fontFamily, fontSize }: StartupAnimationProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [systemReducedMotion, setSystemReducedMotion] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
  const reduceMotion = reducedMotion || systemReducedMotion
  const [introFinished, setIntroFinished] = useState(false)
  const [sceneFailed, setSceneFailed] = useState(false)
  const [exit, setExit] = useState<Exit | null>(null)
  const [visible, setVisible] = useState(true)
  const finish = useCallback((mode: Exit) => setExit((current) => current ?? mode), [])
  const handoff = exit === 'handoff' && !reduceMotion
  const exitDuration = reduceMotion ? REDUCED_EXIT_MS : handoff ? HANDOFF_MS : FADE_MS
  const exitClass = handoff ? ' is-handing-off' : exit ? ' is-fading' : ''
  const staticLogo = reduceMotion || sceneFailed

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setSystemReducedMotion(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!visible || reduceMotion || !canvas) return

    const titleFont = `500 ${fontSize * 7}px ${fontFamilyStack(fontFamily)}`
    const image = new Image()
    image.src = startupAnimationIconUrl
    let active = true
    let stopScene: (() => void) | null = null
    Promise.all([image.decode(), document.fonts.load(titleFont, TITLE).catch(() => [])])
      .then(() => {
        if (!active) return
        stopScene = startStartupScene(canvas, image, TITLE, titleFont, () => setIntroFinished(true))
        if (!stopScene) setSceneFailed(true)
      })
      .catch(() => {
        if (active) setSceneFailed(true)
      })
    return () => {
      active = false
      stopScene?.()
    }
  }, [visible, reduceMotion, fontFamily, fontSize])

  useEffect(() => {
    if (exit) return
    const timer = window.setTimeout(() => finish('fade'), MAX_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [exit, finish])

  useEffect(() => {
    if (!ready) return
    if (reduceMotion || sceneFailed) finish('fade')
    else if (introFinished) finish('handoff')
  }, [finish, introFinished, ready, reduceMotion, sceneFailed])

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

  if (!visible) return null

  return (
    <div
      className={`startup-sequence${exitClass}${staticLogo ? ' is-static' : ''}`}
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

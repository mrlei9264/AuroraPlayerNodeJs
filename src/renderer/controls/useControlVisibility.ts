import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'

const HIDE_DELAY = 2400

export function useControlVisibility(fullscreen: boolean, locked: boolean, mediaId: number | null) {
  const [awake, setAwake] = useState(true)
  const [nearControls, setNearControls] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const wake = useCallback(() => {
    setAwake(true)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setAwake(false), HIDE_DELAY)
  }, [])

  useEffect(() => {
    // Give the viewer time to continue interacting after a menu or scrub ends.
    if (fullscreen) setNearControls(false)
    if (!locked) wake()
    return () => clearTimeout(timer.current)
  }, [fullscreen, locked, mediaId, wake])

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (fullscreen || event.pointerType === 'touch') wake()
    else setNearControls(event.clientY >= window.innerHeight - 176)
  }
  const onPointerLeave = () => {
    setNearControls(false)
    if (!locked) setAwake(false)
  }

  return {
    visible: locked || awake || (!fullscreen && nearControls),
    onPointerMove,
    onPointerLeave,
    wake
  }
}

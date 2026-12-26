import { useVisualQuality } from '../core/visualQuality'
import React, { useLayoutEffect, useRef } from 'react'
import { motion } from 'motion/react'

export function TabHighlight({ reducedMotion }: { reducedMotion: boolean }) {
  return <motion.span className="tab-active-motion" layoutId="tab-active" aria-hidden="true"
    transition={reducedMotion ? { duration: 0 } : { type: 'spring', stiffness: 390, damping: 34, mass: 0.74 }} />
}

// The stage already animates on mount. Only reveal the leading items when
// the user changes views. Scrolling and playback ticks must not replay it.
export function useItemRevealAnimation(key: string, reducedMotion: boolean, ref: React.RefObject<HTMLElement | null>, selector = '[data-item-reveal]') {
  const previous = useRef(key)
  const quality = useVisualQuality()
  useLayoutEffect(() => {
    const changed = previous.current !== key
    previous.current = key
    const grid = ref.current
    if (!changed || !grid || reducedMotion || quality === 'saver') return
    const animations: Animation[] = []
    for (const node of grid.querySelectorAll<HTMLElement>(selector)) {
      animations.push(node.animate([
        { opacity: 0.45, transform: 'translateY(5px)' },
        { opacity: 1, transform: 'none' }
      ], { duration: 175, delay: Math.min(animations.length, 4) * 12, easing: 'cubic-bezier(.2,.85,.25,1)', fill: 'backwards' }))
      if (animations.length === 12) break
    }
    return () => { for (const animation of animations) animation.cancel() }
  }, [key, reducedMotion, quality, ref, selector])
}

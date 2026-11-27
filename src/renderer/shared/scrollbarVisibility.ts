import { useEffect } from 'react'

export function useScrollbarVisibility() {
  useEffect(() => {
    const timers = new Map<Element, number>()
    const onScroll = (event: Event) => {
      const target = event.target === document ? document.scrollingElement : event.target
      if (!(target instanceof Element)) return
      const previous = timers.get(target)
      if (previous !== undefined) window.clearTimeout(previous)
      else target.setAttribute('data-scroll-active', '')
      timers.set(target, window.setTimeout(() => {
        target.removeAttribute('data-scroll-active')
        timers.delete(target)
      }, 620))
    }

    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      document.removeEventListener('scroll', onScroll, true)
      for (const [target, timer] of timers) {
        window.clearTimeout(timer)
        target.removeAttribute('data-scroll-active')
      }
    }
  }, [])
}

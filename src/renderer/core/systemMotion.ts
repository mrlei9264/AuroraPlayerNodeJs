import { useSyncExternalStore } from 'react'

const preference = typeof window === 'undefined' ? null : window.matchMedia?.('(prefers-reduced-motion: reduce)')
const read = () => preference?.matches ?? false

function subscribe(notify: () => void) {
  preference?.addEventListener('change', notify)
  return () => preference?.removeEventListener('change', notify)
}

export function useSystemReducedMotion() {
  return useSyncExternalStore(subscribe, read, () => false)
}

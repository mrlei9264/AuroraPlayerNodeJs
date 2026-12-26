import { useSyncExternalStore } from 'react'

export type Panel = 'add' | 'edit'
type Request = { panel: Panel; ids: number[] }
let request: Request | null = null
const listeners = new Set<() => void>()
export function openTools(panel: Panel | null, ids: number[] = []) {
  request = panel ? { panel, ids } : null
  for (const listen of listeners) listen()
}
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
const snapshot = () => request
export const useToolRequest = () => useSyncExternalStore(subscribe, snapshot, snapshot)

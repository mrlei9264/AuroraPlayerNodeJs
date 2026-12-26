import { createContext, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'

export function createSelectorStore<T extends object>() {
  function create(initial: T) {
    let value = initial
    const listeners = new Set<() => void>()
    return {
      get: () => value,
      subscribe(fn: () => void) {
        listeners.add(fn)
        return () => { listeners.delete(fn) }
      },
      set(next: T) {
        if (value === next) return
        value = next
        for (const fn of listeners) fn()
      }
    }
  }
  const Context = createContext<ReturnType<typeof create>>(null as never)
  function useProvider(value: T) {
    const [store] = useState(() => create(value))
    useLayoutEffect(() => { store.set(value) }, [store, value])
    return store
  }
  function useSlice<K extends keyof T = keyof T>(...fields: K[]): Pick<T, K> {
    const store = useContext(Context)
    const snapshot = useMemo(() => {
      let prior: Pick<T,K> | undefined
      return () => {
        const next = store.get()
        if (prior && fields.length && fields.every(field => Object.is(next[field], prior![field]))) return prior
        prior = fields.length ? Object.fromEntries(fields.map(key => [key,next[key]])) as Pick<T,K> : next
        return prior
      }
    }, [store, fields.join('|')])
    return useSyncExternalStore(store.subscribe, snapshot, snapshot)
  }
  return { Context, useProvider, useSlice }
}

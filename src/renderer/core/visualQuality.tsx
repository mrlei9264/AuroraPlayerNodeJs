import React, { createContext, useContext, useEffect, useState } from 'react'
import type { AppSettingsData } from '../../shared/settings'
import { useRuntime } from './runtime'

type Quality = Exclude<AppSettingsData['visualQuality'], 'auto'>
const QualityContext = createContext<Quality>('balanced')
export const useVisualQuality = () => useContext(QualityContext)

// Sample short windows instead of maintaining a permanent animation loop.
// Demand several smooth samples before restoring expensive surfaces.
export function VisualQualityProvider({ children }: React.PropsWithChildren) {
  const { settings } = useRuntime('settings')
  const mode = settings?.visualQuality ?? 'auto'
  const lowCoreCount = navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4
  const [automatic, setAutomatic] = useState<Quality>(lowCoreCount ? 'balanced' : 'high')
  useEffect(() => {
    if (mode !== 'auto') return
    let timer = 0
    let frame = 0
    let smooth = 0
    let slow = 0
    const sample = () => {
      let previous = 0
      const intervals: number[] = []
      let count = 0
      const measure = (time: number) => {
        if (previous) intervals.push(time - previous)
        previous = time
        if (++count < 40) {
          frame = requestAnimationFrame(measure)
          return
        }
        const baseline = intervals.sort((a,b) => a-b)[5] ?? 16.67
        const delayed = intervals.filter(ms => ms > Math.min(42, Math.max(12, baseline * 1.55))).length
        slow = delayed >= 8 ? slow + 1 : 0
        smooth = delayed <= 1 ? smooth + 1 : 0
        if (slow >= 4) setAutomatic('saver')
        else if (slow >= 2) setAutomatic('balanced')
        if (smooth >= 4) {
          setAutomatic(previous => previous === 'saver' || lowCoreCount ? 'balanced' : 'high')
          smooth = 0
        }
        timer = window.setTimeout(sample, 6000)
      }
      frame = requestAnimationFrame(measure)
    }
    const stop = () => { clearTimeout(timer); cancelAnimationFrame(frame) }
    const update = () => {
      stop()
      if (!document.hidden) timer = window.setTimeout(sample, 1500)
    }
    update()
    document.addEventListener('visibilitychange', update)
    return () => { stop(); document.removeEventListener('visibilitychange', update) }
  }, [mode, lowCoreCount])
  return <QualityContext.Provider value={mode === 'auto' ? automatic : mode}>{children}</QualityContext.Provider>
}

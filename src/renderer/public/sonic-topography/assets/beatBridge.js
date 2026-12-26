const clamp = (value) => Math.max(0, Math.min(1, Number(value) || 0))
const frequencyStops = [[0, 20], [4, 60], [12, 160], [24, 400], [45, 1000], [81, 2600], [120, 5000], [180, 8000], [255, 12000]]
export const visualizerSpectrum = new Float32Array(128)
let beatListener = null

export function updateVisualizerSpectrum(samples) {
  const source = visualizerSpectrum
  for (let band = 0; band < source.length; band++) source[band] = clamp(samples?.[band])

  // The legacy audio listener still expects its fixed sub-bass/bass/mid/treble layout.
  return Array.from({ length: 512 }, (_, index) => {
    if (index > 255) return 0
    let stop = 1
    while (stop < frequencyStops.length - 1 && index > frequencyStops[stop][0]) stop++
    const [from, low] = frequencyStops[stop - 1]
    const [to, high] = frequencyStops[stop]
    const hz = low + (high - low) * (index - from) / (to - from)
    const band = Math.max(0, Math.min(source.length - 1, Math.log(hz / 20) / Math.log(12000 / 20) * (source.length - 1)))
    const first = Math.floor(band)
    return source[first] + (source[Math.min(first + 1, source.length - 1)] - source[first]) * (band - first)
  })
}

export function registerBeatBridge(engine) {
  // The bundled scene registers its audio engine before its trigger exists.
  // Resolve it at beat time and undo the scene's 40x gain and 0.4 shader scale.
  const listener = typeof engine === 'function' ? engine
    : strength => engine.onFreqTrigger?.(strength / 16, 'Kick', 'Pulse')
  beatListener = listener
  return () => {
    if (beatListener === listener) beatListener = null
  }
}

export function applyVisualizerBeat(beat, pulse = beat) {
  window.__auroraBeatEnvelope = clamp(pulse)
  const strength = clamp(beat)
  if (strength > 0) beatListener?.(strength)
}

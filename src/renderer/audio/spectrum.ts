import { frequencyForBand, SPECTRUM_BANDS } from './frequencyBands'

export interface VisualizerAudioFrame {
  samples: number[]
  beat: number
  pulse: number
}

const frequencies = Array.from({ length: SPECTRUM_BANDS }, (_, i) => frequencyForBand(i))
const clampLevel = (level: number) => Math.max(0, Math.min(1, level))
const HISTORY_MS = 850

/** Detect onsets before display smoothing; sustained bass is not a new beat. */
export class AudioVisualizerDynamics {
  private previous = new Float32Array(SPECTRUM_BANDS)
  private baseline = new Float32Array(SPECTRUM_BANDS)
  private envelope = new Float32Array(SPECTRUM_BANDS)
  private history: Array<{ at: number; flux: number }> = []
  private lastAt: number | null = null
  private startedAt: number | null = null
  private lastBeatAt = -Infinity
  private slowBass = 0
  private pulse = 0

  reset(): void {
    this.previous.fill(0)
    this.baseline.fill(0)
    this.envelope.fill(0)
    this.history = []
    this.lastAt = this.startedAt = null
    this.lastBeatAt = -Infinity
    this.slowBass = this.pulse = 0
  }

  process(spectrum: ArrayLike<number>, playing: boolean, now = performance.now()): VisualizerAudioFrame {
    if (!playing) {
      this.reset()
      return { samples: new Array<number>(SPECTRUM_BANDS).fill(0), beat: 0, pulse: 0 }
    }
    // A background window can skip frames entirely. Do not turn the first
    // frame after a long gap into an artificial onset.
    if (this.lastAt != null && now - this.lastAt >= HISTORY_MS) this.reset()
    const samples = Array.from({ length: SPECTRUM_BANDS }, (_, index) => clampLevel(Number(spectrum[index]) || 0))
    const dt = this.lastAt == null ? 0.02 : Math.min(0.1, Math.max(0.001, (now - this.lastAt) / 1000))
    if (this.startedAt == null) {
      this.startedAt = now
      this.baseline.set(samples)
      this.previous.set(samples)
    }
    this.lastAt = now
    this.history = this.history.filter((entry) => now - entry.at < HISTORY_MS)
    if (!samples.some((value) => value > 0.005)) {
      // Preserve timing through gaps between isolated drum hits. Resetting
      // the warm-up on each silent frame would suppress every following hit.
      this.previous.fill(0)
      this.envelope.fill(0)
      this.history.push({ at: now, flux: 0 })
      const decay = Math.exp(-dt / 0.45)
      this.slowBass *= decay
      for (let i = 0; i < this.baseline.length; i++) this.baseline[i] *= decay
      this.pulse = 0
      return { samples: samples.fill(0), beat: 0, pulse: 0 }
    }
    let bass = 0, bassFlux = 0, midFlux = 0, bassBins = 0, midBins = 0
    samples.forEach((sample, index) => {
      const hz = frequencies[index]
      const rise = Math.max(0, sample - this.previous[index])
      if (hz >= 40 && hz <= 180) { bass += sample * sample; bassFlux += rise; bassBins++ }
      if (hz > 180 && hz <= 3000) { midFlux += rise; midBins++ }
    })
    bass /= Math.max(1, bassBins)
    const lowRise = bassFlux / Math.max(1, bassBins)
    const midRise = midFlux / Math.max(1, midBins)
    const flux = lowRise * 0.8 + midRise * 0.2
    const mean = this.history.reduce((sum, entry) => sum + entry.flux, 0) / Math.max(1, this.history.length)
    const variance = this.history.reduce((sum, entry) => sum + (entry.flux - mean) ** 2, 0) / Math.max(1, this.history.length)
    // A kick over a sustained bass line has less relative contrast. Keep the
    // local noise threshold and refractory period even at maximum sensitivity.
    const loudBass = clampLevel((Math.sqrt(this.slowBass) - 0.42) / 0.36)
    const threshold = Math.max(0.012 - loudBass * 0.004, mean + Math.sqrt(variance) * 1.35)
    const contrast = Math.max(0, (bass - this.slowBass) / Math.max(0.04, this.slowBass))
    const onset = now - this.startedAt > 180 && now - this.lastBeatAt >= 150 && flux > threshold &&
      ((bass > 0.012 && contrast > 0.05 - loudBass * 0.025 && lowRise > 0.01) || midRise > Math.max(0.07, mean * 1.8))
    const beat = onset ? Math.max(0.25, Math.min(1, (flux - threshold) / (threshold + 0.025) * 0.6 + contrast * 0.25)) : 0
    if (beat) { this.lastBeatAt = now; this.pulse = beat }
    else this.pulse *= Math.exp(-dt / 0.16)
    this.slowBass += (bass - this.slowBass) * (1 - Math.exp(-dt / 0.45))
    this.history.push({ at: now, flux })
    const follow = 1 - Math.exp(-dt / 0.42)
    samples.forEach((sample, index) => {
      // Track each band's sustained level independently. Leave headroom in
      // loud bands and expand both rises and dips around their local baseline.
      const low = frequencies[index] <= 180
      const baseline = this.baseline[index]
      const deviation = sample - baseline
      this.baseline[index] += deviation * follow
      const loud = clampLevel((baseline - 0.30) / 0.46)
      const detail = 0.24 * Math.tanh(deviation * 7.5)
      const sustain = Math.max(0, sample * (1 - 0.30 * loud) + detail * loud)
      // A transient uses only the remaining range, so a hard hit cannot pin
      // the envelope at 1. Shorter releases separate adjacent hits in a mix.
      const rise = Math.max(0, sample - this.previous[index] - 0.004)
      const target = sustain + (1 - sustain) * Math.tanh(rise * (low ? 2.8 : 1.6))
      const release = (low ? 0.12 : 0.09) * (1 - 0.48 * loud)
      const tau = target > this.envelope[index] ? 0.012 : release
      this.envelope[index] += (target - this.envelope[index]) * (1 - Math.exp(-dt / tau))
      this.previous[index] = sample
      samples[index] = this.envelope[index]
    })
    return { samples, beat, pulse: this.pulse }
  }
}

export const SPECTRUM_CHUNK_SECONDS = 8
export const SPECTRUM_SAMPLE_RATE = 24_000

// Log-spaced measurement bands from the active libmpv audio filter.
export const LIVE_BANDS_HZ = [32, 50, 80, 125, 200, 315, 500, 800, 1250, 2000, 3150, 5000, 8000, 12000]
export interface LiveSpectrum {
  playerId: string
  levels: number[]
}

export interface AudioSpectrumChunk {
  start: number
  sampleRate: number
  samples: Float32Array
}

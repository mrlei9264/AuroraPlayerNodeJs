export const coverFrameLimit = 960
export const coverImageLimit = 640

export interface VideoCoverFrame {
  input: string
  time: number
  absoluteTimestamp?: boolean
}

export function videoCoverTime(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0
  return Math.min(10, duration * 0.1)
}

export function discCoverTimes(duration: number): number[] {
  if (!Number.isFinite(duration) || duration <= 0) return [30, 120, 0]
  return [Math.min(120, duration * 0.12), Math.min(600, duration * 0.35)]
}

export function videoCoverHasPicture(pixels: ArrayLike<number>, width: number, height: number): boolean {
  let visible = 0
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 16; x++) {
      const column = Math.floor(width * (0.1 + 0.8 * (x + 0.5) / 16))
      const row = Math.floor(height * (0.1 + 0.8 * (y + 0.5) / 12))
      const index = 4 * (row * width + column)
      if (Math.max(pixels[index], pixels[index + 1], pixels[index + 2]) > 36) visible++
    }
  }
  return visible >= 16
}

export function videoCoverCrop(pixels: ArrayLike<number>, width: number, height: number) {
  // canvas RGBA and Electron BGRA both have their color channels in the first three bytes.
  const scan = (axis: 'x' | 'y', length: number, crossLength: number) => {
    const edgeLimit = Math.floor(length * 0.28)
    const minBar = Math.max(2, Math.round(length * 0.01))
    const samples = Math.min(64, crossLength)
    const measure = (line: number) => {
      let dark = 0
      let bright = 0
      let total = 0
      for (let sample = 0; sample < samples; sample++) {
        const across = Math.floor(crossLength * (0.05 + 0.9 * (sample + 0.5) / samples))
        const index = 4 * (axis === 'y' ? line * width + across : across * width + line)
        const level = Math.max(pixels[index], pixels[index + 1], pixels[index + 2])
        total += level
        if (level <= 28) dark++
        if (level >= 44) bright++
      }
      return { black: dark >= samples * 0.96 && total <= samples * 16, bright: bright >= samples * 0.18 }
    }
    const bar = (from: number, step: number) => {
      let size = 0
      while (size <= edgeLimit && measure(from + size * step).black) size++
      return size
    }
    const start = bar(0, 1)
    const end = bar(length - 1, -1)
    if (Math.min(start, end) < minBar || Math.max(start, end) > edgeLimit) return [0, length]
    // Match opposing bars and confirm a transition on both sides before trimming a dark scene.
    if (Math.abs(start - end) > Math.min(start, end) * 0.4 + minBar) return [0, length]
    const transition = Math.max(2, Math.floor(length * 0.015))
    const hasPicture = (from: number, step: number) =>
      [0, Math.floor(transition / 2), transition].some((offset) => measure(from + offset * step).bright)
    if (!hasPicture(start, 1) || !hasPicture(length - 1 - end, -1)) return [0, length]
    const inset = Math.max(1, Math.floor(length * 0.002))
    return [start + inset, length - end - inset]
  }
  const [left, right] = scan('x', width, height)
  const [top, bottom] = scan('y', height, width)
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function videoCoverSize(width: number, height: number) {
  const ratio = Math.min(1, coverImageLimit / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) }
}

export const STARTUP_LOGO_SIZE = 316

const LOGO_INSET = 11
const PARTICLE_COUNT = 5600

interface LogoPoint {
  x: number
  y: number
  color: number
  rim: number
}

function smoothstep(start: number, end: number, value: number) {
  const position = Math.min(1, Math.max(0, (value - start) / (end - start)))
  return position * position * (3 - 2 * position)
}

function findSilhouetteBounds(data: Uint8ClampedArray, size: number) {
  const columns = new Uint16Array(size)
  const rows = new Uint16Array(size)

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[(y * size + x) * 4 + 3] < 128) continue
      columns[x]++
      rows[y]++
    }
  }

  // Ignore isolated translucent details when finding the center of the mark.
  const isInsideSilhouette = (count: number) => count >= 5
  return {
    left: columns.findIndex(isInsideSilhouette),
    top: rows.findIndex(isInsideSilhouette),
    right: size - columns.reverse().findIndex(isInsideSilhouette),
    bottom: size - rows.reverse().findIndex(isInsideSilhouette)
  }
}

function logoTone(x: number, y: number) {
  return (y + (STARTUP_LOGO_SIZE / 2 - x) * .24) / STARTUP_LOGO_SIZE
}

function sampleLogoPoints(weights: Float32Array, rims: Float32Array, totalWeight: number) {
  if (totalWeight === 0) return []

  let seed = 2463534242
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }

  const points: LogoPoint[] = []
  const interval = totalWeight / PARTICLE_COUNT
  const center = STARTUP_LOGO_SIZE / 2
  let pixel = 0
  let accumulated = weights[0]

  for (let index = 0; index < PARTICLE_COUNT; index++) {
    const target = (index + random()) * interval
    while (accumulated <= target && pixel < weights.length - 1) {
      accumulated += weights[++pixel]
    }

    const x = pixel % STARTUP_LOGO_SIZE + .15 + random() * .7
    const y = Math.floor(pixel / STARTUP_LOGO_SIZE) + .15 + random() * .7
    const tone = logoTone(x, y) + (random() - .5) * .19
    const color = tone < .30 ? 0 : tone < .51 ? 1 : tone < .73 ? 2 : 3
    points.push({ x: x - center, y: y - center, color, rim: rims[pixel] })
  }

  return points
}

export function createStartupLogo(image: HTMLImageElement): { plate: HTMLCanvasElement; points: LogoPoint[] } | null {
  if (!image.naturalWidth || !image.naturalHeight) return null

  const size = STARTUP_LOGO_SIZE
  const plate = document.createElement('canvas')
  plate.width = size
  plate.height = size
  const context = plate.getContext('2d', { willReadFrequently: true })
  if (!context) return null

  const initialScale = size / Math.max(image.naturalWidth, image.naturalHeight)
  const width = image.naturalWidth * initialScale
  const height = image.naturalHeight * initialScale
  const offsetX = (size - width) / 2
  const offsetY = (size - height) / 2
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, offsetX, offsetY, width, height)

  const bounds = findSilhouetteBounds(context.getImageData(0, 0, size, size).data, size)
  if (bounds.left < 0 || bounds.top < 0) return null

  const fit = (size - 2 * LOGO_INSET) / Math.max(bounds.right - bounds.left, bounds.bottom - bounds.top)
  const centerX = (bounds.left + bounds.right) / 2
  const centerY = (bounds.top + bounds.bottom) / 2
  context.clearRect(0, 0, size, size)
  context.drawImage(image, size / 2 + (offsetX - centerX) * fit, size / 2 + (offsetY - centerY) * fit, width * fit, height * fit)

  const source = context.getImageData(0, 0, size, size).data
  const output = context.createImageData(size, size)
  const lightness = new Float32Array(size * size)
  const weights = new Float32Array(size * size)
  const rims = new Float32Array(size * size)
  let totalWeight = 0

  for (let pixel = 0; pixel < lightness.length; pixel++) {
    const offset = pixel * 4
    lightness[pixel] = (.24 * source[offset] + .61 * source[offset + 1] + .15 * source[offset + 2]) / 255
  }

  const alpha = (pixel: number) => source[pixel * 4 + 3] / 255

  // The narrow rim follows both the outside of the mark and its cutouts.
  // The image luminance keeps the ribbon's interior reflections distinct.
  for (let y = 5; y < size - 5; y++) {
    for (let x = 5; x < size - 5; x++) {
      const pixel = y * size + x
      const opacity = alpha(pixel)
      if (opacity === 0) continue

      const rim = 1 - Math.min(alpha(pixel - 2), alpha(pixel + 2), alpha(pixel - 2 * size), alpha(pixel + 2 * size))
      const bevel = 1 - Math.min(alpha(pixel - 5), alpha(pixel + 5), alpha(pixel - 5 * size), alpha(pixel + 5 * size))
      const luminance = lightness[pixel]
      const surroundings = (lightness[pixel - 4] + lightness[pixel + 4] + lightness[pixel - 4 * size] + lightness[pixel + 4 * size]) / 4
      const reflection = Math.max(0, luminance - surroundings)
      const highlight = smoothstep(.49, .99, luminance)
      const light = Math.min(1, .055 + luminance ** 1.7 * .31 + highlight * .18 + reflection * .78 + bevel * .13 + rim * .52)

      const tone = logoTone(x, y)
      const warmth = 1 - smoothstep(.12, .51, tone)
      const cobalt = smoothstep(.38, .93, tone)
      const offset = pixel * 4
      output.data[offset] = 5 + light * (212 + 38 * warmth - 158 * cobalt)
      output.data[offset + 1] = 7 + light * (224 + 12 * warmth - 122 * cobalt)
      output.data[offset + 2] = 14 + light * (241 - 30 * warmth)
      output.data[offset + 3] = source[offset + 3]

      weights[pixel] = opacity ** 2 * (.042 + rim * .64 + bevel * .17 + highlight * .32 + reflection * .45)
      rims[pixel] = Math.max(rim, bevel * .65) * opacity
      totalWeight += weights[pixel]
    }
  }

  context.putImageData(output, 0, 0)
  return { plate, points: sampleLogoPoints(weights, rims, totalWeight) }
}

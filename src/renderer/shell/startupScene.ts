import { STARLIGHT_THEME } from '../../shared/colorThemes'
import { createStartupLogo, STARTUP_LOGO_SIZE } from './startupLogo'

export const STARTUP_SCENE_MS = 7250

const TITLE_WIDTH = 1000
const TITLE_HEIGHT = 176
const TITLE_SPAN = 880
const TITLE_BREAK_START = 3.83
const TITLE_BREAK_END = 4.46
const MARK_GATHER_START = 5.13
const SPARK_X = -447
const SPARK_Y = 62
const PARTICLE_COLORS = [
  STARLIGHT_THEME.end,
  STARLIGHT_THEME.palette.fg0,
  STARLIGHT_THEME.start,
  '#325ee9',
  '#23bfff',
  '#ffe0b2',
]
const PARTICLE_OPACITIES = [.16, .35, .65, .95]
const TAU = Math.PI * 2

function lerp(from: number, to: number, progress: number) {
  return from + (to - from) * progress
}

function progress(time: number, start: number, end: number) {
  return Math.max(0, Math.min(1, (time - start) / (end - start)))
}

function ease(time: number, start: number, end: number) {
  const amount = progress(time, start, end)
  return amount * amount * (3 - 2 * amount)
}

function galaxyOrbit(time: number) {
  const contraction = ease(time, 4.97, 6.05)
  return {
    rotation: (time - TITLE_BREAK_START) * .54 + contraction * .77,
    scale: 1 - contraction * .44,
    flattening: lerp(.57, .86, contraction),
  }
}

function galaxyPosition(angle: number, radius: number, drift: number, orbit: ReturnType<typeof galaxyOrbit>) {
  const x = Math.cos(angle + orbit.rotation) * radius * orbit.scale
  const y = Math.sin(angle + orbit.rotation) * radius * orbit.scale * orbit.flattening + drift * 12
  return { x: x + y * .22, y: y - x * .11 }
}

function makeRandom() {
  let seed = 43993
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

function createTitle(text: string, font: string, random: () => number) {
  const plate = document.createElement('canvas')
  plate.width = TITLE_WIDTH
  plate.height = TITLE_HEIGHT
  const context = plate.getContext('2d', { willReadFrequently: true })
  const masked = document.createElement('canvas')
  masked.width = TITLE_WIDTH
  masked.height = TITLE_HEIGHT
  const mask = masked.getContext('2d')
  if (!context || !mask) return null

  const centerX = TITLE_WIDTH / 2
  const centerY = TITLE_HEIGHT / 2
  context.font = font
  context.fontKerning = 'normal'
  context.textAlign = 'center'
  context.textBaseline = 'alphabetic'
  const metrics = context.measureText(text)
  const inkWidth = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight
  const inkHeight = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent
  if (!inkWidth || !inkHeight) return null
  const scale = Math.min(1, TITLE_SPAN / inkWidth, (TITLE_HEIGHT - 56) / inkHeight)
  const textX = (metrics.actualBoundingBoxLeft - metrics.actualBoundingBoxRight) / 2
  const baseline = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2
  context.translate(centerX, centerY)
  context.scale(scale, scale)
  const gradient = context.createLinearGradient(0, -inkHeight / 2, 0, inkHeight / 2)
  gradient.addColorStop(0, STARLIGHT_THEME.end)
  gradient.addColorStop(.28, STARLIGHT_THEME.palette.fg1)
  gradient.addColorStop(.59, '#5979b9')
  gradient.addColorStop(.87, '#284caa')
  gradient.addColorStop(1, STARLIGHT_THEME.start)
  context.fillStyle = gradient
  context.fillText(text, textX, baseline)

  const { data } = context.getImageData(0, 0, TITLE_WIDTH, TITLE_HEIGHT)
  const points: Array<{ x: number; y: number }> = []
  for (let y = 0; y < TITLE_HEIGHT; y += 2) {
    for (let x = 0; x < TITLE_WIDTH; x += 2) {
      const alpha = data[(y * TITLE_WIDTH + x) * 4 + 3]
      if (alpha > 110 && random() < .78) points.push({ x: x - centerX, y: y - centerY })
    }
  }
  if (!points.length) return null

  context.globalCompositeOperation = 'destination-over'
  context.shadowBlur = 17
  context.shadowColor = '#7289c4'
  context.fillText(text, textX, baseline)
  return { plate, masked, mask, points }
}

function createParticleLayer(context: CanvasRenderingContext2D) {
  let paths: Path2D[][] = []

  return {
    begin() {
      paths = PARTICLE_COLORS.map(() => PARTICLE_OPACITIES.map(() => new Path2D()))
    },
    add(x: number, y: number, color: number, strength: number, size: number, trail = 0) {
      if (strength < .08) return
      const band = Math.min(PARTICLE_OPACITIES.length - 1, Math.floor(strength * PARTICLE_OPACITIES.length))
      const path = paths[color][band]
      if (trail > 0) {
        path.moveTo(x - trail, y + trail * .48)
        path.lineTo(x - size / 2, y - size / 2)
        path.lineTo(x + size / 2, y + size / 2)
        path.closePath()
      } else {
        path.rect(x - size / 2, y - size / 2, size, size)
      }
    },
    paint() {
      context.globalCompositeOperation = 'lighter'
      paths.forEach((bands, color) => {
        context.fillStyle = PARTICLE_COLORS[color]
        bands.forEach((path, band) => {
          context.globalAlpha = PARTICLE_OPACITIES[band]
          context.fill(path)
        })
      })
      context.globalAlpha = 1
      context.globalCompositeOperation = 'source-over'
    }
  }
}

function paintGlow(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  radiusX: number,
  radiusY: number,
  color: string,
  opacity: number
) {
  if (opacity < .01) return
  context.save()
  context.translate(x, y)
  context.scale(radiusX, radiusY)
  context.globalAlpha = opacity
  context.globalCompositeOperation = 'lighter'
  const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 1)
  gradient.addColorStop(0, color)
  gradient.addColorStop(1, 'transparent')
  context.fillStyle = gradient
  context.fillRect(-1, -1, 2, 2)
  context.restore()
}

export function startStartupScene(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  titleText: string,
  titleFont: string,
  onComplete: () => void
) {
  const context = canvas.getContext('2d')
  if (!context) return null
  const random = makeRandom()
  const title = createTitle(titleText, titleFont, random)
  const logo = createStartupLogo(image)
  if (!title || !logo?.points.length) return null

  const layer = createParticleLayer(context)
  const ribbon = Array.from({ length: 7400 }, (_, index) => {
    const along = random()
    const spread = random() + random() - 1
    const depth = random()
    const cool = index % 2 === 0
    return { along, spread, depth, cool, brightness: random(), size: .52 + random() ** 2 * 1.85 }
  })

  const approachOrbit = galaxyOrbit(5.5)
  const stars = Array.from({ length: Math.max(8200, logo.points.length) }, (_, index) => {
    const letter = title.points[Math.floor(random() * title.points.length)]
    const radius = 18 + random() ** .72 * 500
    const arm = index % 4
    const drift = (random() + random() - 1) * 2
    const angle = arm * TAU / 4 + radius * .0102 + drift * (.31 - radius * .00029)
    const fromRight = .5 - letter.x / TITLE_SPAN
    const release = TITLE_BREAK_START + fromRight * .48 + random() * .1
    const flightTime = lerp(.98, .66, fromRight)
    const color = letter.x > 0 ? Math.floor(random() * 2) : 2 + Math.floor(random() * 2)
    const approach = galaxyPosition(angle, radius, drift, approachOrbit)
    const bearing = Math.atan2(approach.y, approach.x)
    return { letter, radius, angle, release, flightTime, color, drift, bearing, brightness: random(), size: .52 + random() ** 2 * 1.45 }
  })

  // Give neighboring stars nearby approach paths instead of crossing the logo's cutouts.
  const byBearing = stars.slice().sort((a, b) => a.bearing - b.bearing)
  const markPoints = logo.points
    .map((point) => ({ ...point, angle: Math.atan2(point.y, point.x), radius: Math.hypot(point.x, point.y) }))
    .sort((a, b) => a.angle - b.angle)
  const sectorSize = Math.ceil(stars.length / 32)
  const landings: Array<{ star: typeof stars[number]; mark: typeof markPoints[number]; gather: number }> = []
  for (let first = 0; first < stars.length; first += sectorSize) {
    const sector = byBearing.slice(first, first + sectorSize).sort((a, b) => a.radius - b.radius)
    const targets = sector
      .map((_, index) => markPoints[Math.floor((first + index) * markPoints.length / stars.length)])
      .sort((a, b) => a.radius - b.radius)
    for (let index = 0; index < sector.length; index++) {
      const mark = targets[index]
      const star = sector[index]
      const gather = MARK_GATHER_START + (1 - mark.rim) * .11 + random() * .1
      landings.push({ star, mark, gather })
    }
  }

  const paintSpark = (time: number) => {
    const light = ease(time, .10, .37) * (1 - ease(time, .71, 1.68))
    if (light <= 0) return
    paintGlow(context, SPARK_X, SPARK_Y, 63, 58, STARLIGHT_THEME.start, light * .23)
    context.save()
    context.translate(SPARK_X, SPARK_Y)
    context.rotate(-.63)
    paintGlow(context, 0, 0, 23, 8, STARLIGHT_THEME.palette.fg0, light * .78)
    context.fillStyle = STARLIGHT_THEME.palette.fg0
    context.globalAlpha = light
    context.fillRect(-5, -.6, 10, 1.2)
    context.restore()
  }

  const paintWave = (time: number) => {
    const travel = progress(time, .38, 1.57)
    const tipX = lerp(SPARK_X, 442, 1 - (1 - travel) ** 1.9)
    const light = ease(time, .38, .48) * (1 - ease(time, 1.72, 2.08))
    if (light <= 0) return tipX

    const sheet = ease(time, .69, 1.16)
    const collapse = ease(time, 1.54, 2.03)
    const crestX = Math.min(tipX, lerp(18, -35, sheet))
    const crestY = lerp(-212, -248, sheet)
    const tipY = lerp(-216, 1, ease(time, .77, 1.44))

    paintGlow(context, crestX + 4, crestY + 46, 121, 83, STARLIGHT_THEME.end, light * sheet * (1 - collapse) * .15)
    paintGlow(context, tipX - 38, tipY - 10, 72, 36, '#36a8eb', light * sheet * (1 - ease(time, 1.33, 1.68)) * .18)
    const closingEdge = lerp(-460, 415, collapse)
    const blueFade = ease(time, 1.31, 1.58)

    for (const particle of ribbon) {
      const along = (particle.along + time * .29) % 1
      const x = lerp(SPARK_X, tipX, along)
      const u = progress(x, SPARK_X, 72)
      const bend = Math.sin(Math.PI * ease(u, .52, 1)) * ease(u, .52, .85)
      const rise = particle.cool
        ? 242 * (1 - (1 - u) ** 4.3) + 38 * u ** 4
        : 149 * u ** .68 + 131 * u ** 2.57 + 47 * bend
      const filament = SPARK_Y - rise + (x > 72 ? (tipY + 218) * ease(x, 72, tipX) : 0)
      const filamentWidth = (2 + Math.sin(Math.PI * u) * (particle.cool ? 20 : 13)) * (1 - along * .75)
      const left = progress(x, SPARK_X, crestX)
      const right = x > crestX ? progress(x, crestX, tipX) : 0
      const ridge = x < crestX
        ? lerp(SPARK_Y, crestY, Math.sin(left * Math.PI / 2) ** 1.22)
        : lerp(crestY, tipY, ease(right, 0, .94))
      const base = x < crestX ? lerp(SPARK_Y, 25, left ** .54) : lerp(25, tipY, right ** .9)
      const fill = particle.depth ** 1.2
      const y = lerp(filament, lerp(ridge, base, fill), sheet)
      const width = lerp(filamentWidth, 4 + 17 * Math.sin(Math.PI * along), sheet)
      const taper = ease(along, 0, .13) * (1 - ease(along, .93, 1))
      const reveal = lerp(1, ease(x, closingEdge - 65, closingEdge + 124), sheet)
      const ridgeLight = 1 - ease(fill, .02, .4)
      const coolTip = right > .47 && particle.cool && particle.brightness > blueFade
      const filamentColor = particle.cool ? 4 : particle.depth < .62 ? 5 : 1
      const sheetColor = coolTip ? 4 : fill < .58 ? 0 : particle.cool ? 2 : 1
      const color = particle.brightness > sheet ? filamentColor : sheetColor
      const strength = light * taper * reveal * lerp(
        .26 + .74 * particle.brightness,
        .27 + .34 * ridgeLight + .42 * particle.brightness,
        sheet
      )
      layer.add(x + particle.spread * width * .6, y + particle.spread * width, color, strength, particle.size, particle.brightness > .88 ? 4 : 0)
    }
    return tipX
  }

  const paintLetters = (time: number, edge: number, waveTip: number) => {
    if (edge >= TITLE_WIDTH / 2) {
      context.drawImage(title.plate, -TITLE_WIDTH / 2, -TITLE_HEIGHT / 2)
    } else if (edge > -TITLE_WIDTH / 2) {
      const x = edge + TITLE_WIDTH / 2
      title.mask.clearRect(0, 0, TITLE_WIDTH, TITLE_HEIGHT)
      title.mask.drawImage(title.plate, 0, 0)
      title.mask.globalCompositeOperation = 'destination-in'
      const feather = title.mask.createLinearGradient(x - 63, 0, x + 37, 0)
      feather.addColorStop(0, '#000')
      feather.addColorStop(1, 'transparent')
      title.mask.fillStyle = feather
      title.mask.fillRect(0, 0, TITLE_WIDTH, TITLE_HEIGHT)
      title.mask.globalCompositeOperation = 'source-over'
      context.drawImage(title.masked, -TITLE_WIDTH / 2, -TITLE_HEIGHT / 2)
    }

    const assembling = time < 2.24
    const intensity = assembling
      ? ease(time, .69, .96) * (1 - ease(time, 2.09, 2.24))
      : ease(time, TITLE_BREAK_START, TITLE_BREAK_START + .15) * (1 - ease(time, TITLE_BREAK_END - .17, TITLE_BREAK_END))
    if (intensity <= 0) return
    paintGlow(context, edge + 15, 5, 121, 53, STARLIGHT_THEME.palette.fg0, intensity * .37)

    for (const star of stars) {
      const distance = edge - star.letter.x
      const front = Math.max(0, 1 - Math.abs(distance + 17) / 139)
      const ghost = assembling && distance < -55 && star.letter.x < waveTip + 11
        ? ease(time, 1.20, 1.54) * .26
        : 0
      const strength = intensity * Math.max(front, ghost) * (.22 + star.brightness * .93)
      const drift = 2 + 22 * (1 - ease(distance, -118, 44))
      const x = star.letter.x + star.drift * drift + drift * .55
      const y = star.letter.y + Math.sin(star.angle + time * 11) * drift
      layer.add(x, y, front > .37 ? 1 : 2, strength, star.size, front > .4 && star.brightness > .82 ? 5 : 0)
    }
  }

  const paintGalaxy = (time: number, plateOpacity: number) => {
    const orbit = galaxyOrbit(time)
    const galaxyOpacity = ease(time, 4, 4.61) * (1 - ease(time, 5.19, 5.96))
    paintGlow(context, -54, 18, 270, 139, '#546de4', galaxyOpacity * .23)
    paintGlow(context, 44, -14, 212, 130, '#baa28f', galaxyOpacity * .23)

    for (const { star, mark, gather } of landings) {
      const flight = ease(time, star.release, star.release + star.flightTime)
      if (flight <= 0) continue

      const arrival = ease(time, gather, gather + .70)
      const twinkle = .81 + Math.sin(star.angle * 3 + time * 8) * .19
      if (arrival < .93) {
        const { x: galaxyX, y: galaxyY } = galaxyPosition(star.angle, star.radius, star.drift, orbit)
        const curl = ease(flight, .12, 1)
        const filament = lerp(star.letter.y, star.letter.y * .24 + Math.sin(star.letter.x * .017) * 7, ease(flight, 0, .38))
        let x = lerp(star.letter.x, galaxyX, curl)
        let y = lerp(filament, galaxyY, curl) + Math.sin(Math.PI * curl) * (20 + star.drift * 48)
        if (arrival > 0) {
          const angle = Math.atan2(y, x)
          const turn = (mark.angle - angle + 3 * Math.PI) % TAU - Math.PI
          const radius = lerp(Math.hypot(x, y), mark.radius, arrival)
          x = radius * Math.cos(angle + turn * arrival)
          y = radius * Math.sin(angle + turn * arrival)
        }
        const light = Math.min(1, flight * 7) * (1 - ease(arrival, .44, .93))
        layer.add(x, y, star.color, light * (.30 + star.brightness * .7) * twinkle, star.size)
      }

      const settled = ease(arrival, .58, 1) * (1 - plateOpacity)
      if (settled > 0) {
        const jitter = (1 - arrival) * 2
        const x = mark.x + jitter * star.drift
        const y = mark.y + jitter * Math.sin(star.angle)
        const light = settled * (.24 + mark.rim * .49 + star.brightness * .27)
        layer.add(x, y, mark.color, light * twinkle, star.size * (.8 + mark.rim * .24))
      }
    }
  }

  let width = 0
  let height = 0
  let scale = 1
  let elapsed = 0

  const paint = () => {
    const time = elapsed / 1000
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, width, height)
    context.setTransform(scale, 0, 0, scale, width / 2, height / 2)

    const logoOpacity = ease(time, 6.18, 6.64)
    const reveal = lerp(-TITLE_WIDTH / 2, TITLE_WIDTH / 2, progress(time, .69, 2.22) ** 1.47)
    const dissolve = lerp(TITLE_WIDTH / 2, -TITLE_WIDTH / 2, ease(time, TITLE_BREAK_START, TITLE_BREAK_END))
    layer.begin()
    const waveTip = paintWave(time)
    if (time < 1.68) paintSpark(time)
    if (time < TITLE_BREAK_END) paintLetters(time, Math.min(reveal, dissolve), waveTip)
    if (time > TITLE_BREAK_START && logoOpacity < 1) paintGalaxy(time, logoOpacity)
    layer.paint()

    if (logoOpacity > 0) {
      paintGlow(context, -51, 61, 215, 181, '#233c91', logoOpacity * .18)
      paintGlow(context, 27, -57, 187, 159, '#ac9d98', logoOpacity * .1)

      const logoOffset = -STARTUP_LOGO_SIZE / 2
      context.save()
      context.globalCompositeOperation = 'lighter'
      context.globalAlpha = logoOpacity * .62
      context.filter = `blur(${6 * scale}px)`
      context.drawImage(logo.plate, logoOffset, logoOffset)
      context.restore()

      context.globalAlpha = logoOpacity
      context.drawImage(logo.plate, logoOffset, logoOffset)
      context.globalAlpha = 1
    }
  }

  function resize() {
    const { clientWidth, clientHeight } = canvas
    if (!clientWidth || !clientHeight) return
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4200000 / (clientWidth * clientHeight)))
    width = canvas.width = Math.round(clientWidth * pixelRatio)
    height = canvas.height = Math.round(clientHeight * pixelRatio)
    scale = Math.min(width / 1150, height / 650)
    paint()
  }

  let start: number | undefined
  let frame = 0
  function advance(timestamp: number) {
    start ??= timestamp
    elapsed = Math.min(timestamp - start, STARTUP_SCENE_MS)
    paint()
    if (elapsed < STARTUP_SCENE_MS) {
      frame = window.requestAnimationFrame(advance)
    } else {
      onComplete()
    }
  }

  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()
  frame = window.requestAnimationFrame(advance)
  return () => {
    observer.disconnect()
    window.cancelAnimationFrame(frame)
  }
}

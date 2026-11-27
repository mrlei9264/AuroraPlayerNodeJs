export type ColorThemeId = 'liquid-glass' | 'twilight' | 'starlight'

export interface ColorThemeDefinition {
  /** Persisted preference key, independent of the order in the picker. */
  index: number
  id: ColorThemeId
  name: string
  nameZh: string
  start: string
  end: string
  windowBackground: string
  isLight: boolean
  palette: {
    bg0: string; bg1: string; bg2: string; bg3: string
    fg0: string; fg1: string; fg2: string; fg3: string
  }
}

export const STARLIGHT_THEME: ColorThemeDefinition = {
  index: 13,
  id: 'starlight',
  name: 'Starlight',
  nameZh: '星辉蓝',
  isLight: false,
  windowBackground: '#05070E',
  start: '#82A5FF',
  end: '#EEE7DE',
  palette: {
    bg0: '#05070E',
    bg1: '#0B1224',
    bg2: '#111C35',
    bg3: '#1A2A50',
    fg0: '#EAF0FC',
    fg1: '#CCD8EF',
    fg2: '#AEBED9',
    fg3: '#899BB8',
  },
}

export const COLOR_THEMES: readonly ColorThemeDefinition[] = [
  {
    index: 1,
    id: 'liquid-glass',
    name: 'Aurora Prism',
    nameZh: '极光棱镜',
    isLight: false,
    windowBackground: '#050C1D',
    start: '#56F9E2',
    end: '#D7CDFF',
    palette: {
      bg0: '#050C1D',
      bg1: '#0C1934',
      bg2: '#152D56',
      bg3: '#25477A',
      fg0: '#F8FCFF',
      fg1: '#E5F3FF',
      fg2: '#CBDEF9',
      fg3: '#B3C8E9',
    },
  },
  {
    index: 12,
    id: 'twilight',
    name: 'Twilight Purple',
    nameZh: '暮霞紫',
    isLight: false,
    windowBackground: '#100818',
    start: '#DCACFF',
    end: '#FFC29D',
    palette: {
      bg0: '#100818',
      bg1: '#21112F',
      bg2: '#34194B',
      bg3: '#552567',
      fg0: '#FFFAFE',
      fg1: '#F8EBFC',
      fg2: '#EFD9F7',
      fg3: '#DEC4EC',
    },
  },
  STARLIGHT_THEME,
]

export function normalizeColorThemeIndex(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return COLOR_THEMES[0].index
  const rounded = Math.trunc(parsed)
  return COLOR_THEMES.some((theme) => theme.index === rounded) ? rounded : COLOR_THEMES[0].index
}

export function colorThemeAt(value: unknown): ColorThemeDefinition {
  const index = normalizeColorThemeIndex(value)
  return COLOR_THEMES.find((theme) => theme.index === index) ?? COLOR_THEMES[0]
}

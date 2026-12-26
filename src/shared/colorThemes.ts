export type ColorThemeId = 'liquid-glass' | 'twilight' | 'starlight' | 'ember' | 'grove'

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

export const COLOR_THEMES: readonly ColorThemeDefinition[] = [
  {
    index: 1,
    id: 'liquid-glass',
    name: 'Tidepool',
    nameZh: '青屿潮汐',
    isLight: false,
    windowBackground: '#061416',
    start: '#60E3CE',
    end: '#9FCBFF',
    palette: {
      bg0: '#061416', bg1: '#0D2125', bg2: '#163036', bg3: '#21434B',
      fg0: '#F0FCFC', fg1: '#D8EBEE', fg2: '#B6D2D6', fg3: '#9DBCC1',
    },
  },
  {
    index: 13,
    id: 'starlight',
    name: 'Blue Hour',
    nameZh: '静夜蓝调',
    isLight: false,
    windowBackground: '#080F1F',
    start: '#86B7FF',
    end: '#B3E9FF',
    palette: {
      bg0: '#080F1F', bg1: '#101D35', bg2: '#1A2B49', bg3: '#253D65',
      fg0: '#F2F7FF', fg1: '#DAE6FC', fg2: '#BECFE9', fg3: '#A3B8DB',
    },
  },
  {
    index: 12,
    id: 'twilight',
    name: 'Iris',
    nameZh: '鸢尾暮色',
    isLight: false,
    windowBackground: '#130F20',
    start: '#BBA1FF',
    end: '#FFB6D6',
    palette: {
      bg0: '#130F20', bg1: '#201933', bg2: '#302546', bg3: '#483562',
      fg0: '#FBF6FF', fg1: '#EDE2FC', fg2: '#D4C6EC', fg3: '#BCAED5',
    },
  },
  {
    index: 14,
    id: 'ember',
    name: 'Ember',
    nameZh: '琥珀余晖',
    isLight: false,
    windowBackground: '#19100E',
    start: '#FFA678',
    end: '#FFDA87',
    palette: {
      bg0: '#19100E', bg1: '#291B17', bg2: '#3C2921', bg3: '#54392C',
      fg0: '#FFF8EF', fg1: '#F8E5D2', fg2: '#E4CDB7', fg3: '#CFB49E',
    },
  },
  {
    index: 15,
    id: 'grove',
    name: 'Grove',
    nameZh: '森间微光',
    isLight: false,
    windowBackground: '#10160F',
    start: '#B4DC86',
    end: '#F2E8A1',
    palette: {
      bg0: '#10160F', bg1: '#1B241A', bg2: '#2A3526', bg3: '#39482F',
      fg0: '#F6FBEE', fg1: '#E3EED8', fg2: '#CDDCBF', fg3: '#B1C4A3',
    },
  },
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

import { colorThemeAt, type ColorThemeId } from '../../shared/colorThemes'

export interface Theme {
  id: ColorThemeId
  accentIndex: number
  isDark: boolean
  colors: {
    bg0: string
    bg1: string
    bg2: string
    bg3: string
    surface: string
    surface2: string
    border: string
    borderStrong: string
    fg0: string
    fg1: string
    fg2: string
    fg3: string
    accentStart: string
    accentEnd: string
    accent: string
    accentSoft: string
    danger: string
    success: string
    warning: string
    info: string
    overlay: string
    shadow: string
  }
  radii: { sm: string; md: string; lg: string; xl: string; pill: string }
  motion: { fast: string; normal: string; slow: string }
}

export function buildTheme(accentIndex: number, override = ''): Theme {
  const definition = colorThemeAt(accentIndex)
  const base = definition.palette
  const accent = override || definition.start
  const theme: Theme = {
    id: definition.id,
    accentIndex: definition.index,
    isDark: !definition.isLight,
    colors: {
      ...base,
      fg1: `color-mix(in srgb, ${base.fg1} 90%, ${base.fg0})`,
      fg2: `color-mix(in srgb, ${base.fg2} 85%, ${base.fg0})`,
      fg3: `color-mix(in srgb, ${base.fg3} 75%, ${base.fg0})`,
      bg0: definition.windowBackground,
      surface: base.bg1,
      surface2: base.bg2,
      border: `${base.fg0}26`,
      borderStrong: `${base.fg0}42`,
      overlay: `${definition.windowBackground}d1`,
      shadow: 'rgba(0,0,0,0.36)',
      accentStart: accent,
      accentEnd: definition.end,
      accent: accent,
      accentSoft: `${accent}1f`,
      danger: '#e49b98',
      success: '#a3c4ad',
      warning: '#d7bc8d',
      info: '#9bbfd9',
    },
    radii: { sm: '6px', md: '10px', lg: '16px', xl: '24px', pill: '999px' },
    motion: { fast: '160ms', normal: '200ms', slow: '400ms' }
  }
  return theme
}

export function injectThemeVars(theme: Theme): void {
  const root = document.documentElement
  root.dataset.colorTheme = 'classic'
  root.dataset.accentTheme = theme.id
  const c = theme.colors
  const set = (k: string, v: string) => root.style.setProperty(k, v)
  set('--bg0', c.bg0)
  set('--bg1', c.bg1)
  set('--bg2', c.bg2)
  set('--bg3', c.bg3)
  set('--surface', c.surface)
  set('--surface2', c.surface2)
  set('--border', c.border)
  set('--border-strong', c.borderStrong)
  set('--fg0', c.fg0)
  set('--fg1', c.fg1)
  set('--fg2', c.fg2)
  set('--fg3', c.fg3)
  set('--accent-start', c.accentStart)
  set('--accent-end', c.accentEnd)
  set('--accent', c.accent)
  set('--accent-soft', c.accentSoft)
  set('--danger', c.danger)
  set('--success', c.success)
  set('--warning', c.warning)
  set('--info', c.info)
  set('--shadow', c.shadow)
  set('--overlay', c.overlay)
  set('--r-sm', theme.radii.sm)
  set('--r-md', theme.radii.md)
  set('--r-lg', theme.radii.lg)
  set('--r-xl', theme.radii.xl)
  set('--r-pill', theme.radii.pill)
  set('--m-fast', theme.motion.fast)
  set('--m-normal', theme.motion.normal)
  set('--m-slow', theme.motion.slow)
  const grad = `linear-gradient(135deg, ${c.accentStart}, ${c.accentEnd})`
  set('--accent-gradient', grad)
  set('--accent-gradient-soft', `linear-gradient(135deg, ${c.accentStart}1f, ${c.accentEnd}14)`)
  root.style.colorScheme = theme.isDark ? 'dark' : 'light'
}

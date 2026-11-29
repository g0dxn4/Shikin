import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { createElement } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Button } from '@/components/ui/button'

const css = readFileSync(resolve(process.cwd(), 'src/styles/globals.css'), 'utf8')
const themeSource = readFileSync(resolve(process.cwd(), 'src/lib/theme.ts'), 'utf8')
const buttonSource = readFileSync(resolve(process.cwd(), 'src/components/ui/button.tsx'), 'utf8')
const LEGACY_CUSTOM_CHART_3 = '#8eb7ed'

function block(source: string, header: string): string {
  const start = source.indexOf(header)
  expect(start, header).toBeGreaterThanOrEqual(0)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    const character = source[index]
    if (character === '{') depth += 1
    if (character === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, index)
    }
  }
  throw new Error(`unclosed block: ${header}`)
}

function colors(blockText: string): Record<string, string> {
  const parsed: Record<string, string> = {}
  for (const match of blockText.matchAll(/--(color-[\w-]+):\s*([^;]+);/g)) {
    parsed[match[1]] = match[2].trim().toLowerCase()
  }
  return parsed
}

function channel(hex: string, offset: number): number {
  return Number.parseInt(hex.slice(offset, offset + 2), 16)
}

function channels(hex: string): [number, number, number] {
  const normalized = hex.toLowerCase()
  expect(normalized).toMatch(/^#[0-9a-f]{6}$/)
  return [channel(normalized, 1), channel(normalized, 3), channel(normalized, 5)]
}

function linear(value: number): number {
  const channelValue = value / 255
  return channelValue <= 0.04045 ? channelValue / 12.92 : ((channelValue + 0.055) / 1.055) ** 2.4
}

function luminance(hex: string): number {
  const [red, green, blue] = channels(hex)
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

function contrast(foreground: string, background: string): number {
  const lighter = Math.max(luminance(foreground), luminance(background))
  const darker = Math.min(luminance(foreground), luminance(background))
  return (lighter + 0.05) / (darker + 0.05)
}

function themeColor(header: string, field: string): string {
  const match = block(themeSource, header).match(
    new RegExp(`^\\s*${field}:\\s*'(#[0-9a-fA-F]{6})'`, 'm')
  )
  expect(match, `${header} ${field}`).not.toBeNull()
  return match![1].toLowerCase()
}

function composite(foreground: string, background: string, amount: number): string {
  const [frontRed, frontGreen, frontBlue] = channels(foreground)
  const [backRed, backGreen, backBlue] = channels(background)
  const mix = (front: number, back: number) => Math.round(front * amount + back * (1 - amount))
  const mixed = [mix(frontRed, backRed), mix(frontGreen, backGreen), mix(frontBlue, backBlue)]
  return `#${mixed.map((value) => value.toString(16).padStart(2, '0')).join('')}`
}

function hueAndSaturation(hex: string): { hue: number; saturation: number } {
  const [red, green, blue] = channels(hex).map((value) => value / 255) as [number, number, number]
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const delta = max - min
  const lightness = (max + min) / 2
  if (delta === 0) return { hue: 0, saturation: 0 }
  const saturation = delta / (1 - Math.abs(2 * lightness - 1))
  const hue =
    max === red
      ? ((green - blue) / delta) % 6
      : max === green
        ? (blue - red) / delta + 2
        : (red - green) / delta + 4
  return { hue: (hue * 60 + 360) % 360, saturation }
}

function declarations(blockText: string): Record<string, string> {
  const parsed: Record<string, string> = {}
  for (const match of blockText.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    parsed[match[1]] = match[2].trim().replace(/\s+/g, ' ')
  }
  return parsed
}

/** Pixel size of a `rem`/`px` length, or of the minimum of a `clamp()`. Root is 16px. */
function minimumPx(value: string): number {
  const length = value.startsWith('clamp(') ? value.slice(6).split(',')[0] : value
  const match = length.trim().match(/^(\d*\.?\d+)(px|rem)$/)
  expect(match, value).not.toBeNull()
  return Number(match![1]) * (match![2] === 'rem' ? 16 : 1)
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : []
  })
}

const light = colors(block(css, '@theme {'))
const dark = colors(block(css, "html[data-appearance='native-dark']"))
const custom = block(css, "html[data-appearance='custom']")
const lightTokens = declarations(block(css, '@theme {'))
const darkTokens = declarations(block(css, "html[data-appearance='native-dark']"))
const rootTokens = declarations(block(css, ':root {'))
const customDarkTokens = declarations(block(css, "html[data-appearance='custom'].dark"))

/** Every surface that carries text: canvas, panels, receded tabs and pane, selected row, overlays, rail. */
const TEXT_SURFACES = [
  'color-background',
  'color-surface',
  'color-surface-recessed',
  'color-row-selected',
  'color-popover',
  'color-sidebar',
] as const
/** UI boundaries and chart marks sit on the canvas or a panel. */
const GRAPHIC_SURFACES = ['color-background', 'color-surface'] as const
const GRAPHIC_ROLES = [
  'color-input',
  'color-ring',
  'color-chart-primary',
  'color-chart-previous',
  'color-chart-1',
  'color-chart-2',
  'color-chart-3',
  'color-chart-4',
  'color-chart-5',
  // The selected KPI tab marker is a 2px foreground bar.
  'color-foreground',
] as const

/**
 * Build-time scaffold while the page slices move to the type scale: files that still carry a
 * hard-coded `text-[…]` size under 13px, with the most occurrences each may keep. A file may only
 * go down. Integration prunes the map; once it is empty, delete it and the rule below is the plain
 * "no text under 13px outside the rail and dock tokens" rule.
 */
const PENDING_SMALL_TEXT: Record<string, number> = {
  'src/components/budgets/budget-usage-ring.tsx': 1,
  'src/components/budgets/budget-visual-plan.tsx': 1,
  'src/components/dashboard/overview-account-comparison.tsx': 1,
  'src/components/dashboard/overview-cash-flow.tsx': 3,
  'src/components/dashboard/overview-net-worth.tsx': 1,
  'src/components/dashboard/spending-analytics.tsx': 5,
  'src/components/dashboard/spending-categories-panel.tsx': 1,
  'src/components/dashboard/spending-pace-panel.tsx': 2,
  'src/components/dashboard/spending-trend-panel.tsx': 2,
  'src/components/layout/bottom-nav.tsx': 1,
  'src/components/net-worth/recorded-history-chart.tsx': 1,
  'src/components/reports/report-result-hero.tsx': 5,
  'src/components/settings/classification-types-settings.tsx': 1,
  'src/components/settings/currency-settings.tsx': 4,
  'src/components/settings/runtime-diagnostics-panel.tsx': 1,
  'src/components/transactions/statement-import-dialog.tsx': 7,
  'src/components/transactions/transaction-form.tsx': 6,
  'src/components/transactions/transaction-fx-evidence.tsx': 1,
  'src/components/transactions/upcoming-due.tsx': 1,
  'src/components/transactions/upcoming-rules.tsx': 2,
  'src/components/update/one-click-update-card.tsx': 2,
  'src/pages/category-management.tsx': 5,
  'src/pages/dashboard.tsx': 3,
  'src/pages/debt-payoff.tsx': 8,
  'src/pages/extensions.tsx': 1,
  'src/pages/forecast.tsx': 8,
  'src/pages/net-worth.tsx': 4,
  'src/pages/settings.tsx': 12,
  'src/pages/spending-heatmap.tsx': 4,
  'src/pages/spending-insights.tsx': 7,
}

/** Same scaffold for the one surviving legacy utility (`one-click-update-card.tsx` moves to `native-raised`). */
const PENDING_LEGACY_UTILITY_USERS = ['src/components/update/one-click-update-card.tsx']

describe('C light and C-dark-B palette', () => {
  it('uses the C light white canvas, hairlines and field boundaries', () => {
    expect(light['color-background']).toBe('#ffffff')
    expect(light['color-sidebar']).toBe('#f5f5f2')
    expect(light['color-sidebar-accent']).toBe('#ffffff')
    expect(light['color-surface']).toBe('#ffffff')
    expect(light['color-card']).toBe('#ffffff')
    expect(light['color-glass']).toBe('#ffffff')
    expect(light['color-surface-recessed']).toBe('#f6f6f3')
    expect(light['color-surface-elevated']).toBe('#ffffff')
    expect(light['color-popover']).toBe('#ffffff')
    expect(light['color-muted']).toBe('#f0f0ed')
    expect(light['color-secondary']).toBe('#f0f0ed')
    expect(light['color-row-selected']).toBe('#f3f3ef')
    expect(light['color-border']).toBe('#ecece7')
    expect(light['color-sidebar-border']).toBe('#ecece7')
    expect(light['color-chart-grid']).toBe('#ecece7')
    expect(light['color-border-hover']).toBe('#deded8')
    expect(light['color-input']).toBe('#8a8d93')
    expect(light['color-foreground']).toBe('#202124')
    expect(light['color-muted-foreground']).toBe('#66696f')
    expect(light['color-text-muted']).toBe('#66696f')
    expect(light['color-chart-axis']).toBe('#66696f')
    expect(light['color-subtle']).toBe('#8a8d93')
    expect(light['color-accent-muted']).toBe('#deded8')
    expect(light['color-accent-muted']).not.toBe('#e9f1fc')
    expect(light['color-sidebar-accent']).not.toBe('#e9f1fc')
  })

  it('uses the C-dark-B equal-channel surfaces', () => {
    expect(dark['color-background']).toBe('#101010')
    expect(dark['color-sidebar']).toBe('#0c0c0c')
    expect(dark['color-surface']).toBe('#1c1c1c')
    expect(dark['color-card']).toBe('#1c1c1c')
    expect(dark['color-glass']).toBe('#1c1c1c')
    expect(dark['color-surface-recessed']).toBe('#151515')
    expect(dark['color-surface-elevated']).toBe('#262626')
    expect(dark['color-popover']).toBe('#262626')
    expect(dark['color-row-selected']).toBe('#232323')
    expect(dark['color-border']).toBe('#2a2a2a')
    expect(dark['color-sidebar-border']).toBe('#2a2a2a')
    expect(dark['color-chart-grid']).toBe('#2a2a2a')
    expect(dark['color-border-hover']).toBe('#3a3a3a')
    expect(dark['color-input']).toBe('#6e6e6e')
    expect(dark['color-muted']).toBe('#262626')
    expect(dark['color-secondary']).toBe('#262626')
    expect(dark['color-accent-muted']).toBe('#262626')
    expect(dark['color-sidebar-accent']).toBe('#262626')
    expect(dark['color-foreground']).toBe('#f4f2ec')
    expect(dark['color-muted-foreground']).toBe('#a7a8ad')
    expect(dark['color-subtle']).toBe('#8f9096')

    for (const token of [
      'color-background',
      'color-sidebar',
      'color-surface',
      'color-card',
      'color-surface-recessed',
      'color-surface-elevated',
      'color-popover',
      'color-row-selected',
      'color-border',
      'color-border-hover',
      'color-input',
      'color-muted',
    ]) {
      const [red, green, blue] = channels(dark[token])
      expect(red, token).toBe(green)
      expect(green, token).toBe(blue)
    }
  })

  it('keeps primary and accent as distinct tokens with researched contrast', () => {
    expect(light['color-primary']).toBe('#6f29ae')
    expect(light['color-accent']).toBe('#6f29ae')
    expect(light['color-primary']).not.toContain('var(')
    expect(light['color-accent']).not.toContain('var(')
    expect(light['color-primary-foreground']).toBe('#ffffff')
    expect(light['color-ring']).toBe('#6f29ae')
    expect(light['color-accent-hover']).toBe('#591f8a')

    expect(dark['color-primary']).toBe('#9448d8')
    expect(dark['color-accent']).toBe('#c4a0e3')
    expect(dark['color-primary']).not.toBe(dark['color-accent'])
    expect(dark['color-primary-foreground']).toBe('#ffffff')
    expect(dark['color-ring']).toBe('#c4a0e3')
    expect(dark['color-accent-hover']).toBe('#d4b8ec')
    expect(dark['color-accent-foreground']).toBe('#101010')

    expect(contrast(dark['color-primary'], dark['color-primary-foreground'])).toBeCloseTo(5.03, 2)
    expect(contrast(dark['color-accent'], dark['color-card'])).toBeCloseTo(7.7, 2)
    expect(contrast(dark['color-primary'], dark['color-card'])).toBeLessThan(4.5)
    expect(contrast(dark['color-primary'], dark['color-background'])).toBeGreaterThanOrEqual(3)
    expect(contrast(light['color-primary'], '#ffffff')).toBeGreaterThanOrEqual(4.5)
  })

  it('gives accent fills a contrasting foreground, including dark text on pale violet', () => {
    expect(contrast(dark['color-accent-foreground'], dark['color-accent'])).toBeGreaterThanOrEqual(
      4.5
    )
    expect(luminance(dark['color-accent-foreground'])).toBeLessThan(luminance(dark['color-accent']))
    expect(
      contrast(light['color-accent-foreground'], light['color-accent'])
    ).toBeGreaterThanOrEqual(4.5)
    expect(luminance(light['color-accent-foreground'])).toBeGreaterThan(
      luminance(light['color-accent'])
    )
    expect(contrast(dark['color-accent'], dark['color-accent-muted'])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(light['color-accent'], light['color-accent-muted'])).toBeGreaterThanOrEqual(4.5)
    expect(
      contrast(dark['color-sidebar-accent-foreground'], dark['color-sidebar-accent'])
    ).toBeGreaterThanOrEqual(4.5)
    expect(
      contrast(light['color-sidebar-accent-foreground'], light['color-sidebar-accent'])
    ).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps every text role at least AA on every surface that carries text', () => {
    const lightText = [
      'color-foreground',
      'color-muted-foreground',
      'color-accent',
      'color-accent-hover',
      'color-income',
      'color-warning',
      'color-destructive',
    ]
    // Light subtle is for non-text marks only; dark subtle carries unit codes.
    const darkText = [...lightText, 'color-subtle']
    for (const [palette, roles] of [
      [light, lightText],
      [dark, darkText],
    ] as const) {
      for (const role of roles) {
        for (const surface of TEXT_SURFACES) {
          expect(
            contrast(palette[role], palette[surface]),
            `${palette === light ? 'light' : 'dark'} ${role} on ${surface}`
          ).toBeGreaterThanOrEqual(4.5)
        }
      }
      // Hover tints and neutral chips use muted; rows and menus read on it.
      expect(contrast(palette['color-foreground'], palette['color-muted'])).toBeGreaterThanOrEqual(
        4.5
      )
      expect(
        contrast(palette['color-muted-foreground'], palette['color-muted'])
      ).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast(light['color-subtle'], light['color-background'])).toBeLessThan(4.5)
  })

  it('keeps boundaries, focus and chart marks at least 3:1 on the canvas and panels', () => {
    for (const palette of [light, dark]) {
      for (const role of GRAPHIC_ROLES) {
        for (const surface of GRAPHIC_SURFACES) {
          expect(
            contrast(palette[role], palette[surface]),
            `${palette === light ? 'light' : 'dark'} ${role} on ${surface}`
          ).toBeGreaterThanOrEqual(3)
        }
      }
      expect(
        contrast(palette['color-input'], palette['color-surface-recessed'])
      ).toBeGreaterThanOrEqual(3)
      expect(contrast(palette['color-primary'], palette['color-background'])).toBeGreaterThan(3)
      // Progress fill on its hairline track.
      expect(
        contrast(palette['color-chart-primary'], palette['color-border'])
      ).toBeGreaterThanOrEqual(3)
    }
    expect(contrast(light['color-input'], light['color-background'])).toBeCloseTo(3.33, 2)
    expect(contrast(dark['color-input'], dark['color-background'])).toBeCloseTo(3.73, 2)
    expect(contrast(light['color-chart-previous'], '#ffffff')).toBeCloseTo(3.33, 2)
  })

  it('keeps tinted status chips readable on panels', () => {
    const chips = [
      [light, 'color-warning', 0.1],
      [light, 'color-income', 0.09],
      [dark, 'color-warning', 0.14],
      [dark, 'color-income', 0.13],
    ] as const
    for (const [palette, role, amount] of chips) {
      for (const surface of ['color-surface', 'color-surface-recessed'] as const) {
        const chip = composite(palette[role], palette[surface], amount)
        expect(contrast(palette[role], chip), `${role} chip on ${surface}`).toBeGreaterThanOrEqual(
          4.5
        )
      }
    }
    expect(
      contrast(light['color-warning'], composite(light['color-warning'], '#ffffff', 0.1))
    ).toBeCloseTo(5.19, 2)
  })

  it('shows expenses plain, income green, and keeps status and series colours', () => {
    expect(light['color-expense']).toBe('var(--color-foreground)')
    expect(dark['color-expense']).toBeUndefined()
    expect(light['color-success']).toBe('#18783c')
    expect(light['color-income']).toBe('#18783c')
    expect(light['color-warning']).toBe('#935406')
    expect(light['color-destructive']).toBe('#c43b3b')
    expect(dark['color-success']).toBe('#4dcc78')
    expect(dark['color-income']).toBe('#4dcc78')
    expect(dark['color-warning']).toBe('#e9a84d')
    expect(dark['color-destructive']).toBe('#f07474')
    expect(dark['color-success-foreground']).toBe('#101113')
    expect(dark['color-warning-foreground']).toBe('#101113')
    expect(dark['color-destructive-foreground']).toBe('#18191b')

    expect(light['color-chart-primary']).toBe('#44525f')
    expect(light['color-chart-area']).toBe('rgb(68 82 95 / 9%)')
    expect(light['color-chart-previous']).toBe('#8a8d93')
    expect(dark['color-chart-primary']).toBe('#f4f2ec')
    expect(dark['color-chart-area']).toBe('rgb(244 242 236 / 7%)')
    expect(dark['color-chart-previous']).toBe('#8f9096')

    expect(light['color-chart-1']).toBe('#3b362b')
    expect(light['color-chart-2']).toBe('#18783c')
    expect(light['color-chart-3']).toBe('#44525f')
    expect(light['color-chart-4']).toBe('#a96108')
    expect(light['color-chart-5']).toBe('#c43b3b')
    expect(dark['color-chart-1']).toBe('#e6e1d6')
    expect(dark['color-chart-2']).toBe('#4dcc78')
    expect(dark['color-chart-3']).toBe('#a9b7c4')
    expect(dark['color-chart-4']).toBe('#e9a84d')
    expect(dark['color-chart-5']).toBe('#f07474')

    for (const hex of [
      light['color-chart-1'],
      light['color-chart-3'],
      dark['color-chart-1'],
      dark['color-chart-3'],
    ]) {
      const { hue, saturation } = hueAndSaturation(hex)
      expect(hue < 250 || hue > 330, hex).toBe(true)
      expect(saturation, hex).toBeLessThan(0.3)
      expect(hex).not.toBe(light['color-primary'])
      expect(hex).not.toBe(dark['color-primary'])
      expect(hex).not.toBe(dark['color-accent'])
    }
    expect(hueAndSaturation(light['color-chart-1']).hue).toBeLessThan(60)
    expect(hueAndSaturation(dark['color-chart-1']).hue).toBeLessThan(60)
    expect(hueAndSaturation(light['color-chart-3']).hue).toBeGreaterThan(190)
    expect(hueAndSaturation(light['color-chart-3']).hue).toBeLessThan(230)
    expect(hueAndSaturation(dark['color-chart-3']).hue).toBeGreaterThan(190)
    expect(hueAndSaturation(dark['color-chart-3']).hue).toBeLessThan(230)
    expect(contrast(light['color-chart-1'], light['color-chart-3'])).toBeGreaterThan(1.3)
    expect(contrast(dark['color-chart-1'], dark['color-chart-3'])).toBeGreaterThan(1.3)
  })

  it('casts shadows only from overlays and drops the decorative utilities', () => {
    expect(rootTokens['shadow-panel']).toBe('none')
    expect(rootTokens['shadow-dialog']).toBeDefined()
    expect(darkTokens['shadow-panel']).toBeUndefined()
    expect(block(css, '.native-panel {')).not.toMatch(/box-shadow/)
    expect(block(css, '.metric-strip {')).not.toMatch(/box-shadow/)
    expect(block(css, '.native-raised {')).toContain('box-shadow: var(--shadow-dialog)')
    expect(css).not.toMatch(
      /@utility (?:glass-[\w-]+|metric-card|liquid-hero|liquid-action|gradient-text|grid-bg|soft-divider|status-[\w-]+|page-header)\b/
    )
    expect(css).not.toMatch(/box-shadow: var\(--shadow-panel\)/)

    const legacyUsers = sourceFiles(resolve(process.cwd(), 'src'))
      .filter((file) => /(?<![\w-])liquid-card(?![\w-])/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(process.cwd(), file))
    for (const file of legacyUsers) expect(PENDING_LEGACY_UTILITY_USERS).toContain(file)
  })

  it('does not tint the canvas or add decorative gradients and font downloads', () => {
    expect(css).not.toMatch(/linear-gradient|radial-gradient|conic-gradient/)
    expect(block(css, 'body {')).toContain('background: var(--color-background)')
    expect(css).not.toContain('box-shadow: 0 0 24px')
    expect(dark['color-background']).not.toBe(dark['color-primary'])
    expect(dark['color-background']).not.toBe(dark['color-accent'])

    const fontUrls = [...css.matchAll(/url\('([^']+)'\)/g)].map((match) => match[1])
    expect(fontUrls).toEqual([
      '/fonts/SpaceGrotesk-Variable.ttf',
      '/fonts/Outfit-Variable.ttf',
      '/fonts/SpaceMono-Regular.ttf',
    ])
  })

  it('leaves category colors untouched and derives the new roles for custom themes', () => {
    expect(light['color-cat-food']).toBe('#f97316')
    expect(light['color-cat-transport']).toBe('#3b82f6')
    expect(light['color-cat-housing']).toBe('#8b5cf6')
    expect(light['color-cat-entertainment']).toBe('#ec4899')
    expect(light['color-cat-health']).toBe('#ef4444')
    expect(light['color-cat-shopping']).toBe('#f59e0b')
    expect(light['color-cat-education']).toBe('#06b6d4')
    expect(light['color-cat-income']).toBe('#34d399')
    expect(light['color-cat-investments']).toBe('#7c5cff')
    expect(light['color-cat-savings']).toBe('#2563eb')
    expect(dark['color-cat-food']).toBeUndefined()
    expect(dark['color-cat-investments']).toBeUndefined()

    expect(custom).toContain('--color-card: var(--color-surface)')
    expect(custom).toContain('--color-card-foreground: var(--color-foreground)')
    expect(custom).toContain('--color-popover: var(--color-surface-elevated)')
    expect(custom).toContain('--color-input: var(--color-border)')
    expect(custom).toContain('--color-sidebar: var(--color-surface)')
    expect(custom).toContain('--color-sidebar-accent: var(--color-accent-muted)')
    expect(custom).toContain('--color-sidebar-accent-foreground: var(--color-accent)')
    expect(custom).toContain('--color-chart-grid: var(--color-border)')
    expect(custom).toContain('--color-chart-axis: var(--color-muted-foreground)')
    expect(custom).toContain(
      '--color-surface-recessed: color-mix(in srgb, var(--color-foreground) 4%, var(--color-surface))'
    )
    expect(custom).toContain(
      '--color-row-selected: color-mix(in srgb, var(--color-foreground) 6%, var(--color-surface))'
    )
    expect(custom).toContain('--color-chart-primary: var(--color-chart-1)')
    expect(custom).toContain(
      '--color-chart-area: color-mix(in srgb, var(--color-chart-primary) 9%, transparent)'
    )
    expect(custom).toContain('--color-chart-previous: var(--color-muted-foreground)')
    expect(custom).not.toMatch(/--color-expense/)
    expect(css).toContain('Saved legacy themes keep their custom token and typography behavior.')
  })

  it('keeps legacy custom chart-3 legible without changing native series', () => {
    const customColors = colors(custom)
    const chart3 = [...css.matchAll(/--color-chart-3:\s*([^;]+);/g)].map((match) =>
      match[1].trim().toLowerCase()
    )
    const midnightSurface = themeColor('midnight: {', 'surface')
    const midnightBackground = themeColor('midnight: {', 'background')
    const midnightForeground = themeColor('midnight: {', 'foreground')
    const defaultSurface = themeColor('export const defaultTheme: ThemeTokens = {', 'surface')
    const defaultBackground = themeColor('export const defaultTheme: ThemeTokens = {', 'background')
    const defaultForeground = themeColor('export const defaultTheme: ThemeTokens = {', 'foreground')

    expect(light['color-chart-3']).toBe('#44525f')
    expect(dark['color-chart-3']).toBe('#a9b7c4')
    expect(chart3).toEqual(['#44525f', '#a9b7c4', LEGACY_CUSTOM_CHART_3])
    expect(customColors['color-chart-3']).toBe(LEGACY_CUSTOM_CHART_3)
    expect(customColors['color-chart-1']).toBeUndefined()
    expect(custom).not.toMatch(/--color-(?:accent|background|foreground|surface)\s*:/)
    expect(custom).not.toMatch(/--font-/)
    expect(themeSource).toContain("root.style.setProperty('--color-chart-1', theme.accent)")
    expect(themeSource).not.toMatch(/setProperty\(\s*'--color-chart-3'/)

    const legacy = customColors['color-chart-3']
    // Snowball chip uses bg-muted: 7% foreground mixed over the surface.
    expect(contrast(legacy, midnightSurface)).toBeCloseTo(7.07, 2)
    expect(contrast(legacy, midnightBackground)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(legacy, defaultSurface)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(legacy, defaultBackground)).toBeGreaterThanOrEqual(4.5)
    expect(
      contrast(legacy, composite(midnightForeground, midnightSurface, 0.07))
    ).toBeGreaterThanOrEqual(4.5)
    expect(
      contrast(legacy, composite(defaultForeground, defaultSurface, 0.07))
    ).toBeGreaterThanOrEqual(4.5)
    expect(contrast(light['color-chart-3'], midnightSurface)).toBeCloseTo(1.82, 2)
    expect(contrast(light['color-chart-3'], defaultSurface)).toBeLessThan(4.5)
  })

  it('styles link buttons with accent text instead of the low-contrast primary fill', () => {
    expect(buttonSource).toContain("link: 'text-accent underline-offset-4 hover:underline'")
    expect(buttonSource).not.toContain("link: 'text-primary")

    render(createElement(Button, { variant: 'link' }, 'View ledger'))
    const link = screen.getByRole('button', { name: 'View ledger' })
    expect(link.className).toContain('text-accent')
    expect(link.className).not.toMatch(/(?:^|\s)text-primary(?:\s|$)/)
  })
})

describe('type scale', () => {
  it('sets the M step as Tailwind text tokens without changing the root font size', () => {
    expect(lightTokens['text-xs']).toBe('0.8125rem')
    expect(lightTokens['text-xs--line-height']).toBe('calc(18 / 13)')
    expect(lightTokens['text-sm']).toBe('1rem')
    expect(lightTokens['text-sm--line-height']).toBe('calc(24 / 16)')
    expect(lightTokens['text-base']).toBe('1.125rem')
    expect(lightTokens['text-lg']).toBe('1.25rem')
    expect(lightTokens['text-xl']).toBe('1.375rem')
    expect(lightTokens['text-2xl']).toBe('1.625rem')
    expect(lightTokens['text-axis']).toBe('0.8125rem')
    expect(lightTokens['text-rail']).toBe('0.75rem')
    expect(lightTokens['text-dock']).toBe('0.75rem')
    expect(lightTokens['text-dock-narrow']).toBe('0.6875rem')

    expect(block(css, 'body {')).toContain('font-size: var(--text-sm)')
    expect(block(css, 'body {')).toContain('line-height: var(--text-sm--line-height)')
    expect(css).not.toMatch(/(?:^|[\s,}])(?:html|:root)\s*\{[^}]*font-size/)
  })

  it('keeps labels and axis ticks at 13px or more; only rail and dock labels go below', () => {
    expect(minimumPx(lightTokens['text-xs'])).toBeGreaterThanOrEqual(13)
    expect(minimumPx(lightTokens['text-axis'])).toBeGreaterThanOrEqual(13)
    const sizes = Object.entries(lightTokens).filter(([name]) => /^text-\w+(?:-\w+)*$/.test(name))
    expect(sizes.length).toBeGreaterThanOrEqual(13)
    for (const [name, value] of sizes) {
      if (['text-rail', 'text-dock', 'text-dock-narrow'].includes(name)) {
        expect(minimumPx(value), name).toBeGreaterThanOrEqual(11)
      } else {
        expect(minimumPx(value), name).toBeGreaterThanOrEqual(13)
      }
    }
    expect(block(css, '.rail-link,\n.bottom-nav-link {')).toContain('font-size: var(--text-rail)')
    expect(css).toMatch(/\.bottom-nav-link \{[^}]*font-size: var\(--text-dock\)/)
    expect(css).toMatch(/\.bottom-nav-link \{[^}]*font-size: var\(--text-dock-narrow\)/)
    expect(css).toMatch(/\.recharts-cartesian-axis-tick text \{[^}]*font-size: var\(--text-axis\)/)
  })

  it('keeps the text step in one @theme block; themes only change figures', () => {
    for (const token of ['xs', 'sm', 'base', 'lg', 'xl', '2xl', 'axis', 'rail', 'dock']) {
      const declared = [...css.matchAll(new RegExp(`--text-${token}:`, 'g'))]
      expect(declared, token).toHaveLength(1)
    }
    for (const tokens of [darkTokens, customDarkTokens]) {
      const overridden = Object.keys(tokens).filter((name) => name.startsWith('text-'))
      expect(overridden.every((name) => /^text-(?:kpi|hero|panel-figure)/.test(name))).toBe(true)
    }
  })

  it('sizes figures per theme with tabular weight tokens', () => {
    expect(lightTokens['text-kpi']).toBe('clamp(1.875rem, 1.85vw, 2.5rem)')
    expect(lightTokens['text-kpi--font-weight']).toBe('var(--font-weight-figure)')
    expect(lightTokens['text-kpi--letter-spacing']).toBe('-0.02em')
    expect(lightTokens['text-hero']).toBe('3.125rem')
    expect(lightTokens['text-panel-figure']).toBe('2.125rem')
    expect(lightTokens['text-hero--font-weight']).toBe('min(400, var(--font-weight-figure))')
    expect(lightTokens['text-panel-figure--font-weight']).toBe(
      'min(400, var(--font-weight-figure))'
    )
    expect(lightTokens['font-weight-figure']).toBe('500')

    for (const tokens of [darkTokens, customDarkTokens]) {
      expect(tokens['font-weight-figure']).toBe('300')
      expect(tokens['text-kpi']).toBe('clamp(2.5rem, 2.4vw, 3.75rem)')
      expect(tokens['text-kpi--letter-spacing']).toBe('-0.03em')
      expect(tokens['text-hero']).toBe('3.5rem')
      expect(tokens['text-panel-figure']).toBe('2.375rem')
    }
  })

  it('grows rows with the type while phone rows keep 44px targets', () => {
    expect(rootTokens['row-height']).toBe('3.25rem')
    expect(rootTokens['row-height-phone']).toBe('3rem')
    expect(minimumPx(rootTokens['row-height-phone'])).toBeGreaterThanOrEqual(44)
    expect(block(css, '.native-row {')).toContain('min-height: var(--row-height)')
  })

  it('has no hard-coded text size under 13px outside the pending page slices', () => {
    const offenders: Record<string, number> = {}
    for (const file of sourceFiles(resolve(process.cwd(), 'src'))) {
      const source = readFileSync(file, 'utf8')
      const small = [...source.matchAll(/text-\[(\d*\.?\d+)(px|rem|em)\]/g)].filter(
        (match) => Number(match[1]) * (match[2] === 'px' ? 1 : 16) < 13
      )
      if (small.length > 0) offenders[relative(process.cwd(), file)] = small.length
    }
    for (const [file, count] of Object.entries(offenders)) {
      expect(count, `${file} has text under 13px`).toBeLessThanOrEqual(
        PENDING_SMALL_TEXT[file] ?? 0
      )
    }
  })
})

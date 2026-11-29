export const SUPPORTED_CURRENCIES = [
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'MXN',
  'BRL',
  'ARS',
  'COP',
  'CLP',
  'PEN',
  'CAD',
  'AUD',
] as const

export const SUPPORTED_LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Espa\u00f1ol' },
] as const

/** Recharts tooltips are overlays: raised surface and dialog shadow, label-floor type. */
export const CHART_TOOLTIP_STYLE = {
  background: 'var(--color-popover)',
  border: 'none',
  borderRadius: 'var(--radius-md)',
  boxShadow: 'var(--shadow-dialog)',
  color: 'var(--color-popover-foreground)',
  fontSize: 'var(--text-xs)',
} as const

export const CHART_LABEL_STYLE = { color: 'var(--color-muted-foreground)' } as const
export const CHART_ITEM_STYLE = { color: 'var(--color-foreground)' } as const
export const CHART_GRID_COLOR = 'var(--color-chart-grid)'
export const CHART_AXIS_COLOR = 'var(--color-chart-axis)'

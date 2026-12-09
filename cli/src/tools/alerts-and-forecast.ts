import { z, type ToolDefinition } from './shared.js'

import { detectSpendingAnomaliesSummary, generateCashFlowForecastSummary } from '../insights.js'

/** A copy of `value` without the named keys. */
function omit(value: object, ...keys: string[]) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)))
}

/** Daily points collapse to the last projected day; every other field is kept. */
function shortProjection(projection: object | null | undefined) {
  if (!projection) return projection
  const points = 'points' in projection && Array.isArray(projection.points) ? projection.points : []
  return { ...omit(projection, 'points'), endOfHorizon: points.at(-1) ?? null }
}

/** Keeps every completeness flag, reason, total and unresolved id; drops per-row conversion lists. */
function shortMainConversion(mainConversion: {
  balances: object
  realized: object
  subscriptions: object
  forecast: object | null
}) {
  const { realized } = mainConversion
  return {
    ...mainConversion,
    balances: omit(mainConversion.balances, 'converted'),
    realized: {
      ...omit(realized, 'allocations', 'categories', 'conversion'),
      ...('conversion' in realized && realized.conversion && typeof realized.conversion === 'object'
        ? { conversion: omit(realized.conversion, 'converted') }
        : {}),
    },
    subscriptions: omit(mainConversion.subscriptions, 'converted', 'estimates'),
    forecast: shortProjection(mainConversion.forecast),
  }
}
const getSpendingAnomalies: ToolDefinition = {
  name: 'get-spending-anomalies',
  effects: { readOnly: true, writesTo: [] },
  description:
    'Detect and return spending anomalies such as unusual charges, duplicate transactions, spending spikes, and large transactions. Native detections are retained; mainConversion supplies dated main-currency statistics and provenance, with incomplete results withheld. Card payments linked to a card statement are not counted as spending or income.',
  schema: z.object({
    largeTransactionThreshold: z
      .number()
      .optional()
      .default(500)
      .describe(
        'Threshold for flagging large transactions, interpreted independently in each transaction’s own currency (default: 500 units of that currency).'
      ),
  }),
  execute: async ({ largeTransactionThreshold }) =>
    detectSpendingAnomaliesSummary(largeTransactionThreshold),
}

// ---------------------------------------------------------------------------
// 33. manage-recurring-transaction
// ---------------------------------------------------------------------------
const getForecastedCashFlow: ToolDefinition = {
  name: 'get-forecasted-cash-flow',
  effects: { readOnly: true, writesTo: [] },
  description:
    'Get native and main-currency cash flow forecasts showing projected balances, burn rate, and danger dates. Main planning estimates use today’s manual rates; historical realized inputs are converted per transaction date before averaging. Card payments linked to a card statement are not counted as spending or income.',
  schema: z.object({
    days: z
      .number()
      .optional()
      .default(30)
      .describe('Number of days to forecast (default 30, max 90)'),
    detail: z
      .enum(['summary', 'full'])
      .optional()
      .default('summary')
      .describe(
        'summary (default): balances, burn rate, danger dates, end-of-horizon projection and completeness. full: adds daily points and per-account, per-transaction and per-subscription conversion detail.'
      ),
  }),
  execute: async ({ days, detail }) => {
    const result = await generateCashFlowForecastSummary(days)
    if (detail === 'full') return { ...result, detail }
    return {
      ...result,
      detail,
      ...(result.mainConversion
        ? { mainConversion: shortMainConversion(result.mainConversion) }
        : {}),
      ...(result.forecast !== undefined ? { forecast: shortProjection(result.forecast) } : {}),
      ...(result.forecastsByCurrency
        ? { forecastsByCurrency: result.forecastsByCurrency.map(shortProjection) }
        : {}),
      detailNote:
        'Summary view. Pass detail:"full" for daily points and per-account, per-transaction and per-subscription conversion detail.',
    }
  },
}

// ---------------------------------------------------------------------------
// 36. create-goal
// ---------------------------------------------------------------------------

export const alertsAndForecastTools: ToolDefinition[] = [
  getSpendingAnomalies,
  getForecastedCashFlow,
]

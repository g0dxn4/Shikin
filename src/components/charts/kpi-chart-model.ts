/// <reference lib="es2021.intl" />

/**
 * View math for the KPI module: KPI tabs joined to one dated chart. Pure; no SQL, no React.
 *
 * Money stays integer centavos in its own currency, counts stay integers. Nothing here converts
 * or adds unlike currencies: a figure lists one line per currency (main currency first) and a plot
 * shows one currency. Loading, incomplete, unavailable and invalid inputs never become 0.
 *
 * Window anchors, the flat run to the window end, padding and ticks are chart geometry, not
 * records. They are never listed in `table`, which holds only the buckets the reader returned.
 * Cumulative month buckets are plotted and listed at their last covered day (the month's end, or
 * the window end for the running month), so a straight segment never reads as all spent on the 1st.
 * Y-axis maths for money reuse `buildRecordedBalanceModel`, so tick precision, compact labels and
 * the Y band width follow the recorded-balance conventions.
 *
 * @example
 * const currency = chooseKpiCurrency(kpiSeriesCurrencies(tab.series), preferredCurrency)
 * const plot = buildKpiPlotModel(tab.series, currency, { locale: 'es-MX', maxDateTicks: 5 })
 * if (plot.status === 'series' || plot.status === 'single') plot.rows // Recharts rows
 */
import { buildRecordedBalanceModel, formatRecordedAxisDate } from './recorded-balance-model'
import { formatNativeMoney } from '@/lib/money'
import { dateTimeFormat, numberFormat } from '@/lib/format-locale'

const DAY_MS = 86_400_000
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_CURRENCY = /^[A-Z]{3}$/
const COUNT_MIN_Y_WIDTH = 40
/** Approximate glyph width of a 13px tabular axis label. */
const COUNT_GLYPH_PX = 8

// Inputs ---------------------------------------------------------------------------------------

export interface KpiAmount {
  readonly currency: string
  readonly centavos: number
}

export type KpiFigure =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable'; readonly reason?: string }
  | { readonly status: 'incomplete'; readonly reason: string }
  /** A settled, empty scope. Never use it for missing or partial data. */
  | { readonly status: 'none' }
  /** One entry per currency. Never pre-summed across currencies. */
  | { readonly status: 'amounts'; readonly amounts: readonly KpiAmount[] }
  | { readonly status: 'count'; readonly n: number; readonly text: string }

export type KpiTone = 'plain' | 'income'

type KpiSeriesState =
  | { readonly status: 'ready' }
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable'; readonly reason?: string }
  | { readonly status: 'incomplete'; readonly reason: string }

export interface KpiPoint {
  /** `YYYY-MM-DD`; month buckets use the first day of the month. */
  readonly date: string
  /** Centavos for money, an integer for counts. Per bucket for `cumulative` and `bars`. */
  readonly value: number
}

interface KpiPreviousPeriod {
  readonly start: string
  readonly end: string
  /** Same rules as the current points. Pass it only when the previous period is complete. */
  readonly points: readonly KpiPoint[]
}

export interface KpiCurrencySeries {
  /** ISO code for money. `null` only for a unit-less `count` series. */
  readonly currency: string | null
  /** Ascending, one per bucket. */
  readonly points: readonly KpiPoint[]
  /** Previous period, drawn dashed and aligned to the current window start. */
  readonly previous?: KpiPreviousPeriod
  /** Even-pace line as absolute points in the plotted unit (already cumulative). */
  readonly guide?: readonly KpiPoint[]
}

export interface KpiSeries {
  readonly shape: 'cumulative' | 'bars' | 'balance'
  readonly unit: 'money' | 'count'
  readonly state: KpiSeriesState
  /** Defaults to `day`. */
  readonly granularity?: 'day' | 'month'
  /** Inclusive. `end` is the last day the data covers. Required for previous-period alignment. */
  readonly window?: { readonly start: string; readonly end: string }
  readonly byCurrency: readonly KpiCurrencySeries[]
  /** Names the measure; the plotted currency is appended by the module. */
  readonly caption: string
  /** Shown instead of a plot when the settled series has no points. Never a flat line. */
  readonly emptyText: string
}

// Figures --------------------------------------------------------------------------------------

interface KpiFigureLine {
  readonly key: string
  readonly text: string
  /** Currency code or count noun, shown smaller after the figure. */
  readonly unit: string
}

export type KpiFigureView =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unavailable'; readonly reason: string | null }
  | { readonly kind: 'incomplete'; readonly reason: string }
  | { readonly kind: 'none' }
  | {
      readonly kind: 'figure'
      readonly primary: KpiFigureLine
      readonly others: readonly KpiFigureLine[]
    }

function validCurrency(currency: unknown): currency is string {
  return typeof currency === 'string' && currency.trim().length > 0 && currency.trim() === currency
}

/**
 * Main currency first, the rest in reader order. `null` when an amount is not integer centavos,
 * has no currency, or a currency repeats: the module then shows "unavailable", never a merged sum.
 */
export function orderKpiAmounts(
  amounts: readonly KpiAmount[],
  mainCurrency: string | null
): KpiAmount[] | null {
  const seen = new Set<string>()
  for (const amount of amounts) {
    if (!validCurrency(amount.currency) || !Number.isSafeInteger(amount.centavos)) return null
    if (seen.has(amount.currency)) return null
    seen.add(amount.currency)
  }
  const main = amounts.filter((amount) => amount.currency === mainCurrency)
  return [...main, ...amounts.filter((amount) => amount.currency !== mainCurrency)]
}

function formatKpiMoney(centavos: number, currency: string, locale: string, tone: KpiTone) {
  const text = formatNativeMoney(centavos, currency, locale, 'separate')
  return tone === 'income' && centavos > 0 ? `+${text}` : text
}

/** The currency mark Intl put around the digits: "MX$", "US$", "€", "MXN"; "" for a bare number. */
function currencyMark(text: string): string {
  return text.replace(/[\d\s.,'’+\-\u2212]/g, '')
}

export function buildKpiFigureView(
  figure: KpiFigure,
  options: { readonly mainCurrency: string | null; readonly locale: string; readonly tone: KpiTone }
): KpiFigureView {
  switch (figure.status) {
    case 'loading':
      return { kind: 'loading' }
    case 'unavailable':
      return { kind: 'unavailable', reason: figure.reason?.trim() || null }
    case 'incomplete':
      return { kind: 'incomplete', reason: figure.reason }
    case 'none':
      return { kind: 'none' }
    case 'count': {
      if (!Number.isSafeInteger(figure.n) || figure.n < 0) {
        return { kind: 'unavailable', reason: null }
      }
      return {
        kind: 'figure',
        primary: {
          key: 'count',
          text: numberFormat(options.locale).format(figure.n),
          unit: figure.text,
        },
        others: [],
      }
    }
    case 'amounts': {
      const ordered = orderKpiAmounts(figure.amounts, options.mainCurrency)
      if (ordered === null) return { kind: 'unavailable', reason: null }
      if (ordered.length === 0) return { kind: 'none' }
      const texts = ordered.map((amount) =>
        formatKpiMoney(amount.centavos, amount.currency, options.locale, options.tone)
      )
      const marks = texts.map(currencyMark)
      const lines = ordered.map((amount, index) => {
        const text = texts[index]
        const mark = marks[index]
        // The currency shows once: the symbol alone, unless it is missing (asset codes Intl cannot
        // format) or another line of this figure carries the same symbol. Never "US$ USD".
        const needsCode =
          !text.includes(amount.currency) &&
          (mark === '' || marks.filter((other) => other === mark).length > 1)
        return { key: amount.currency, text, unit: needsCode ? amount.currency : '' }
      })
      return { kind: 'figure', primary: lines[0], others: lines.slice(1) }
    }
  }
}

// Currency choice ------------------------------------------------------------------------------

/** Plottable currencies in reader order. Count series have none. */
export function kpiSeriesCurrencies(series: KpiSeries): string[] {
  if (series.unit !== 'money') return []
  const currencies: string[] = []
  for (const entry of series.byCurrency) {
    if (validCurrency(entry.currency) && !currencies.includes(entry.currency)) {
      currencies.push(entry.currency)
    }
  }
  return currencies
}

/** The preferred currency when plotted, otherwise the first ISO code, otherwise the first code. */
export function chooseKpiCurrency(
  available: readonly string[],
  preferred: string | null
): string | null {
  if (preferred !== null && available.includes(preferred)) return preferred
  return available.find((currency) => ISO_CURRENCY.test(currency)) ?? available[0] ?? null
}

// Plot -----------------------------------------------------------------------------------------

export interface KpiPlotRow {
  /** UTC midnight epoch milliseconds of the bucket. */
  readonly utcTimestamp: number
  readonly value: number | null
  readonly previous: number | null
  readonly guide: number | null
}

export interface KpiTableRow {
  readonly date: string
  readonly value: number
  /** Running total for `cumulative`; `null` otherwise. */
  readonly total: number | null
}

export interface KpiPlotted {
  readonly status: 'single' | 'series'
  readonly shape: KpiSeries['shape']
  readonly unit: KpiSeries['unit']
  readonly granularity: 'day' | 'month'
  readonly currency: string | null
  readonly rows: readonly KpiPlotRow[]
  readonly xDomain: readonly [number, number]
  readonly dateTicks: readonly number[]
  readonly dateTickLabels: readonly string[]
  readonly yDomain: readonly [number, number]
  readonly yTicks: readonly number[]
  readonly yTickLabels: readonly string[]
  readonly yWidth: number
  readonly hasPrevious: boolean
  readonly hasGuide: boolean
  /** Dated range of the plotted series and of the previous period, for the legend. */
  readonly legend: { readonly current: string; readonly previous: string | null }
  readonly table: {
    readonly current: readonly KpiTableRow[]
    readonly previous: readonly KpiTableRow[]
    readonly guide: readonly KpiTableRow[]
  }
  readonly formatAxis: (value: number) => string
  /** Exact value; money carries full minor units and its currency code, counts a plain number. */
  readonly formatExact: (value: number) => string
  /** Long bucket date: "Nov 3, 2026" or "Nov 2026". */
  readonly formatDate: (utcTimestamp: number) => string
}

export type KpiPlotModel =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable'; readonly reason: string | null }
  | { readonly status: 'incomplete'; readonly reason: string }
  | { readonly status: 'empty'; readonly text: string }
  | KpiPlotted

interface KpiPlotOptions {
  readonly locale: string
  /** Ends stay anchored. */
  readonly maxDateTicks: 2 | 3 | 5
}

interface Bucket {
  readonly date: string
  readonly utcTimestamp: number
  readonly value: number
}

class InvalidSeries extends Error {}

function parseDate(value: unknown): number {
  const match = typeof value === 'string' ? ISO_DATE.exec(value) : null
  if (!match) throw new InvalidSeries()
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const timestamp = Date.UTC(year, month - 1, day)
  const back = new Date(timestamp)
  if (
    year < 1000 ||
    back.getUTCFullYear() !== year ||
    back.getUTCMonth() !== month - 1 ||
    back.getUTCDate() !== day
  ) {
    throw new InvalidSeries()
  }
  return timestamp
}

function monthStart(timestamp: number): number {
  const date = new Date(timestamp)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
}

function addMonths(timestamp: number, months: number): number {
  const date = new Date(timestamp)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, date.getUTCDate())
}

function monthIndex(timestamp: number): number {
  const date = new Date(timestamp)
  return date.getUTCFullYear() * 12 + date.getUTCMonth()
}

/** Last day of the month of `timestamp`, UTC midnight. */
function monthEnd(timestamp: number): number {
  const date = new Date(timestamp)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)
}

/** Same day `months` later, clamped to the target month's length (Aug 31 + 1 → Sep 30). */
function addMonthsClamped(timestamp: number, months: number): number {
  const date = new Date(timestamp)
  const target = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1)
  return Math.min(target + (date.getUTCDate() - 1) * DAY_MS, monthEnd(target))
}

/** A month bucket moved to its last covered day: the month end, or `cap` if sooner. */
function atMonthEnd(bucket: Bucket, cap: number): Bucket {
  const utcTimestamp = Math.min(monthEnd(bucket.utcTimestamp), cap)
  return { ...bucket, date: kpiIsoDate(utcTimestamp), utcTimestamp }
}

/** Validated ascending buckets. Month buckets must fall on the first of the month. */
function readBuckets(points: readonly KpiPoint[], granularity: 'day' | 'month'): Bucket[] {
  if (!Array.isArray(points)) throw new InvalidSeries()
  const buckets: Bucket[] = []
  for (const point of points) {
    if (!point || typeof point !== 'object') throw new InvalidSeries()
    const utcTimestamp = parseDate(point.date)
    if (granularity === 'month' && monthStart(utcTimestamp) !== utcTimestamp) {
      throw new InvalidSeries()
    }
    if (typeof point.value !== 'number' || !Number.isSafeInteger(point.value)) {
      throw new InvalidSeries()
    }
    const last = buckets[buckets.length - 1]
    if (last && utcTimestamp <= last.utcTimestamp) throw new InvalidSeries()
    buckets.push({ date: point.date, utcTimestamp, value: point.value })
  }
  return buckets
}

function bucketOf(timestamp: number, granularity: 'day' | 'month'): number {
  return granularity === 'month' ? monthStart(timestamp) : timestamp
}

function runningTotals(buckets: readonly Bucket[]): Bucket[] {
  let total = 0
  return buckets.map((bucket) => {
    total += bucket.value
    if (!Number.isSafeInteger(total)) throw new InvalidSeries()
    return { ...bucket, value: total }
  })
}

function tableRows(
  buckets: readonly Bucket[],
  cumulative: readonly Bucket[] | null
): KpiTableRow[] {
  return buckets.map((bucket, index) => ({
    date: bucket.date,
    value: bucket.value,
    total: cumulative ? cumulative[index].value : null,
  }))
}

/**
 * Cumulative line positions: 0 at the start, straight segments between bucket totals, then flat to
 * `end`. Totals after `end` are dropped, never interpolated: they include later buckets.
 * The anchors are positions, not records.
 */
function cumulativeLine(
  totals: readonly { utcTimestamp: number; value: number }[],
  start: number,
  end: number
): { utcTimestamp: number; value: number }[] {
  const line: { utcTimestamp: number; value: number }[] = []
  if (totals.length === 0 || totals[0].utcTimestamp > start)
    line.push({ utcTimestamp: start, value: 0 })
  line.push(...totals.filter((point) => point.utcTimestamp <= end))
  const last = line[line.length - 1]
  if (last.utcTimestamp < end) line.push({ utcTimestamp: end, value: last.value })
  return line
}

/** Clip a polyline to [x0, x1], interpolating the cut ends. Values round to whole units. */
function clipLine(
  points: readonly { utcTimestamp: number; value: number }[],
  x0: number,
  x1: number
): { utcTimestamp: number; value: number }[] {
  const at = (a: (typeof points)[number], b: (typeof points)[number], x: number) =>
    Math.round(
      a.value + ((b.value - a.value) * (x - a.utcTimestamp)) / (b.utcTimestamp - a.utcTimestamp)
    )
  const clipped: { utcTimestamp: number; value: number }[] = []
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]
    const before = points[index - 1]
    if (before && before.utcTimestamp < x0 && point.utcTimestamp > x0) {
      clipped.push({ utcTimestamp: x0, value: at(before, point, x0) })
    }
    if (point.utcTimestamp >= x0 && point.utcTimestamp <= x1) clipped.push(point)
    if (before && before.utcTimestamp < x1 && point.utcTimestamp > x1) {
      clipped.push({ utcTimestamp: x1, value: at(before, point, x1) })
    }
  }
  return clipped
}

function chooseDayTicks(start: number, end: number, maxTicks: number): number[] {
  if (start === end) return [start]
  const spanDays = Math.round((end - start) / DAY_MS)
  for (let count = Math.min(maxTicks, spanDays + 1); count >= 2; count -= 1) {
    const ticks = new Set<number>()
    for (let index = 0; index < count; index += 1) {
      ticks.add(start + Math.round((spanDays * index) / (count - 1)) * DAY_MS)
    }
    if (ticks.size === count) return [...ticks]
  }
  return [start, end]
}

function chooseMonthTicks(start: number, end: number, maxTicks: number): number[] {
  const span = monthIndex(end) - monthIndex(start)
  if (span <= 0) return [start]
  const count = Math.min(maxTicks, span + 1)
  const ticks = new Set<number>()
  for (let index = 0; index < count; index += 1) {
    ticks.add(addMonths(start, Math.round((span * index) / (count - 1))))
  }
  return [...ticks]
}

function spansYears(start: number, end: number): boolean {
  return new Date(start).getUTCFullYear() !== new Date(end).getUTCFullYear()
}

function monthFormatter(locale: string, withYear: boolean): Intl.DateTimeFormat {
  return dateTimeFormat(locale, {
    timeZone: 'UTC',
    month: 'short',
    ...(withYear ? { year: 'numeric' } : {}),
  })
}

function tickLabels(
  ticks: readonly number[],
  granularity: 'day' | 'month',
  locale: string,
  withYear: boolean
): string[] {
  if (granularity === 'month') {
    const format = monthFormatter(locale, withYear)
    return ticks.map((tick) => format.format(tick))
  }
  return ticks.map((tick) => formatRecordedAxisDate(tick, locale, withYear))
}

function formatRange(
  start: number,
  end: number,
  granularity: 'day' | 'month',
  locale: string
): string {
  const options: Intl.DateTimeFormatOptions =
    granularity === 'month'
      ? { timeZone: 'UTC', month: 'short', year: 'numeric' }
      : {
          timeZone: 'UTC',
          month: 'short',
          day: 'numeric',
          ...(spansYears(start, end) ? { year: 'numeric' } : {}),
        }
  const format = dateTimeFormat(locale, options)
  return start === end ? format.format(start) : format.formatRange(start, end)
}

function longDateFormatter(
  granularity: 'day' | 'month',
  locale: string
): (utcTimestamp: number) => string {
  const format = dateTimeFormat(locale, {
    timeZone: 'UTC',
    month: 'short',
    year: 'numeric',
    ...(granularity === 'day' ? { day: 'numeric' } : {}),
  })
  return (utcTimestamp) => (Number.isFinite(utcTimestamp) ? format.format(utcTimestamp) : '')
}

function countTicks(low: number, high: number): number[] {
  if (low === high) return [low]
  const span = high - low
  // The smallest 1/2/5 step that keeps the axis at five intervals or fewer.
  let step = 1
  for (let magnitude = 1; span / step > 5; magnitude *= 10) {
    step =
      [1, 2, 5].map((factor) => factor * magnitude).find((c) => span / c <= 5) ?? 10 * magnitude
  }
  const ticks: number[] = []
  for (let tick = Math.ceil(low / step) * step; tick <= high; tick += step) ticks.push(tick)
  return ticks
}

interface YAxisModel {
  readonly yDomain: readonly [number, number]
  readonly yTicks: readonly number[]
  readonly yTickLabels: readonly string[]
  readonly yWidth: number
  readonly formatAxis: (value: number) => string
  readonly formatExact: (value: number) => string
}

/** Never a zero-height domain: Recharts cannot place a line in one. */
function withSpan(domain: readonly [number, number], unit: number): readonly [number, number] {
  if (domain[0] !== domain[1]) return domain
  const value = domain[0]
  if (value > 0) return [0, value]
  if (value < 0) return [value, 0]
  return [0, unit]
}

function moneyYAxis(
  values: readonly number[],
  currency: string,
  includeZero: boolean,
  locale: string,
  date: string
): YAxisModel {
  // Y maths only: every value shares one date, so the recorded model sees an ordered set.
  const recorded = buildRecordedBalanceModel(
    values.map((amountCentavos) => ({ date, amountCentavos })),
    currency,
    { includeZero, locale }
  )
  if (recorded.status === 'invalid' || recorded.status === 'empty') throw new InvalidSeries()
  const yDomain = withSpan(recorded.yDomain, 100)
  const spanned = yDomain !== recorded.yDomain
  const yTicks = spanned ? [...new Set([yDomain[0], yDomain[1]])] : recorded.yTicks
  const yTickLabels = spanned ? yTicks.map(recorded.formatAxis) : recorded.yTickLabels
  return {
    yDomain,
    yTicks,
    yTickLabels,
    yWidth: recorded.suggestedYWidth,
    formatAxis: recorded.formatAxis,
    formatExact: (value) => {
      const text = formatNativeMoney(value, currency, locale, 'separate')
      return text.includes(currency) ? text : `${text} ${currency}`
    },
  }
}

function countYAxis(values: readonly number[], includeZero: boolean, locale: string): YAxisModel {
  let low = Math.min(...values)
  let high = Math.max(...values)
  if (includeZero) {
    low = Math.min(low, 0)
    high = Math.max(high, 0)
  }
  const yDomain = withSpan([low, high], 1)
  const yTicks = countTicks(yDomain[0], yDomain[1])
  const format = numberFormat(locale, { maximumFractionDigits: 0 })
  const yTickLabels = yTicks.map((tick) => format.format(tick))
  const longest = yTickLabels.reduce((max, label) => Math.max(max, label.length), 0)
  return {
    yDomain,
    yTicks,
    yTickLabels,
    yWidth: Math.max(COUNT_MIN_Y_WIDTH, longest * COUNT_GLYPH_PX + 16),
    formatAxis: (value) => format.format(value),
    formatExact: (value) => format.format(value),
  }
}

function mergeRows(
  value: readonly { utcTimestamp: number; value: number }[],
  previous: readonly { utcTimestamp: number; value: number }[],
  guide: readonly { utcTimestamp: number; value: number }[]
): KpiPlotRow[] {
  const rows = new Map<
    number,
    { value: number | null; previous: number | null; guide: number | null }
  >()
  const slot = (utcTimestamp: number) => {
    let row = rows.get(utcTimestamp)
    if (!row) {
      row = { value: null, previous: null, guide: null }
      rows.set(utcTimestamp, row)
    }
    return row
  }
  for (const point of value) slot(point.utcTimestamp).value = point.value
  for (const point of previous) slot(point.utcTimestamp).previous = point.value
  for (const point of guide) slot(point.utcTimestamp).guide = point.value
  return [...rows.entries()]
    .sort(([a], [b]) => a - b)
    .map(([utcTimestamp, row]) => ({ utcTimestamp, ...row }))
}

/**
 * The plot for one currency of one tab. Picks only that currency's entry; other currencies are
 * never read, converted or added. A count series has a single entry with `currency: null`.
 */
export function buildKpiPlotModel(
  series: KpiSeries,
  currency: string | null,
  options: KpiPlotOptions
): KpiPlotModel {
  const state = series.state
  if (state.status === 'loading') return { status: 'loading' }
  if (state.status === 'unavailable') {
    return { status: 'unavailable', reason: state.reason?.trim() || null }
  }
  if (state.status === 'incomplete') return { status: 'incomplete', reason: state.reason }
  try {
    return buildPlotted(series, currency, options)
  } catch (error) {
    if (error instanceof InvalidSeries) return { status: 'unavailable', reason: null }
    throw error
  }
}

function pickEntry(series: KpiSeries, currency: string | null): KpiCurrencySeries | null {
  if (series.unit === 'count') {
    if (series.byCurrency.length > 1) throw new InvalidSeries()
    return series.byCurrency[0] ?? null
  }
  if (currency === null) return null
  const matches = series.byCurrency.filter((entry) => entry.currency === currency)
  if (matches.length > 1) throw new InvalidSeries()
  return matches[0] ?? null
}

function buildPlotted(
  series: KpiSeries,
  currency: string | null,
  { locale, maxDateTicks }: KpiPlotOptions
): KpiPlotModel {
  const granularity = series.granularity ?? 'day'
  const entry = pickEntry(series, currency)
  const buckets = entry ? readBuckets(entry.points, granularity) : []
  const window = series.window
    ? {
        start: bucketOf(parseDate(series.window.start), granularity),
        end: bucketOf(parseDate(series.window.end), granularity),
      }
    : null
  if (window && window.end < window.start) throw new InvalidSeries()
  if (
    window &&
    buckets.some((bucket) => bucket.utcTimestamp < window.start || bucket.utcTimestamp > window.end)
  ) {
    throw new InvalidSeries()
  }
  if (!entry || buckets.length === 0) return { status: 'empty', text: series.emptyText }

  const cumulative = series.shape === 'cumulative'
  // A month's running total is reached by its last covered day, not on the 1st.
  const endDated = cumulative && granularity === 'month'
  const rawEnd = series.window ? parseDate(series.window.end) : Infinity
  const positioned = endDated ? buckets.map((bucket) => atMonthEnd(bucket, rawEnd)) : buckets
  const totals = cumulative ? runningTotals(positioned) : null
  const formatDate = longDateFormatter(endDated ? 'day' : granularity, locale)
  const unitCurrency = series.unit === 'money' ? currency : null
  if (series.unit === 'money' && unitCurrency === null) throw new InvalidSeries()

  const lineStart = window?.start ?? buckets[0].utcTimestamp
  const first = positioned[0].utcTimestamp
  const last = positioned[positioned.length - 1].utcTimestamp
  const span = window ? { start: window.start, end: endDated ? rawEnd : window.end } : null

  if (buckets.length === 1) {
    const bucketSpan = granularity === 'month' ? 15 * DAY_MS : DAY_MS
    const xDomain: readonly [number, number] =
      span && span.start !== span.end
        ? [span.start, span.end]
        : [first - bucketSpan, first + bucketSpan]
    const yAxis = axisFor(series, unitCurrency, [buckets[0].value], locale)
    return {
      status: 'single',
      shape: series.shape,
      unit: series.unit,
      granularity,
      currency: unitCurrency,
      rows: [{ utcTimestamp: first, value: buckets[0].value, previous: null, guide: null }],
      xDomain,
      dateTicks: [first],
      dateTickLabels: tickLabels([first], granularity, locale, false),
      ...yAxis,
      hasPrevious: false,
      hasGuide: false,
      legend: { current: formatRange(first, first, granularity, locale), previous: null },
      table: { current: tableRows(positioned, totals), previous: [], guide: [] },
      formatDate,
    }
  }

  // Guide points are expectations by the end of each bucket, so they are never capped.
  const guideBuckets = (entry.guide ? readBuckets(entry.guide, granularity) : []).map((bucket) =>
    endDated ? atMonthEnd(bucket, Infinity) : bucket
  )
  const start = Math.min(span?.start ?? lineStart, guideBuckets[0]?.utcTimestamp ?? Infinity)
  const dataEnd = span?.end ?? last
  const end = Math.max(dataEnd, guideBuckets[guideBuckets.length - 1]?.utcTimestamp ?? -Infinity)

  const valueLine = totals ? cumulativeLine(totals, span?.start ?? lineStart, dataEnd) : positioned

  let previousLine: { utcTimestamp: number; value: number }[] = []
  let previousTable: KpiTableRow[] = []
  let previousLegend: string | null = null
  if (entry.previous && window) {
    const previousStart = bucketOf(parseDate(entry.previous.start), granularity)
    const previousRawEnd = parseDate(entry.previous.end)
    const previousEnd = bucketOf(previousRawEnd, granularity)
    if (previousEnd < previousStart) throw new InvalidSeries()
    const previousBuckets = readBuckets(entry.previous.points, granularity)
    if (
      previousBuckets.some(
        (bucket) => bucket.utcTimestamp < previousStart || bucket.utcTimestamp > previousEnd
      )
    ) {
      throw new InvalidSeries()
    }
    const months = monthIndex(window.start) - monthIndex(previousStart)
    const align = (timestamp: number) =>
      granularity === 'month'
        ? addMonths(timestamp, months)
        : timestamp + (window.start - previousStart)
    const alignedCap = endDated ? addMonthsClamped(previousRawEnd, months) : align(previousEnd)
    const alignedEnd = Math.min(alignedCap, dataEnd)
    const unalign = (timestamp: number) =>
      granularity === 'month'
        ? addMonthsClamped(timestamp, -months)
        : timestamp - (window.start - previousStart)
    const previousPositioned = endDated
      ? previousBuckets.map((bucket) => atMonthEnd(bucket, previousRawEnd))
      : previousBuckets
    const previousTotals = cumulative ? runningTotals(previousPositioned) : null
    const aligned = (previousTotals ?? previousBuckets).map((bucket, index) => {
      const alignedStart = align(previousBuckets[index].utcTimestamp)
      return {
        utcTimestamp: endDated ? Math.min(monthEnd(alignedStart), alignedCap) : alignedStart,
        value: bucket.value,
      }
    })
    previousLine = cumulative
      ? cumulativeLine(aligned, window.start, alignedEnd)
      : aligned.filter((point) => point.utcTimestamp <= alignedEnd)
    previousTable = tableRows(previousPositioned, previousTotals).filter(
      (_, index) => aligned[index].utcTimestamp <= alignedEnd
    )
    previousLegend = formatRange(previousStart, unalign(alignedEnd), granularity, locale)
  }

  const guideLine = clipLine(guideBuckets, start, end)
  const values = [
    ...valueLine.map((point) => point.value),
    ...previousLine.map((point) => point.value),
    ...guideLine.map((point) => point.value),
  ]
  const yAxis = axisFor(series, unitCurrency, values, locale)

  const bars = series.shape === 'bars'
  const halfBucket = granularity === 'month' ? 15 * DAY_MS : DAY_MS / 2
  const xDomain: readonly [number, number] = bars
    ? [start - halfBucket, end + halfBucket]
    : [start, end]
  const dateTicks =
    granularity === 'month'
      ? chooseMonthTicks(start, end, maxDateTicks)
      : chooseDayTicks(start, end, maxDateTicks)
  const withYear = spansYears(start, end)

  return {
    status: 'series',
    shape: series.shape,
    unit: series.unit,
    granularity,
    currency: unitCurrency,
    rows: mergeRows(valueLine, previousLine, guideLine),
    xDomain,
    dateTicks,
    dateTickLabels: tickLabels(dateTicks, granularity, locale, withYear),
    ...yAxis,
    hasPrevious: previousLine.length > 0,
    hasGuide: guideLine.length > 0,
    legend: {
      current: formatRange(span?.start ?? lineStart, dataEnd, granularity, locale),
      previous: previousLegend,
    },
    table: {
      current: tableRows(positioned, totals),
      previous: previousTable,
      guide: guideBuckets.map((bucket) => ({
        date: bucket.date,
        value: bucket.value,
        total: null,
      })),
    },
    formatDate,
  }
}

function axisFor(
  series: KpiSeries,
  currency: string | null,
  values: readonly number[],
  locale: string
): YAxisModel {
  const includeZero = series.shape !== 'balance'
  if (series.unit === 'count') return countYAxis(values, includeZero, locale)
  if (currency === null) throw new InvalidSeries()
  return moneyYAxis(values, currency, includeZero, locale, '2000-01-01')
}

/** `YYYY-MM-DD` of a bucket timestamp, for `<time dateTime>`. */
export function kpiIsoDate(utcTimestamp: number): string {
  return new Date(utcTimestamp).toISOString().slice(0, 10)
}

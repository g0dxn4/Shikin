import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import { Area, Bar, CartesianGrid, ComposedChart, Line, Tooltip, XAxis, YAxis } from 'recharts'
import { SafeChart } from '@/components/ui/safe-chart'
import { Skeleton } from '@/components/ui/skeleton'
import { MoneyChartTable } from '@/components/insights/money-chart-table'
import {
  buildKpiFigureView,
  buildKpiPlotModel,
  chooseKpiCurrency,
  kpiIsoDate,
  kpiSeriesCurrencies,
  type KpiFigure,
  type KpiFigureView,
  type KpiPlotModel,
  type KpiPlotRow,
  type KpiPlotted,
  type KpiSeries,
  type KpiTableRow,
  type KpiTone,
} from '@/components/charts/kpi-chart-model'
import { CHART_TOOLTIP_STYLE } from '@/lib/constants'
import { overviewChartLocale } from '@/components/dashboard/overview-chart-policy'
import { cn } from '@/lib/utils'

export interface KpiTab {
  readonly id: string
  /** Names the tab. The figure and detail are read through `aria-describedby`. */
  readonly label: string
  readonly figure: KpiFigure
  /** Expenses stay plain; income is green. Defaults to `plain`. */
  readonly tone?: KpiTone
  /** As-of date, count or a `KpiDeltaChip`. Phrasing content only: it sits inside the tab. */
  readonly detail?: ReactNode
  readonly series: KpiSeries
  /** Range control for this tab only; overrides the module `range`. */
  readonly range?: KpiRange
  /**
   * The figure, detail and plot belong to a read being replaced (a new range or filter): they stay
   * on screen, marked busy and dimmed once the read is slow, instead of blanking to placeholders.
   */
  readonly refreshing?: boolean
}

export interface KpiRange<T extends string = string> {
  readonly options: readonly {
    readonly value: T
    /** Visible, possibly compact ("3M"). */
    readonly label: string
    /** Screen-reader name when `label` is an abbreviation ("3 months"). */
    readonly accessibleLabel?: string
  }[]
  readonly value: T
  // Method syntax keeps a narrow `KpiRange<'3m' | '6m'>` assignable to `KpiTab.range`.
  onChange(value: T): void
  /** Accessible name of the control. Defaults to "Chart range". */
  readonly label?: string
}

export interface KpiChartProps<T extends string = string> {
  /** The region's accessible name. */
  readonly label: string
  /** Two to four tabs. */
  readonly tabs: readonly KpiTab[]
  /** Uncontrolled; the first tab by default. */
  readonly initialTab?: string
  /** Main currency: listed first and plotted first. Otherwise the first ISO code. */
  readonly preferredCurrency: string | null
  /** Range for every tab without its own `KpiTab.range`. Tabs with neither show no range. */
  readonly range?: KpiRange<T>
  /** Called with the tab id when the selection changes. */
  readonly onTabChange?: (id: string) => void
}

// Follows the window height: ~120px at 1080 tall (the whole module stays near 300px), 220px from
// ~1480 tall; never below 112px.
const PLOT_HEIGHT = 'h-[clamp(112px,calc(25dvh-150px),220px)]'
const PRIMARY = 'var(--color-chart-primary)'
const PREVIOUS = 'var(--color-chart-previous)'
const AXIS_TEXT = { fontSize: 'var(--text-axis)', fontVariantNumeric: 'tabular-nums' } as const
const X_AXIS_BAND = 28
const DAY_MS = 86_400_000
/** Fixed-width control rows keep 44px touch targets on phones and compact rows on desktop. */
const CONTROL = 'h-11 min-h-11 md:h-8 md:min-h-8'

/** Neutral chip for a tab's `detail`, e.g. "6% less than Oct 1–29". */
export function KpiDeltaChip({ children }: { children: ReactNode }) {
  return (
    <span className="bg-surface-recessed text-foreground ring-border dark:bg-popover inline-flex items-center rounded-md px-1.5 text-xs font-medium whitespace-nowrap tabular-nums ring-1 ring-inset dark:ring-0">
      {children}
    </span>
  )
}

/** Same date-tick thresholds as recorded account history. */
function maxDateTicksFor(plotWidth: number): 2 | 3 | 5 {
  if (!Number.isFinite(plotWidth) || plotWidth < 310) return 2
  if (plotWidth < 420) return 3
  return 5
}

function usePlotWidth() {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!node) return
    const measure = () => setWidth(node.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  return { setNode, width }
}

/** Font-size steps a money figure takes, largest first, until it fits its tab. */
const FIT_STEPS = [1, 0.9, 0.8, 0.7, 0.6, 0.5] as const

/**
 * Steps the figure down until it fits its line, so money is never clipped or ellipsised at any
 * width, theme or language. Re-fits when the tab resizes and when the figure's own box changes
 * (font load, theme switch).
 */
function useFitFigure(text: string) {
  const lineRef = useRef<HTMLSpanElement>(null)
  const innerRef = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const line = lineRef.current
    const inner = innerRef.current
    if (!line || !inner) return
    const fit = () => {
      for (const step of FIT_STEPS) {
        inner.style.fontSize = step === 1 ? '' : `${step}em`
        if (line.scrollWidth <= line.clientWidth) return
      }
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(line)
    observer.observe(inner)
    return () => observer.disconnect()
  }, [text])
  return { lineRef, innerRef }
}

function Figure({
  view,
  tone,
  selected,
}: {
  view: KpiFigureView
  tone: KpiTone
  selected: boolean
}) {
  const { t } = useTranslation('common')
  const size = 'text-lg leading-tight @xl:text-kpi @xl:leading-[1.15]'
  const fitText =
    view.kind === 'figure'
      ? [view.primary.text, view.primary.unit, ...view.others.map((line) => line.text)].join(' ')
      : ''
  const { lineRef, innerRef } = useFitFigure(fitText)
  if (view.kind === 'loading') {
    return (
      <span className={cn('block', size)}>
        <Skeleton className="inline-block h-[1em] w-28 rounded-md align-middle @xl:w-40" />
        <span className="sr-only">{t('kpi.loading')}</span>
      </span>
    )
  }
  if (view.kind === 'unavailable' || view.kind === 'incomplete') {
    const reason = view.reason
    return (
      <span className="block" data-kpi-figure={view.kind}>
        <span
          className={cn(
            'text-muted-foreground block font-medium',
            view.kind === 'unavailable' ? size : 'text-base @xl:text-lg @xl:leading-[1.6]'
          )}
        >
          {view.kind === 'unavailable' ? (
            <>
              <span aria-hidden="true">—</span>
              <span className="sr-only">{t('kpi.unavailable')}</span>
            </>
          ) : (
            t('kpi.incomplete')
          )}
        </span>
        {reason ? (
          <span className="text-muted-foreground mt-0.5 block text-xs text-pretty">{reason}</span>
        ) : null}
      </span>
    )
  }
  if (view.kind === 'none') {
    return (
      <span
        className="text-muted-foreground block text-base font-medium @xl:text-lg @xl:leading-[1.6]"
        data-kpi-figure="none"
      >
        {t('kpi.none')}
      </span>
    )
  }
  const colour =
    tone === 'income'
      ? 'text-income'
      : selected
        ? 'text-foreground'
        : 'text-[color-mix(in_srgb,var(--color-foreground)_78%,var(--color-background))]'
  return (
    <span className="block" data-kpi-figure="figure">
      <span ref={lineRef} className={cn('block whitespace-nowrap', size)}>
        <span ref={innerRef} className="inline-block max-w-none">
          <span
            className={cn(
              'font-figure tracking-[-0.02em] tabular-nums dark:tracking-[-0.03em]',
              colour
            )}
          >
            {view.primary.text}
          </span>
          {view.primary.unit ? (
            <>
              {' '}
              <span className="text-muted-foreground dark:text-subtle ml-1 text-xs font-normal tracking-normal">
                {view.primary.unit}
              </span>
            </>
          ) : null}
        </span>
      </span>
      {view.others.map((line) => (
        <Fragment key={line.key}>
          {' '}
          <span className="text-muted-foreground mt-0.5 block text-xs whitespace-nowrap tabular-nums">
            {line.unit ? `${line.text} ${line.unit}` : line.text}
          </span>
        </Fragment>
      ))}
    </span>
  )
}

function DateTick({
  x,
  y,
  index,
  labels,
}: {
  x?: number | string
  y?: number | string
  index?: number
  labels: readonly string[]
}) {
  if (typeof x !== 'number' || typeof y !== 'number') return <g />
  const position = index ?? 0
  const anchor =
    labels.length === 1
      ? 'middle'
      : position <= 0
        ? 'start'
        : position >= labels.length - 1
          ? 'end'
          : 'middle'
  return (
    <text
      x={x}
      y={y}
      dy={14}
      textAnchor={anchor}
      fill="var(--color-chart-axis)"
      style={AXIS_TEXT}
      data-kpi-x-tick=""
    >
      {labels[position] ?? ''}
    </text>
  )
}

function ValueTick({
  x,
  y,
  payload,
  format,
}: {
  x?: number | string
  y?: number | string
  payload?: { value?: unknown }
  format: (value: number) => string
}) {
  if (typeof x !== 'number' || typeof y !== 'number') return <g />
  const value = Number(payload?.value)
  return (
    <text
      x={x}
      y={y}
      dy={4}
      textAnchor="end"
      fill="var(--color-chart-axis)"
      style={AXIS_TEXT}
      data-kpi-y-tick=""
    >
      {Number.isFinite(value) ? format(value) : ''}
    </text>
  )
}

function PlotTooltip({
  active,
  payload,
  plot,
}: {
  active?: boolean
  payload?: ReadonlyArray<{ payload?: Partial<KpiPlotRow> }>
  plot: KpiPlotted
}) {
  const { t } = useTranslation('common')
  const row = payload?.[0]?.payload
  if (!active || !row || typeof row.utcTimestamp !== 'number') return null
  const lines = [
    { key: 'value', label: t('kpi.thisPeriod'), value: row.value },
    { key: 'previous', label: t('kpi.previousPeriod'), value: row.previous },
    { key: 'guide', label: t('kpi.evenPace'), value: row.guide },
  ].flatMap((line) => (typeof line.value === 'number' ? [{ ...line, value: line.value }] : []))
  return (
    <div style={CHART_TOOLTIP_STYLE} className="px-2.5 py-2">
      <p className="m-0 text-xs font-medium">
        <time dateTime={kpiIsoDate(row.utcTimestamp)}>{plot.formatDate(row.utcTimestamp)}</time>
      </p>
      {lines.map((line) => (
        <p key={line.key} className="m-0 mt-1 flex justify-between gap-4 text-xs">
          <span className="text-muted-foreground">{line.label}</span>
          <span className="tabular-nums">{plot.formatExact(line.value)}</span>
        </p>
      ))}
    </div>
  )
}

function LastDot({
  cx,
  cy,
  index,
  last,
}: {
  cx?: number
  cy?: number
  index?: number
  last: number
}) {
  if (index !== last || typeof cx !== 'number' || typeof cy !== 'number') return <g />
  return (
    <circle
      cx={cx}
      cy={cy}
      r={4}
      fill="var(--color-surface)"
      stroke={PRIMARY}
      strokeWidth={2}
      data-kpi-dot=""
    />
  )
}

function Plot({ plot, width }: { plot: KpiPlotted; width: number }) {
  const lastValueIndex = plot.rows.reduce(
    (last, row, index) => (row.value === null ? last : index),
    -1
  )
  // A recorded balance holds until the next record; running totals are joined straight.
  const curve = plot.shape === 'balance' ? ('stepAfter' as const) : ('linear' as const)
  const bucketMs = plot.granularity === 'month' ? 30 * DAY_MS : DAY_MS
  const buckets = Math.max(1, Math.round((plot.xDomain[1] - plot.xDomain[0]) / bucketMs))
  const barSize =
    width > 0
      ? Math.max(2, Math.min(24, Math.floor(((width - plot.yWidth) / buckets) * 0.6)))
      : undefined

  return (
    <SafeChart>
      <ComposedChart
        data={[...plot.rows]}
        margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
        accessibilityLayer={false}
      >
        <CartesianGrid vertical={false} stroke="var(--color-chart-grid)" />
        <XAxis
          dataKey="utcTimestamp"
          type="number"
          scale="utc"
          domain={[plot.xDomain[0], plot.xDomain[1]]}
          ticks={[...plot.dateTicks]}
          interval={0}
          minTickGap={0}
          allowDataOverflow
          height={X_AXIS_BAND}
          axisLine={{ stroke: 'var(--color-border)' }}
          tickLine={false}
          tick={(props) => (
            <DateTick x={props.x} y={props.y} index={props.index} labels={plot.dateTickLabels} />
          )}
        />
        <YAxis
          type="number"
          domain={[plot.yDomain[0], plot.yDomain[1]]}
          ticks={[...plot.yTicks]}
          width={plot.yWidth}
          allowDataOverflow
          axisLine={false}
          tickLine={false}
          tick={(props) => (
            <ValueTick x={props.x} y={props.y} payload={props.payload} format={plot.formatAxis} />
          )}
        />
        <Tooltip
          content={(props) => (
            <PlotTooltip active={props.active} payload={props.payload} plot={plot} />
          )}
          cursor={{ stroke: 'var(--color-border-hover)' }}
          isAnimationActive={false}
        />
        {plot.hasGuide ? (
          <Line
            dataKey="guide"
            type="linear"
            stroke={PREVIOUS}
            strokeWidth={1.5}
            strokeDasharray="1 4"
            strokeLinecap="round"
            dot={false}
            activeDot={false}
            connectNulls
            isAnimationActive={false}
          />
        ) : null}
        {plot.hasPrevious ? (
          <Line
            dataKey="previous"
            type={curve}
            stroke={PREVIOUS}
            strokeWidth={1.5}
            strokeDasharray="4 4"
            dot={false}
            activeDot={false}
            connectNulls
            isAnimationActive={false}
          />
        ) : null}
        {plot.status === 'single' ? (
          <Line
            dataKey="value"
            stroke={PRIMARY}
            dot={{ r: 4, fill: PRIMARY, stroke: 'var(--color-surface)', strokeWidth: 2 }}
            activeDot={false}
            isAnimationActive={false}
          />
        ) : plot.shape === 'bars' ? (
          <Bar
            dataKey="value"
            fill={PRIMARY}
            barSize={barSize}
            radius={[2, 2, 0, 0]}
            isAnimationActive={false}
          />
        ) : (
          <Area
            dataKey="value"
            type={curve}
            stroke={PRIMARY}
            strokeWidth={2}
            fill="var(--color-chart-area)"
            fillOpacity={1}
            baseValue={plot.shape === 'balance' ? plot.yDomain[0] : 0}
            connectNulls
            dot={(props) => (
              <LastDot
                key={`dot-${props.index}`}
                cx={props.cx}
                cy={props.cy}
                index={props.index}
                last={lastValueIndex}
              />
            )}
            activeDot={{ r: 4, fill: PRIMARY, stroke: 'var(--color-surface)', strokeWidth: 2 }}
            isAnimationActive={false}
          />
        )}
      </ComposedChart>
    </SafeChart>
  )
}

function StateMessage({ children }: { children: ReactNode }) {
  return (
    <div
      className={cn(
        'bg-surface-recessed text-muted-foreground flex flex-col items-center justify-center gap-1 rounded-lg px-4 text-center text-sm text-pretty',
        PLOT_HEIGHT
      )}
    >
      {children}
    </div>
  )
}

function PlotMessage({ model }: { model: KpiPlotModel }) {
  const { t } = useTranslation('common')
  switch (model.status) {
    case 'loading':
      return (
        <div className={cn('relative', PLOT_HEIGHT)}>
          <Skeleton className="absolute inset-0 rounded-lg" />
          <span className="sr-only">{t('kpi.chartLoading')}</span>
        </div>
      )
    case 'empty':
      return <StateMessage>{model.text}</StateMessage>
    case 'incomplete':
      return (
        <StateMessage>
          <span className="text-foreground font-medium">{t('kpi.chartIncomplete')}</span>
          <span className="text-xs">{model.reason}</span>
        </StateMessage>
      )
    case 'unavailable':
      return (
        <StateMessage>
          <span className="text-foreground font-medium">{t('kpi.chartUnavailable')}</span>
          {model.reason ? <span className="text-xs">{model.reason}</span> : null}
        </StateMessage>
      )
    default:
      return null
  }
}

function Swatch({ dash }: { dash?: string }) {
  return (
    <svg aria-hidden="true" width="16" height="4" className="shrink-0" viewBox="0 0 16 4">
      <line
        x1="0"
        x2="16"
        y1="2"
        y2="2"
        stroke={dash ? PREVIOUS : PRIMARY}
        strokeWidth="2"
        strokeDasharray={dash}
        strokeLinecap={dash === '1 4' ? 'round' : undefined}
      />
    </svg>
  )
}

function SegmentButton({
  pressed,
  onClick,
  ariaLabel,
  children,
}: {
  pressed: boolean
  onClick: () => void
  ariaLabel?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={ariaLabel}
      onClick={onClick}
      className={cn(
        CONTROL,
        'focus-visible:ring-ring min-w-11 rounded-md px-2.5 text-xs font-medium whitespace-nowrap tabular-nums focus-visible:ring-2 focus-visible:outline-none md:min-w-8',
        pressed
          ? 'bg-popover text-foreground ring-border ring-1 dark:ring-0'
          : 'text-muted-foreground hover:text-foreground'
      )}
    >
      {children}
    </button>
  )
}

function tableCells(
  rows: readonly KpiTableRow[],
  plot: KpiPlotted,
  withTotal: boolean
): { key: string; cells: string[] }[] {
  return rows.map((row) => {
    const cells = [
      plot.formatDate(Date.parse(`${row.date}T00:00:00Z`)),
      plot.formatExact(row.value),
    ]
    if (withTotal && row.total !== null) cells.push(plot.formatExact(row.total))
    return { key: row.date, cells }
  })
}

/**
 * KPI tabs joined to one dated chart. Figures list one line per currency (never summed); the
 * chart plots one currency at a time with currency chips when there are several. Below a 36rem
 * container the tabs stack as rows; there and in windows under 900px tall the plot sits behind
 * "Show chart".
 *
 * @example
 * <KpiChart
 *   label={t('totals.label')}
 *   preferredCurrency={mainCurrency}
 *   tabs={[
 *     { id: 'spending', label: t('totals.spending'), figure, series, detail: <KpiDeltaChip>…</KpiDeltaChip> },
 *     { id: 'income', label: t('totals.income'), tone: 'income', figure, series },
 *   ]}
 * />
 */
export function KpiChart<T extends string = string>({
  label,
  tabs,
  initialTab,
  preferredCurrency,
  range: moduleRange,
  onTabChange,
}: KpiChartProps<T>) {
  const { t, i18n } = useTranslation('common')
  // Same locale as the overview charts beside it; a blank or padded language never reaches Intl.
  const locale = overviewChartLocale(i18n.resolvedLanguage?.trim() || i18n.language)
  const baseId = useId()
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [selectedId, setSelectedId] = useState(initialTab ?? tabs[0]?.id)
  const [pickedCurrency, setPickedCurrency] = useState<string | null>(null)
  const [chartOpen, setChartOpen] = useState(false)
  const { setNode, width } = usePlotWidth()

  const selectedIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === selectedId)
  )
  const selected = tabs[selectedIndex]
  if (!selected) return null
  const range: KpiRange | undefined = selected.range ?? moduleRange

  const currencies = kpiSeriesCurrencies(selected.series)
  const currency =
    pickedCurrency !== null && currencies.includes(pickedCurrency)
      ? pickedCurrency
      : chooseKpiCurrency(currencies, preferredCurrency)
  const model = buildKpiPlotModel(selected.series, currency, {
    locale,
    maxDateTicks: maxDateTicksFor(width),
  })
  const plot = model.status === 'series' || model.status === 'single' ? model : null

  const panelId = `${baseId}-panel`
  const bodyId = `${baseId}-body`
  const captionId = `${baseId}-caption`
  const tableId = `${baseId}-table`
  const caption =
    selected.series.unit === 'money' && currency
      ? t('kpi.caption', { caption: selected.series.caption, currency })
      : selected.series.caption

  const select = (index: number) => {
    const id = tabs[index].id
    if (id === selected.id) return
    setSelectedId(id)
    onTabChange?.(id)
  }
  const selectIndex = (index: number) => {
    select(index)
    tabRefs.current[index]?.focus()
  }
  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | null = null
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
    if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = tabs.length - 1
    if (next === null) return
    event.preventDefault()
    selectIndex(next)
  }

  const valueColumn =
    selected.series.unit === 'count'
      ? t('kpi.count')
      : selected.series.shape === 'balance'
        ? t('kpi.balance')
        : t('kpi.amount')
  const cumulative = selected.series.shape === 'cumulative'
  const tables = plot
    ? [
        {
          id: tableId,
          caption: t('kpi.exactCaption', { caption }),
          columns: [t('kpi.date'), valueColumn, ...(cumulative ? [t('kpi.total')] : [])],
          rows: tableCells(plot.table.current, plot, cumulative),
        },
        ...(plot.hasPrevious && plot.legend.previous
          ? [
              {
                id: `${tableId}-previous`,
                caption: t('kpi.previousCaption', { caption, range: plot.legend.previous }),
                columns: [t('kpi.date'), valueColumn, ...(cumulative ? [t('kpi.total')] : [])],
                rows: tableCells(plot.table.previous, plot, cumulative),
              },
            ]
          : []),
        ...(plot.hasGuide
          ? [
              {
                id: `${tableId}-guide`,
                caption: t('kpi.guideCaption', { caption }),
                columns: [t('kpi.date'), valueColumn],
                rows: tableCells(plot.table.guide, plot, false),
              },
            ]
          : []),
      ]
    : []
  const showLegend = plot !== null && (plot.hasPrevious || plot.hasGuide)

  return (
    <section
      aria-label={label}
      className="border-border bg-surface @container min-w-0 overflow-hidden rounded-xl border"
      data-kpi-chart=""
      data-selected-tab={selected.id}
      data-chart-currency={currency ?? ''}
      data-plot-status={model.status}
    >
      <div
        role="tablist"
        aria-label={label}
        className="bg-surface-recessed grid grid-cols-1 @xl:grid-cols-[repeat(var(--kpi-tabs),minmax(0,1fr))]"
        style={{ '--kpi-tabs': tabs.length } as CSSProperties}
      >
        {tabs.map((tab, index) => {
          const isSelected = index === selectedIndex
          const labelId = `${baseId}-label-${index}`
          const figureId = `${baseId}-figure-${index}`
          const detailId = `${baseId}-detail-${index}`
          const view = buildKpiFigureView(tab.figure, {
            mainCurrency: preferredCurrency,
            locale,
            tone: tab.tone ?? 'plain',
          })
          return (
            <button
              key={tab.id}
              ref={(element) => {
                tabRefs.current[index] = element
              }}
              id={`${baseId}-tab-${index}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={panelId}
              aria-labelledby={labelId}
              aria-describedby={tab.detail ? `${figureId} ${detailId}` : figureId}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => select(index)}
              onKeyDown={(event) => onTabKey(event, index)}
              data-kpi-tab={tab.id}
              className={cn(
                // Phones: one compact row per tab (label left, figure right), 44px target.
                'focus-visible:ring-ring relative grid min-h-11 min-w-0 grid-cols-[minmax(0,1fr)_auto] content-center items-baseline gap-x-3 px-4 py-2 text-left focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset @xl:content-start',
                'border-border border-t first:border-t-0',
                '@xl:grid-cols-1 @xl:border-t-0 @xl:border-b @xl:border-l @xl:px-[22px] @xl:pt-3 @xl:pb-2.5 @xl:first:border-l-0',
                isSelected
                  ? 'bg-surface before:bg-foreground before:absolute before:inset-y-0 before:left-0 before:w-0.5 @xl:border-b-transparent @xl:before:inset-x-0 @xl:before:top-0 @xl:before:bottom-auto @xl:before:h-0.5 @xl:before:w-auto'
                  : 'hover:bg-row-selected'
              )}
            >
              <span
                id={labelId}
                className={cn(
                  'min-w-0 truncate text-xs font-medium',
                  isSelected ? 'text-foreground' : 'text-muted-foreground'
                )}
              >
                {tab.label}
              </span>
              <span
                id={figureId}
                aria-busy={tab.refreshing || undefined}
                className="refresh-hold min-w-0 text-right @xl:mt-1 @xl:text-left"
              >
                <Figure view={view} tone={tab.tone ?? 'plain'} selected={isSelected} />
              </span>
              {tab.detail ? (
                <span
                  id={detailId}
                  aria-busy={tab.refreshing || undefined}
                  className="text-muted-foreground refresh-hold col-span-2 mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs @xl:col-span-1 @xl:mt-1"
                >
                  {tab.detail}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>

      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={`${baseId}-label-${selectedIndex}`}
        // The chart sits behind "Show chart" on phones and on short windows (under 900px tall),
        // so the list below keeps its rows; wide, tall modules always show it.
        className={cn(
          'px-4 @xl:px-[22px]',
          chartOpen
            ? 'pt-1 pb-2 @xl:pt-2.5 @xl:pb-1.5'
            : '@xl:py-1 @xl:[@media(min-height:900px)]:pt-2.5 @xl:[@media(min-height:900px)]:pb-1.5'
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
          <p
            id={captionId}
            className={cn(
              'text-muted-foreground min-w-0 text-xs',
              !chartOpen && 'hidden @xl:[@media(min-height:900px)]:block'
            )}
          >
            {caption}
          </p>
          {showLegend && plot ? (
            <ul
              className={cn(
                'text-muted-foreground hidden flex-wrap items-center gap-x-4 gap-y-1 text-xs',
                chartOpen ? '@xl:flex' : '@xl:[@media(min-height:900px)]:flex'
              )}
            >
              <li className="flex items-center gap-1.5">
                <Swatch />
                {plot.legend.current}
              </li>
              {plot.hasPrevious ? (
                <li className="flex items-center gap-1.5">
                  <Swatch dash="4 4" />
                  {plot.legend.previous}
                </li>
              ) : null}
              {plot.hasGuide ? (
                <li className="flex items-center gap-1.5">
                  <Swatch dash="1 4" />
                  {t('kpi.evenPace')}
                </li>
              ) : null}
            </ul>
          ) : null}
          {currencies.length > 1 ? (
            <div
              role="group"
              aria-label={t('kpi.chartCurrency')}
              className={cn(
                'ml-auto inline-flex flex-wrap justify-end gap-1',
                !chartOpen && 'hidden @xl:[@media(min-height:900px)]:inline-flex'
              )}
            >
              {currencies.map((code) => (
                <SegmentButton
                  key={code}
                  pressed={code === currency}
                  onClick={() => setPickedCurrency(code)}
                >
                  {code}
                </SegmentButton>
              ))}
            </div>
          ) : null}
          <button
            type="button"
            aria-expanded={chartOpen}
            aria-controls={bodyId}
            onClick={() => setChartOpen((open) => !open)}
            className={cn(
              CONTROL,
              'text-accent focus-visible:ring-ring inline-flex items-center gap-1 rounded-md px-2 text-xs font-medium focus-visible:ring-2 focus-visible:outline-none @xl:[@media(min-height:900px)]:hidden',
              chartOpen ? '-mr-2 ml-auto' : '-ml-2'
            )}
          >
            {chartOpen ? t('kpi.hideChart') : t('kpi.showChart')}
            <ChevronDown aria-hidden="true" className={cn('size-4', chartOpen && 'rotate-180')} />
          </button>
        </div>

        <div
          id={bodyId}
          className={cn(
            'mt-1 min-w-0',
            chartOpen ? 'block' : 'hidden',
            '@xl:[@media(min-height:900px)]:block'
          )}
          data-kpi-chart-body=""
        >
          <div aria-busy={selected.refreshing || undefined} className="refresh-hold min-w-0">
            {plot ? (
              <>
                <div
                  ref={setNode}
                  className={cn('min-w-0', PLOT_HEIGHT)}
                  role="img"
                  aria-label={caption}
                  aria-describedby={tables.map((table) => table.id).join(' ')}
                  data-kpi-plot=""
                  data-shape={plot.shape}
                  data-currency={plot.currency ?? ''}
                >
                  <Plot plot={plot} width={width} />
                </div>
                {plot.status === 'single' ? (
                  <p className="text-muted-foreground mt-1 text-xs">
                    {t('kpi.single', { date: plot.formatDate(plot.rows[0].utcTimestamp) })}
                  </p>
                ) : null}
              </>
            ) : (
              <PlotMessage model={model} />
            )}
          </div>

          {range ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2 pt-2 pb-1">
              <div
                role="group"
                aria-label={range.label ?? t('kpi.range')}
                className="bg-surface-recessed inline-flex gap-0.5 rounded-lg p-0.5"
              >
                {range.options.map((option) => (
                  <SegmentButton
                    key={option.value}
                    pressed={option.value === range.value}
                    onClick={() => range.onChange(option.value)}
                    ariaLabel={option.accessibleLabel}
                  >
                    {option.label}
                  </SegmentButton>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {tables.map((table) => (
          <MoneyChartTable
            key={table.id}
            id={table.id}
            caption={table.caption}
            columns={table.columns}
            rows={table.rows}
          />
        ))}
      </div>
    </section>
  )
}

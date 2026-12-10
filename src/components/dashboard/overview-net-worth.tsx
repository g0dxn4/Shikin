import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { Area, AreaChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts'
import { AlertTriangle } from 'lucide-react'
import { KpiChart, KpiDeltaChip, type KpiRange, type KpiTab } from '@/components/charts/kpi-chart'
import type { KpiFigure } from '@/components/charts/kpi-chart-model'
import {
  buildRecordedBalanceModel,
  formatRecordedAxisDate,
  type RecordedBalanceDateTicks,
  type RecordedBalanceModel,
  type RecordedBalancePoint,
} from '@/components/charts/recorded-balance-model'
import { NativePanel } from '@/components/ui/native-layout'
import { SafeChart } from '@/components/ui/safe-chart'
import {
  CHART_GRID_COLOR,
  CHART_ITEM_STYLE,
  CHART_LABEL_STYLE,
  CHART_TOOLTIP_STYLE,
} from '@/lib/constants'
import { formatMoney } from '@/lib/money'
import { cn } from '@/lib/utils'
import type { Account } from '@/types/database'
import type {
  ComparisonDisplayMode,
  NetWorthPeriod,
} from '@/components/dashboard/overview-account-comparison-helpers'
import { OverviewAccountComparison } from '@/components/dashboard/overview-account-comparison'
import { overviewDateTickBudget } from '@/components/dashboard/overview-chart-policy'
import {
  SUMMARY_RANGES,
  cashFlowFigure,
  cashFlowSeries,
  netWorthRecordedChange,
  netWorthSeries,
  type OverviewCashFlow,
} from '@/components/dashboard/overview-kpi'
import {
  reconcileSummaryComposition,
  selectSummaryVisual,
  type SummaryComposition,
  type SummaryCompositionAccount,
} from '@/components/dashboard/overview-summary-visual'
import { formatLocale } from '@/lib/format-locale'

type OverviewView = 'summary' | 'history' | 'comparison'

const OVERVIEW_PERIODS: NetWorthPeriod[] = ['month', '3m', '6m', 'ytd', '1y', 'all']
const OVERVIEW_VIEWS: OverviewView[] = ['summary', 'history', 'comparison']
const EMPTY_COMPOSITION_ACCOUNTS: readonly SummaryCompositionAccount[] = []

function isoTimestamp(date: string) {
  return Date.parse(`${date}T00:00:00Z`)
}
/** Chart box. Inner plot is the box minus the top margin and the date-axis band. */
const HISTORY_CHART_BOX_PX = 300
const HISTORY_MARGIN_TOP = 12
const HISTORY_X_AXIS_HEIGHT = 36
const HISTORY_PLOT_INNER_PX = HISTORY_CHART_BOX_PX - HISTORY_MARGIN_TOP - HISTORY_X_AXIS_HEIGHT
const HISTORY_CHART_MARGIN = { top: HISTORY_MARGIN_TOP, right: 4, bottom: 0, left: 0 } as const
const HISTORY_TICK_FILL = 'var(--color-foreground)'
const HISTORY_STROKE = 'var(--color-chart-1)'
const HISTORY_CAPTION_ID = 'overview-history-recorded-caption'
const HISTORY_TABLE_ID = 'overview-history-recorded-snapshots'
const HISTORY_DISCLOSURE =
  'text-accent focus-visible:ring-ring inline-flex min-h-11 cursor-pointer list-none items-center rounded-md px-1 text-xs font-semibold focus-visible:ring-2 focus-visible:outline-none sm:min-h-8 [&::-webkit-details-marker]:hidden'

type HistoryPlottedModel = Exclude<RecordedBalanceModel, { status: 'invalid' | 'empty' }>
type HistorySeriesModel = HistoryPlottedModel & { status: 'series' }
type HistoryFlatModel = HistoryPlottedModel & { status: 'flat' }
type HistorySingleModel = HistoryPlottedModel & { status: 'single' }

function isHistorySeries(model: RecordedBalanceModel | null): model is HistorySeriesModel {
  return model?.status === 'series'
}

function isHistoryFlat(model: RecordedBalanceModel | null): model is HistoryFlatModel {
  return model?.status === 'flat'
}

function isHistorySingle(model: RecordedBalanceModel | null): model is HistorySingleModel {
  return model?.status === 'single'
}

function isHistoryPlotted(model: RecordedBalanceModel | null): model is HistoryPlottedModel {
  return model !== null && model.status !== 'invalid' && model.status !== 'empty'
}

function safeCentavos(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

function historyFullDate(utcTimestamp: number, locale: string) {
  return formatRecordedAxisDate(utcTimestamp, locale, true)
}

interface OverviewHistoryPoint {
  date: string
  netWorth: number
}

interface OverviewNetWorthProps {
  currentComplete: boolean
  currentAmount: number | null
  currentCurrency: string | null
  /**
   * The current valuation is being recalculated: a held complete figure stays on screen marked as
   * updating; without one the figure shows as loading.
   */
  currentPending?: boolean
  unavailableMessage?: string
  /** Month-to-date income and spending plus the monthly trend, in one converted currency. */
  cashFlow: OverviewCashFlow
  /** The cash-flow figures come from an earlier read while a fresh one is in flight. */
  cashFlowRefreshing?: boolean
  /** Names the cash-flow period, e.g. "November 2026 to date". */
  monthlySummaryLabel: string
  currentAsOfLabel: string
  historyAsOfLabel: string
  history: OverviewHistoryPoint[]
  historyComplete: boolean
  historyPending?: boolean
  /** `history` is the previous range's series, kept on screen while the selected range is read. */
  historyRefreshing?: boolean
  historyUnavailableMessage?: string
  period: NetWorthPeriod
  onPeriodChange: (period: NetWorthPeriod) => void
  historyCurrency: string | null
  emptyHistoryMessage: string
  accounts: Account[]
  preferredCurrency: string | null
  totalAssets?: number | null
  totalLiabilities?: number | null
  totalInvestments?: number | null
  accountAssets?: readonly SummaryCompositionAccount[]
  accountLiabilities?: readonly SummaryCompositionAccount[]
  summarySupport?: (composition: SummaryComposition | null) => ReactNode
}

export function OverviewNetWorth({
  currentComplete,
  currentAmount,
  currentCurrency,
  currentPending = false,
  unavailableMessage,
  cashFlow,
  cashFlowRefreshing = false,
  monthlySummaryLabel,
  currentAsOfLabel,
  historyAsOfLabel,
  history,
  historyComplete,
  historyPending = false,
  historyRefreshing = false,
  historyUnavailableMessage,
  period,
  onPeriodChange,
  historyCurrency,
  emptyHistoryMessage,
  accounts,
  preferredCurrency,
  totalAssets = null,
  totalLiabilities = null,
  totalInvestments = null,
  accountAssets = EMPTY_COMPOSITION_ACCOUNTS,
  accountLiabilities = EMPTY_COMPOSITION_ACCOUNTS,
  summarySupport,
}: OverviewNetWorthProps) {
  const { t, i18n } = useTranslation('dashboard')
  const locale = formatLocale(i18n)
  const [view, setView] = useState<OverviewView>('summary')
  const [comparisonSelection, setComparisonSelection] = useState<[string, string]>(['', ''])
  const [comparisonPeriod, setComparisonPeriod] = useState<NetWorthPeriod>('6m')
  const [comparisonMode, setComparisonMode] = useState<ComparisonDisplayMode>('balance')
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const firstPoint = history[0]
  const lastPoint = history.length > 1 ? history[history.length - 1] : null
  const changeAmount = lastPoint && firstPoint ? lastPoint.netWorth - firstPoint.netWorth : 0
  const hasCurrentValue = currentComplete && currentAmount !== null && currentCurrency !== null
  const hasHistory = historyComplete && historyCurrency !== null
  const hasChange = hasCurrentValue && hasHistory && history.length > 1
  const composition = useMemo(
    () =>
      currentComplete
        ? reconcileSummaryComposition({
            currency: currentCurrency,
            netWorth: currentAmount,
            totalAssets,
            totalLiabilities,
            totalInvestments,
            accountAssets,
            accountLiabilities,
          })
        : null,
    [
      currentComplete,
      currentCurrency,
      currentAmount,
      totalAssets,
      totalLiabilities,
      totalInvestments,
      accountAssets,
      accountLiabilities,
    ]
  )
  const summaryVisual = selectSummaryVisual({
    history,
    historyComplete,
    historyCurrency,
    historyPending,
    currentComplete,
    composition,
  })
  const historyPeriodLabel = t(`overview.period.${period}`)
  const recordedChange = netWorthRecordedChange(summaryVisual)
  const netWorthFigure: KpiFigure = hasCurrentValue
    ? { status: 'amounts', amounts: [{ currency: currentCurrency, centavos: currentAmount }] }
    : currentPending
      ? { status: 'loading' }
      : {
          status: 'incomplete',
          reason: unavailableMessage ?? t('currency.totalUnavailable'),
        }
  // The range picks recorded snapshots, so only Net worth carries it. Cash flow always shows the
  // trend's last 12 months.
  const snapshotRange: KpiRange = {
    label: t('overview.summaryRange.label'),
    value: period,
    onChange: (value) => onPeriodChange(value as NetWorthPeriod),
    options: SUMMARY_RANGES.map((item) => ({
      value: item,
      label: t(`overview.summaryRange.labels.${item}`),
      accessibleLabel: t(`overview.summaryRange.names.${item}`),
    })),
  }
  const cashFlowText = (caption: string, emptyMeasureText: string) => ({
    caption: `${caption} · ${t('overview.kpi.lastTwelveMonths')}`,
    emptyText: t('overview.kpi.emptyMonths'),
    emptyMeasureText,
  })
  const current = cashFlow.current
  const savingsRate =
    current && current.income > 0
      ? Math.round(((current.income - current.expenses) / current.income) * 100)
      : null
  const kpiTabs: KpiTab[] = [
    {
      id: 'netWorth',
      label: t('overview.netWorth'),
      figure: netWorthFigure,
      range: snapshotRange,
      refreshing: historyRefreshing || (currentPending && hasCurrentValue),
      detail: hasCurrentValue ? (
        <>
          <span>{currentAsOfLabel}</span>
          {recordedChange ? (
            <KpiDeltaChip>
              {t('overview.kpi.changeSince', {
                delta: `${recordedChange.delta >= 0 ? '+' : '−'}${formatMoney(Math.abs(recordedChange.delta), recordedChange.currency, locale)}`,
                date: formatRecordedAxisDate(isoTimestamp(recordedChange.since), locale, true),
              })}
            </KpiDeltaChip>
          ) : null}
        </>
      ) : undefined,
      series: netWorthSeries(summaryVisual, {
        caption: t('overview.summaryChartTitle'),
        emptyText: emptyHistoryMessage,
        unavailableReason: historyUnavailableMessage,
      }),
    },
    {
      id: 'income',
      label: t('cards.income'),
      tone: 'income',
      figure: cashFlowFigure(cashFlow, 'income'),
      refreshing: cashFlowRefreshing,
      detail: current ? monthlySummaryLabel : undefined,
      series: cashFlowSeries(
        cashFlow,
        'income',
        cashFlowText(t('overview.kpi.incomeCaption'), t('overview.kpi.emptyIncome'))
      ),
    },
    {
      id: 'spent',
      label: t('cards.spent'),
      figure: cashFlowFigure(cashFlow, 'expenses'),
      refreshing: cashFlowRefreshing,
      detail: current ? monthlySummaryLabel : undefined,
      series: cashFlowSeries(
        cashFlow,
        'expenses',
        cashFlowText(t('overview.kpi.spentCaption'), t('overview.kpi.emptySpent'))
      ),
    },
    {
      id: 'saved',
      label: t('cards.saved'),
      figure: cashFlowFigure(cashFlow, 'net'),
      refreshing: cashFlowRefreshing,
      detail:
        savingsRate !== null
          ? t('overview.kpi.ofIncome', { rate: `${savingsRate}%` })
          : current
            ? monthlySummaryLabel
            : undefined,
      series: cashFlowSeries(
        cashFlow,
        'net',
        cashFlowText(t('overview.kpi.savedCaption'), t('overview.kpi.emptyMonths'))
      ),
    },
  ]
  const historyPlotRef = useRef<HTMLDivElement>(null)
  const [historyPlotWidth, setHistoryPlotWidth] = useState(() =>
    typeof window === 'undefined' ? 0 : window.innerWidth
  )
  const historyModel =
    hasHistory && historyCurrency
      ? buildRecordedBalanceModel(
          history.map((point) => ({ date: point.date, amountCentavos: point.netWorth })),
          historyCurrency,
          {
            includeZero: true,
            locale,
            maxDateTicks: overviewDateTickBudget(historyPlotWidth),
          }
        )
      : null
  const historyAligned =
    historyModel !== null &&
    historyModel.status !== 'invalid' &&
    historyModel.status !== 'empty' &&
    historyModel.points.length === history.length &&
    historyModel.points.every(
      (point, index) =>
        point.date === history[index]?.date && point.amountCentavos === history[index]?.netWorth
    )
  const showHistoryChart = historyModel?.status === 'series' && historyAligned
  useLayoutEffect(() => {
    if (!showHistoryChart) return
    const element = historyPlotRef.current
    const read = () => {
      const measured = element?.clientWidth ?? 0
      const next = measured > 0 ? measured : typeof window === 'undefined' ? 0 : window.innerWidth
      setHistoryPlotWidth((current) => (current === next ? current : next))
    }
    read()
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(element)
    return () => observer.disconnect()
  }, [showHistoryChart])

  const selectTabFromKeyboard = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % OVERVIEW_VIEWS.length
    if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + OVERVIEW_VIEWS.length) % OVERVIEW_VIEWS.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = OVERVIEW_VIEWS.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    setView(OVERVIEW_VIEWS[nextIndex])
    tabRefs.current[nextIndex]?.focus()
  }

  return (
    <section aria-labelledby="overview-finance-heading" className="min-w-0 space-y-3.5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 id="overview-finance-heading" className="text-base font-semibold">
          {t('overview.financeOverview')}
        </h2>
        <div
          className="native-segmented grid w-full grid-cols-3 sm:flex sm:w-auto sm:max-w-full"
          role="tablist"
          aria-label={t('overview.viewsLabel')}
        >
          {OVERVIEW_VIEWS.map((item, index) => (
            <button
              key={item}
              ref={(element) => {
                tabRefs.current[index] = element
              }}
              id={`overview-${item}-tab`}
              type="button"
              role="tab"
              aria-selected={view === item}
              aria-controls={`overview-${item}-panel`}
              tabIndex={view === item ? 0 : -1}
              onClick={() => setView(item)}
              onKeyDown={(event) => selectTabFromKeyboard(event, index)}
              className="min-h-11 min-w-0 px-2 text-center text-xs leading-tight break-words whitespace-normal sm:min-h-9 sm:px-3"
            >
              {t(`overview.views.${item}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="grid min-w-0">
        <div
          id="overview-summary-panel"
          role="tabpanel"
          aria-labelledby="overview-summary-tab"
          className={cn(
            'col-start-1 row-start-1 min-w-0 space-y-3.5',
            view !== 'summary' && 'hidden'
          )}
          hidden={view !== 'summary'}
          aria-hidden={view !== 'summary'}
          inert={view !== 'summary'}
        >
          <KpiChart
            label={t('overview.kpi.label')}
            tabs={kpiTabs}
            preferredCurrency={preferredCurrency ?? currentCurrency}
          />
          {summarySupport?.(composition)}
        </div>

        <NativePanel
          as="div"
          id="overview-history-panel"
          role="tabpanel"
          aria-labelledby="overview-history-tab"
          className={cn(
            'col-start-1 row-start-1 min-w-0 p-4 sm:p-6',
            view !== 'history' && 'hidden'
          )}
          hidden={view !== 'history'}
          aria-hidden={view !== 'history'}
          inert={view !== 'history'}
        >
          <div>
            <h3 className="text-sm font-semibold">{t('overview.netWorthHistory')}</h3>
            <p className="text-muted-foreground mt-1 text-xs">{t('overview.focusDate')}</p>
          </div>

          <div className="mt-4 flex flex-wrap items-baseline gap-x-5 gap-y-1">
            {hasHistory && history.length > 0 ? (
              <strong className="text-panel-figure tabular-nums">
                {formatMoney(history[history.length - 1].netWorth, historyCurrency, locale)}
              </strong>
            ) : null}
            {hasChange ? (
              <span className="text-foreground text-sm font-semibold tabular-nums">
                {t('overview.changeOverPeriod', {
                  delta: `${changeAmount >= 0 ? '+' : '-'}${formatMoney(Math.abs(changeAmount), historyCurrency, locale)}`,
                  period: historyPeriodLabel,
                })}
              </span>
            ) : null}
            {hasHistory ? (
              <span className="text-muted-foreground text-xs">{historyAsOfLabel}</span>
            ) : null}
          </div>

          {!hasHistory ? (
            <div className="native-callout mt-4" data-tone="warning" role="alert">
              <AlertTriangle aria-hidden="true" />
              <div className="min-w-0">
                <strong className="block font-semibold">{t('overview.historyUnavailable')}</strong>
                {historyUnavailableMessage ? (
                  <p className="text-muted-foreground mt-0.5 text-xs">
                    {historyUnavailableMessage}
                  </p>
                ) : null}
              </div>
            </div>
          ) : showHistoryChart && isHistorySeries(historyModel) ? (
            <HistorySeriesChart
              model={historyModel}
              rows={history}
              locale={locale}
              periodLabel={historyPeriodLabel}
              plotRef={historyPlotRef}
              tickBudget={overviewDateTickBudget(historyPlotWidth)}
              seriesName={t('overview.netWorth')}
            />
          ) : isHistoryFlat(historyModel) && historyAligned ? (
            <HistoryFlatFact
              model={historyModel}
              locale={locale}
              periodLabel={historyPeriodLabel}
            />
          ) : isHistorySingle(historyModel) && historyAligned ? (
            <HistorySingleFact
              model={historyModel}
              locale={locale}
              periodLabel={historyPeriodLabel}
            />
          ) : historyModel?.status === 'invalid' ||
            (historyModel?.status === 'series' && !historyAligned) ? (
            <p
              data-testid="overview-history-invalid"
              role="status"
              className="text-muted-foreground mt-4 max-w-prose text-sm break-words"
            >
              {t('overview.historyUnavailable')}
            </p>
          ) : (
            <p className="text-muted-foreground mt-4 text-sm break-words">{emptyHistoryMessage}</p>
          )}

          {hasHistory && historyCurrency && history.length > 0 ? (
            <HistoryExactTable
              rows={history}
              currency={historyCurrency}
              locale={locale}
              periodLabel={historyPeriodLabel}
              timestamps={
                isHistoryPlotted(historyModel)
                  ? historyModel.points.map((point) => point.utcTimestamp)
                  : undefined
              }
            />
          ) : null}
          {showHistoryChart ? (
            <details className="mt-2">
              <summary className={HISTORY_DISCLOSURE}>{t('overview.summaryMethodLabel')}</summary>
              <p className="text-muted-foreground mt-1 max-w-prose text-xs leading-snug">
                {t('overview.summaryMethod')}
              </p>
            </details>
          ) : null}
          <HistoryPeriodControl period={period} onPeriodChange={onPeriodChange} />
        </NativePanel>

        <NativePanel
          as="div"
          id="overview-comparison-panel"
          role="tabpanel"
          aria-labelledby="overview-comparison-tab"
          className={cn(
            'col-start-1 row-start-1 min-w-0 p-4 sm:p-6',
            view !== 'comparison' && 'hidden'
          )}
          hidden={view !== 'comparison'}
          aria-hidden={view !== 'comparison'}
          inert={view !== 'comparison'}
        >
          {preferredCurrency ? (
            <OverviewAccountComparison
              accounts={accounts}
              preferredCurrency={preferredCurrency}
              selection={comparisonSelection}
              onSelectionChange={setComparisonSelection}
              period={comparisonPeriod}
              onPeriodChange={setComparisonPeriod}
              mode={comparisonMode}
              onModeChange={setComparisonMode}
            />
          ) : (
            <div className="native-callout" data-tone="warning" role="alert">
              <AlertTriangle aria-hidden="true" />
              <div className="min-w-0">
                <strong className="block font-semibold">
                  {t('overview.comparison.unavailable')}
                </strong>
                <p className="text-muted-foreground mt-0.5 text-xs">{t('currency.mainRequired')}</p>
              </div>
            </div>
          )}
        </NativePanel>
      </div>
    </section>
  )
}

function HistoryPeriodControl({
  period,
  onPeriodChange,
}: {
  period: NetWorthPeriod
  onPeriodChange: (period: NetWorthPeriod) => void
}) {
  const { t } = useTranslation('dashboard')
  return (
    <div className="mt-3 flex justify-end">
      <div
        className="native-segmented max-w-full flex-wrap"
        role="group"
        aria-label={t('overview.historyPeriod')}
        data-testid="overview-history-range"
      >
        {OVERVIEW_PERIODS.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={period === item}
            onClick={() => onPeriodChange(item)}
            className="min-h-11 min-w-11 px-2 text-xs sm:min-h-8 sm:min-w-8"
          >
            {t(`overview.period.${item}`)}
          </button>
        ))}
      </div>
    </div>
  )
}

function HistorySeriesChart({
  model,
  rows,
  locale,
  periodLabel,
  plotRef,
  tickBudget,
  seriesName,
}: {
  model: HistorySeriesModel
  rows: readonly OverviewHistoryPoint[]
  locale: string
  periodLabel: string
  plotRef: RefObject<HTMLDivElement | null>
  tickBudget: RecordedBalanceDateTicks
  seriesName: string
}) {
  const { t } = useTranslation('dashboard')
  const start = model.points[0]
  const end = model.points[model.points.length - 1]
  const caption = t('overview.summaryCoverage', {
    currency: model.currency,
    start: historyFullDate(start.utcTimestamp, locale),
    end: historyFullDate(end.utcTimestamp, locale),
    count: rows.length,
    period: periodLabel,
  })
  const chartData = rows.map((row, index) => ({
    date: row.date,
    netWorth: row.netWorth,
    amountCentavos: row.netWorth,
    utcTimestamp: model.points[index].utcTimestamp,
    sourceIndex: model.points[index].sourceIndex,
  }))

  return (
    <figure className="mt-3 min-w-0" aria-labelledby={HISTORY_CAPTION_ID}>
      <figcaption id={HISTORY_CAPTION_ID}>
        <p className="text-foreground text-sm font-semibold">{t('overview.chartTitle')}</p>
        <p className="text-muted-foreground mt-0.5 text-xs break-words">{caption}</p>
      </figcaption>
      <div
        ref={plotRef}
        className="-mx-4 mt-2 h-[300px] min-w-0 sm:mx-0"
        data-testid="overview-history-plot"
        data-chart-box={HISTORY_CHART_BOX_PX}
        data-plot-inner={HISTORY_PLOT_INNER_PX}
        data-max-date-ticks={model.dateTicks.length}
        data-tick-budget={tickBudget}
        data-include-zero="true"
        data-point-count={rows.length}
        role="img"
        aria-label={t('overview.chartTitle')}
      >
        <SafeChart>
          <AreaChart data={chartData} margin={HISTORY_CHART_MARGIN} accessibilityLayer={false}>
            <HistoryAxes model={model} locale={locale} />
            <Tooltip
              isAnimationActive={false}
              cursor={{ stroke: 'var(--color-border)' }}
              content={(props) => (
                <HistoryTooltip
                  active={props.active}
                  payload={props.payload}
                  formatExact={model.formatExact}
                  locale={locale}
                  name={seriesName}
                />
              )}
            />
            <Area
              type="linear"
              dataKey="netWorth"
              stroke={HISTORY_STROKE}
              strokeWidth={2}
              fill={HISTORY_STROKE}
              fillOpacity={0.12}
              baseValue={0}
              connectNulls={false}
              isAnimationActive={false}
              activeDot={false}
              dot={{ r: 2.5, strokeWidth: 0 }}
            />
          </AreaChart>
        </SafeChart>
      </div>
    </figure>
  )
}

function HistoryAxes({ model, locale }: { model: HistorySeriesModel; locale: string }) {
  return (
    <>
      <CartesianGrid vertical={false} stroke={CHART_GRID_COLOR} />
      <XAxis
        dataKey="utcTimestamp"
        type="number"
        scale="utc"
        domain={[model.xDomain[0], model.xDomain[1]]}
        ticks={[...model.dateTicks]}
        interval={0}
        minTickGap={0}
        height={HISTORY_X_AXIS_HEIGHT}
        tickLine={false}
        axisLine={{ stroke: 'var(--color-chart-axis)' }}
        padding={{ left: 0, right: 0 }}
        allowDataOverflow
        tick={(props) => (
          <HistoryDateTick
            x={props.x}
            y={props.y}
            index={props.index}
            visibleTicksCount={props.visibleTicksCount}
            value={Number(props.payload?.value)}
            locale={locale}
            formatDate={model.formatDate}
          />
        )}
      />
      <YAxis
        type="number"
        domain={[model.yDomain[0], model.yDomain[1]]}
        ticks={[...model.yTicks]}
        width={model.suggestedYWidth}
        interval={0}
        tickLine={false}
        axisLine={false}
        allowDataOverflow
        tick={(props) => (
          <HistoryMoneyTick
            x={props.x}
            y={props.y}
            value={Number(props.payload?.value)}
            formatAxis={model.formatAxis}
            formatExact={model.formatExact}
          />
        )}
      />
    </>
  )
}

function HistoryDateTick({
  x,
  y,
  index,
  visibleTicksCount,
  value,
  locale,
  formatDate,
}: {
  x?: number | string
  y?: number | string
  index?: number
  visibleTicksCount?: number
  value: number
  locale: string
  formatDate: (utcTimestamp: number) => string
}) {
  if (!Number.isFinite(value)) return <g />
  const last = (visibleTicksCount ?? 1) - 1
  const anchor = index === 0 ? 'start' : index === last ? 'end' : 'middle'
  const full = historyFullDate(value, locale)
  return (
    <text
      x={x}
      y={y}
      dy={14}
      textAnchor={anchor}
      data-anchor={anchor}
      fill={HISTORY_TICK_FILL}
      data-full={full}
    >
      <title>{full}</title>
      {formatDate(value)}
    </text>
  )
}

function HistoryMoneyTick({
  x,
  y,
  value,
  formatAxis,
  formatExact,
}: {
  x?: number | string
  y?: number | string
  value: number
  formatAxis: (centavos: number) => string
  formatExact: (centavos: number) => string
}) {
  if (!Number.isFinite(value)) return <g />
  const full = formatExact(value)
  return (
    <text x={x} y={y} dy={4} textAnchor="end" fill={HISTORY_TICK_FILL} data-full={full}>
      <title>{full}</title>
      {formatAxis(value)}
    </text>
  )
}

function HistoryTooltip({
  active,
  payload,
  formatExact,
  locale,
  name,
}: {
  active?: boolean
  payload?: ReadonlyArray<{ payload?: Partial<RecordedBalancePoint> & { netWorth?: number } }>
  formatExact: (centavos: number) => string
  locale: string
  name: string
}) {
  const point = payload?.[0]?.payload
  const utcTimestamp = point?.utcTimestamp
  if (!active || !point || utcTimestamp === undefined || !Number.isFinite(utcTimestamp)) return null
  const recorded = point.amountCentavos
  const fallback = point.netWorth
  const amount = safeCentavos(recorded) ? recorded : safeCentavos(fallback) ? fallback : null
  if (amount === null) return null
  return (
    <div style={CHART_TOOLTIP_STYLE}>
      <p className="recharts-tooltip-label" style={{ ...CHART_LABEL_STYLE, margin: 0 }}>
        {historyFullDate(utcTimestamp, locale)}
      </p>
      <p style={{ ...CHART_ITEM_STYLE, margin: '2px 0 0' }}>
        <span className="recharts-tooltip-item-name">{name}</span>
        <span className="recharts-tooltip-item-value">{formatExact(amount)}</span>
      </p>
    </div>
  )
}

function HistoryFlatFact({
  model,
  locale,
  periodLabel,
}: {
  model: HistoryFlatModel
  locale: string
  periodLabel: string
}) {
  const { t } = useTranslation('dashboard')
  const start = model.points[0]
  const end = model.points[model.points.length - 1]
  return (
    <div className="mt-4" data-testid="overview-history-flat">
      <p className="text-foreground text-sm font-semibold">{t('overview.chartTitle')}</p>
      <p className="text-foreground mt-1 text-xs leading-snug break-words">
        <time dateTime={start.date} className="tabular-nums">
          {historyFullDate(start.utcTimestamp, locale)}
        </time>
        {start.date === end.date ? null : (
          <>
            <span aria-hidden="true"> – </span>
            <time dateTime={end.date} className="tabular-nums">
              {historyFullDate(end.utcTimestamp, locale)}
            </time>
          </>
        )}
        <span className="mt-0.5 block font-medium break-all tabular-nums">
          {model.formatExact(start.amountCentavos)}
        </span>
      </p>
      <p className="text-muted-foreground mt-1 text-xs leading-snug break-words">
        {t('overview.summaryUnchanged')}
      </p>
      <p className="text-muted-foreground mt-1 text-xs break-words">
        {t('overview.summaryCoverage', {
          currency: model.currency,
          start: historyFullDate(start.utcTimestamp, locale),
          end: historyFullDate(end.utcTimestamp, locale),
          count: model.points.length,
          period: periodLabel,
        })}
      </p>
    </div>
  )
}

function HistorySingleFact({
  model,
  locale,
  periodLabel,
}: {
  model: HistorySingleModel
  locale: string
  periodLabel: string
}) {
  const { t } = useTranslation('dashboard')
  const point = model.points[0]
  return (
    <div className="mt-4" data-testid="overview-history-single">
      <p className="text-foreground text-sm font-semibold">{t('overview.chartTitle')}</p>
      <p className="text-foreground mt-1 text-xs leading-snug break-words">
        <time dateTime={point.date} className="tabular-nums">
          {historyFullDate(point.utcTimestamp, locale)}
        </time>
        <span className="mt-0.5 block font-medium break-all tabular-nums">
          {model.formatExact(point.amountCentavos)}
        </span>
      </p>
      <p className="text-muted-foreground mt-1 text-xs leading-snug break-words">
        {t('overview.summaryOneSnapshot')}
      </p>
      <p className="text-muted-foreground mt-1 text-xs break-words">
        {t('overview.summaryCoverage', {
          currency: model.currency,
          start: historyFullDate(point.utcTimestamp, locale),
          end: historyFullDate(point.utcTimestamp, locale),
          count: 1,
          period: periodLabel,
        })}
      </p>
    </div>
  )
}

function HistoryExactTable({
  rows,
  currency,
  locale,
  periodLabel,
  timestamps,
}: {
  rows: readonly OverviewHistoryPoint[]
  currency: string
  locale: string
  periodLabel: string
  timestamps?: readonly number[]
}) {
  const { t } = useTranslation('dashboard')
  const start = timestamps?.[0]
  const end = timestamps?.[timestamps.length - 1]
  const caption =
    start !== undefined && end !== undefined
      ? t('overview.summaryCoverage', {
          currency,
          start: historyFullDate(start, locale),
          end: historyFullDate(end, locale),
          count: rows.length,
          period: periodLabel,
        })
      : t('overview.chartTitle')
  return (
    <details className="mt-2">
      <summary className={HISTORY_DISCLOSURE}>{t('overview.viewChartData')}</summary>
      <div className="max-w-full overflow-x-auto">
        <table id={HISTORY_TABLE_ID} className="mt-2 text-xs">
          <caption className="text-muted-foreground py-1 text-left">{caption}</caption>
          <thead>
            <tr>
              <th scope="col" className="pr-6 text-left font-medium">
                {t('overview.summaryDate')}
              </th>
              <th scope="col" className="text-left font-medium">
                {t('overview.netWorth')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((point, index) => {
              const utc = timestamps?.[index]
              const label =
                utc !== undefined ? historyFullDate(utc, locale) || point.date : point.date
              return (
                <tr key={`${point.date}-${index}`}>
                  <th scope="row" className="py-0.5 pr-6 text-left font-normal">
                    <time dateTime={point.date}>{label}</time>
                  </th>
                  <td className="tabular-nums">{formatMoney(point.netWorth, currency, locale)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </details>
  )
}

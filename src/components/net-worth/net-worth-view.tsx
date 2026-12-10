import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, TrendingUp, TrendingDown, Landmark, CreditCard } from 'lucide-react'
import { FX_CURRENCIES } from '@shikin/finance-core/fx'
import { StatRow } from '@/components/ui/stat-row'
import { ProgressBar } from '@/components/ui/progress-bar'
import { Skeleton } from '@/components/ui/skeleton'
import { useFirstLoad } from '@/hooks/use-first-load'
import { usePageReady } from '@/hooks/use-page-ready'
import { useHeldValue } from '@/hooks/use-held-value'
import { MoneyChartTable } from '@/components/insights/money-chart-table'
import { NativePanel } from '@/components/ui/native-layout'
import {
  RecordedNetWorthChart,
  RecordedSeriesLegend,
} from '@/components/net-worth/recorded-history-chart'
import {
  isSafeRecordedPoint,
  RECORDED_CHART_STYLES,
  type RecordedChartStyle,
} from '@/components/net-worth/recorded-series'
import { useCurrencyStore } from '@/stores/currency-store'
import { currencyAuthorityKey } from '@/stores/currency-authority'
import { useNetWorthStore } from '@/stores/net-worth-store'
import { formatMoney } from '@/lib/money'
import { cn } from '@/lib/utils'
import { formatTransactionDate } from '@/lib/transaction-dates'
import { formatCivilMonthDay } from '@/components/reports/civil-date'
import { formatLocale, numberFormat } from '@/lib/format-locale'

const PERIODS = ['month', '3m', '6m', 'ytd', '1y', 'all'] as const

/** Shared height for the in-panel display controls: 44px touch targets, 32px from md. */
const CONTROL_HEIGHT = 'min-h-11 md:min-h-8'

function describeIncompleteNetWorth(reasons: Array<string | false | undefined>, fallback: string) {
  const parts = reasons.filter((reason): reason is string => Boolean(reason))
  return parts.length > 0 ? parts.join(' ') : fallback
}

function formatNativeSnapshotEvidence(
  snapshot: {
    date: string
    currency: string
    amountCentavos: number
  },
  locale: string
) {
  const currency = snapshot.currency.trim().toUpperCase()
  const amount = (FX_CURRENCIES as readonly string[]).includes(currency)
    ? formatMoney(snapshot.amountCentavos, currency, locale)
    : '—'
  return `${formatTransactionDate(snapshot.date, locale, 'medium')}: ${amount}`
}

function ChartStyleTabs({
  style,
  onChange,
  panelId,
  tabId,
}: {
  style: RecordedChartStyle
  onChange: (style: RecordedChartStyle) => void
  panelId: string
  tabId: (style: RecordedChartStyle) => string
}) {
  const { t } = useTranslation('analytics')
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | null = null
    if (event.key === 'ArrowRight') next = (index + 1) % RECORDED_CHART_STYLES.length
    if (event.key === 'ArrowLeft')
      next = (index - 1 + RECORDED_CHART_STYLES.length) % RECORDED_CHART_STYLES.length
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = RECORDED_CHART_STYLES.length - 1
    if (next === null) return
    event.preventDefault()
    onChange(RECORDED_CHART_STYLES[next])
    tabRefs.current[next]?.focus()
  }

  return (
    <div
      className="native-segmented max-w-full flex-wrap"
      role="tablist"
      aria-label={t('netWorth.chartStyle')}
      aria-orientation="horizontal"
    >
      {RECORDED_CHART_STYLES.map((item, index) => (
        <button
          key={item}
          ref={(element) => {
            tabRefs.current[index] = element
          }}
          id={tabId(item)}
          type="button"
          role="tab"
          aria-selected={style === item}
          aria-controls={panelId}
          tabIndex={style === item ? 0 : -1}
          onClick={() => onChange(item)}
          onKeyDown={(event) => move(event, index)}
          className={cn(CONTROL_HEIGHT, 'min-w-11 px-2.5 text-xs')}
        >
          {t(`netWorth.styles.${item}`)}
        </button>
      ))}
    </div>
  )
}

/**
 * The Net worth tab: live net worth with its recorded history, then assets beside liabilities.
 * The history range sits in the Reports tab row; chart display controls sit below the plot.
 */
export function NetWorthView({ actionsSlot }: { actionsSlot: HTMLElement | null }) {
  const { t, i18n } = useTranslation('analytics')
  const locale = formatLocale(i18n)
  const historyTableId = useId()
  const liveContextId = useId()
  const chartPanelId = useId()
  const styleTabBase = useId()
  const periodHintBase = useId()
  const [period, setPeriod] = useState('1y')
  const [chartStyle, setChartStyle] = useState<RecordedChartStyle>('line')
  const [compareRecorded, setCompareRecorded] = useState(false)
  const [showHistoryTable, setShowHistoryTable] = useState(false)
  const styleTabId = (style: RecordedChartStyle) => `${styleTabBase}-${style}`
  const {
    totalAssets,
    totalLiabilities,
    totalInvestments,
    netWorth,
    totalsComplete,
    preferredCurrency,
    missingCurrencies,
    incompleteHoldingIds,
    unresolvedAccountIds,
    assetBreakdown,
    liabilityBreakdown,
    history,
    historyComplete = false,
    historyAuthorityKey = null,
    historyCurrency = null,
    historyRequestedPeriod = null,
    historyLoading = false,
    historyError = null,
    historyMissingCurrencies = [],
    historyNativeSnapshots = [],
    currentError,
    isLoading,
    loaded,
    reload,
    loadHistory,
  } = useNetWorthStore()
  const { mainCurrency, manualRates } = useCurrencyStore()
  const currentAuthorityKey = currencyAuthorityKey({ mainCurrency, manualRates })

  // Opening the tab reads the current valuation and history; a range change only re-reads history.
  // Neither writes a snapshot: recording today's row belongs to app startup.
  const currentReadStarted = useRef(false)
  useEffect(() => {
    const read = currentReadStarted.current ? loadHistory(period) : reload(period)
    currentReadStarted.current = true
    void read.catch(() => {})
  }, [period, reload, loadHistory])

  const historyDisplayable =
    historyComplete &&
    !historyLoading &&
    mainCurrency !== null &&
    historyAuthorityKey === currentAuthorityKey &&
    historyCurrency === mainCurrency &&
    historyRequestedPeriod === period
  // While another range is read, the previous range's series stays (marked as updating), but only
  // in the same currency and authority. The placeholder covers a first read with nothing to show.
  const hasData = assetBreakdown.length > 0 || liabilityBreakdown.length > 0
  // Before the first refresh starts (it runs in an effect), empty breakdowns mean "not read yet".
  const firstLoad = useFirstLoad(isLoading || !loaded, hasData)
  usePageReady(!firstLoad)
  const heldHistory = useHeldValue(
    history,
    historyDisplayable,
    `${currentAuthorityKey}|${mainCurrency}`
  )
  const historyRefreshing =
    !historyDisplayable && (isLoading || historyLoading) && heldHistory !== undefined
  const displayableHistory = historyDisplayable
    ? history
    : historyRefreshing
      ? (heldHistory ?? [])
      : []
  const historyDisplayCurrency = historyDisplayable || historyRefreshing ? mainCurrency : null
  const safeHistory =
    historyDisplayCurrency !== null && displayableHistory.every(isSafeRecordedPoint)
  const recordedSeriesReady = safeHistory && displayableHistory.length > 1
  const singleRecordedPoint =
    safeHistory && displayableHistory.length === 1 ? displayableHistory[0] : null
  const firstPoint = recordedSeriesReady ? displayableHistory[0] : null
  const lastPoint = recordedSeriesReady ? displayableHistory[displayableHistory.length - 1] : null
  const changeAmount = lastPoint && firstPoint ? lastPoint.netWorth - firstPoint.netWorth : 0
  // A change from zero has no relative size; show the amount alone.
  const changePercent =
    firstPoint && firstPoint.netWorth !== 0
      ? numberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
          (changeAmount / Math.abs(firstPoint.netWorth)) * 100
        )
      : null
  const isPositiveChange = changeAmount >= 0
  const totalAssetsAbs = Math.abs(totalAssets ?? 0)
  const totalLiabilitiesAbs = Math.abs(totalLiabilities ?? 0)
  const currentValue =
    totalsComplete && netWorth !== null && preferredCurrency
      ? formatMoney(netWorth, preferredCurrency, locale)
      : '—'
  const assetTotal =
    totalsComplete && totalAssets !== null && preferredCurrency
      ? formatMoney(totalAssets, preferredCurrency, locale)
      : '—'
  const liabilityTotal =
    totalsComplete && totalLiabilities !== null && preferredCurrency
      ? formatMoney(totalLiabilities, preferredCurrency, locale)
      : '—'

  const periodControls = (
    <div
      className="native-segmented max-w-full flex-wrap"
      role="group"
      aria-label={t('netWorth.historyPeriod')}
    >
      {PERIODS.map((item) => (
        <button
          key={item}
          type="button"
          aria-pressed={period === item}
          aria-describedby={`${periodHintBase}-${item}`}
          onClick={() => setPeriod(item)}
          title={t(`netWorth.periodTitle.${item}`)}
          className={cn(CONTROL_HEIGHT, 'min-w-11 shrink-0 px-2.5 text-xs')}
        >
          {t(`netWorth.periods.${item}`)}
        </button>
      ))}
      {PERIODS.map((item) => (
        <span key={item} id={`${periodHintBase}-${item}`} className="sr-only">
          {t(`netWorth.periodTitle.${item}`)}
        </span>
      ))}
    </div>
  )

  const chartPanel = recordedSeriesReady && historyDisplayCurrency && firstPoint && lastPoint && (
    <>
      <RecordedNetWorthChart
        points={displayableHistory}
        currency={historyDisplayCurrency}
        chartStyle={chartStyle}
        compare={compareRecorded}
        title={t('netWorth.chartTitle')}
        describedBy={historyTableId}
      />
      <div
        className="text-muted-foreground mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums"
        aria-label={t('netWorth.recordedChange')}
      >
        <span className="text-foreground font-semibold">{t('netWorth.recorded')}</span>
        <span className="min-w-0 overflow-x-auto whitespace-nowrap">
          {formatCivilMonthDay(firstPoint.date, locale)} ·{' '}
          {formatMoney(firstPoint.netWorth, historyDisplayCurrency, locale)}
        </span>
        <span aria-hidden="true" className="bg-border h-px min-w-4 flex-1" />
        <span className="min-w-0 overflow-x-auto whitespace-nowrap">
          {formatCivilMonthDay(lastPoint.date, locale)} ·{' '}
          {formatMoney(lastPoint.netWorth, historyDisplayCurrency, locale)}
        </span>
        <span
          className={cn(
            'max-w-full overflow-x-auto font-medium whitespace-nowrap',
            changeAmount > 0
              ? 'text-success'
              : changeAmount < 0
                ? 'text-destructive'
                : 'text-muted-foreground'
          )}
        >
          {changeAmount > 0 ? (
            <TrendingUp size={12} className="mr-1 inline" aria-hidden="true" />
          ) : changeAmount < 0 ? (
            <TrendingDown size={12} className="mr-1 inline" aria-hidden="true" />
          ) : null}
          {isPositiveChange ? '+' : ''}
          {formatMoney(Math.round(changeAmount), historyDisplayCurrency, locale)}
          {changePercent !== null ? ` · ${changePercent}%` : null}
        </span>
      </div>
      <RecordedSeriesLegend chartStyle={chartStyle} compare={compareRecorded} />
      <button
        type="button"
        className="text-accent focus-visible:ring-ring mt-1 min-h-11 self-start rounded-md text-xs font-semibold focus-visible:ring-2 focus-visible:outline-none"
        aria-expanded={showHistoryTable}
        aria-controls={historyTableId}
        onClick={() => setShowHistoryTable((open) => !open)}
      >
        {t('netWorth.viewChartData')}
      </button>
      <MoneyChartTable
        id={historyTableId}
        caption={t('netWorth.chartTableCaption')}
        visible={showHistoryTable}
        columns={[
          t('netWorth.date'),
          t('netWorth.title'),
          t('netWorth.recordedAssets'),
          t('netWorth.recordedLiabilities'),
        ]}
        rows={displayableHistory.map((point) => ({
          key: point.date,
          cells: [
            formatTransactionDate(point.date, locale, 'medium'),
            formatMoney(point.netWorth, historyDisplayCurrency, locale),
            formatMoney(point.assets, historyDisplayCurrency, locale),
            formatMoney(point.liabilities, historyDisplayCurrency, locale),
          ],
        }))}
      />
    </>
  )

  const allocationTotal = totalAssetsAbs + totalLiabilitiesAbs
  // With a recorded series the chart panel takes the window's spare height from xl.
  const chartFills = !firstLoad && Boolean(chartPanel)

  return (
    <>
      {actionsSlot ? createPortal(periodControls, actionsSlot) : null}

      <NativePanel
        className={cn('min-w-0 p-4 sm:p-6', chartFills && 'xl:flex xl:flex-1 xl:flex-col')}
      >
        {firstLoad ? null : (
          <>
            <div className="flex min-w-0 flex-wrap items-end justify-between gap-3">
              <div className="min-w-0" aria-describedby={liveContextId}>
                <div className="flex flex-wrap items-center gap-1.5">
                  {currentError === null ? (
                    <span className="border-border text-foreground inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold tracking-wide uppercase">
                      {t('netWorth.live')}
                    </span>
                  ) : null}
                  <span className="sr-only">{t('netWorth.currentNetWorth')}</span>
                  {totalsComplete && preferredCurrency ? (
                    <span className="border-border text-muted-foreground inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold tracking-wide">
                      {preferredCurrency}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 max-w-full overflow-x-auto text-3xl font-medium tracking-tight whitespace-nowrap tabular-nums">
                  {currentValue}
                </p>
                <p id={liveContextId} className="sr-only">
                  {t('netWorth.currentContext')}
                </p>
              </div>
              {singleRecordedPoint && historyDisplayCurrency ? (
                <p className="text-muted-foreground min-w-0 text-xs tabular-nums">
                  <span className="text-foreground font-semibold">{t('netWorth.recorded')}</span>
                  {' · '}
                  {formatTransactionDate(singleRecordedPoint.date, locale, 'medium')}
                  {' · '}
                  <span className="inline-block max-w-full overflow-x-auto align-bottom whitespace-nowrap">
                    {formatMoney(singleRecordedPoint.netWorth, historyDisplayCurrency, locale)}
                  </span>
                </p>
              ) : null}
            </div>

            {!totalsComplete ? (
              <div className="native-callout mt-4" data-tone="warning">
                <AlertTriangle aria-hidden="true" />
                <p className="min-w-0 text-sm">
                  {describeIncompleteNetWorth(
                    [
                      missingCurrencies.length > 0 &&
                        t('netWorth.incompleteTotals', {
                          currencies: missingCurrencies.join(', '),
                        }),
                      incompleteHoldingIds.length > 0 &&
                        t('netWorth.incompleteHoldings', { count: incompleteHoldingIds.length }),
                      unresolvedAccountIds.length > 0 &&
                        t('netWorth.unresolvedOwnership', { count: unresolvedAccountIds.length }),
                    ],
                    t('netWorth.unavailable')
                  )}
                  {currentError ? ` · ${currentError}` : ''}
                </p>
              </div>
            ) : null}

            {!historyDisplayable ? (
              <div
                className="native-callout mt-4"
                data-tone="warning"
                role={historyLoading ? 'status' : 'alert'}
              >
                <AlertTriangle aria-hidden="true" />
                <div className="min-w-0 text-sm">
                  {historyLoading ? t('netWorth.historyLoading') : t('netWorth.unavailable')}
                  {historyError ? ` · ${historyError}` : ''}
                  {historyMissingCurrencies.length > 0
                    ? ` · ${historyMissingCurrencies.join(', ')}`
                    : ''}
                  {historyNativeSnapshots.length > 0 ? (
                    <span className="text-muted-foreground mt-1 block text-xs">
                      {historyNativeSnapshots
                        .map((snapshot) => formatNativeSnapshotEvidence(snapshot, locale))
                        .join(' · ')}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}
          </>
        )}

        <div
          id={chartPanelId}
          role="tabpanel"
          aria-labelledby={styleTabId(chartStyle)}
          aria-busy={historyRefreshing || undefined}
          className={cn(
            'refresh-hold min-w-0',
            !firstLoad && 'mt-4',
            chartFills && 'xl:flex xl:flex-1 xl:flex-col'
          )}
        >
          {firstLoad ? (
            <div role="status" aria-busy="true">
              <span className="sr-only">{t('status.loading', { ns: 'common' })}</span>
              <Skeleton className="h-10 w-48" />
              <Skeleton className="mt-4 h-64 w-full" />
            </div>
          ) : (
            <>
              {chartPanel}
              {historyDisplayable && !recordedSeriesReady ? (
                <p className="text-muted-foreground text-sm">
                  {!safeHistory
                    ? t('netWorth.unavailable')
                    : displayableHistory.length === 1
                      ? t('netWorth.firstSnapshot')
                      : t('netWorth.noHistory')}
                </p>
              ) : null}
            </>
          )}
        </div>

        <div className="mt-3 flex max-w-full min-w-0 flex-wrap items-center justify-end gap-2">
          <ChartStyleTabs
            style={chartStyle}
            onChange={setChartStyle}
            panelId={chartPanelId}
            tabId={styleTabId}
          />
          <button
            type="button"
            aria-pressed={compareRecorded}
            onClick={() => setCompareRecorded((open) => !open)}
            className={cn(
              CONTROL_HEIGHT,
              'border-border focus-visible:ring-ring inline-flex max-w-full items-center gap-2 rounded-lg border px-2.5 text-left text-xs font-semibold focus-visible:ring-2 focus-visible:outline-none',
              compareRecorded
                ? 'bg-surface text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <span aria-hidden="true" className="inline-flex items-center gap-1">
              <span
                className="h-2 w-2 rounded-sm"
                style={{
                  backgroundColor: 'var(--color-chart-2)',
                  opacity: compareRecorded ? 1 : 0.45,
                }}
              />
              <span
                className="h-2 w-2 rounded-sm"
                style={{
                  backgroundColor: 'var(--color-chart-5)',
                  opacity: compareRecorded ? 1 : 0.45,
                }}
              />
            </span>
            {t('netWorth.compareRecorded')}
          </button>
        </div>
      </NativePanel>

      {firstLoad ? (
        <Skeleton className="h-48 w-full rounded-xl" />
      ) : hasData ? (
        <NativePanel className="min-w-0 overflow-hidden p-0">
          {totalsComplete &&
          totalAssets !== null &&
          totalLiabilities !== null &&
          allocationTotal > 0 ? (
            <div className="border-border flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 border-b p-4 sm:px-5">
              <div
                className="bg-muted flex h-3 min-w-40 flex-1 overflow-hidden rounded-full"
                role="img"
                aria-label={`${t('netWorth.assets')} ${assetTotal}. ${t('netWorth.liabilities')} ${liabilityTotal}`}
              >
                <span
                  className="h-full"
                  style={{
                    width: `${(totalAssetsAbs / allocationTotal) * 100}%`,
                    backgroundColor: 'var(--color-success)',
                  }}
                />
                <span
                  className="h-full"
                  style={{
                    width: `${(totalLiabilitiesAbs / allocationTotal) * 100}%`,
                    backgroundColor: 'var(--color-destructive)',
                  }}
                />
              </div>
              <ul className="text-muted-foreground flex flex-wrap gap-3 text-xs">
                <li className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 rounded-sm"
                    style={{ backgroundColor: 'var(--color-success)' }}
                  />
                  {t('netWorth.assets')}
                </li>
                <li className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 rounded-sm"
                    style={{ backgroundColor: 'var(--color-destructive)' }}
                  />
                  {t('netWorth.liabilities')}
                </li>
              </ul>
            </div>
          ) : null}
          <div className="divide-border grid min-w-0 divide-y lg:grid-cols-2 lg:divide-x lg:divide-y-0">
            <section className="min-w-0 space-y-4 p-4 sm:p-5">
              <div className="flex min-w-0 items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Landmark size={16} className="text-success" aria-hidden="true" />
                  <h3 className="text-sm font-semibold">{t('netWorth.assets')}</h3>
                </div>
                <span className="text-success max-w-full overflow-x-auto text-lg font-medium whitespace-nowrap tabular-nums">
                  {assetTotal}
                </span>
              </div>
              {totalsComplete &&
              (totalInvestments ?? 0) > 0 &&
              totalInvestments !== null &&
              preferredCurrency ? (
                <div className="text-muted-foreground text-xs">
                  {t('netWorth.includesInvestments', {
                    amount: formatMoney(totalInvestments, preferredCurrency, locale),
                  })}
                </div>
              ) : null}
              <div className="space-y-3">
                {assetBreakdown.map((asset) => {
                  const showAllocation =
                    totalsComplete && totalAssetsAbs > 0 && asset.convertedBalance !== null
                  const percent = showAllocation
                    ? (asset.convertedBalance! / totalAssetsAbs) * 100
                    : 0
                  return (
                    <div key={asset.id} className="space-y-1">
                      <StatRow
                        label={asset.name}
                        value={formatMoney(asset.balance, asset.currency, locale)}
                        valueColor="text-success"
                      />
                      {showAllocation ? (
                        <ProgressBar
                          value={percent}
                          color="success"
                          size="sm"
                          ariaLabel={t('netWorth.allocation', { name: asset.name })}
                        />
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </section>

            <section className="min-w-0 space-y-4 p-4 sm:p-5">
              <div className="flex min-w-0 items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <CreditCard size={16} className="text-destructive" aria-hidden="true" />
                  <h3 className="text-sm font-semibold">{t('netWorth.liabilities')}</h3>
                </div>
                <span className="text-destructive max-w-full overflow-x-auto text-lg font-medium whitespace-nowrap tabular-nums">
                  {liabilityTotal}
                </span>
              </div>
              <div className="space-y-3">
                {liabilityBreakdown.length > 0 ? (
                  liabilityBreakdown.map((liability) => {
                    const showAllocation =
                      totalsComplete &&
                      totalLiabilitiesAbs > 0 &&
                      liability.convertedBalance !== null
                    const percent = showAllocation
                      ? (liability.convertedBalance! / totalLiabilitiesAbs) * 100
                      : 0
                    return (
                      <div key={liability.id} className="space-y-1">
                        <StatRow
                          label={liability.name}
                          value={formatMoney(
                            Math.abs(liability.balance),
                            liability.currency,
                            locale
                          )}
                          valueColor="text-destructive"
                        />
                        {showAllocation ? (
                          <ProgressBar
                            value={percent}
                            color="destructive"
                            size="sm"
                            ariaLabel={t('netWorth.allocation', { name: liability.name })}
                          />
                        ) : null}
                      </div>
                    )
                  })
                ) : (
                  <p className="text-muted-foreground text-sm">{t('netWorth.noLiabilities')}</p>
                )}
              </div>
            </section>
          </div>
        </NativePanel>
      ) : currentError === null ? (
        <NativePanel className="p-5">
          <p className="text-muted-foreground text-sm">{t('netWorth.addAccountsPrompt')}</p>
        </NativePanel>
      ) : null}
    </>
  )
}

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, ChevronDown } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/ui/error-state'
import { MetricItem, MetricStrip, NativePanel } from '@/components/ui/native-layout'
import { heatmapCellStyle, heatmapLegendStyles } from '@/components/insights/heatmap-intensity'
import { useCivilDay } from '@/hooks/use-civil-day'
import { formatMoney } from '@/lib/money'
import { getErrorMessage } from '@/lib/errors'
import {
  aggregateHeatmapSpending,
  fetchHeatmapLedgerRows,
  heatmapCategoryKind,
  type HeatmapConvertedTransaction,
  type HeatmapLedgerRead,
} from '@/lib/spending-heatmap'
import { buildTransactionsHref } from '@/lib/transaction-query-href'
import { formatTransactionDate } from '@/lib/transaction-dates'
import {
  formatCivilMonth,
  formatCivilMonthDay,
  weekdayNames,
} from '@/components/reports/civil-date'
import { useCurrencyStore } from '@/stores/currency-store'
import { cn } from '@/lib/utils'
import dayjs from 'dayjs'
import { formatLocale } from '@/lib/format-locale'

const TIME_OPTION_VALUES = ['month', '3months', '6months', 'year'] as const

function getDateRange(period: string, today: string): { start: string; end: string } {
  const now = dayjs(today)
  const end = today
  switch (period) {
    case 'month': {
      const start = now.startOf('month').format('YYYY-MM-DD')
      return { start, end }
    }
    case '3months': {
      const start = now.subtract(3, 'month').startOf('week').format('YYYY-MM-DD')
      return { start, end }
    }
    case '6months': {
      const start = now.subtract(6, 'month').startOf('week').format('YYYY-MM-DD')
      return { start, end }
    }
    case 'year':
    default: {
      const start = now.startOf('year').format('YYYY-MM-DD')
      return { start, end }
    }
  }
}

/** A settled read, tagged with the window it covers, so the grid always matches its data. */
interface HeatmapRead extends HeatmapLedgerRead {
  start: string
  end: string
}

/** Arrow keys walk the calendar: a column is a week, a row is a weekday. */
const ARROW_DAY_STEPS: Record<string, number> = {
  ArrowUp: -1,
  ArrowDown: 1,
  ArrowLeft: -7,
  ArrowRight: 7,
}

/**
 * The Heatmap tab: daily spending intensity beside the selected day, then range figures and top
 * categories. The range control sits in the Reports tab row.
 */
export function HeatmapView({ actionsSlot }: { actionsSlot: HTMLElement | null }) {
  const { t, i18n } = useTranslation('analytics')
  const locale = formatLocale(i18n)
  const today = useCivilDay()
  const [timeRange, setTimeRange] = useState('3months')
  const [read, setRead] = useState<HeatmapRead | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [pickedDate, setPickedDate] = useState<string | null>(null)
  const [focusDate, setFocusDate] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const loadCountRef = useRef(0)
  const cellRefs = useRef(new Map<string, HTMLButtonElement>())
  const { preferredCurrency, mainCurrency, manualRates, loadRates } = useCurrencyStore()

  const requested = useMemo(() => getDateRange(timeRange, today), [timeRange, today])
  const { start: requestedStart, end: requestedEnd } = requested
  // Everything shown follows the window the data was read for, so a day change that is still
  // being read never leaves a calendar wider or narrower than its figures.
  const start = read?.start ?? requestedStart
  const end = read?.end ?? requestedEnd
  const timeOptions = useMemo(
    () =>
      TIME_OPTION_VALUES.map((value) => ({
        value,
        label: t(`spendingHeatmap.ranges.${value}`),
      })),
    [t]
  )
  const dayLabels = useMemo(() => weekdayNames(locale, 'short'), [locale])
  const gridHintId = useId()

  useEffect(() => {
    void loadRates().catch(() => {})
  }, [loadRates])

  useEffect(() => {
    const loadId = ++loadCountRef.current
    const readStart = requestedStart
    const readEnd = requestedEnd

    async function load() {
      try {
        const result = await fetchHeatmapLedgerRows(readStart, readEnd)
        if (loadId !== loadCountRef.current) return
        setRead({ ...result, start: readStart, end: readEnd })
        setLoadError(null)
        setIsLoading(false)
      } catch (error) {
        if (loadId !== loadCountRef.current) return
        setLoadError(getErrorMessage(error))
        setRead(null)
        setIsLoading(false)
      }
    }

    void load()
  }, [requestedStart, requestedEnd, reloadToken])

  const aggregation = useMemo(() => {
    return read
      ? aggregateHeatmapSpending(
          read.rows,
          { mainCurrency, manualRates, today },
          { ambiguousIds: read.ambiguousIds }
        )
      : null
  }, [read, mainCurrency, manualRates, today])

  const spendMap = useMemo(
    () => aggregation?.dailyTotals ?? new Map<string, number>(),
    [aggregation]
  )
  const categoryTotals = aggregation?.categoryTotals ?? []
  const complete = aggregation?.complete ?? true
  const displayCurrency = aggregation?.currency ?? preferredCurrency
  // Both boundary days count: the average divides by this many days, and the caption says so.
  const dayCount = dayjs(end).diff(dayjs(start), 'day') + 1

  const stats = useMemo(() => {
    if (!aggregation?.complete || aggregation.dailyTotals.size === 0) return null

    let highestDate = ''
    let highestAmount = 0
    let totalSpent = 0
    const dayOfWeekTotals = [0, 0, 0, 0, 0, 0, 0]
    const dayOfWeekCounts = [0, 0, 0, 0, 0, 0, 0]
    let daysCounted = 0
    let d = dayjs(start)
    const endDay = dayjs(end)
    while (d.isBefore(endDay) || d.isSame(endDay, 'day')) {
      const dateStr = d.format('YYYY-MM-DD')
      const amount = spendMap.get(dateStr) ?? 0
      const dow = (d.day() + 6) % 7

      if (amount > highestAmount) {
        highestAmount = amount
        highestDate = dateStr
      }
      totalSpent += amount
      dayOfWeekTotals[dow] += amount
      dayOfWeekCounts[dow]++
      daysCounted++
      d = d.add(1, 'day')
    }

    const avgDaily = daysCounted > 0 ? totalSpent / daysCounted : 0
    let maxDowAvg = 0
    let mostActiveIdx = 0
    for (let i = 0; i < 7; i++) {
      const avg = dayOfWeekCounts[i] > 0 ? dayOfWeekTotals[i] / dayOfWeekCounts[i] : 0
      if (avg > maxDowAvg) {
        maxDowAvg = avg
        mostActiveIdx = i
      }
    }

    return {
      highestDay: highestDate || null,
      highestDate: highestDate ? formatCivilMonthDay(highestDate, locale) : '-',
      highestAmount,
      avgDaily,
      mostActiveDay: weekdayNames(locale, 'long')[mostActiveIdx],
      activeDays: [...spendMap.values()].filter((value) => value > 0).length,
    }
  }, [aggregation, locale, spendMap, start, end])

  const { grid, weekLabels, maxSpend, gridStartDate, computedWeeksCount } = useMemo(() => {
    const rangeStart = dayjs(start)
    const rangeEnd = dayjs(end)
    const startDate = rangeStart.subtract((rangeStart.day() + 6) % 7, 'day')
    const daysSpan = rangeEnd.diff(startDate, 'day') + 1
    const weeksCount = Math.max(1, Math.ceil(daysSpan / 7))
    const nextGrid: (number | null)[][] = []
    const nextWeekLabels: string[] = []
    let nextMaxSpend = 0

    for (let w = 0; w < weeksCount; w++) {
      const weekStart = startDate.add(w * 7, 'day')
      nextWeekLabels.push(
        w === 0 || weekStart.date() <= 7
          ? formatCivilMonth(weekStart.format('YYYY-MM-DD'), locale)
          : ''
      )
    }

    for (let dow = 0; dow < 7; dow++) {
      const row: (number | null)[] = []
      for (let w = 0; w < weeksCount; w++) {
        const cellDate = startDate.add(w * 7 + dow, 'day')
        if (cellDate.isAfter(rangeEnd, 'day') || cellDate.isBefore(rangeStart, 'day')) {
          row.push(null)
        } else {
          const amount = spendMap.get(cellDate.format('YYYY-MM-DD')) ?? 0
          if (amount > nextMaxSpend) nextMaxSpend = amount
          row.push(amount)
        }
      }
      nextGrid.push(row)
    }

    return {
      grid: nextGrid,
      weekLabels: nextWeekLabels,
      maxSpend: nextMaxSpend,
      gridStartDate: startDate,
      computedWeeksCount: weeksCount,
    }
  }, [locale, spendMap, start, end])

  const rangeDays = useMemo(() => {
    if (!aggregation?.complete) return []
    const days: { date: string; amount: number }[] = []
    let cursor = dayjs(start)
    const endDay = dayjs(end)
    while (cursor.isBefore(endDay) || cursor.isSame(endDay, 'day')) {
      const date = cursor.format('YYYY-MM-DD')
      days.push({ date, amount: spendMap.get(date) ?? 0 })
      cursor = cursor.add(1, 'day')
    }
    return days
  }, [aggregation, spendMap, start, end])

  // Until a day is picked the pane shows the range's highest day, so it never opens empty.
  const selectedDate = pickedDate ?? stats?.highestDay ?? null
  const selectedDayTransactions: HeatmapConvertedTransaction[] = selectedDate
    ? (aggregation?.eligibleTransactions ?? []).filter((tx) => tx.date === selectedDate)
    : []
  const catMax = categoryTotals[0]?.total ?? 1
  const totalsUnavailable = Boolean(aggregation && !complete)
  const hasDays = Boolean(aggregation && aggregation.dailyTotals.size > 0)
  const dayHeadingId = useId()

  // The calendar is one tab stop: the focused day, else the selected one, else the latest day.
  const inRange = (date: string | null): date is string =>
    date !== null && date >= start && date <= end
  const tabStopDate = inRange(focusDate) ? focusDate : inRange(selectedDate) ? selectedDate : end

  function handleCellKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, date: string) {
    const step = ARROW_DAY_STEPS[event.key]
    let target: string
    if (step !== undefined) target = dayjs(date).add(step, 'day').format('YYYY-MM-DD')
    else if (event.key === 'Home') target = start
    else if (event.key === 'End') target = end
    else return
    event.preventDefault()
    if (target < start) target = start
    if (target > end) target = end
    setFocusDate(target)
    cellRefs.current.get(target)?.focus()
  }

  function categoryLabel(categoryId: string | null | undefined, name: string | null | undefined) {
    const kind = heatmapCategoryKind(categoryId, name)
    if (kind === 'named') return name as string
    return t(
      kind === 'deleted' ? 'spendingHeatmap.deletedCategory' : 'spendingHeatmap.uncategorized'
    )
  }

  function handleTimeRangeChange(value: string) {
    const currentRange = getDateRange(timeRange, today)
    const nextRange = getDateRange(value, today)
    const equivalentRange =
      currentRange.start === nextRange.start && currentRange.end === nextRange.end
    if (value === timeRange && equivalentRange) {
      return
    }
    setTimeRange(value)
    setPickedDate(null)
    if (!equivalentRange) {
      setIsLoading(true)
    }
  }

  const actions = actionsSlot
    ? createPortal(
        <div
          className="native-segmented flex max-w-full min-w-0 flex-wrap"
          role="group"
          aria-label={t('spendingHeatmap.timeRange')}
        >
          {timeOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={timeRange === option.value}
              onClick={() => handleTimeRangeChange(option.value)}
              className="min-h-11 md:min-h-8"
            >
              {option.label}
            </button>
          ))}
        </div>,
        actionsSlot
      )
    : null

  if (isLoading) {
    return (
      <>
        {actions}
        <div className="flex min-w-0 flex-col gap-3.5" role="status" aria-busy="true">
          <span className="sr-only">{t('status.loading', { ns: 'common' })}</span>
          <Skeleton className="h-72 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      </>
    )
  }

  if (loadError) {
    return (
      <>
        {actions}
        <ErrorState
          title={t('spendingHeatmap.loadError')}
          description={loadError}
          onRetry={() => {
            setIsLoading(true)
            setLoadError(null)
            setReloadToken((token) => token + 1)
          }}
        />
      </>
    )
  }

  const heatmapColumns = `1.75rem repeat(${computedWeeksCount}, minmax(12px, 1fr))`

  return (
    <>
      {actions}

      {totalsUnavailable ? (
        <div className="native-callout" data-tone="warning" role="alert">
          <AlertTriangle aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            {!mainCurrency
              ? t('reportingFx.unconfigured')
              : aggregation?.reason === 'invalid_currency_data'
                ? t('spendingHeatmap.invalidData', {
                    details: aggregation.missingCurrencies.join(', '),
                  })
                : aggregation?.reason === 'ambiguous_repayment'
                  ? t('spendingHeatmap.ambiguousRepayments')
                  : t('spendingHeatmap.incompleteTotals', {
                      currencies: aggregation?.missingCurrencies.join(', ') ?? '',
                    })}
            {aggregation?.evidence.currency && (
              <p>
                {t('reportingFx.known', {
                  amount:
                    aggregation.evidence.knownTotalCentavos === null
                      ? '—'
                      : formatMoney(
                          aggregation.evidence.knownTotalCentavos,
                          aggregation.evidence.currency,
                          locale
                        ),
                })}
              </p>
            )}
            <p>
              {t('reportingFx.native', {
                amounts:
                  aggregation?.evidence.nativeTotals
                    .map((row) => formatMoney(row.amountCentavos, row.currency, locale))
                    .join(' · ') || '—',
              })}
            </p>
          </div>
        </div>
      ) : null}

      {totalsUnavailable ? null : (
        <div
          className={cn(
            'grid min-w-0 gap-3.5',
            hasDays && 'xl:flex-1 xl:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]'
          )}
        >
          <NativePanel className="min-w-0 p-4 sm:p-5 xl:flex xl:flex-col">
            <div className="mb-4 flex min-w-0 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <h2 className="text-sm font-semibold">{t('spendingHeatmap.dailyActivity')}</h2>
              <div className="flex items-center gap-2" aria-label={t('spendingHeatmap.legend')}>
                <span className="text-muted-foreground text-xs">{t('spendingHeatmap.less')}</span>
                <div className="flex gap-0.5" aria-hidden="true">
                  {heatmapLegendStyles().map((style, index) => (
                    <div key={index} className="h-3 w-3 rounded-sm" style={style} />
                  ))}
                </div>
                <span className="text-muted-foreground text-xs">{t('spendingHeatmap.more')}</span>
              </div>
            </div>
            {!hasDays ? (
              <p className="text-muted-foreground text-sm">{t('spendingHeatmap.noData')}</p>
            ) : (
              <>
                {/* From xl the calendar takes the window's spare height; cells stop at twice their width. */}
                <div className="@container min-w-0 overflow-x-auto pb-1 xl:flex xl:flex-1 xl:flex-col">
                  <div
                    data-heatmap-frame
                    className="w-full xl:flex xl:flex-1 xl:flex-col"
                    style={{ minWidth: computedWeeksCount * 12 + 28 }}
                  >
                    <div
                      className="mb-1 grid gap-[3px]"
                      style={{ gridTemplateColumns: heatmapColumns }}
                    >
                      <span />
                      {weekLabels.map((label, i) => (
                        <span key={i} className="text-muted-foreground truncate font-mono text-xs">
                          {label}
                        </span>
                      ))}
                    </div>

                    <p id={gridHintId} className="sr-only">
                      {t('spendingHeatmap.gridHint')}
                    </p>
                    <div
                      className="grid gap-[3px] xl:flex-1 xl:grid-rows-[repeat(7,minmax(clamp(20px,3.2vw,36px),1fr))]"
                      style={{
                        gridTemplateColumns: heatmapColumns,
                        maxHeight: `calc(7 * max(36px, (100cqw - 1.75rem - ${computedWeeksCount * 3}px) * 2 / ${computedWeeksCount}) + 18px)`,
                      }}
                      role="grid"
                      aria-label={t('spendingHeatmap.dailyActivity')}
                      aria-describedby={gridHintId}
                    >
                      {grid.map((row, r) => (
                        <div key={r} role="row" className="contents">
                          <div className="text-muted-foreground flex items-center font-mono text-xs">
                            {r % 2 === 0 ? dayLabels[r] : ''}
                          </div>
                          {row.map((value, c) => {
                            const cellDate = gridStartDate.add(c * 7 + r, 'day')
                            const dateLabel = cellDate.format('YYYY-MM-DD')
                            const selected = selectedDate === dateLabel
                            return (
                              <button
                                key={`${r}-${c}`}
                                ref={(element) => {
                                  if (element) cellRefs.current.set(dateLabel, element)
                                  else cellRefs.current.delete(dateLabel)
                                }}
                                type="button"
                                disabled={value === null}
                                tabIndex={dateLabel === tabStopDate ? 0 : -1}
                                aria-pressed={selected}
                                onClick={() => {
                                  if (value !== null) setPickedDate(dateLabel)
                                }}
                                onFocus={() => setFocusDate(dateLabel)}
                                onKeyDown={(event) => handleCellKeyDown(event, dateLabel)}
                                className={cn(
                                  'focus-visible:ring-ring h-[clamp(20px,3.2vw,36px)] w-full min-w-[12px] rounded-[2px] focus-visible:ring-2 focus-visible:outline-none xl:h-auto',
                                  selected && 'ring-ring ring-2 ring-inset'
                                )}
                                style={heatmapCellStyle(value, maxSpend)}
                                title={
                                  value !== null
                                    ? `${formatCivilMonthDay(dateLabel, locale)}: ${formatMoney(value, displayCurrency, locale)}`
                                    : ''
                                }
                                role="gridcell"
                                aria-label={
                                  value !== null
                                    ? `${dayLabels[r]}, ${dateLabel}: ${formatMoney(value, displayCurrency, locale)}`
                                    : `${dayLabels[r]}: ${t('spendingHeatmap.noData')}`
                                }
                              />
                            )
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <details className="group mt-3 min-w-0">
                  <summary className="text-accent focus-visible:ring-ring inline-flex min-h-11 cursor-pointer list-none items-center gap-1 text-xs font-semibold focus-visible:rounded-md focus-visible:ring-2 focus-visible:outline-none md:min-h-8 [&::-webkit-details-marker]:hidden">
                    {t('spendingHeatmap.dayListToggle')}
                    <ChevronDown
                      aria-hidden="true"
                      className="h-3.5 w-3.5 transition-transform group-open:rotate-180"
                    />
                  </summary>
                  <ul
                    className="mt-2 max-h-72 min-w-0 overflow-y-auto"
                    aria-label={t('spendingHeatmap.dayList')}
                  >
                    {rangeDays.map((day) => (
                      <li key={day.date}>
                        <button
                          type="button"
                          aria-pressed={selectedDate === day.date}
                          onClick={() => setPickedDate(day.date)}
                          className={cn(
                            'focus-visible:ring-ring flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-2 text-left text-sm focus-visible:ring-2 focus-visible:outline-none',
                            selectedDate === day.date && 'bg-muted'
                          )}
                          aria-label={`${t('spendingHeatmap.dayList')} ${day.date}: ${formatMoney(day.amount, displayCurrency, locale)}`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="h-2.5 w-2.5 shrink-0 rounded-sm"
                              style={heatmapCellStyle(day.amount, maxSpend)}
                            />
                            <span className="truncate tabular-nums">{day.date}</span>
                          </span>
                          <span className="shrink-0 overflow-x-auto whitespace-nowrap tabular-nums">
                            {formatMoney(day.amount, displayCurrency, locale)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              </>
            )}
          </NativePanel>

          {hasDays ? (
            // From xl the pane takes the calendar's height and scrolls its own list.
            <NativePanel
              aria-labelledby={dayHeadingId}
              className="flex min-w-0 flex-col p-4 sm:p-5 xl:h-0 xl:min-h-full"
            >
              <h3 id={dayHeadingId} className="text-sm font-semibold">
                {selectedDate
                  ? formatTransactionDate(selectedDate, locale, 'medium')
                  : t('spendingHeatmap.dayDetail')}
              </h3>
              {!selectedDate ? (
                <p className="text-muted-foreground mt-2 text-sm">
                  {t('spendingHeatmap.selectDay')}
                </p>
              ) : selectedDayTransactions.length === 0 ? (
                <p className="text-muted-foreground mt-2 text-sm">
                  {t('spendingHeatmap.noDayExpenses')}
                </p>
              ) : (
                <>
                  <ul className="mt-3 min-h-0 flex-1 space-y-2 overflow-y-auto">
                    {selectedDayTransactions.map((tx) => (
                      <li key={tx.id} className="flex items-start justify-between gap-3 text-sm">
                        <div className="min-w-0">
                          <p className="truncate font-medium">
                            {tx.description || categoryLabel(tx.category_id, tx.category_name)}
                          </p>
                          <p className="text-muted-foreground truncate text-xs">
                            {categoryLabel(tx.category_id, tx.category_name)}
                          </p>
                        </div>
                        <span className="shrink-0 tabular-nums">
                          {formatMoney(tx.convertedAmount, displayCurrency, locale)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <Link
                    to={buildTransactionsHref({
                      type: 'expense',
                      dateFrom: selectedDate,
                      dateTo: selectedDate,
                    })}
                    className="text-accent mt-2 inline-flex min-h-11 items-center self-start text-xs font-semibold"
                  >
                    {t('spendingHeatmap.openDay')}
                  </Link>
                </>
              )}
            </NativePanel>
          ) : null}
        </div>
      )}

      <MetricStrip>
        <MetricItem
          label={t('spendingHeatmap.totalSpending')}
          value={
            totalsUnavailable
              ? '—'
              : formatMoney(aggregation?.totalSpent ?? 0, displayCurrency, locale)
          }
        />
        <MetricItem
          label={t('spendingHeatmap.activeDays')}
          value={totalsUnavailable ? '—' : String(stats?.activeDays ?? 0)}
          detail={
            rangeDays.length > 0
              ? t('spendingHeatmap.ofDays', { count: rangeDays.length })
              : undefined
          }
        />
        <MetricItem
          label={t('spendingHeatmap.highestDay')}
          value={stats?.highestDate ?? '—'}
          detail={
            totalsUnavailable || !stats
              ? undefined
              : formatMoney(stats.highestAmount, displayCurrency, locale)
          }
        />
        <MetricItem
          label={t('spendingHeatmap.avgDaily')}
          value={
            totalsUnavailable || !stats
              ? '—'
              : formatMoney(Math.round(stats.avgDaily), displayCurrency, locale)
          }
          detail={t('spendingHeatmap.lastNDays', { count: dayCount })}
        />
        <MetricItem
          label={t('spendingHeatmap.mostActive')}
          value={stats?.mostActiveDay ?? '—'}
          detail={t('spendingHeatmap.dayOfWeek')}
        />
      </MetricStrip>

      {categoryTotals.length > 0 && !totalsUnavailable && (
        <NativePanel className="min-w-0 space-y-3 p-4 sm:p-5">
          <h3 className="text-sm font-semibold">{t('spendingHeatmap.topCategories')}</h3>
          <div className="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-2 2xl:grid-cols-3">
            {categoryTotals.slice(0, 6).map((cat) => {
              const percent = catMax > 0 ? (cat.total / catMax) * 100 : 0
              const name = categoryLabel(cat.categoryId, cat.name)
              const content = (
                <>
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <div
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: cat.color }}
                      />
                      <span className="truncate text-sm" title={name}>
                        {name}
                      </span>
                    </div>
                    <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                      {formatMoney(cat.total, displayCurrency, locale)}
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label={t('spendingHeatmap.categoryShare', { name })}
                    aria-valuenow={Math.round(percent)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="bg-muted h-1 overflow-hidden rounded-full"
                  >
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(100, Math.max(0, percent))}%`,
                        backgroundColor: cat.color || 'var(--color-chart-3)',
                      }}
                    />
                  </div>
                </>
              )
              // Only a category that still exists can narrow the transaction list. "No category"
              // and a deleted one have nothing to filter on, so a link would open every expense.
              return cat.kind === 'named' ? (
                <Link
                  key={cat.categoryId}
                  to={buildTransactionsHref({
                    type: 'expense',
                    categoryId: cat.categoryId,
                    dateFrom: start,
                    dateTo: end,
                  })}
                  className="hover:bg-muted focus-visible:ring-ring min-w-0 space-y-2 rounded-lg p-3 focus-visible:ring-2 focus-visible:outline-none"
                >
                  {content}
                </Link>
              ) : (
                <div
                  key={cat.categoryId ?? 'uncategorized'}
                  className="min-w-0 space-y-2 rounded-lg p-3"
                >
                  {content}
                </div>
              )
            })}
          </div>
        </NativePanel>
      )}
    </>
  )
}

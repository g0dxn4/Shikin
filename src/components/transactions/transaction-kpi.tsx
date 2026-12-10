import { useTranslation } from 'react-i18next'
import dayjs from 'dayjs'
import { KpiChart, KpiDeltaChip, type KpiTab } from '@/components/charts/kpi-chart'
import {
  chooseKpiCurrency,
  type KpiCurrencySeries,
  type KpiFigure,
  type KpiSeries,
} from '@/components/charts/kpi-chart-model'
import { useTransactionDailyTotals } from '@/hooks/use-transaction-daily-totals'
import { usePageReady } from '@/hooks/use-page-ready'
import {
  previousTransactionDateBounds,
  type TransactionDatePreset,
} from '@/lib/transaction-date-presets'
import type {
  NativeSum,
  TransactionDailyTotals,
  TransactionPageRequest,
  TransactionPageResult,
} from '@/lib/transaction-query'
import { useCurrencyStore } from '@/stores/currency-store'
import { dateTimeFormat, formatLocale } from '@/lib/format-locale'

type MoneySeries = TransactionDailyTotals['spending']
/** What the series read exposes to this module. */
interface DailyTotalsRead {
  data: TransactionDailyTotals | null
  error: string | null
}

export type TransactionTotalsState = 'loading' | 'ready' | 'unavailable'

interface TransactionKpiProps {
  /** Figures for the whole filtered scope, from the page read. */
  result: Pick<TransactionPageResult, 'total' | 'money'>
  state: TransactionTotalsState
  /** The figures shown belong to a read being replaced (another filter, or a re-read). */
  refreshing: boolean
  /** The settled read's scope; paging and sorting are ignored by the series. */
  request: TransactionPageRequest
  /** Only a bounded preset has a previous period to compare. */
  preset: TransactionDatePreset
  /** Settled pending count for the scope, or null when unknown. */
  pending: number | null
}

/** Last covered day: the period's end, but never past today unless records are dated later. */
function seriesWindow(
  request: TransactionPageRequest,
  data: TransactionDailyTotals | null,
  today: string
): { start: string; end: string } | undefined {
  if (!request.dateFrom) return undefined
  let last = request.dateFrom
  if (data) {
    const series = [data.spending, data.income].flatMap((money) =>
      money.complete ? money.byCurrency.map((entry) => entry.points) : []
    )
    for (const points of [...series, data.matching]) {
      const point = points[points.length - 1]
      if (point && point.date > last) last = point.date
    }
  }
  const covered = today > last ? today : last
  const end = request.dateTo && request.dateTo < covered ? request.dateTo : covered
  return end < request.dateFrom ? undefined : { start: request.dateFrom, end }
}

function moneyFigure(
  sum: NativeSum,
  state: TransactionTotalsState,
  incompleteReason: (reason: Extract<NativeSum, { complete: false }>['reason']) => string
): KpiFigure {
  if (state === 'loading') return { status: 'loading' }
  if (state === 'unavailable') return { status: 'unavailable' }
  if (!sum.complete) return { status: 'incomplete', reason: incompleteReason(sum.reason) }
  return sum.amounts.length === 0 ? { status: 'none' } : { status: 'amounts', amounts: sum.amounts }
}

/** The read's state; data already on screen stays while the same scope refreshes, never after a failed read. */
function seriesState(
  read: DailyTotalsRead,
  money: MoneySeries | null,
  incompleteReason: (reason: Extract<MoneySeries, { complete: false }>['reason']) => string
): KpiSeries['state'] {
  if (read.error) return { status: 'unavailable' }
  if (!read.data) return { status: 'loading' }
  if (money && !money.complete)
    return { status: 'incomplete', reason: incompleteReason(money.reason) }
  return { status: 'ready' }
}

function formatPeriod(from: string, to: string, locale: string): string {
  const start = dayjs(from).toDate()
  const end = dayjs(to).toDate()
  const sameYear = start.getFullYear() === end.getFullYear()
  const format = dateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    year: sameYear && start.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  })
  return from === to ? format.format(start) : format.formatRange(start, end)
}

function seriesTotal(series: MoneySeries | undefined, currency: string): number | null {
  if (!series?.complete) return null
  const entry = series.byCurrency.find((candidate) => candidate.currency === currency)
  return entry ? entry.points.reduce((total, point) => total + point.value, 0) : 0
}

/**
 * Spending, Income and Matching for the whole filtered scope, joined to one dated chart.
 * Unlike currencies stay separate; the previous period appears only for a bounded preset when
 * both periods are complete in the plotted currency.
 */
export function TransactionKpi({
  result,
  state,
  refreshing,
  request,
  preset,
  pending,
}: TransactionKpiProps) {
  const { t, i18n } = useTranslation('transactions')
  const locale = formatLocale(i18n)
  const mainCurrency = useCurrencyStore((store) => store.mainCurrency)
  const today = dayjs().format('YYYY-MM-DD')

  const current = useTransactionDailyTotals(request)
  const previousBounds = previousTransactionDateBounds(preset)
  const previous = useTransactionDailyTotals(
    { ...request, dateFrom: previousBounds?.dateFrom, dateTo: previousBounds?.dateTo },
    previousBounds !== null
  )

  const data = current.data
  // Old figures and series stay, dimmed, until every read behind them has settled.
  const updating = refreshing || current.isLoading || previous.isLoading
  // A newly opened page appears once its first figures are read, not as empty tiles.
  usePageReady(
    (!current.isLoading || current.data !== null) && (!previous.isLoading || previous.data !== null)
  )
  const window = seriesWindow(current.dataScope ?? request, data, today)
  const comparable =
    window !== undefined &&
    previousBounds !== null &&
    data !== null &&
    previous.data !== null &&
    previous.data.granularity === data.granularity
      ? { bounds: previousBounds, data: previous.data }
      : null

  const incompleteReason = (reason: 'currency' | 'allocation' | 'overflow') =>
    t(`totals.incompleteReason.${reason}`)

  const moneySeries = (key: 'spending' | 'income'): KpiSeries => {
    const money = data?.[key] ?? null
    const previousMoney = comparable?.data[key]
    const byCurrency: KpiCurrencySeries[] = money?.complete
      ? money.byCurrency.map((entry) => {
          const prior = previousMoney?.complete
            ? previousMoney.byCurrency.find((candidate) => candidate.currency === entry.currency)
            : undefined
          return prior && comparable
            ? {
                ...entry,
                previous: {
                  start: comparable.bounds.dateFrom,
                  end: comparable.bounds.dateTo,
                  points: prior.points,
                },
              }
            : entry
        })
      : []
    return {
      shape: 'cumulative',
      unit: 'money',
      state: seriesState(current, money, incompleteReason),
      granularity: data?.granularity,
      window,
      byCurrency,
      caption: t(`totals.chart.${key}`),
      emptyText: t(`totals.chart.${key}Empty`),
    }
  }

  // "6% less than Oct 1–29" for the main (or first) spending currency, when both periods are
  // complete in it and the previous one recorded any spending.
  let delta: string | null = null
  const spending = result.money.spending
  if (
    state === 'ready' &&
    !updating &&
    spending.complete &&
    comparable &&
    data?.spending.complete
  ) {
    const currency = chooseKpiCurrency(
      spending.amounts.map((amount) => amount.currency),
      mainCurrency
    )
    const now = spending.amounts.find((amount) => amount.currency === currency)?.centavos
    const before = currency ? seriesTotal(comparable.data.spending, currency) : null
    if (currency && now !== undefined && before) {
      const percent = Math.round((Math.abs(now - before) / before) * 100)
      const range = formatPeriod(comparable.bounds.dateFrom, comparable.bounds.dateTo, locale)
      const phrase =
        percent === 0
          ? t('totals.delta.same', { range })
          : t(now < before ? 'totals.delta.less' : 'totals.delta.more', { percent, range })
      delta = spending.amounts.length > 1 ? `${currency} · ${phrase}` : phrase
    }
  }

  const tabs: KpiTab[] = [
    {
      id: 'spending',
      label: t('totals.spending'),
      figure: moneyFigure(spending, state, incompleteReason),
      detail: delta ? <KpiDeltaChip>{delta}</KpiDeltaChip> : undefined,
      series: moneySeries('spending'),
      refreshing: updating,
    },
    {
      id: 'income',
      label: t('totals.income'),
      tone: 'income',
      figure: moneyFigure(result.money.income, state, incompleteReason),
      series: moneySeries('income'),
      refreshing: updating,
    },
    {
      id: 'matching',
      label: t('totals.matching'),
      figure:
        state === 'ready'
          ? {
              status: 'count',
              n: result.total,
              text: t('totals.countUnit', { count: result.total }),
            }
          : state === 'loading'
            ? { status: 'loading' }
            : { status: 'unavailable' },
      detail:
        state === 'ready' && pending ? t('totals.pendingDetail', { count: pending }) : undefined,
      series: {
        shape: 'bars',
        unit: 'count',
        state: seriesState(current, null, incompleteReason),
        granularity: data?.granularity,
        window,
        byCurrency: data ? [{ currency: null, points: data.matching }] : [],
        caption: t(
          data?.granularity === 'month' ? 'totals.chart.matchingMonth' : 'totals.chart.matching'
        ),
        emptyText: t('totals.chart.matchingEmpty'),
      },
      refreshing: updating,
    },
  ]

  const incomplete = (['spending', 'income'] as const)
    .map((key) => {
      const sum = result.money[key]
      return state === 'ready' && !sum.complete ? `${key}:${sum.reason}` : null
    })
    .filter(Boolean)
    .join(' ')

  return (
    <div
      data-totals-modules=""
      data-totals-count={state === 'ready' && !refreshing ? result.total : undefined}
      data-totals-incomplete={incomplete || undefined}
      className="min-w-0"
    >
      <KpiChart label={t('totals.label')} tabs={tabs} preferredCurrency={mainCurrency} />
    </div>
  )
}

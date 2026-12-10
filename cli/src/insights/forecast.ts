import {
  FORECAST_SUBSCRIPTIONS_SQL,
  subscriptionDailyRateCentavos,
  type SubscriptionEstimateCycle,
} from '@shikin/finance-core'
import {
  dayjs,
  query,
  readSubscriptionEstimate,
  uniqueCurrencies,
  buildCashFlowForecast,
  INVALID_SUBSCRIPTION_ESTIMATE,
} from './shared.js'
import { readCurrentAmounts } from '../dated-read.js'
import {
  REPORTED_CASH_FLOW_SQL,
  reportingReadFailure,
  readConvertedCashFlow,
} from '../reporting-read.js'

const HISTORY_DAYS = 90

export async function generateCashFlowForecastSummary(days: number) {
  const boundedDays = Math.max(1, Math.min(90, Math.round(days)))
  const currentBalances = query<{ currency: string; total: number }>(
    `SELECT UPPER(TRIM(currency)) AS currency, COALESCE(SUM(balance), 0) AS total
     FROM accounts
     WHERE is_archived = 0 AND type IN ('checking', 'savings', 'cash')
     GROUP BY UPPER(TRIM(currency))`
  )

  const now = dayjs()
  const historyStart = now.subtract(HISTORY_DAYS - 1, 'day').format('YYYY-MM-DD')
  const today = now.format('YYYY-MM-DD')
  const failure = reportingReadFailure(historyStart, today)
  if (failure) return { ...failure, forecast: null, forecastsByCurrency: [] }

  const dailyAverages = query<{ currency: string; type: string; avg_daily: number }>(
    `SELECT UPPER(TRIM(t.currency)) AS currency, t.type,
            CAST(SUM(t.amount) AS REAL) / ${HISTORY_DAYS}.0 AS avg_daily
     FROM transactions t
     WHERE t.date >= $1 AND t.date <= $2 AND ${REPORTED_CASH_FLOW_SQL}
     GROUP BY UPPER(TRIM(t.currency)), t.type`,
    [historyStart, today]
  )

  const subscriptions = query<{
    id: string
    currency: string
    amount: number
    billing_cycle: SubscriptionEstimateCycle
  }>(
    `SELECT s.id, s.amount, UPPER(TRIM(s.currency)) AS currency, s.billing_cycle
     FROM ${FORECAST_SUBSCRIPTIONS_SQL}`
  )

  const balances = readCurrentAmounts(
    query<{ id: string; currency: string; amountCentavos: number }>(
      `SELECT id, UPPER(TRIM(currency)) AS currency, balance AS amountCentavos
     FROM accounts WHERE is_archived = 0 AND type IN ('checking', 'savings', 'cash')`
    )
  )
  const realized = readConvertedCashFlow(historyStart, today, balances.toCurrency)
  const plannedSubscriptions = readSubscriptionEstimate(subscriptions)
  const mainComplete =
    balances.complete && realized.success && realized.complete && plannedSubscriptions.complete
  const mainConversion = {
    complete: mainComplete,
    toCurrency: balances.toCurrency,
    asOfDate: today,
    policy: 'planning_estimate_today_with_dated_realized_inputs' as const,
    basis: 'gross_cashflow' as const,
    reason: balances.reason ?? realized.reason ?? plannedSubscriptions.reason,
    balances,
    realized,
    subscriptions: plannedSubscriptions,
    forecast:
      mainComplete && realized.success
        ? buildCashFlowForecast(
            balances.totalCentavos!,
            realized.incomeCentavos! / HISTORY_DAYS,
            realized.expenseCentavos! / HISTORY_DAYS,
            plannedSubscriptions.dailyCostCentavos!,
            boundedDays
          )
        : null,
  }

  const currencies = uniqueCurrencies(currentBalances, dailyAverages, subscriptions)
  const balanceByCurrency = new Map(currentBalances.map((row) => [row.currency, row.total]))
  const averageByCurrency = new Map<string, { income: number; expense: number }>()
  for (const row of dailyAverages) {
    const current = averageByCurrency.get(row.currency) ?? { income: 0, expense: 0 }
    if (row.type === 'expense') current.expense = row.avg_daily
    if (row.type === 'income') current.income = row.avg_daily
    averageByCurrency.set(row.currency, current)
  }
  const subscriptionCostByCurrency = new Map<string, number>()
  const invalidSubscriptionIds: string[] = []
  for (const subscription of subscriptions) {
    let dailyRate: number
    try {
      dailyRate = subscriptionDailyRateCentavos(subscription.amount, subscription.billing_cycle)
    } catch {
      invalidSubscriptionIds.push(subscription.id)
      continue
    }
    subscriptionCostByCurrency.set(
      subscription.currency,
      (subscriptionCostByCurrency.get(subscription.currency) ?? 0) + dailyRate
    )
  }
  // A subscription the rule rejects is an unknown cost, never a zero one. Like the app forecast,
  // which withholds its whole projection, no currency is projected.
  if (invalidSubscriptionIds.length > 0)
    return {
      success: true,
      complete: false,
      reason: INVALID_SUBSCRIPTION_ESTIMATE,
      invalidSubscriptionIds: invalidSubscriptionIds.sort(),
      mainConversion,
      forecast: null,
      forecastsByCurrency: [],
      message: `Forecast unavailable: subscription(s) ${invalidSubscriptionIds.join(', ')} have an invalid stored amount or billing cycle.`,
    }

  if (currencies.length <= 1) {
    // An empty ledger has no currency rows: project zeros instead of inventing a currency label.
    const currency = currencies[0] ?? null
    const current = currency === null ? undefined : averageByCurrency.get(currency)
    const forecast = buildCashFlowForecast(
      currency === null ? 0 : (balanceByCurrency.get(currency) ?? 0),
      current?.income ?? 0,
      current?.expense ?? 0,
      currency === null ? 0 : (subscriptionCostByCurrency.get(currency) ?? 0),
      boundedDays
    )

    return {
      success: true,
      mainConversion,
      forecast,
      message:
        forecast.dangerDates.length > 0
          ? `Projected balance turns negative within ${boundedDays} days.`
          : `Generated ${boundedDays}-day cash-flow forecast.`,
    }
  }

  const forecastsByCurrency = currencies.map((currency) => {
    const current = averageByCurrency.get(currency) ?? { income: 0, expense: 0 }
    return {
      currency,
      ...buildCashFlowForecast(
        balanceByCurrency.get(currency) ?? 0,
        current.income,
        current.expense,
        subscriptionCostByCurrency.get(currency) ?? 0,
        boundedDays
      ),
    }
  })
  const currenciesWithDanger = forecastsByCurrency
    .filter((forecast) => forecast.dangerDates.length > 0)
    .map((forecast) => forecast.currency)

  const combinedProjectionNote = mainConversion.complete
    ? `The combined ${mainConversion.toCurrency} projection in mainConversion uses saved dated rates.`
    : `The combined ${mainConversion.toCurrency ?? 'main-currency'} projection in mainConversion is incomplete (${mainConversion.reason ?? 'missing evidence'}).`

  return {
    success: true,
    mainConversion,
    forecast: null,
    forecastsByCurrency,
    message:
      (currenciesWithDanger.length > 0
        ? `Projected balances turn negative within ${boundedDays} days for ${currenciesWithDanger.join(', ')}.`
        : `Generated ${boundedDays}-day cash-flow forecast across ${forecastsByCurrency.length} currencies.`) +
      ` See forecastsByCurrency for per-currency projections, which apply no FX conversion. ${combinedProjectionNote}`,
  }
}

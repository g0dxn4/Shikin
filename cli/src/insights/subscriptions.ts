import type { SubscriptionEstimateCycle } from '@shikin/finance-core'
import {
  query,
  readSubscriptionEstimate,
  toDisplayAmount,
  summarizeCurrencyTotals,
  subscriptionEquivalentAmounts,
  subscriptionTotalAmounts,
  type SubscriptionRow,
} from './shared.js'
import { UNCATEGORIZED } from '../tools/shared.js'

const INCOMPLETE_TOTALS_MESSAGE =
  'Some totals are unavailable because a subscription has an invalid stored amount or billing cycle; see totalsByCurrency.'

/** Known totals first, largest first; an unknown (null) total sorts last. */
function byCurrencyThenMonthlyTotal(
  a: { currency: string; monthlyTotal: number | null },
  b: { currency: string; monthlyTotal: number | null }
) {
  return a.currency.localeCompare(b.currency) || (b.monthlyTotal ?? -1) - (a.monthlyTotal ?? -1)
}

export async function listSubscriptionsSummary(activeOnly: boolean) {
  const rows = query<SubscriptionRow>(
    `SELECT s.id, s.name, s.amount, s.currency, s.billing_cycle, s.next_billing_date, s.is_active,
            c.name AS category_name, a.name AS account_name
     FROM subscriptions s
     LEFT JOIN categories c ON s.category_id = c.id
     LEFT JOIN accounts a ON s.account_id = a.id
     ${activeOnly ? 'WHERE s.is_active = 1' : ''}
     ORDER BY s.next_billing_date ASC, s.name ASC`
  )

  const subscriptions = rows.map((row) => ({
    id: row.id,
    name: row.name,
    amount: toDisplayAmount(row.amount),
    currency: row.currency,
    billingCycle: row.billing_cycle,
    nextBillingDate: row.next_billing_date,
    isActive: row.is_active === 1,
    category: row.category_name ?? UNCATEGORIZED,
    account: row.account_name,
    ...subscriptionEquivalentAmounts(row),
  }))
  // Cancelled subscriptions are listed but never enter a total.
  const activeRows = rows.filter((row) => row.is_active === 1)
  const currencyTotals = summarizeCurrencyTotals(activeRows)
  const inactiveCount = rows.length - activeRows.length
  const countLabel =
    inactiveCount > 0
      ? `${rows.length} subscription(s) (${activeRows.length} active)`
      : `${rows.length} subscription(s)`

  return {
    success: true,
    mainConversion: readSubscriptionEstimate(activeRows),
    subscriptions,
    summary: {
      count: subscriptions.length,
      activeCount: activeRows.length,
      inactiveCount,
      monthlyTotal: currencyTotals.monthlyTotal,
      yearlyTotal: currencyTotals.yearlyTotal,
      totalsByCurrency: currencyTotals.totalsByCurrency,
    },
    message:
      subscriptions.length === 0
        ? 'No subscriptions found.'
        : activeRows.length === 0
          ? `${countLabel}; cancelled subscriptions are not counted in totals.`
          : !currencyTotals.complete
            ? `${countLabel}. ${INCOMPLETE_TOTALS_MESSAGE}`
            : currencyTotals.isSingleCurrency &&
                currencyTotals.monthlyTotal !== null &&
                currencyTotals.yearlyTotal !== null
              ? `${countLabel}, about ${currencyTotals.singleCurrency} ${currencyTotals.monthlyTotal.toFixed(2)} per month and ${currencyTotals.singleCurrency} ${currencyTotals.yearlyTotal.toFixed(2)} per year.`
              : `${countLabel} across ${currencyTotals.totalsByCurrency.length} currencies. See totalsByCurrency for exact monthly and yearly breakdowns.`,
  }
}

export async function getSubscriptionSpendingSummary() {
  const rows = query<SubscriptionRow>(
    `SELECT s.id, s.name, s.amount, s.currency, s.billing_cycle, s.next_billing_date, s.is_active,
            c.name AS category_name, a.name AS account_name
     FROM subscriptions s
     LEFT JOIN categories c ON s.category_id = c.id
     LEFT JOIN accounts a ON s.account_id = a.id
     WHERE s.is_active = 1
     ORDER BY s.name ASC`
  )

  const categoryGroups = new Map<string, { currency: string; rows: SubscriptionRow[] }>()
  const cycleGroups = new Map<
    string,
    { currency: string; billingCycle: SubscriptionEstimateCycle; rows: SubscriptionRow[] }
  >()

  for (const row of rows) {
    const category = row.category_name ?? UNCATEGORIZED
    const categoryKey = `${row.currency}:${category}`
    const cycleKey = `${row.currency}:${row.billing_cycle}`

    const categoryGroup = categoryGroups.get(categoryKey) ?? { currency: row.currency, rows: [] }
    categoryGroup.rows.push(row)
    categoryGroups.set(categoryKey, categoryGroup)

    const cycleGroup = cycleGroups.get(cycleKey) ?? {
      currency: row.currency,
      billingCycle: row.billing_cycle,
      rows: [],
    }
    cycleGroup.rows.push(row)
    cycleGroups.set(cycleKey, cycleGroup)
  }

  const categories = [...categoryGroups.entries()]
    .map(([key, group]) => ({
      category: key.split(':').slice(1).join(':'),
      currency: group.currency,
      count: group.rows.length,
      ...subscriptionTotalAmounts(group.rows),
    }))
    .sort(byCurrencyThenMonthlyTotal)

  const billingCycles = [...cycleGroups.values()]
    .map((group) => ({
      currency: group.currency,
      billingCycle: group.billingCycle,
      count: group.rows.length,
      monthlyTotal: subscriptionTotalAmounts(group.rows).monthlyTotal,
    }))
    .sort(byCurrencyThenMonthlyTotal)

  const currencyTotals = summarizeCurrencyTotals(rows)

  return {
    success: true,
    mainConversion: readSubscriptionEstimate(rows),
    categories,
    billingCycles,
    summary: {
      activeSubscriptions: rows.length,
      monthlyTotal: currencyTotals.monthlyTotal,
      yearlyTotal: currencyTotals.yearlyTotal,
      totalsByCurrency: currencyTotals.totalsByCurrency,
    },
    message:
      rows.length === 0
        ? 'No active subscriptions found.'
        : !currencyTotals.complete
          ? `${rows.length} active subscription(s). ${INCOMPLETE_TOTALS_MESSAGE}`
          : currencyTotals.isSingleCurrency && currencyTotals.monthlyTotal !== null
            ? `${rows.length} active subscription(s), costing about ${currencyTotals.singleCurrency} ${currencyTotals.monthlyTotal.toFixed(2)} per month.`
            : `${rows.length} active subscription(s) across ${currencyTotals.totalsByCurrency.length} currencies. See totalsByCurrency for exact totals.`,
  }
}

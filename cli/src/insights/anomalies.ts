import {
  dayjs,
  query,
  generateId,
  formatMoney,
  toDisplayAmount,
  calculateStdDev,
  type AnomalyType,
  type AnomalyTransactionRow,
  type AnomalySeverity,
} from './shared.js'
import { CATEGORY_LABEL_SQL } from '../tools/shared.js'
import {
  REPORTED_CASH_FLOW_SQL,
  reportingReadFailure,
  readConvertedCashFlow,
  readNativeCategorySpend,
} from '../reporting-read.js'

export async function detectSpendingAnomaliesSummary(largeTransactionThreshold: number) {
  const thresholdCentavos = Math.round(largeTransactionThreshold * 100)
  const now = dayjs()
  const today = now.format('YYYY-MM-DD')
  const historyStart = now.subtract(90, 'day').format('YYYY-MM-DD')
  const recentWindowStart = now.subtract(30, 'day').format('YYYY-MM-DD')
  const weekStart = now.subtract(7, 'day').format('YYYY-MM-DD')
  const currentMonthStart = now.startOf('month').format('YYYY-MM-DD')
  const historicalStart = now.subtract(3, 'month').startOf('month').format('YYYY-MM-DD')
  const historicalEnd = now.subtract(1, 'month').endOf('month').format('YYYY-MM-DD')
  const validationStart = historicalStart < historyStart ? historicalStart : historyStart
  const projectionFactor = now.daysInMonth() / now.date()
  const failure = reportingReadFailure(validationStart, today)
  if (failure)
    return {
      ...failure,
      totalAnomalies: 0,
      largeTransactionThresholdCurrencyMode: 'per_transaction_currency' as const,
      bySeverity: { high: 0, medium: 0, low: 0 },
      anomalies: [],
    }
  const ledgerCurrencies = query<{ currency: string }>(
    `SELECT DISTINCT UPPER(TRIM(t.currency)) AS currency
     FROM transactions t
     WHERE t.type = 'expense' AND t.currency IS NOT NULL AND TRIM(t.currency) != ''
       AND t.date >= $1 AND t.date <= $2 AND ${REPORTED_CASH_FLOW_SQL}`,
    [validationStart, today]
  )
  const hasMixedCurrencies = ledgerCurrencies.length > 1
  const anomalies: Array<{
    id: string
    type: AnomalyType
    severity: AnomalySeverity
    title: string
    description: string
    transactionId?: string
    amount?: number
    detectedAt: string
  }> = []

  const recentExpenseRows = query<AnomalyTransactionRow>(
    `SELECT t.id, t.description, t.amount, UPPER(TRIM(t.currency)) AS currency, t.date, t.category_id,
            ${CATEGORY_LABEL_SQL} AS category_name, t.type
     FROM transactions t
     LEFT JOIN categories c ON t.category_id = c.id
     WHERE t.type = 'expense' AND t.date >= $1 AND t.date <= $2
       AND ${REPORTED_CASH_FLOW_SQL}
     ORDER BY t.date DESC`,
    [recentWindowStart, today]
  )

  const checkedDescriptions = new Set<string>()

  for (const row of recentExpenseRows) {
    const descriptionKey = `${row.currency}:${row.description}`
    if (checkedDescriptions.has(descriptionKey)) continue
    checkedDescriptions.add(descriptionKey)

    const history = query<{ amount: number }>(
      `SELECT t.amount FROM transactions t
       WHERE t.description = $1 AND UPPER(TRIM(t.currency)) = $2 AND t.type = 'expense' AND t.date >= $3 AND t.date < $4
         AND ${REPORTED_CASH_FLOW_SQL}`,
      [row.description, row.currency, historyStart, recentWindowStart]
    )

    if (history.length < 3) continue

    const { mean, stdDev } = calculateStdDev(history.map((entry) => entry.amount))
    if (stdDev === 0) continue

    for (const recent of recentExpenseRows.filter(
      (entry) => entry.description === row.description && entry.currency === row.currency
    )) {
      const zScore = (recent.amount - mean) / stdDev
      if (zScore <= 2) continue
      anomalies.push({
        id: generateId(),
        type: 'unusual_amount',
        severity: zScore > 3 ? 'high' : 'medium',
        title: `Unusual charge at ${recent.description}`,
        description: `${formatMoney(recent.amount, recent.currency)} is ${zScore.toFixed(1)} standard deviations above the usual ${formatMoney(Math.round(mean), recent.currency)} for this merchant.`,
        transactionId: recent.id,
        amount: toDisplayAmount(recent.amount),
        detectedAt: new Date().toISOString(),
      })
    }
  }

  const duplicateWindowRows = query<AnomalyTransactionRow>(
    `SELECT t.id, t.description, t.amount, UPPER(TRIM(t.currency)) AS currency, t.date, t.category_id,
            ${CATEGORY_LABEL_SQL} AS category_name, t.type
     FROM transactions t
     LEFT JOIN categories c ON t.category_id = c.id
     WHERE t.type = 'expense' AND t.date >= $1 AND t.date <= $2
       AND ${REPORTED_CASH_FLOW_SQL}
     ORDER BY t.date DESC`,
    [weekStart, today]
  )
  const duplicateGroups = new Map<string, AnomalyTransactionRow[]>()
  for (const row of duplicateWindowRows) {
    const key = `${row.currency}:${row.amount}:${row.description.toLowerCase()}`
    const group = duplicateGroups.get(key) ?? []
    group.push(row)
    duplicateGroups.set(key, group)
  }
  for (const group of duplicateGroups.values()) {
    if (group.length < 2) continue
    for (let index = 0; index < group.length - 1; index += 1) {
      const current = group[index]
      const next = group[index + 1]
      const diffHours = Math.abs(dayjs(current.date).diff(dayjs(next.date), 'hour'))
      if (diffHours > 48) continue
      anomalies.push({
        id: generateId(),
        type: 'duplicate_charge',
        severity: 'medium',
        title: `Possible duplicate: ${current.description}`,
        description: `Two charges of ${formatMoney(current.amount, current.currency)} at ${current.description} landed within ${diffHours} hours.`,
        transactionId: current.id,
        amount: toDisplayAmount(current.amount),
        detectedAt: new Date().toISOString(),
      })
      break
    }
  }

  const currentCategorySpend = readNativeCategorySpend(currentMonthStart, today, 'group_order')
  const historicalCategorySpend = readNativeCategorySpend(
    historicalStart,
    historicalEnd,
    'group_order'
  )
  const averagesByCurrency = new Map<string, Map<string | null, number>>()
  for (const row of historicalCategorySpend) {
    let averagesByCategory = averagesByCurrency.get(row.currency)
    if (!averagesByCategory) {
      averagesByCategory = new Map()
      averagesByCurrency.set(row.currency, averagesByCategory)
    }
    averagesByCategory.set(row.category_id, row.total / 3)
  }
  for (const row of currentCategorySpend) {
    const averageMonthly = averagesByCurrency.get(row.currency)?.get(row.category_id)
    if (!averageMonthly) continue
    const projected = row.total * projectionFactor
    const ratio = projected / averageMonthly
    if (ratio <= 1.5) continue
    anomalies.push({
      id: generateId(),
      type: 'spending_spike',
      severity: ratio > 2 ? 'high' : 'medium',
      title: `${row.category_name} spending spike`,
      description: `Current pace projects ${formatMoney(Math.round(projected), row.currency)} this month, about ${Math.round((ratio - 1) * 100)}% above the recent average.`,
      amount: toDisplayAmount(row.total),
      detectedAt: new Date().toISOString(),
    })
  }

  const recurringAmounts = query<{
    description: string
    currency: string
    amounts: string
    ids: string
  }>(
    `SELECT description, currency, GROUP_CONCAT(amount, ',') AS amounts, GROUP_CONCAT(id, ',') AS ids
     FROM (
       SELECT t.id, t.description, UPPER(TRIM(t.currency)) AS currency, t.amount, t.date
        FROM transactions t
        WHERE t.type = 'expense' AND t.is_recurring = 1 AND t.date >= $1 AND t.date <= $2
          AND ${REPORTED_CASH_FLOW_SQL}
        ORDER BY date ASC
      )
     GROUP BY description, currency
     HAVING COUNT(*) >= 2`,
    [historyStart, today]
  )
  for (const row of recurringAmounts) {
    const amounts = row.amounts.split(',').map(Number)
    const latest = amounts.at(-1)
    const previous = amounts.at(-2)
    if (latest === undefined || previous === undefined || latest === previous || previous <= 0)
      continue
    const changePct = Math.round(((latest - previous) / previous) * 100)
    anomalies.push({
      id: generateId(),
      type: 'subscription_price_change',
      transactionId: row.ids.split(',').at(-1),
      severity: Math.abs(changePct) > 20 ? 'high' : Math.abs(changePct) > 10 ? 'medium' : 'low',
      title: `${row.description} price ${latest > previous ? 'increase' : 'decrease'}`,
      description: `${row.description} changed from ${formatMoney(previous, row.currency)} to ${formatMoney(latest, row.currency)} (${changePct > 0 ? '+' : ''}${changePct}%).`,
      amount: toDisplayAmount(latest),
      detectedAt: new Date().toISOString(),
    })
  }

  const largeTransactions = query<AnomalyTransactionRow>(
    `SELECT t.id, t.description, t.amount, UPPER(TRIM(t.currency)) AS currency, t.date, t.category_id,
            ${CATEGORY_LABEL_SQL} AS category_name, t.type
     FROM transactions t
     LEFT JOIN categories c ON t.category_id = c.id
     WHERE t.type = 'expense' AND t.amount >= $1 AND t.date >= $2 AND t.date <= $3
       AND ${REPORTED_CASH_FLOW_SQL}
     ORDER BY t.currency ASC, t.amount DESC`,
    [thresholdCentavos, weekStart, today]
  )
  for (const row of largeTransactions) {
    anomalies.push({
      id: generateId(),
      type: 'large_transaction',
      severity: row.amount >= thresholdCentavos * 2 ? 'high' : 'medium',
      title: `Large transaction: ${row.description}`,
      description: `${formatMoney(row.amount, row.currency)} expense on ${dayjs(row.date).format('MMM D')}.`,
      transactionId: row.id,
      amount: toDisplayAmount(row.amount),
      detectedAt: new Date().toISOString(),
    })
  }

  const mainConversion = readMainAnomalies(
    thresholdCentavos,
    {
      today,
      validationStart,
      historyStart,
      historicalStart,
      historicalEnd,
      currentMonthStart,
      recentWindowStart,
      weekStart,
      projectionFactor,
    },
    anomalies
  )

  const severityRank: Record<AnomalySeverity, number> = { high: 0, medium: 1, low: 2 }
  anomalies.sort((a, b) => severityRank[a.severity] - severityRank[b.severity])

  return {
    success: true,
    mainConversion,
    totalAnomalies: anomalies.length,
    largeTransactionThresholdCurrencyMode: 'per_transaction_currency' as const,
    bySeverity: {
      high: anomalies.filter((item) => item.severity === 'high').length,
      medium: anomalies.filter((item) => item.severity === 'medium').length,
      low: anomalies.filter((item) => item.severity === 'low').length,
    },
    anomalies,
    message:
      anomalies.length === 0
        ? hasMixedCurrencies
          ? 'No spending anomalies detected. Large-transaction thresholds were evaluated independently within each currency.'
          : 'No spending anomalies detected.'
        : hasMixedCurrencies
          ? `Detected ${anomalies.length} anomaly${anomalies.length === 1 ? '' : 'ies'}. Large-transaction thresholds were evaluated independently within each currency.`
          : `Detected ${anomalies.length} anomaly${anomalies.length === 1 ? '' : 'ies'}.`,
  }
}

/** Detection rules remain gross cash flow. Duplicate/price-change identity remains native:
 * FX changes are not subscription price changes. Main statistical comparisons use dated
 * parent amounts and parent-apportioned category amounts, never nominal currency sums.
 */
function readMainAnomalies(
  thresholdCentavos: number,
  window: {
    today: string
    validationStart: string
    historyStart: string
    historicalStart: string
    historicalEnd: string
    currentMonthStart: string
    recentWindowStart: string
    weekStart: string
    projectionFactor: number
  },
  nativeAnomalies: Array<{
    id: string
    transactionId?: string
    type: AnomalyType
    severity: AnomalySeverity
  }>
) {
  const {
    today,
    validationStart,
    historyStart,
    historicalStart,
    historicalEnd,
    currentMonthStart,
    recentWindowStart,
    weekStart,
    projectionFactor,
  } = window
  const realized = readConvertedCashFlow(validationStart, today, undefined, { expensesOnly: true })
  const current = readConvertedCashFlow(currentMonthStart, today, undefined, { expensesOnly: true })
  const historical = readConvertedCashFlow(historicalStart, historicalEnd, undefined, {
    expensesOnly: true,
  })
  const complete =
    realized.success &&
    realized.complete &&
    current.success &&
    current.complete &&
    historical.success &&
    historical.complete
  const toCurrency = realized.success ? realized.toCurrency : null
  const metadata = query<{
    id: string
    description: string
    date: string
    currency: string
    amount: number
  }>(
    `SELECT t.id, t.description, t.date, UPPER(TRIM(t.currency)) AS currency, t.amount
     FROM transactions t WHERE t.type = 'expense' AND t.date >= $1 AND t.date <= $2 AND ${REPORTED_CASH_FLOW_SQL}`,
    [historyStart, today]
  )
  const converted = new Map(
    realized.success ? realized.conversion.converted.map((row) => [row.id, row]) : []
  )
  const parentRows = metadata.map((row) => ({
    ...row,
    amountCentavos: converted.get(row.id)?.amountCentavos ?? null,
  }))
  const knownAnomalies: Array<{
    type: AnomalyType
    severity: AnomalySeverity
    transactionId?: string
    categoryId?: string | null
    amountCentavos: number
    description: string
  }> = []
  if (toCurrency !== null) {
    const checked = new Set<string>()
    for (const recent of parentRows.filter((row) => row.date >= recentWindowStart)) {
      const key = `${recent.currency}:${recent.description}`
      if (checked.has(key)) continue
      checked.add(key)
      const history = parentRows.filter(
        (row) =>
          row.date < recentWindowStart &&
          row.currency === recent.currency &&
          row.description === recent.description
      )
      // An incomplete sample must not silently produce a mean from only the known rows.
      if (history.length < 3 || history.some((row) => row.amountCentavos === null)) continue
      const { mean, stdDev } = calculateStdDev(history.map((row) => row.amountCentavos!))
      if (stdDev === 0) continue
      for (const row of parentRows.filter(
        (row) =>
          row.date >= recentWindowStart &&
          row.currency === recent.currency &&
          row.description === recent.description
      )) {
        if (row.amountCentavos === null) continue
        const zScore = (row.amountCentavos - mean) / stdDev
        if (zScore <= 2) continue
        knownAnomalies.push({
          type: 'unusual_amount',
          severity: zScore > 3 ? 'high' : 'medium',
          transactionId: row.id,
          amountCentavos: row.amountCentavos,
          description: `${formatMoney(row.amountCentavos, toCurrency)} is ${zScore.toFixed(1)} standard deviations above the dated main-currency mean ${formatMoney(Math.round(mean), toCurrency)}.`,
        })
      }
    }
    if (current.success && historical.success) {
      for (const category of current.categories) {
        const previous = historical.categories.find((row) => row.categoryId === category.categoryId)
        if (!category.complete || !previous?.complete || !previous.expenseCentavos) continue
        const average = previous.expenseCentavos / 3
        const projected = category.expenseCentavos! * projectionFactor
        const ratio = projected / average
        if (ratio <= 1.5) continue
        knownAnomalies.push({
          type: 'spending_spike',
          severity: ratio > 2 ? 'high' : 'medium',
          categoryId: category.categoryId,
          amountCentavos: category.expenseCentavos!,
          description: `Dated main-currency spending pace projects ${formatMoney(Math.round(projected), toCurrency)}, ${Math.round((ratio - 1) * 100)}% above the recent average.`,
        })
      }
    }
    for (const row of parentRows.filter(
      (row) => row.date >= weekStart && row.amount >= thresholdCentavos
    )) {
      if (row.amountCentavos === null) continue
      knownAnomalies.push({
        type: 'large_transaction',
        severity: row.amount >= thresholdCentavos * 2 ? 'high' : 'medium',
        transactionId: row.id,
        amountCentavos: row.amountCentavos,
        description: `Native-currency threshold met; dated main amount ${formatMoney(row.amountCentavos, toCurrency)}.`,
      })
    }
    for (const anomaly of nativeAnomalies.filter(
      (row) => row.type === 'duplicate_charge' || row.type === 'subscription_price_change'
    )) {
      const amount = anomaly.transactionId
        ? converted.get(anomaly.transactionId)?.amountCentavos
        : null
      if (amount === null || amount === undefined) continue
      knownAnomalies.push({
        type: anomaly.type,
        severity: anomaly.severity,
        transactionId: anomaly.transactionId,
        amountCentavos: amount,
        description: 'Native-currency detection; amount presented at its transaction-date rate.',
      })
    }
  }
  return {
    complete,
    toCurrency,
    reason: realized.reason ?? current.reason ?? historical.reason,
    basis: 'gross_cashflow' as const,
    policy: 'transaction_date_parent_then_allocation' as const,
    largeTransactionThresholdCurrencyMode: 'per_transaction_currency' as const,
    realized,
    current,
    historical,
    anomalies: complete ? knownAnomalies : null,
    knownAnomalies,
    nativeDetections: nativeAnomalies.map((row) => ({
      id: row.id,
      transactionId: row.transactionId ?? null,
      conversion: row.transactionId ? (converted.get(row.transactionId) ?? null) : null,
    })),
  }
}

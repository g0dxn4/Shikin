import type {
  ScopedReportAllocation,
  ScopedReportAmounts,
  ScopedReportResult,
} from '@shikin/finance-core'

export type DatedCentavos = { date: string; value: number }
type CurrencySeries = { currency: string; points: DatedCentavos[] }

type AllocationSeries =
  | { complete: true; byCurrency: CurrencySeries[] }
  | { complete: false; reason: 'allocation' | 'overflow' }

/** A dated series uses canonical allocations, never the parent amounts or report display groups. */
export function bucketScopedAllocations(
  allocations: Iterable<ScopedReportAllocation>,
  currencyFor: (allocation: ScopedReportAllocation) => string,
  valueFor: (allocation: ScopedReportAllocation) => number | null
): AllocationSeries {
  const byCurrency = new Map<string, Map<string, bigint>>()
  for (const row of allocations) {
    const amount = valueFor(row)
    if (amount === 0) continue // Unrelated flows do not create zero-valued dates.
    if (amount === null || !Number.isSafeInteger(amount)) {
      return { complete: false, reason: 'allocation' }
    }
    const currency = currencyFor(row)
    let byDate = byCurrency.get(currency)
    if (!byDate) {
      byDate = new Map()
      byCurrency.set(currency, byDate)
    }
    byDate.set(row.date, (byDate.get(row.date) ?? 0n) + BigInt(amount))
  }

  const series: CurrencySeries[] = []
  for (const currency of [...byCurrency.keys()].sort()) {
    const byDate = byCurrency.get(currency)!
    const points: DatedCentavos[] = []
    for (const date of [...byDate.keys()].sort()) {
      const value = Number(byDate.get(date))
      if (!Number.isSafeInteger(value)) return { complete: false, reason: 'overflow' }
      points.push({ date, value })
    }
    series.push({ currency, points })
  }
  return { complete: true, byCurrency: series }
}

type ScopedReportSeries =
  | { complete: false; reason: 'report' | 'allocation' | 'overflow' }
  | {
      complete: true
      basis: 'gross_cashflow'
      spending: CurrencySeries[]
      income: CurrencySeries[]
      net: CurrencySeries[]
    }
  | {
      complete: true
      basis: 'net_consumption'
      consumption: CurrencySeries[]
      earnedIncome: CurrencySeries[]
    }

/** Converted series match `totals`; native series match `nativeTotals` without FX fallback. */
export function scopedReportSeries(
  result: ScopedReportResult,
  mode: 'converted' | 'native' = 'converted'
): ScopedReportSeries {
  if (!result.complete) return { complete: false, reason: 'report' }
  const native = mode === 'native'
  const bucket = (value: (amounts: ScopedReportAmounts) => number | null) =>
    bucketScopedAllocations(
      result.allocations,
      (row) => (native ? row.currency : result.currency),
      (row) => value(native ? row.nativeAmounts : row.amounts)
    )

  if (result.basis === 'gross_cashflow') {
    const spending = bucket((amounts) => amounts.expenseCentavos)
    if (!spending.complete) return spending
    const income = bucket((amounts) => amounts.incomeCentavos)
    if (!income.complete) return income
    const net = bucket(({ incomeCentavos, expenseCentavos }) =>
      incomeCentavos === null || expenseCentavos === null ? null : incomeCentavos - expenseCentavos
    )
    if (!net.complete) return net
    return {
      complete: true,
      basis: result.basis,
      spending: spending.byCurrency,
      income: income.byCurrency,
      net: net.byCurrency,
    }
  }

  const consumption = bucket((amounts) => amounts.consumptionCentavos)
  if (!consumption.complete) return consumption
  const earned = bucket((amounts) => amounts.earnedIncomeCentavos)
  if (!earned.complete) return earned
  return {
    complete: true,
    basis: result.basis,
    consumption: consumption.byCurrency,
    earnedIncome: earned.byCurrency,
  }
}

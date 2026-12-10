import { useEffect, useMemo, useState } from 'react'
import { sumScopedCentavos } from '@shikin/finance-core'
import dayjs from 'dayjs'
import type { BudgetSpendingRead } from '@/lib/budget-dated-read'
import { budgetActualRange, type BudgetRangePreset } from '@/lib/budget-actual-range'
import { useScopedReport } from './use-scoped-report'

/** Without a main currency only native amounts are known: no denomination, no converted total. */
type CategorySpending = Omit<BudgetSpendingRead, 'currency' | 'knownTotalCentavos'> & {
  currency: string | null
  knownTotalCentavos: number | null
}
interface CategoryActual {
  categoryId: string
  spending: CategorySpending
}
/** Unique categories in one canonical actual projection; plans/limits are never spending. */
export function useBudgetRangeSpending(
  categories: readonly { categoryId: string; currency: string }[],
  preset: BudgetRangePreset
) {
  const [today, setToday] = useState(() => dayjs().format('YYYY-MM-DD'))
  useEffect(() => {
    const timer = setInterval(() => setToday(dayjs().format('YYYY-MM-DD')), 60_000)
    return () => clearInterval(timer)
  }, [])
  const range = useMemo(() => budgetActualRange(preset, dayjs(today)), [preset, today])
  const categoryIds = [...new Set(categories.map((c) => c.categoryId))].sort()
  const read = useScopedReport({
    basis: 'gross_cashflow',
    nativeOnly: true,
    scope: { categoryIds },
    groupBy: 'category',
    window: { start: range.start ?? '0001-01-01', end: range.end, asOf: range.end },
  })
  const result = read.data?.result
  const mainCurrency = read.data?.mainCurrency ?? null
  // Missing FX is no gap in the native evidence of a read that converts nothing.
  const issues =
    result && result.basis !== 'recurring_estimate'
      ? mainCurrency
        ? result.budgetUsage.issues
        : result.budgetUsage.issues.filter((issue) => issue.code !== 'fx')
      : []
  const complete = issues.length === 0
  const rows: CategoryActual[] =
    result && result.basis !== 'recurring_estimate'
      ? categoryIds.map((categoryId) => {
          const group = result.groups.find((g) => g.key === categoryId)
          const selected = result.allocations.filter((a) => a.categoryId === categoryId)
          const currencies = [...new Set(selected.map((a) => a.currency))]

          return {
            categoryId,
            spending: {
              complete,
              currency: mainCurrency && result.currency,
              totalCentavos: mainCurrency && complete ? (group?.known.expenseCentavos ?? 0) : null,
              knownTotalCentavos: mainCurrency ? (group?.known.expenseCentavos ?? 0) : null,
              nativeTotals: currencies.map((currency) => ({
                currency,
                amountCentavos: sumScopedCentavos(
                  selected
                    .filter((a) => a.currency === currency)
                    .flatMap((a) =>
                      a.nativeAmounts.expenseCentavos === null
                        ? []
                        : [a.nativeAmounts.expenseCentavos]
                    )
                ),
              })),
              unresolvedIds: issues.flatMap((i) => (i.id ? [i.id] : [])),
              conversions: [],
            },
          }
        })
      : []
  return {
    range,
    rows,
    loading: read.loading,
    error: read.error,
    mainCurrency,
    retry: read.refresh,
    // A read without a target currency has nothing convertible to disclose.
    result: mainCurrency && result && result.basis !== 'recurring_estimate' ? result : null,
    references: read.data,
  }
}

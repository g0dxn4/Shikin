import { useEffect, useMemo, useState } from 'react'
import { sumScopedCentavos } from '@shikin/finance-core'
import dayjs from 'dayjs'
import type { BudgetSpendingRead } from '@/lib/budget-dated-read'
import { budgetActualRange, type BudgetRangePreset } from '@/lib/budget-actual-range'
import {
  readCategoryActuals,
  type NativeScopedEvidence,
  type ScopedRead,
} from '@/lib/scoped-report-read'
import { useScopedRead } from './use-scoped-report'

/** Without a main currency only native amounts are known: no denomination, no converted total. */
type CategorySpending = Omit<BudgetSpendingRead, 'currency' | 'knownTotalCentavos'> & {
  currency: string | null
  knownTotalCentavos: number | null
  /** True when `settings.main_currency` is unset, so every converted figure is unavailable. */
  unconfigured: boolean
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
  const read = useScopedRead(
    {
      scope: { categoryIds },
      window: { start: range.start ?? '0001-01-01', end: range.end, asOf: range.end },
    },
    readCategoryActuals
  )
  const data = read.data
  const rows: CategoryActual[] =
    data?.kind === 'converted'
      ? convertedRows(categoryIds, data.read)
      : data
        ? nativeRows(categoryIds, data.evidence)
        : []
  const mainCurrency = data?.kind === 'converted' ? data.read.mainCurrency : null
  const loaded = data?.kind === 'converted' ? data.read : data
  return {
    range,
    rows,
    loading: read.loading,
    error: read.error,
    mainCurrency,
    retry: read.refresh,
    result:
      data?.kind === 'converted' && data.read.result.basis !== 'recurring_estimate'
        ? data.read.result
        : null,
    references: loaded ? { accounts: loaded.accounts, categories: loaded.categories } : null,
  }
}

function convertedRows(categoryIds: readonly string[], read: ScopedRead): CategoryActual[] {
  const { result } = read
  if (result.basis === 'recurring_estimate') return []
  return categoryIds.map((categoryId) => {
    const group = result.groups.find((g) => g.key === categoryId)
    const selected = result.allocations.filter((a) => a.categoryId === categoryId)
    const currencies = [...new Set(selected.map((a) => a.currency))]
    return {
      categoryId,
      spending: {
        complete: result.budgetUsage.complete,
        currency: result.currency,
        totalCentavos: result.budgetUsage.complete ? (group?.known.expenseCentavos ?? 0) : null,
        knownTotalCentavos: group?.known.expenseCentavos ?? 0,
        unconfigured: false,
        nativeTotals: currencies.map((currency) => ({
          currency,
          amountCentavos: sumScopedCentavos(
            selected
              .filter((a) => a.currency === currency)
              .flatMap((a) =>
                a.nativeAmounts.expenseCentavos === null ? [] : [a.nativeAmounts.expenseCentavos]
              )
          ),
        })),
        unresolvedIds: result.budgetUsage.issues.flatMap((i) => (i.id ? [i.id] : [])),
        conversions: [],
      },
    }
  })
}

function nativeRows(
  categoryIds: readonly string[],
  evidence: NativeScopedEvidence
): CategoryActual[] {
  return categoryIds.map((categoryId) => {
    const selected = evidence.allocations.filter((a) => a.categoryId === categoryId)
    const currencies = [...new Set(selected.map((a) => a.currency))]
    return {
      categoryId,
      spending: {
        complete: evidence.issues.length === 0,
        currency: null,
        totalCentavos: null,
        knownTotalCentavos: null,
        unconfigured: true,
        nativeTotals: currencies.map((currency) => ({
          currency,
          amountCentavos: sumScopedCentavos(
            selected
              .filter((a) => a.currency === currency)
              .flatMap((a) => (a.expenseCentavos === null ? [] : [a.expenseCentavos]))
          ),
        })),
        unresolvedIds: evidence.issues.flatMap((i) => (i.id ? [i.id] : [])),
        conversions: [],
      },
    }
  })
}

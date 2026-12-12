import { useEffect, useState } from 'react'
import { readBudgetMonthlySpending, type BudgetMonthlySpendingRead } from '@/lib/budget-dated-read'
import { getErrorMessage } from '@/lib/errors'
import type { DisplayBudget } from '@/components/budgets/use-budget-display'

const BUDGET_PANE_MONTHS = 6

type MonthlyState =
  | { status: 'loading' }
  | { status: 'ready'; data: BudgetMonthlySpendingRead }
  | { status: 'error'; message: string }

/**
 * Monthly usage for the selected plan through its window end. Re-read whenever the store hands
 * over a new plan object, which happens on every budget refresh, so months are never stale.
 */
export function useBudgetMonthlySpending(
  budget: DisplayBudget,
  describe: readonly string[]
): MonthlyState {
  const [state, setState] = useState<{ budget: DisplayBudget; value: MonthlyState } | null>(null)
  const describeKey = describe.join(',')

  useEffect(() => {
    const window = budget.result?.window
    if (!window?.end) return
    let cancelled = false
    readBudgetMonthlySpending(budget, {
      through: window.end,
      months: BUDGET_PANE_MONTHS,
      timeZone: window.timeZone,
      weekStartsOn: window.weekStartsOn,
      describe: describeKey ? describeKey.split(',') : [],
    }).then(
      (data) => {
        if (!cancelled) setState({ budget, value: { status: 'ready', data } })
      },
      (error: unknown) => {
        if (!cancelled)
          setState({ budget, value: { status: 'error', message: getErrorMessage(error) } })
      }
    )
    return () => {
      cancelled = true
    }
  }, [budget, describeKey])

  if (!budget.result?.window?.end) return { status: 'error', message: 'No budget window' }
  return state?.budget === budget ? state.value : { status: 'loading' }
}

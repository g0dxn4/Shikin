import { useRef, type KeyboardEvent } from 'react'
import {
  budgetsPanelId,
  budgetsTabId,
  budgetsTabs,
  type BudgetsTab,
} from '@/components/budgets/budget-tabs-model'

/**
 * Roving tablist for Budgets / Goals, the same segmented track as Transactions' All / Upcoming.
 * Arrow, Home, and End move selection and focus without wrapping a second widget.
 */
export function BudgetViewTabs({
  label,
  value,
  labels,
  onChange,
}: {
  label: string
  value: BudgetsTab
  labels: Record<BudgetsTab, string>
  onChange: (tab: BudgetsTab) => void
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const selectFromKeyboard = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % budgetsTabs.length
    if (event.key === 'ArrowLeft') nextIndex = (index - 1 + budgetsTabs.length) % budgetsTabs.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = budgetsTabs.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    onChange(budgetsTabs[nextIndex])
    tabRefs.current[nextIndex]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      className="native-segmented grid min-w-0 basis-full grid-cols-2 sm:inline-flex sm:shrink-0 sm:basis-auto"
    >
      {budgetsTabs.map((tab, index) => {
        const selected = value === tab
        return (
          <button
            key={tab}
            ref={(element) => {
              tabRefs.current[index] = element
            }}
            id={budgetsTabId(tab)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={budgetsPanelId(tab)}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab)}
            onKeyDown={(event) => selectFromKeyboard(event, index)}
            className="h-11 min-h-11 min-w-0 truncate px-2 sm:px-4 md:h-8 md:min-h-8"
          >
            {labels[tab]}
          </button>
        )
      })}
    </div>
  )
}

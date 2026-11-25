import { useRef, type KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'
import type { TransactionsTab } from '@/lib/transaction-list-location'

const transactionTabs = ['all', 'upcoming'] as const satisfies readonly TransactionsTab[]

/**
 * Roving tablist for All / Upcoming. Arrow, Home, and End match the Overview tabs: they move
 * selection and focus, and do not wrap a second widget.
 */
export function TransactionViewTabs({
  label,
  value,
  labels,
  onChange,
}: {
  label: string
  value: TransactionsTab
  labels: Record<TransactionsTab, string>
  onChange: (tab: TransactionsTab) => void
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const selectFromKeyboard = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % transactionTabs.length
    if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + transactionTabs.length) % transactionTabs.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = transactionTabs.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    onChange(transactionTabs[nextIndex])
    tabRefs.current[nextIndex]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      className="border-border bg-muted grid min-w-0 flex-1 grid-cols-2 gap-0.5 rounded-lg border p-0.5 sm:inline-flex sm:flex-none"
    >
      {transactionTabs.map((tab, index) => {
        const selected = value === tab
        return (
          <button
            key={tab}
            ref={(element) => {
              tabRefs.current[index] = element
            }}
            id={`transactions-${tab}-tab`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`transactions-${tab}-panel`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab)}
            onKeyDown={(event) => selectFromKeyboard(event, index)}
            className={cn(
              'focus-visible:ring-ring h-11 min-h-11 min-w-0 truncate rounded-md px-2 text-center text-sm font-medium focus-visible:ring-2 focus-visible:outline-none sm:px-4 md:h-8 md:min-h-8',
              selected
                ? 'bg-surface text-foreground shadow-sm'
                : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
            )}
          >
            {labels[tab]}
          </button>
        )
      })}
    </div>
  )
}

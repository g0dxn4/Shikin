import { useRef, type KeyboardEvent } from 'react'
import {
  REPORTS_TABS,
  reportsPanelId,
  reportsTabId,
  type ReportsTab,
} from '@/components/reports/reports-tab-location'

/**
 * Roving tablist for Overview / Net worth / Heatmap, matching the Transactions All / Upcoming
 * tabs: Arrow, Home, and End move selection and focus without wrapping a second widget.
 */
export function ReportsTabs({
  label,
  value,
  labels,
  onChange,
}: {
  label: string
  value: ReportsTab
  labels: Record<ReportsTab, string>
  onChange: (tab: ReportsTab) => void
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const selectFromKeyboard = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % REPORTS_TABS.length
    if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + REPORTS_TABS.length) % REPORTS_TABS.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = REPORTS_TABS.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    onChange(REPORTS_TABS[nextIndex])
    tabRefs.current[nextIndex]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      className="native-segmented grid min-w-0 flex-1 grid-cols-3 sm:inline-flex sm:flex-none"
    >
      {REPORTS_TABS.map((tab, index) => {
        const selected = value === tab
        return (
          <button
            key={tab}
            ref={(element) => {
              tabRefs.current[index] = element
            }}
            id={reportsTabId(tab)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={reportsPanelId(tab)}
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

import { useEffect, useId, useMemo, useState } from 'react'
import { useLocation } from 'react-router'
import dayjs from 'dayjs'
import { useCivilDay } from '@/hooks/use-civil-day'
import { useUpcomingSchedule } from '@/hooks/use-upcoming-schedule'
import { useRecurringStore } from '@/stores/recurring-store'
import { UpcomingDue } from './upcoming-due'
import { UpcomingRules } from './upcoming-rules'

/** Thirty days including today. */
const WINDOW_DAYS = 30

export function Upcoming() {
  // Follows the calendar: left open past midnight, "today" and the window move with it.
  const today = useCivilDay()
  const end = dayjs(today)
    .add(WINDOW_DAYS - 1, 'day')
    .format('YYYY-MM-DD')
  const schedule = useUpcomingSchedule(today, end)
  const rules = useRecurringStore((state) => state.rules)
  const rulesLoading = useRecurringStore((state) => state.isLoading)
  const rulesError = useRecurringStore((state) => state.fetchError)
  const fetchRules = useRecurringStore((state) => state.fetch)
  const [rulesAttempt, setRulesAttempt] = useState(0)
  const rulesById = useMemo(() => new Map(rules.map((rule) => [rule.id, rule])), [rules])
  const repeatingHeadingId = useId()
  const { hash } = useLocation()

  // The rule list is the store's; the schedule beside it reads its own rules in one go.
  useEffect(() => {
    void fetchRules().catch(() => {})
  }, [fetchRules, rulesAttempt])

  useEffect(() => {
    if (hash !== '#repeating') return
    const heading = document.getElementById(repeatingHeadingId)
    heading?.scrollIntoView?.({ block: 'start' })
    heading?.focus({ preventScroll: true })
  }, [hash, repeatingHeadingId])

  return (
    // From `xl` one full-height row: both panels share its top and bottom edges.
    <div className="grid min-w-0 gap-3 xl:h-full xl:min-h-0 xl:grid-cols-2 xl:grid-rows-[minmax(0,1fr)] xl:items-stretch">
      <UpcomingDue
        schedule={schedule.data}
        loading={schedule.loading}
        refreshing={schedule.refreshing}
        error={schedule.error}
        onRetry={schedule.retry}
        today={today}
        end={end}
        rulesById={rulesById}
      />
      <UpcomingRules
        rules={rules}
        loading={rules.length === 0 && !rulesError && (rulesLoading || schedule.loading)}
        error={rulesError}
        onRetry={() => {
          setRulesAttempt((value) => value + 1)
          schedule.retry()
        }}
        today={today}
        headingId={repeatingHeadingId}
      />
    </div>
  )
}

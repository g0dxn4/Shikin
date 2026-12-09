import { useCallback, useEffect, useRef, useState } from 'react'
import { getErrorMessage } from '@/lib/errors'
import { TRANSACTION_PAGE_INVALIDATION_EVENT } from '@/lib/transaction-query-events'
import type { UpcomingSchedule } from '@shikin/finance-core'
import { readUpcomingSchedule } from '@/lib/upcoming-schedule'
import { useRecurringStore } from '@/stores/recurring-store'

interface ScheduleResult {
  key: string
  data: UpcomingSchedule | null
  error: string | null
}

export interface UpcomingScheduleState {
  data: UpcomingSchedule | null
  loading: boolean
  error: string | null
  retry: () => void
}

/**
 * The one schedule source for Upcoming and Home's preview. One read on mount, then again on rule
 * edits, transaction invalidation and retry; stale windows never publish.
 */
export function useUpcomingSchedule(from: string, to: string): UpcomingScheduleState {
  const rulesRevision = useRecurringStore((state) => state.revision)
  const [attempt, setAttempt] = useState(0)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<ScheduleResult | null>(null)
  const sequence = useRef(0)
  const key = `${from}|${to}`

  useEffect(() => {
    const invalidate = () => setRevision((value) => value + 1)
    window.addEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, invalidate)
    return () => window.removeEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, invalidate)
  }, [])

  useEffect(() => {
    const current = ++sequence.current
    readUpcomingSchedule(from, to).then(
      (data) => {
        if (current === sequence.current) setResult({ key, data, error: null })
      },
      (error: unknown) => {
        if (current === sequence.current)
          setResult({ key, data: null, error: getErrorMessage(error) })
      }
    )
  }, [from, to, key, revision, rulesRevision, attempt])

  const retry = useCallback(() => {
    setResult(null)
    setAttempt((value) => value + 1)
  }, [])

  const error = (result?.key === key && result.error) || null
  // Keep the previous figures for the same window while a refresh is in flight.
  const data = !error && result?.key === key ? result.data : null
  return { data, loading: !error && data === null, error, retry }
}

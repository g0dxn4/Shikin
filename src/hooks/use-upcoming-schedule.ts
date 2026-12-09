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
 * The one schedule source for Upcoming and Home's preview. Loads the real rule store, then
 * re-reads on rule changes, transaction invalidation and retry; stale windows never publish.
 */
export function useUpcomingSchedule(from: string, to: string): UpcomingScheduleState {
  const rules = useRecurringStore((state) => state.rules)
  const rulesError = useRecurringStore((state) => state.fetchError)
  const fetchRules = useRecurringStore((state) => state.fetch)
  const [attempt, setAttempt] = useState(0)
  const [rulesSettled, setRulesSettled] = useState<number | null>(null)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<ScheduleResult | null>(null)
  const sequence = useRef(0)
  const key = `${from}|${to}`

  useEffect(() => {
    let active = true
    void fetchRules()
      .catch(() => {})
      .finally(() => {
        if (active) setRulesSettled(attempt)
      })
    return () => {
      active = false
    }
  }, [attempt, fetchRules])

  useEffect(() => {
    const invalidate = () => setRevision((value) => value + 1)
    window.addEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, invalidate)
    return () => window.removeEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, invalidate)
  }, [])

  const rulesReady = rulesSettled === attempt && !rulesError
  useEffect(() => {
    if (!rulesReady) return
    const current = ++sequence.current
    readUpcomingSchedule(rules, from, to).then(
      (data) => {
        if (current === sequence.current) setResult({ key, data, error: null })
      },
      (error: unknown) => {
        if (current === sequence.current)
          setResult({ key, data: null, error: getErrorMessage(error) })
      }
    )
  }, [rulesReady, rules, from, to, key, revision])

  const retry = useCallback(() => {
    setResult(null)
    setAttempt((value) => value + 1)
  }, [])

  const settledAttempt = rulesSettled === attempt
  const error =
    settledAttempt && rulesError ? rulesError : (result?.key === key && result.error) || null
  // Keep the previous figures for the same window while a refresh is in flight.
  const data = !error && result?.key === key ? result.data : null
  return { data, loading: !error && data === null, error, retry }
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { getErrorMessage } from '@/lib/errors'
import { TRANSACTION_PAGE_INVALIDATION_EVENT } from '@/lib/transaction-query-events'
import type { UpcomingSchedule } from '@shikin/finance-core'
import { readUpcomingSchedule } from '@/lib/upcoming-schedule'
import { useRecurringStore } from '@/stores/recurring-store'

interface ScheduleResult {
  key: string
  /** The read that produced it; null when it is held from an earlier view. */
  read: string | null
  data: UpcomingSchedule | null
  error: string | null
}

export interface UpcomingScheduleState {
  data: UpcomingSchedule | null
  loading: boolean
  /** `data` comes from an earlier read while a fresh one is in flight. */
  refreshing: boolean
  error: string | null
  retry: () => void
}

// The last settled schedules outlive their view, so returning to Home or Upcoming shows them at
// once while they are read again. A few windows only: Upcoming pages through many.
const HELD_WINDOWS = 4
const heldSchedules = new Map<string, UpcomingSchedule>()

function holdSchedule(key: string, data: UpcomingSchedule) {
  heldSchedules.delete(key)
  heldSchedules.set(key, data)
  const oldest = heldSchedules.keys().next().value
  if (heldSchedules.size > HELD_WINDOWS && oldest !== undefined) heldSchedules.delete(oldest)
}

function heldResult(key: string): ScheduleResult | null {
  const data = heldSchedules.get(key)
  return data ? { key, read: null, data, error: null } : null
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
  const read = `${key}|${revision}|${rulesRevision}|${attempt}`

  useEffect(() => {
    const invalidate = () => setRevision((value) => value + 1)
    window.addEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, invalidate)
    return () => window.removeEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, invalidate)
  }, [])

  useEffect(() => {
    const current = ++sequence.current
    readUpcomingSchedule(from, to).then(
      (data) => {
        if (current !== sequence.current) return
        holdSchedule(key, data)
        setResult({ key, read, data, error: null })
      },
      (error: unknown) => {
        if (current === sequence.current)
          setResult({ key, read, data: null, error: getErrorMessage(error) })
      }
    )
  }, [from, to, key, read])

  const retry = useCallback(() => {
    setResult(null)
    setAttempt((value) => value + 1)
  }, [])

  const settled = result?.key === key ? result : heldResult(key)
  const error = settled?.error ?? null
  // Keep the previous figures for the same window while a refresh is in flight.
  const data = error ? null : (settled?.data ?? null)
  return {
    data,
    loading: !error && data === null,
    refreshing: data !== null && settled?.read !== read,
    error,
    retry,
  }
}

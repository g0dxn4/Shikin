import { useCallback, useEffect, useState } from 'react'
import { getDashboardLinkedPaymentIds, getDashboardSplitRows } from '@/lib/dashboard-splits'
import { getErrorMessage } from '@/lib/errors'
import type { DashboardSplit } from '@/lib/dashboard-analytics'

export interface UseDashboardSplitsResult {
  splits: DashboardSplit[]
  /** Card payments linked to a statement; null until first loaded or while the read fails. */
  linkedPaymentIds: ReadonlySet<string> | null
  /** Only while no rows for this range have been read yet; a re-read keeps the rows shown. */
  isLoading: boolean
  /** Rows or links shown come from an earlier read while a fresh one is in flight. */
  refreshing: boolean
  error: string | null
  linkedPaymentsError: string | null
  retry: () => void
}

interface SplitRows {
  key: string
  rows: DashboardSplit[]
}

/** A settled read, tagged with the attempt that made it; -1 is a read held from an earlier visit. */
type Read<T> = T & { attempt: number }

// The last settled reads outlive Home, so returning to it shows them at once while it re-reads.
let heldSplits: SplitRows | null = null
let heldLinkedPaymentIds: ReadonlySet<string> | null = null

export function useDashboardSplits(
  dateRange: { start: string; end: string } | null
): UseDashboardSplitsResult {
  const rangeKey = dateRange ? `${dateRange.start}|${dateRange.end}` : null
  const [splits, setSplits] = useState<Read<SplitRows> | null>(() =>
    heldSplits ? { ...heldSplits, attempt: -1 } : null
  )
  const [linked, setLinked] = useState<Read<{ ids: ReadonlySet<string> | null }>>(() => ({
    ids: heldLinkedPaymentIds,
    attempt: -1,
  }))
  const [error, setError] = useState<string | null>(null)
  const [linkedPaymentsError, setLinkedPaymentsError] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  const retry = useCallback(() => {
    setError(null)
    setRetryToken((token) => token + 1)
  }, [])

  useEffect(() => {
    if (!dateRange) return

    let cancelled = false
    const key = `${dateRange.start}|${dateRange.end}`
    getDashboardSplitRows(dateRange.start, dateRange.end).then(
      (rows) => {
        if (cancelled) return
        heldSplits = { key, rows }
        setSplits({ key, rows, attempt: retryToken })
        setError(null)
      },
      (err: unknown) => {
        if (!cancelled) setError(getErrorMessage(err))
      }
    )

    return () => {
      cancelled = true
    }
  }, [dateRange, retryToken])

  // A small unwindowed read, independent of the split range. A failed read keeps its error
  // until a retry settles, so retrying never drops the Overview back to its skeleton.
  useEffect(() => {
    let cancelled = false
    getDashboardLinkedPaymentIds().then(
      (ids) => {
        if (cancelled) return
        heldLinkedPaymentIds = ids
        setLinked({ ids, attempt: retryToken })
        setLinkedPaymentsError(null)
      },
      (err: unknown) => {
        if (cancelled) return
        heldLinkedPaymentIds = null
        setLinked({ ids: null, attempt: retryToken })
        setLinkedPaymentsError(getErrorMessage(err))
      }
    )
    return () => {
      cancelled = true
    }
  }, [retryToken])

  const rangeRows = splits !== null && splits.key === rangeKey ? splits.rows : null
  const splitsRefreshing = !error && rangeRows !== null && splits?.attempt !== retryToken
  const linkedRefreshing =
    !linkedPaymentsError && linked.ids !== null && linked.attempt !== retryToken
  return {
    splits: rangeRows ?? NO_SPLITS,
    linkedPaymentIds: linked.ids,
    isLoading: rangeKey !== null && rangeRows === null && !error,
    refreshing: splitsRefreshing || linkedRefreshing,
    error,
    linkedPaymentsError,
    retry,
  }
}

const NO_SPLITS: DashboardSplit[] = []

import { useCallback, useEffect, useState } from 'react'
import { getDashboardLinkedPaymentIds, getDashboardSplitRows } from '@/lib/dashboard-splits'
import { getErrorMessage } from '@/lib/errors'
import type { DashboardSplit } from '@/lib/dashboard-analytics'

export interface UseDashboardSplitsResult {
  splits: DashboardSplit[]
  /** Card payments linked to a statement; null until first loaded or while the read fails. */
  linkedPaymentIds: ReadonlySet<string> | null
  isLoading: boolean
  error: string | null
  linkedPaymentsError: string | null
  retry: () => void
}

export function useDashboardSplits(
  dateRange: { start: string; end: string } | null
): UseDashboardSplitsResult {
  const [splits, setSplits] = useState<DashboardSplit[]>([])
  const [linkedPaymentIds, setLinkedPaymentIds] = useState<ReadonlySet<string> | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [linkedPaymentsError, setLinkedPaymentsError] = useState<string | null>(null)
  const [retryToken, setRetryToken] = useState(0)
  const retry = useCallback(() => setRetryToken((token) => token + 1), [])

  useEffect(() => {
    if (!dateRange) return

    let cancelled = false

    const doFetch = async () => {
      setIsLoading(true)
      setError(null)
      try {
        const rows = await getDashboardSplitRows(dateRange.start, dateRange.end)
        if (!cancelled) {
          setSplits(rows)
          setError(null)
        }
      } catch (err) {
        if (!cancelled) {
          setError(getErrorMessage(err))
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false)
        }
      }
    }

    void doFetch()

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
        setLinkedPaymentIds(ids)
        setLinkedPaymentsError(null)
      },
      (err: unknown) => {
        if (cancelled) return
        setLinkedPaymentIds(null)
        setLinkedPaymentsError(getErrorMessage(err))
      }
    )
    return () => {
      cancelled = true
    }
  }, [retryToken])

  return { splits, linkedPaymentIds, isLoading, error, linkedPaymentsError, retry }
}

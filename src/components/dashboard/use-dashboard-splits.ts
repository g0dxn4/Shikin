import { useCallback, useEffect, useState } from 'react'
import { getDashboardSplitRows } from '@/lib/dashboard-splits'
import { readReportingRepayments, type ReportingRepayments } from '@/lib/dated-reporting-read'
import { getErrorMessage } from '@/lib/errors'
import { TRANSACTION_PAGE_INVALIDATION_EVENT } from '@/lib/transaction-query-events'
import type { DashboardSplit } from '@/lib/dashboard-analytics'

export interface DashboardReadWindow {
  start: string
  end: string
}

export interface UseDashboardSplitsResult {
  splits: DashboardSplit[]
  /** Card payments linked to a statement; null until first loaded or while the read fails. */
  linkedPaymentIds: ReadonlySet<string> | null
  /** Card payments only partly linked to a statement: their figures are unknown, not zero. */
  ambiguousPaymentIds: ReadonlySet<string>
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

/** A settled read, tagged with the revision that made it; -1 is a read held from an earlier visit. */
type Read<T> = T & { attempt: number }

// The last settled reads outlive Home, so returning to it shows them at once while it re-reads.
let heldSplits: SplitRows | null = null
let heldRepayments: ReportingRepayments | null = null

const NO_SPLITS: DashboardSplit[] = []
const NO_IDS: ReadonlySet<string> = new Set()

/** Reads the split allocations and card-payment evidence Home's figures depend on. Both re-read on
 *  every transaction invalidation, so a save made without leaving Home never leaves the figures
 *  built from the earlier ledger. */
export function useDashboardSplits(
  splitWindow: DashboardReadWindow | null,
  repaymentWindow: DashboardReadWindow
): UseDashboardSplitsResult {
  const rangeKey = splitWindow ? `${splitWindow.start}|${splitWindow.end}` : null
  const repaymentStart = repaymentWindow.start
  const repaymentEnd = repaymentWindow.end
  const [splits, setSplits] = useState<Read<SplitRows> | null>(() =>
    heldSplits ? { ...heldSplits, attempt: -1 } : null
  )
  const [repayments, setRepayments] = useState<Read<{ value: ReportingRepayments | null }>>(() => ({
    value: heldRepayments,
    attempt: -1,
  }))
  const [error, setError] = useState<string | null>(null)
  const [linkedPaymentsError, setLinkedPaymentsError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const retry = useCallback(() => {
    setError(null)
    setRevision((value) => value + 1)
  }, [])

  useEffect(() => {
    const invalidate = () => setRevision((value) => value + 1)
    window.addEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, invalidate)
    return () => window.removeEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, invalidate)
  }, [])

  useEffect(() => {
    if (!splitWindow) return

    let cancelled = false
    const key = `${splitWindow.start}|${splitWindow.end}`
    getDashboardSplitRows(splitWindow.start, splitWindow.end).then(
      (rows) => {
        if (cancelled) return
        heldSplits = { key, rows }
        setSplits({ key, rows, attempt: revision })
        setError(null)
      },
      (err: unknown) => {
        if (!cancelled) setError(getErrorMessage(err))
      }
    )

    return () => {
      cancelled = true
    }
  }, [splitWindow, revision])

  // Independent of the split range. A failed read keeps its error until a retry settles, so
  // retrying never drops the Overview back to its skeleton.
  useEffect(() => {
    let cancelled = false
    readReportingRepayments(repaymentStart, repaymentEnd).then(
      (value) => {
        if (cancelled) return
        heldRepayments = value
        setRepayments({ value, attempt: revision })
        setLinkedPaymentsError(null)
      },
      (err: unknown) => {
        if (cancelled) return
        heldRepayments = null
        setRepayments({ value: null, attempt: revision })
        setLinkedPaymentsError(getErrorMessage(err))
      }
    )
    return () => {
      cancelled = true
    }
  }, [repaymentStart, repaymentEnd, revision])

  const rangeRows = splits !== null && splits.key === rangeKey ? splits.rows : null
  const splitsRefreshing = !error && rangeRows !== null && splits?.attempt !== revision
  const linkedRefreshing =
    !linkedPaymentsError && repayments.value !== null && repayments.attempt !== revision
  return {
    splits: rangeRows ?? NO_SPLITS,
    linkedPaymentIds: repayments.value?.linkedIds ?? null,
    ambiguousPaymentIds: repayments.value?.ambiguousIds ?? NO_IDS,
    isLoading: rangeKey !== null && rangeRows === null && !error,
    refreshing: splitsRefreshing || linkedRefreshing,
    error,
    linkedPaymentsError,
    retry,
  }
}

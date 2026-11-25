import { TRANSACTION_REVIEW_REASONS } from '@/lib/transaction-list-location'
import type { TransactionReviewCounts } from '@/lib/transaction-query'

/**
 * Review counts are independent and overlapping, and cover the filters without the reason.
 * Show them only for a settled, internally consistent result: never while loading, after an
 * error, for a stale search, when the union is smaller than one of its reasons, or (with no
 * reason applied) when the union exceeds the matching total.
 */
export function settledReviewCounts(
  counts: TransactionReviewCounts,
  { settled, unfilteredTotal }: { settled: boolean; unfilteredTotal: number | null }
): TransactionReviewCounts | null {
  if (!settled) return null
  const values = TRANSACTION_REVIEW_REASONS.map((reason) => counts[reason])
  if (values.some((value) => !Number.isSafeInteger(value) || value < 0)) return null
  if (values.some((value) => value > counts.all)) return null
  if (
    unfilteredTotal !== null &&
    (!Number.isSafeInteger(unfilteredTotal) || counts.all > unfilteredTotal)
  )
    return null
  return counts
}

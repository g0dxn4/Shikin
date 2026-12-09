import { useEffect, useState } from 'react'
import { getErrorMessage } from '@/lib/errors'
import {
  queryTransactionDailyTotals,
  type TransactionDailyTotals,
  type TransactionPageRequest,
  type TransactionQueryScope,
} from '@/lib/transaction-query'
import { TRANSACTION_PAGE_INVALIDATION_EVENT } from '@/lib/transaction-query-events'

interface SettledTotals {
  scope: string
  revision: number
  data: TransactionDailyTotals | null
  error: string | null
}

/**
 * Read chart data independently of paging and sorting. Until the first read settles there is no
 * data; afterwards the last settled series stays while another filter or revision is read, with
 * `isLoading` set, so callers mark it as updating rather than blanking the chart.
 */
export function useTransactionDailyTotals(request: TransactionPageRequest, enabled = true) {
  const scope = JSON.stringify({
    account: request.account,
    category: request.category,
    currency: request.currency,
    dateFrom: request.dateFrom,
    dateTo: request.dateTo,
    reviewReason: request.reviewReason,
    search: request.search,
    status: request.status,
    type: request.type,
  } satisfies TransactionQueryScope)
  const [settled, setSettled] = useState<SettledTotals | null>(null)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1)
    window.addEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, refresh)
    return () => window.removeEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, refresh)
  }, [])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    void Promise.resolve().then(async () => {
      if (cancelled) return
      try {
        const data = await queryTransactionDailyTotals(JSON.parse(scope) as TransactionQueryScope)
        if (!cancelled) setSettled({ scope, revision, data, error: null })
      } catch (error) {
        // A failed re-read never leaves the earlier series on screen as if it were current.
        if (!cancelled) setSettled({ scope, revision, data: null, error: getErrorMessage(error) })
      }
    })
    return () => {
      cancelled = true
    }
  }, [scope, revision, enabled])

  const current = enabled && settled?.scope === scope ? settled : null
  const settledNow = current?.revision === revision
  return {
    data: enabled ? (settled?.data ?? null) : null,
    /** The filters `data` answers; another scope's while `isLoading`. */
    dataScope: enabled && settled ? (JSON.parse(settled.scope) as TransactionQueryScope) : null,
    isLoading: enabled && !settledNow,
    error: settledNow ? current.error : null,
  }
}

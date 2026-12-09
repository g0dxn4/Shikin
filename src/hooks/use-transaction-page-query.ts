import { useEffect, useRef, useState } from 'react'
import {
  queryTransactionPage,
  queryTransactionRows,
  type TransactionPageRequest,
  type TransactionPageResult,
} from '@/lib/transaction-query'
import { getErrorMessage } from '@/lib/errors'
import {
  invalidateTransactionPage,
  TRANSACTION_PAGE_INVALIDATION_EVENT,
} from '@/lib/transaction-query-events'
import { useTransactionStore } from '@/stores/transaction-store'

const EMPTY_RESULT: TransactionPageResult = {
  rows: [],
  total: 0,
  currencies: [],
  reviewCounts: {
    all: 0,
    'needs-category': 0,
    pending: 0,
    placeholder: 0,
    staged: 0,
    unclassified: 0,
  },
  money: {
    income: { complete: true, amounts: [] },
    spending: { complete: true, amounts: [] },
  },
}

interface SettledQuery {
  /** The filters alone: counts, review counts and money cover this scope. */
  scope: string
  /** The filters plus order and page: the rows answer this request. */
  request: string
  /** Null when this request failed with nothing of its own to keep: never an empty ledger. */
  result: TransactionPageResult | null
  error: string | null
}

/** Figures already read for a scope at an invalidation revision; paging reuses them. */
interface ReadFigures {
  scope: string
  revision: number
  result: TransactionPageResult
}

/**
 * Reads one page of the filtered ledger. Until a read succeeds there is nothing to show
 * (`hasResult` is false); a failed read reports `error` and never stands in as an empty ledger.
 * After a success, the last settled result stays on screen while the next one
 * is read, and the flags say what it no longer answers: `isLoading` while the rows are not this
 * request's settled rows, `totalsLoading` while the counts and money are not this filter scope's
 * settled figures. Changing only the page, page size or order re-reads the rows alone; the
 * figures cover the whole filtered result and are not read again.
 */
export function useTransactionPageQuery(request: TransactionPageRequest) {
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
  })
  const key = JSON.stringify({
    scope,
    paging: {
      direction: request.direction,
      page: request.page,
      pageSize: request.pageSize,
      sort: request.sort,
    },
  })
  const [settled, setSettled] = useState<SettledQuery | null>(null)
  const [inFlight, setInFlight] = useState<'none' | 'rows' | 'all'>('all')
  const [revision, setRevision] = useState(0)
  const requestSequence = useRef(0)
  const figures = useRef<ReadFigures | null>(null)

  useEffect(() => {
    const handleInvalidation = () => setRevision((value) => value + 1)
    window.addEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, handleInvalidation)
    const unsubscribe = useTransactionStore.subscribe((state, previousState) => {
      if (state.transactions !== previousState.transactions) {
        invalidateTransactionPage('store-refresh')
      }
    })
    return () => {
      unsubscribe()
      window.removeEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, handleInvalidation)
    }
  }, [])

  useEffect(() => {
    const sequence = ++requestSequence.current
    const { paging } = JSON.parse(key) as { paging: TransactionPageRequest }
    const requestSnapshot = { ...(JSON.parse(scope) as TransactionPageRequest), ...paging }
    const known = figures.current
    const reuse = known?.scope === scope && known.revision === revision ? known : null

    void Promise.resolve()
      .then(async () => {
        if (sequence !== requestSequence.current) return null
        setInFlight(reuse ? 'rows' : 'all')
        if (reuse) return { ...reuse.result, rows: await queryTransactionRows(requestSnapshot) }
        const result = await queryTransactionPage(requestSnapshot)
        if (sequence === requestSequence.current) figures.current = { scope, revision, result }
        return result
      })
      .then((nextResult) => {
        if (!nextResult) return
        if (sequence !== requestSequence.current) return
        setSettled({ scope, request: key, result: nextResult, error: null })
      })
      .catch((queryError) => {
        if (sequence !== requestSequence.current) return
        const error = getErrorMessage(queryError)
        setSettled((previous) => ({
          scope,
          request: key,
          result: previous?.request === key ? previous.result : null,
          error,
        }))
      })
      .finally(() => {
        if (sequence === requestSequence.current) setInFlight('none')
      })

    return () => {
      if (sequence === requestSequence.current) requestSequence.current += 1
    }
  }, [key, scope, revision])

  const rowsCurrent = settled?.request === key
  // A failed read settles the figures too: they are unavailable, not still updating.
  const totalsCurrent = settled?.scope === scope
  return {
    ...(settled?.result ?? EMPTY_RESULT),
    hasResult: (settled?.result ?? null) !== null,
    isLoading: inFlight !== 'none' || !rowsCurrent,
    totalsLoading: inFlight === 'all' || !totalsCurrent,
    error: inFlight !== 'none' || !rowsCurrent ? null : settled.error,
  }
}

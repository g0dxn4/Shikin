import { useEffect, useRef, useState } from 'react'
import {
  queryTransactionPage,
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
  scope: string
  result: TransactionPageResult
  error: string | null
}

/**
 * Reads one page of the filtered ledger. The returned result always belongs to the request
 * passed in this render: while a different scope is loading (or failed before any success) the
 * result is empty with `isLoading`/`error` set, so callers never render another scope's rows,
 * totals or counts as current. Same-scope refreshes keep the last good result visible.
 */
export function useTransactionPageQuery(request: TransactionPageRequest) {
  const scope = JSON.stringify({
    account: request.account,
    category: request.category,
    currency: request.currency,
    dateFrom: request.dateFrom,
    dateTo: request.dateTo,
    direction: request.direction,
    page: request.page,
    pageSize: request.pageSize,
    reviewReason: request.reviewReason,
    search: request.search,
    sort: request.sort,
    status: request.status,
    type: request.type,
  })
  const [settled, setSettled] = useState<SettledQuery | null>(null)
  const [isFetching, setIsFetching] = useState(true)
  const [revision, setRevision] = useState(0)
  const requestSequence = useRef(0)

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
    const requestSnapshot = JSON.parse(scope) as TransactionPageRequest

    void Promise.resolve()
      .then(() => {
        if (sequence !== requestSequence.current) return null
        setIsFetching(true)
        return queryTransactionPage(requestSnapshot)
      })
      .then((nextResult) => {
        if (!nextResult) return
        if (sequence !== requestSequence.current) return
        setSettled({ scope, result: nextResult, error: null })
      })
      .catch((queryError) => {
        if (sequence !== requestSequence.current) return
        const error = getErrorMessage(queryError)
        setSettled((previous) => ({
          scope,
          result: previous?.scope === scope ? previous.result : EMPTY_RESULT,
          error,
        }))
      })
      .finally(() => {
        if (sequence === requestSequence.current) setIsFetching(false)
      })

    return () => {
      if (sequence === requestSequence.current) requestSequence.current += 1
    }
  }, [scope, revision])

  const current = settled?.scope === scope ? settled : null
  return {
    ...(current?.result ?? EMPTY_RESULT),
    isLoading: isFetching || current === null,
    error: isFetching ? null : (current?.error ?? null),
  }
}

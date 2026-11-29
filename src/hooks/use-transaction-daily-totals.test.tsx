import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTransactionDailyTotals } from './use-transaction-daily-totals'
import { queryTransactionDailyTotals, type TransactionDailyTotals } from '@/lib/transaction-query'
import { invalidateTransactionPage } from '@/lib/transaction-query-events'

vi.mock('@/lib/transaction-query', () => ({ queryTransactionDailyTotals: vi.fn() }))

const query = vi.mocked(queryTransactionDailyTotals)
const result: TransactionDailyTotals = {
  granularity: 'day',
  income: { complete: true, byCurrency: [] },
  spending: { complete: true, byCurrency: [] },
  matching: [{ date: '2026-03-01', value: 4 }],
}

beforeEach(() => {
  query.mockReset()
  query.mockResolvedValue(result)
})

describe('useTransactionDailyTotals', () => {
  it('does not reread for page or sort, but rereads for filters and ledger invalidation', async () => {
    const { result: state, rerender } = renderHook(
      ({ page, category }) =>
        useTransactionDailyTotals({ page, sort: page === 1 ? 'date' : 'amount', category }),
      { initialProps: { page: 1, category: 'food' } }
    )
    await waitFor(() => expect(state.current.data).toEqual(result))
    expect(query).toHaveBeenNthCalledWith(1, { category: 'food' })
    rerender({ page: 2, category: 'food' })
    expect(query).toHaveBeenCalledTimes(1)
    rerender({ page: 2, category: 'fun' })
    await waitFor(() => expect(query).toHaveBeenNthCalledWith(2, { category: 'fun' }))
    act(() => invalidateTransactionPage('edit'))
    await waitFor(() => expect(query).toHaveBeenNthCalledWith(3, { category: 'fun' }))
  })

  it('does not query a disabled comparison and discards stale results for changed filters', async () => {
    let resolveEarlier!: (data: TransactionDailyTotals) => void
    query.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveEarlier = resolve
      })
    )
    const { result: state, rerender } = renderHook(
      ({ category, enabled }) => useTransactionDailyTotals({ category }, enabled),
      { initialProps: { category: 'food', enabled: false } }
    )
    expect(query).not.toHaveBeenCalled()
    expect(state.current).toMatchObject({ data: null, isLoading: false })

    rerender({ category: 'food', enabled: true })
    await waitFor(() => expect(query).toHaveBeenNthCalledWith(1, { category: 'food' }))
    rerender({ category: 'fun', enabled: true })
    expect(state.current).toMatchObject({ data: null, isLoading: true })
    await waitFor(() => expect(state.current.data).toEqual(result))
    await act(async () => {
      resolveEarlier({ ...result, matching: [] })
    })
    expect(state.current.data).toEqual(result)
  })

  it('drops the earlier series when a re-read after an edit fails', async () => {
    const { result: state } = renderHook(() => useTransactionDailyTotals({ category: 'food' }))
    await waitFor(() => expect(state.current.data).toEqual(result))
    query.mockRejectedValueOnce(new Error('read failed'))
    act(() => invalidateTransactionPage('edit'))
    await waitFor(() => expect(state.current.error).not.toBeNull())
    expect(state.current).toMatchObject({ data: null, isLoading: false })
  })
})

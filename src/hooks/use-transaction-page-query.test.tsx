import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTransactionPageQuery } from './use-transaction-page-query'
import { queryTransactionPage, queryTransactionRows } from '@/lib/transaction-query'
import { invalidateTransactionPage } from '@/lib/transaction-query-events'
import { useTransactionStore } from '@/stores/transaction-store'

vi.mock('@/lib/transaction-query', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/transaction-query')
  return { ...actual, queryTransactionPage: vi.fn(), queryTransactionRows: vi.fn() }
})

const mockQueryTransactionPage = vi.mocked(queryTransactionPage)
const mockQueryTransactionRows = vi.mocked(queryTransactionRows)
const emptyResult = {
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
    income: { complete: true as const, amounts: [] },
    spending: { complete: true as const, amounts: [] },
  },
}

describe('useTransactionPageQuery', () => {
  beforeEach(() => {
    mockQueryTransactionPage.mockReset()
    mockQueryTransactionRows.mockReset()
    useTransactionStore.setState({
      transactions: [],
      isLoading: false,
      fetchError: null,
      error: null,
    })
  })

  it('ignores stale async results when a newer page request finishes first', async () => {
    let resolveFirst!: (value: typeof emptyResult) => void
    mockQueryTransactionPage
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce({ ...emptyResult, total: 1, rows: [{ id: 'newer' }] as never })

    const { result, rerender } = renderHook(
      ({ page }) => useTransactionPageQuery({ page, pageSize: 25 }),
      { initialProps: { page: 1 } }
    )
    await waitFor(() => expect(mockQueryTransactionPage).toHaveBeenCalledTimes(1))
    rerender({ page: 2 })

    await waitFor(() => expect(result.current.rows[0]?.id).toBe('newer'))
    await act(async () =>
      resolveFirst({ ...emptyResult, total: 99, rows: [{ id: 'stale' }] as never })
    )

    expect(result.current.rows[0]?.id).toBe('newer')
    expect(result.current.total).toBe(1)
  })

  it('refreshes rows, counts, review counts, and facets through the single invalidation event', async () => {
    mockQueryTransactionPage.mockResolvedValueOnce(emptyResult).mockResolvedValueOnce({
      ...emptyResult,
      total: 1,
      currencies: ['USD'],
      rows: [{ id: 'created' }] as never,
      reviewCounts: { ...emptyResult.reviewCounts, all: 1, pending: 1 },
    })

    const { result } = renderHook(() => useTransactionPageQuery({ page: 1, pageSize: 25 }))
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    act(() => invalidateTransactionPage('import'))

    await waitFor(() => expect(result.current.rows[0]?.id).toBe('created'))
    expect(result.current.total).toBe(1)
    expect(result.current.currencies).toEqual(['USD'])
    expect(result.current.reviewCounts.pending).toBe(1)
  })

  it('refreshes the complete page result after the legacy store receives materialized transactions', async () => {
    mockQueryTransactionPage.mockResolvedValueOnce(emptyResult).mockResolvedValueOnce({
      ...emptyResult,
      total: 26,
      currencies: ['PHP', 'USD'],
      rows: [{ id: 'materialized' }] as never,
      reviewCounts: { ...emptyResult.reviewCounts, all: 4, 'needs-category': 2, pending: 1 },
    })

    const { result } = renderHook(() => useTransactionPageQuery({ page: 2, pageSize: 25 }))
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.rows).toEqual([])

    act(() => {
      useTransactionStore.setState({ transactions: [{ id: 'materialized' }] as never })
    })

    await waitFor(() => expect(result.current.rows[0]?.id).toBe('materialized'))
    expect(result.current.total).toBe(26)
    expect(result.current.currencies).toEqual(['PHP', 'USD'])
    expect(result.current.reviewCounts).toEqual({
      all: 4,
      'needs-category': 2,
      pending: 1,
      placeholder: 0,
      staged: 0,
      unclassified: 0,
    })
  })

  it('invalidates on a read-only replacement with identical array contents', async () => {
    mockQueryTransactionPage.mockResolvedValueOnce(emptyResult).mockResolvedValueOnce({
      ...emptyResult,
      total: 7,
      currencies: ['PHP'],
      reviewCounts: { ...emptyResult.reviewCounts, all: 3, staged: 3 },
    })
    const { result } = renderHook(() => useTransactionPageQuery({ page: 1, pageSize: 25 }))
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    act(() => useTransactionStore.setState({ transactions: [] }))
    await waitFor(() => expect(result.current.total).toBe(7))
    expect(result.current.rows).toEqual([])
    expect(result.current.currencies).toEqual(['PHP'])
    expect(result.current.reviewCounts).toEqual({
      all: 3,
      'needs-category': 0,
      pending: 0,
      placeholder: 0,
      staged: 3,
      unclassified: 0,
    })
  })

  it('ignores non-transaction store updates and unsubscribes on cleanup', async () => {
    mockQueryTransactionPage.mockResolvedValue(emptyResult)

    const { result, unmount } = renderHook(() => useTransactionPageQuery({ page: 1, pageSize: 25 }))
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    act(() => useTransactionStore.setState({ isLoading: true, fetchError: 'refresh failed' }))
    await act(async () => Promise.resolve())
    expect(mockQueryTransactionPage).toHaveBeenCalledTimes(1)

    unmount()
    act(() => useTransactionStore.setState({ transactions: [{ id: 'after-unmount' }] as never }))
    await act(async () => Promise.resolve())
    expect(mockQueryTransactionPage).toHaveBeenCalledTimes(1)
  })

  it('rejects stale results when store and explicit invalidations overlap', async () => {
    let resolveStoreRefresh!: (value: typeof emptyResult) => void
    mockQueryTransactionPage
      .mockResolvedValueOnce(emptyResult)
      .mockImplementationOnce(() => new Promise((resolve) => (resolveStoreRefresh = resolve)))
      .mockResolvedValueOnce({ ...emptyResult, total: 1, rows: [{ id: 'newest' }] as never })

    const { result } = renderHook(() => useTransactionPageQuery({ page: 1, pageSize: 25 }))
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    act(() => useTransactionStore.setState({ transactions: [{ id: 'store-row' }] as never }))
    await waitFor(() => expect(mockQueryTransactionPage).toHaveBeenCalledTimes(2))
    act(() => invalidateTransactionPage('add'))

    await waitFor(() => expect(result.current.rows[0]?.id).toBe('newest'))
    await act(async () =>
      resolveStoreRefresh({ ...emptyResult, total: 99, rows: [{ id: 'stale' }] as never })
    )
    expect(result.current.rows[0]?.id).toBe('newest')
    expect(result.current.total).toBe(1)
  })

  it('keeps another scope’s rows and figures, flagged as loading, until the new scope settles', async () => {
    let resolveSecond!: (value: typeof emptyResult) => void
    mockQueryTransactionPage
      .mockResolvedValueOnce({
        ...emptyResult,
        total: 40,
        rows: [{ id: 'first-scope' }] as never,
        money: {
          income: { complete: true, amounts: [] },
          spending: { complete: true, amounts: [{ currency: 'USD', centavos: 500 }] },
        },
      })
      .mockImplementationOnce(() => new Promise((resolve) => (resolveSecond = resolve)))

    const { result, rerender } = renderHook(
      ({ search }) => useTransactionPageQuery({ search, page: 1, pageSize: 25 }),
      { initialProps: { search: 'rent' } }
    )
    expect(result.current.hasResult).toBe(false)
    await waitFor(() => expect(result.current.rows[0]?.id).toBe('first-scope'))
    expect(result.current.isLoading).toBe(false)
    expect(result.current.totalsLoading).toBe(false)

    rerender({ search: 'food' })

    expect(result.current.hasResult).toBe(true)
    expect(result.current.isLoading).toBe(true)
    expect(result.current.totalsLoading).toBe(true)
    expect(result.current.rows[0]?.id).toBe('first-scope')
    expect(result.current.total).toBe(40)

    await waitFor(() => expect(mockQueryTransactionPage).toHaveBeenCalledTimes(2))
    await act(async () =>
      resolveSecond({ ...emptyResult, total: 3, rows: [{ id: 'second-scope' }] as never })
    )
    await waitFor(() => expect(result.current.rows[0]?.id).toBe('second-scope'))
    expect(result.current.isLoading).toBe(false)
    expect(result.current.totalsLoading).toBe(false)
    expect(result.current.total).toBe(3)
    expect(mockQueryTransactionRows).not.toHaveBeenCalled()
  })

  it('pages by reading rows alone, keeping the current rows and figures until they arrive', async () => {
    let resolveRows!: (value: never[]) => void
    mockQueryTransactionPage.mockResolvedValueOnce({
      ...emptyResult,
      total: 60,
      rows: [{ id: 'page-one' }] as never,
    })
    mockQueryTransactionRows.mockImplementationOnce(
      () => new Promise((resolve) => (resolveRows = resolve))
    )

    const { result, rerender } = renderHook(
      ({ page }) => useTransactionPageQuery({ search: 'rent', page, pageSize: 25 }),
      { initialProps: { page: 1 } }
    )
    await waitFor(() => expect(result.current.rows[0]?.id).toBe('page-one'))

    rerender({ page: 2 })
    await waitFor(() => expect(mockQueryTransactionRows).toHaveBeenCalledTimes(1))
    expect(mockQueryTransactionRows).toHaveBeenCalledWith(
      expect.objectContaining({ search: 'rent', page: 2, pageSize: 25 })
    )
    expect(result.current.isLoading).toBe(true)
    expect(result.current.totalsLoading).toBe(false)
    expect(result.current.rows[0]?.id).toBe('page-one')
    expect(result.current.total).toBe(60)

    await act(async () => resolveRows([{ id: 'page-two' }] as never[]))
    await waitFor(() => expect(result.current.rows[0]?.id).toBe('page-two'))
    expect(result.current.isLoading).toBe(false)
    expect(result.current.total).toBe(60)
    expect(mockQueryTransactionPage).toHaveBeenCalledTimes(1)
  })

  it('reports a failed page as an error with no rows from the previous page', async () => {
    mockQueryTransactionPage.mockResolvedValueOnce({
      ...emptyResult,
      total: 30,
      rows: [{ id: 'kept' }] as never,
    })
    mockQueryTransactionRows.mockRejectedValueOnce(new Error('read failed'))

    const { result, rerender } = renderHook(
      ({ page }) => useTransactionPageQuery({ page, pageSize: 25 }),
      { initialProps: { page: 1 } }
    )
    await waitFor(() => expect(result.current.rows[0]?.id).toBe('kept'))

    rerender({ page: 2 })

    await waitFor(() => expect(result.current.error).toBe('read failed'))
    expect(result.current.isLoading).toBe(false)
    expect(result.current.hasResult).toBe(false)
    expect(result.current.rows).toEqual([])
  })

  it('never presents a failed first read as an empty ledger, also while it is retried', async () => {
    let resolveRetry!: (value: typeof emptyResult) => void
    mockQueryTransactionPage
      .mockRejectedValueOnce(new Error('read failed'))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveRetry = resolve)))

    const { result } = renderHook(() => useTransactionPageQuery({ page: 1, pageSize: 25 }))
    await waitFor(() => expect(result.current.error).toBe('read failed'))
    // The failure settles the figures as unavailable; they are not left marked as updating.
    expect(result.current.hasResult).toBe(false)
    expect(result.current.totalsLoading).toBe(false)
    expect(result.current.isLoading).toBe(false)

    act(() => invalidateTransactionPage('review'))
    await waitFor(() => expect(result.current.error).toBeNull())
    expect(result.current.hasResult).toBe(false)
    expect(result.current.totalsLoading).toBe(true)

    await act(async () => resolveRetry({ ...emptyResult, total: 3, rows: [{ id: 'r' }] as never }))
    expect(result.current.hasResult).toBe(true)
    expect(result.current.total).toBe(3)
  })
})

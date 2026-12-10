import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDashboardSplits } from '@/components/dashboard/use-dashboard-splits'
import { TRANSACTION_PAGE_INVALIDATION_EVENT } from '@/lib/transaction-query-events'
import type { ReportingRepayments } from '@/lib/dated-reporting-read'

const mockSplits = vi.fn()
const mockRepayments = vi.fn()
vi.mock('@/lib/dashboard-splits', () => ({
  getDashboardSplitRows: (...args: unknown[]) => mockSplits(...args),
}))
vi.mock('@/lib/dated-reporting-read', () => ({
  readReportingRepayments: (...args: unknown[]) => mockRepayments(...args),
}))

const range = { start: '2026-01-01', end: '2026-11-20' }
const repaymentRange = { start: '2024-11-01', end: '2026-11-20' }
const repayments = (linked: string[] = [], ambiguous: string[] = []): ReportingRepayments => ({
  linkedIds: new Set(linked),
  ambiguousIds: new Set(ambiguous),
})

describe('useDashboardSplits card payment evidence', () => {
  beforeEach(() => {
    mockSplits.mockReset()
    mockRepayments.mockReset()
  })

  it('publishes card payment evidence without waiting for the split read', async () => {
    mockSplits.mockReturnValue(new Promise(() => {}))
    mockRepayments.mockResolvedValue(repayments(['card-payment'], ['half-linked']))

    const { result } = renderHook(() => useDashboardSplits(range, repaymentRange))

    await waitFor(() => expect(result.current.linkedPaymentIds).toEqual(new Set(['card-payment'])))
    expect(result.current.ambiguousPaymentIds).toEqual(new Set(['half-linked']))
    expect(result.current.isLoading).toBe(true)
    expect(result.current.linkedPaymentsError).toBeNull()
    expect(mockRepayments).toHaveBeenCalledWith(repaymentRange.start, repaymentRange.end)
  })

  it('keeps a failed read as an error until a retry settles', async () => {
    mockSplits.mockResolvedValue([])
    mockRepayments.mockRejectedValueOnce(new Error('Link query failed'))

    const { result } = renderHook(() => useDashboardSplits(range, repaymentRange))
    await waitFor(() => expect(result.current.linkedPaymentsError).toBe('Link query failed'))
    expect(result.current.linkedPaymentIds).toBeNull()

    let resolveRetry: (value: ReportingRepayments) => void = () => {}
    // The project targets ES2020, before Promise.withResolvers.
    mockRepayments.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRetry = resolve
      })
    )
    act(() => result.current.retry())
    expect(result.current.linkedPaymentsError).toBe('Link query failed')

    await act(async () => resolveRetry(repayments(['card-payment'])))
    expect(result.current.linkedPaymentsError).toBeNull()
    expect(result.current.linkedPaymentIds).toEqual(new Set(['card-payment']))
  })

  it('starts a return visit from the last settled reads while it reads them again', async () => {
    const rows = [{ id: 'split' }]
    mockSplits.mockResolvedValue(rows)
    mockRepayments.mockResolvedValue(repayments(['card-payment']))
    const first = renderHook(() => useDashboardSplits(range, repaymentRange))
    await waitFor(() => expect(first.result.current.splits).toBe(rows))
    await waitFor(() => expect(first.result.current.linkedPaymentIds).not.toBeNull())
    first.unmount()

    mockSplits.mockReturnValue(new Promise(() => {}))
    mockRepayments.mockReturnValue(new Promise(() => {}))
    const { result } = renderHook(() => useDashboardSplits(range, repaymentRange))

    expect(result.current.isLoading).toBe(false)
    expect(result.current.refreshing).toBe(true)
    expect(result.current.splits).toBe(rows)
    expect(result.current.linkedPaymentIds).toEqual(new Set(['card-payment']))
    expect(mockSplits).toHaveBeenCalledTimes(2)
    expect(mockRepayments).toHaveBeenCalledTimes(2)
  })
})

describe('useDashboardSplits ledger changes', () => {
  beforeEach(() => {
    mockSplits.mockReset()
    mockRepayments.mockReset()
  })

  it('reads the splits and card payments again when a transaction is saved without leaving Home', async () => {
    const before = [{ id: 'old-split' }]
    const after = [{ id: 'new-split-a' }, { id: 'new-split-b' }]
    mockSplits.mockResolvedValueOnce(before)
    mockRepayments.mockResolvedValueOnce(repayments())
    const { result } = renderHook(() => useDashboardSplits(range, repaymentRange))
    await waitFor(() => expect(result.current.splits).toBe(before))
    await waitFor(() => expect(result.current.linkedPaymentIds).not.toBeNull())
    expect(result.current.refreshing).toBe(false)

    let resolveSplits: (rows: unknown[]) => void = () => {}
    mockSplits.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSplits = resolve
      })
    )
    mockRepayments.mockResolvedValueOnce(repayments([], ['new-payment']))
    act(() => {
      window.dispatchEvent(new CustomEvent(TRANSACTION_PAGE_INVALIDATION_EVENT))
    })

    // The earlier rows stay on screen, marked as updating, until the new read lands.
    expect(result.current.splits).toBe(before)
    expect(result.current.refreshing).toBe(true)

    await act(async () => resolveSplits(after))
    await waitFor(() =>
      expect(result.current.ambiguousPaymentIds).toEqual(new Set(['new-payment']))
    )
    expect(result.current.splits).toBe(after)
    expect(result.current.refreshing).toBe(false)
    expect(mockSplits).toHaveBeenCalledTimes(2)
    expect(mockRepayments).toHaveBeenCalledTimes(2)
  })
})

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDashboardSplits } from '@/components/dashboard/use-dashboard-splits'

const mockSplits = vi.fn()
const mockLinkedIds = vi.fn()
vi.mock('@/lib/dashboard-splits', () => ({
  getDashboardSplitRows: (...args: unknown[]) => mockSplits(...args),
  getDashboardLinkedPaymentIds: () => mockLinkedIds(),
}))

const range = { start: '2026-01-01', end: '2026-11-20' }

describe('useDashboardSplits linked card payments', () => {
  beforeEach(() => {
    mockSplits.mockReset()
    mockLinkedIds.mockReset()
  })

  it('publishes linked payment ids without waiting for the split read', async () => {
    mockSplits.mockReturnValue(new Promise(() => {}))
    mockLinkedIds.mockResolvedValue(new Set(['card-payment']))

    const { result } = renderHook(() => useDashboardSplits(range))

    await waitFor(() => expect(result.current.linkedPaymentIds).toEqual(new Set(['card-payment'])))
    expect(result.current.isLoading).toBe(true)
    expect(result.current.linkedPaymentsError).toBeNull()
  })

  it('keeps a failed read as an error until a retry settles', async () => {
    mockSplits.mockResolvedValue([])
    mockLinkedIds.mockRejectedValueOnce(new Error('Link query failed'))

    const { result } = renderHook(() => useDashboardSplits(range))
    await waitFor(() => expect(result.current.linkedPaymentsError).toBe('Link query failed'))
    expect(result.current.linkedPaymentIds).toBeNull()

    let resolveRetry: (ids: ReadonlySet<string>) => void = () => {}
    // The project targets ES2020, before Promise.withResolvers.
    mockLinkedIds.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRetry = resolve
      })
    )
    act(() => result.current.retry())
    expect(result.current.linkedPaymentsError).toBe('Link query failed')

    await act(async () => resolveRetry(new Set(['card-payment'])))
    expect(result.current.linkedPaymentsError).toBeNull()
    expect(result.current.linkedPaymentIds).toEqual(new Set(['card-payment']))
  })
})

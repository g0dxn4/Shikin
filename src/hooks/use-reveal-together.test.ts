import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REVEAL_CAP_MS, useRevealTogether } from './use-reveal-together'

describe('useRevealTogether', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits for pending sections after a first load so they arrive together', () => {
    const { result, rerender } = renderHook(
      ({ firstLoad, pending }) => useRevealTogether(firstLoad, pending),
      { initialProps: { firstLoad: true, pending: true } }
    )
    expect(result.current).toBe(false)
    rerender({ firstLoad: false, pending: true })
    expect(result.current).toBe(false)
    rerender({ firstLoad: false, pending: false })
    expect(result.current).toBe(true)
    rerender({ firstLoad: false, pending: true })
    expect(result.current).toBe(true)
  })

  it('stops waiting for a slow section after the cap', () => {
    vi.useFakeTimers()
    const { result, rerender } = renderHook(
      ({ firstLoad, pending }) => useRevealTogether(firstLoad, pending),
      { initialProps: { firstLoad: true, pending: true } }
    )
    rerender({ firstLoad: false, pending: true })
    act(() => {
      vi.advanceTimersByTime(REVEAL_CAP_MS - 1)
    })
    expect(result.current).toBe(false)
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(result.current).toBe(true)
  })

  it('shows data already at hand at once', () => {
    const { result } = renderHook(() => useRevealTogether(false, true))
    expect(result.current).toBe(true)
  })
})

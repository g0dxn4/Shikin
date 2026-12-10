import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCivilDay } from '@/hooks/use-civil-day'

describe('useCivilDay', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 4, 31, 23, 58))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('advances at local midnight without a remount', () => {
    const { result } = renderHook(() => useCivilDay())
    expect(result.current).toBe('2026-05-31')

    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(result.current).toBe('2026-05-31')

    act(() => {
      vi.advanceTimersByTime(2 * 60_000)
    })
    expect(result.current).toBe('2026-06-01')

    // The timer re-arms, so the next midnight is caught too.
    act(() => {
      vi.advanceTimersByTime(24 * 60 * 60_000)
    })
    expect(result.current).toBe('2026-06-02')
  })

  it('catches up when the window returns after the timers were held back', () => {
    const { result } = renderHook(() => useCivilDay())
    expect(result.current).toBe('2026-05-31')

    // A sleeping machine moves the clock without running the timer.
    vi.setSystemTime(new Date(2026, 5, 1, 7, 30))
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(result.current).toBe('2026-06-01')
  })

  it('stops listening once unmounted', () => {
    const { unmount } = renderHook(() => useCivilDay())
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

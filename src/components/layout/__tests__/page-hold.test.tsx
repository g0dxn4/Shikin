import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PageHold } from '../page-hold'
import { usePageReady } from '@/hooks/use-page-ready'

function Page({ name, ready = true }: { name: string; ready?: boolean }) {
  usePageReady(ready)
  return <p>{name}</p>
}

function held() {
  return document.querySelector<HTMLElement>('[aria-hidden="true"]')
}

describe('PageHold', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the previous page up until the next one has its first data, then swaps at once', () => {
    const { rerender } = render(
      <PageHold holdKey="/budgets">
        <Page key="budgets" name="Budgets" />
      </PageHold>
    )

    rerender(
      <PageHold holdKey="/goals">
        <Page key="goals" name="Goals" ready={false} />
      </PageHold>
    )
    expect(held()).toHaveTextContent('Budgets')
    expect(screen.getByText('Goals').parentElement).toHaveStyle({ visibility: 'hidden' })

    rerender(
      <PageHold holdKey="/goals">
        <Page key="goals" name="Goals" />
      </PageHold>
    )
    expect(held()).toBeNull()
    expect(screen.getByText('Goals').parentElement).not.toHaveStyle({ visibility: 'hidden' })
  })

  it('swaps straight away to a page with nothing to read', () => {
    const { rerender } = render(
      <PageHold holdKey="/budgets">
        <Page key="budgets" name="Budgets" />
      </PageHold>
    )
    rerender(
      <PageHold holdKey="/settings">
        <p>Settings</p>
      </PageHold>
    )
    expect(held()).toBeNull()
    expect(screen.queryByText('Budgets')).not.toBeInTheDocument()
  })

  it('shows the next page after a short cap when its read is slow', () => {
    vi.useFakeTimers()
    const { rerender } = render(
      <PageHold holdKey="/budgets">
        <Page key="budgets" name="Budgets" />
      </PageHold>
    )
    rerender(
      <PageHold holdKey="/goals">
        <Page key="goals" name="Goals" ready={false} />
      </PageHold>
    )
    expect(held()).not.toBeNull()
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(held()).toBeNull()
    expect(screen.getByText('Goals').parentElement).not.toHaveStyle({ visibility: 'hidden' })
  })
})

import { StrictMode, type ReactNode } from 'react'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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

/** Lets queued microtasks run, as they do before the browser paints the frame. */
async function settle() {
  await act(async () => {})
}

describe('PageHold', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the previous page up until the next one has its first data, then swaps at once', async () => {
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
    await settle()
    expect(held()).toHaveTextContent('Budgets')
    expect(screen.getByText('Goals').parentElement).toHaveStyle({ visibility: 'hidden' })

    rerender(
      <PageHold holdKey="/goals">
        <Page key="goals" name="Goals" />
      </PageHold>
    )
    await settle()
    expect(held()).toBeNull()
    expect(screen.getByText('Goals').parentElement).not.toHaveStyle({ visibility: 'hidden' })
  })

  it('holds under StrictMode, whose replayed effects briefly report the new page ready', async () => {
    const hold = (key: string, page: ReactNode) => (
      <StrictMode>
        <PageHold holdKey={key}>{page}</PageHold>
      </StrictMode>
    )
    const { rerender } = render(hold('/budgets', <Page key="budgets" name="Budgets" />))

    rerender(hold('/goals', <Page key="goals" name="Goals" ready={false} />))
    await settle()
    expect(held()).toHaveTextContent('Budgets')

    rerender(hold('/goals', <Page key="goals" name="Goals" />))
    await settle()
    expect(held()).toBeNull()
  })

  it('holds a page with a chosen file without touching the file input', async () => {
    const user = userEvent.setup()
    const { rerender } = render(
      <PageHold holdKey="/settings">
        <label>
          Backup
          <input type="file" />
        </label>
      </PageHold>
    )
    await user.upload(
      screen.getByLabelText('Backup'),
      new File(['{}'], 'backup.json', { type: 'application/json' })
    )
    expect(screen.getByLabelText<HTMLInputElement>('Backup').value).not.toBe('')

    rerender(
      <PageHold holdKey="/goals">
        <Page key="goals" name="Goals" ready={false} />
      </PageHold>
    )
    await settle()
    expect(held()?.querySelector('input[type="file"]')).not.toBeNull()
  })

  it('swaps in place when focus stays inside the page, as a tab switch does', async () => {
    const tabs = (key: string, panel: ReactNode) => (
      <PageHold holdKey={key}>
        <button type="button">All</button>
        {panel}
      </PageHold>
    )
    const { rerender } = render(tabs('/transactions|upcoming', <Page key="up" name="Upcoming" />))
    screen.getByRole('button', { name: 'All' }).focus()

    rerender(tabs('/transactions|', <Page key="all" name="All rows" ready={false} />))
    await settle()
    expect(held()).toBeNull()
    expect(screen.getByRole('button', { name: 'All' })).toHaveFocus()
    expect(screen.getByText('All rows').parentElement).not.toHaveStyle({ visibility: 'hidden' })
  })

  it('swaps straight away to a page with nothing to read', async () => {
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
    await settle()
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

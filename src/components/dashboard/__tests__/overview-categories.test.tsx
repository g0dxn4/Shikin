import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { OverviewCategories } from '../overview-categories'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } }),
}))

describe('OverviewCategories', () => {
  it('plots true shares of the displayed total, including no area for zero', () => {
    render(
      <MemoryRouter>
        <OverviewCategories
          items={[
            { categoryId: 'small', name: 'Smaller', amount: 10000, percent: 33, color: null },
            { categoryId: 'large', name: 'Larger', amount: 20000, percent: 67, color: null },
            { categoryId: 'zero', name: 'Zero', amount: 0, percent: 0, color: null },
          ]}
          total={30000}
          displayCurrency="USD"
          monthLabel="September"
          dateFrom="2026-09-01"
          dateTo="2026-09-30"
        />
      </MemoryRouter>
    )

    const ring = screen.getByRole('img', { name: 'summarySupport.outflows.chart' })
    const [large, small, zero] = ring.querySelectorAll('circle')
    const shares = [large, small, zero].map((slice) =>
      Number(slice.getAttribute('stroke-dasharray')?.split(' ')[0])
    )
    expect(shares[0]).toBeCloseTo(66.67, 2)
    expect(shares[1]).toBeCloseTo(33.33, 2)
    expect(shares[2]).toBe(0)
    expect(screen.getByRole('link', { name: 'Larger $200.00' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Smaller $100.00' })).toBeInTheDocument()
  })

  it('withholds the chart and preview when conversion is incomplete', () => {
    render(
      <MemoryRouter>
        <OverviewCategories
          items={[{ categoryId: 'food', name: 'Food', amount: 2500, percent: 100, color: null }]}
          total={2500}
          displayCurrency="USD"
          monthLabel="September"
          dateFrom="2026-09-01"
          dateTo="2026-09-30"
          unavailable
          unavailableMessage="Missing dated rates"
        />
      </MemoryRouter>
    )

    expect(screen.getByRole('status')).toHaveTextContent('Missing dated rates')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.queryByText('$25.00')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'summarySupport.outflows.details' })).toHaveAttribute(
      'href',
      '/spending-insights'
    )
  })

  it('keeps the preview bounded while all categories are available in a keyboard-dismissable sheet', async () => {
    const user = userEvent.setup()
    const items = Array.from({ length: 6 }, (_, index) => ({
      categoryId: `cat-${index}`,
      name: `Category ${index}`,
      amount: (index + 1) * 1000,
      percent: Math.round(((index + 1) / 21) * 1000) / 10,
      color: null,
    }))

    render(
      <MemoryRouter>
        <OverviewCategories
          items={items}
          total={21000}
          displayCurrency="USD"
          monthLabel="September"
          dateFrom="2026-09-01"
          dateTo="2026-09-30"
        />
      </MemoryRouter>
    )

    expect(screen.getByText('summarySupport.outflows.remaining').closest('li')).toHaveTextContent(
      '$60.00'
    )
    const preview = within(screen.getByRole('region', { name: 'summarySupport.outflows.title' }))
    expect(preview.getAllByRole('listitem')).toHaveLength(4)
    const more = screen.getByRole('button', { name: 'overview.showAllCategories' })
    expect(more).toHaveAttribute('aria-expanded', 'false')

    await user.click(more)
    const allCategories = screen.getByRole('dialog', { name: 'summarySupport.outflows.chart' })
    expect(within(allCategories).getAllByRole('listitem')).toHaveLength(6)
    const category = within(allCategories).getByRole('link', { name: /Category 0 \$10\.00/ })
    expect(category).toHaveAttribute(
      'href',
      '/transactions?type=expense&category=cat-0&dateFrom=2026-09-01&dateTo=2026-09-30'
    )
    expect(category).toHaveTextContent('4.8%')

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(more).toHaveFocus())
    expect(preview.getAllByRole('listitem')).toHaveLength(4)
  })
})

import { render, screen } from '@testing-library/react'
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

  it('includes the omitted categories in one slice until all categories are disclosed', async () => {
    const user = userEvent.setup()
    const items = Array.from({ length: 6 }, (_, index) => ({
      categoryId: `cat-${index}`,
      name: `Category ${index}`,
      amount: (index + 1) * 1000,
      percent: 10,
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
      '$30.00'
    )
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    const more = screen.getByRole('button', { name: 'overview.showAllCategories' })
    expect(more).toHaveAttribute('aria-expanded', 'false')

    await user.click(more)
    expect(screen.getByRole('button', { name: 'overview.showFewerCategories' })).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    expect(screen.getAllByRole('listitem')).toHaveLength(6)
    expect(screen.queryByText('summarySupport.outflows.remaining')).not.toBeInTheDocument()
  })
})

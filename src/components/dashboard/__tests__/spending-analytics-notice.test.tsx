import { render, screen } from '@testing-library/react'
import dayjs from 'dayjs'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { SpendingAnalytics } from '@/components/dashboard/spending-analytics'
import { buildDashboardAnalytics, type DashboardTransaction } from '@/lib/dashboard-analytics'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))

const row = (id: string, amount: number, date: string): DashboardTransaction => ({
  id,
  type: 'expense' as const,
  amount,
  currency: 'USD',
  date,
  status: 'posted',
  reporting_treatment: 'normal',
  transaction_kind: 'standard',
  is_archived: 0,
  category_id: null,
})

describe('SpendingAnalytics withheld figures', () => {
  it('explains that a partly linked card payment is why the figures are withheld', () => {
    const analytics = buildDashboardAnalytics({
      transactions: [
        row('groceries', 10000, '2024-06-05'),
        row('half-linked', 30000, '2024-06-10'),
      ],
      splits: [],
      preferredCurrency: 'USD',
      rates: [],
      now: dayjs('2024-06-15'),
      ambiguousPaymentIds: new Set(['half-linked']),
    })

    render(
      <MemoryRouter>
        <SpendingAnalytics analytics={analytics} isLoading={false} />
      </MemoryRouter>
    )

    expect(screen.getByText('currency.ambiguousRepayments')).toBeInTheDocument()
    expect(screen.queryByText('currency.derivedUnavailable')).not.toBeInTheDocument()
  })
})

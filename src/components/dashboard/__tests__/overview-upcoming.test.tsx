// First import: it is evaluated before anything that loads the mocked database module.
import {
  addAccount,
  addRule,
  addTransaction,
  closeUpcomingDatabase,
  databaseAdapter,
  openUpcomingDatabase,
} from '@/test/upcoming-fixture'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Upcoming } from '@/components/transactions/upcoming'
import { useUpcomingSchedule } from '@/hooks/use-upcoming-schedule'
import i18n from '@/i18n'
import { useRecurringStore } from '@/stores/recurring-store'
import { OverviewUpcoming } from '../overview-upcoming'
import { upcomingPreviewEnd } from '../upcoming-preview'

vi.mock('@/lib/database', () => databaseAdapter)

/** Home's own wiring: the page reads the schedule and hands it to the preview. */
function HomePreview({ today }: { today: string }) {
  return (
    <OverviewUpcoming
      today={today}
      schedule={useUpcomingSchedule(today, upcomingPreviewEnd(today))}
    />
  )
}

function renderHome() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<HomePreview today="2028-02-01" />} />
        <Route path="/transactions" element={<Upcoming />} />
      </Routes>
    </MemoryRouter>
  )
}

const preview = () => screen.findByRole('list')

function seed() {
  addAccount({ id: 'old', name: 'Old bank', is_archived: 1 })
  addRule({ id: 'a', description: 'Phone', amount: 1000, next_date: '2028-02-01' })
  addRule({ id: 'b', description: 'Rent', amount: 6500, currency: 'EUR', next_date: '2028-02-03' })
  addRule({
    id: 'c',
    description: 'Token',
    amount: 1234,
    currency: 'usdt',
    next_date: '2028-02-05',
  })
  addRule({ id: 'd', description: 'Insurance', amount: 5000, next_date: '2028-02-10' })
  addTransaction({
    id: 'insurance-pending',
    recurring_rule_id: 'd',
    date: '2028-02-10',
    description: 'Insurance',
    amount: 2000,
    status: 'pending',
  })
  // The fourteenth day is inside the window; the fifteenth is not.
  addRule({ id: 'e', description: 'Water', amount: 900, next_date: '2028-02-14' })
  addRule({ id: 'f', description: 'Outside', amount: 900, next_date: '2028-02-15' })
  addRule({ id: 'g', description: 'Paused gym', active: 0, next_date: '2028-02-02' })
  addRule({ id: 'h', description: 'Old gym', account_id: 'old', next_date: '2028-02-02' })
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2028, 1, 1, 12))
  openUpcomingDatabase()
  addAccount({ id: 'checking', name: 'Checking', currency: 'USD' })
  useRecurringStore.setState({ rules: [], fetchError: null, error: null, isLoading: false })
  await i18n.changeLanguage('en')
})

afterEach(() => {
  closeUpcomingDatabase()
  vi.useRealTimers()
})

describe('OverviewUpcoming', () => {
  it('previews four of the next fourteen days from the shared schedule and links to Upcoming', async () => {
    seed()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderHome()

    expect(screen.getByText('Loading the schedule')).toBeInTheDocument()
    const items = within(await preview()).getAllByRole('listitem')
    expect(items.map((item) => item.querySelector('p')?.textContent)).toEqual([
      'Phone',
      'Rent',
      'Token',
      'Insurance',
    ])
    expect(screen.getByText('5 due')).toBeInTheDocument()
    expect(screen.getByText('Next 14 days')).toBeInTheDocument()
    expect(items[1]).toHaveTextContent('−€65.00')
    // The code is screen-reader text only; the visible figure carries one marker.
    expect(items[1].querySelector('.sr-only')).toHaveTextContent('EUR')
    expect(items[2]).toHaveTextContent('−12.34 USDT')
    expect(items[3]).toHaveTextContent('Pending')
    expect(items[3]).toHaveTextContent('−$20.00')
    expect(items[0]).toHaveTextContent('Projected')
    expect(screen.queryByText('Water')).not.toBeInTheDocument()
    expect(screen.queryByText('Paused gym')).not.toBeInTheDocument()

    await user.click(screen.getByRole('link', { name: 'See everything upcoming' }))
    const upcoming = await screen.findByRole('list', { name: 'Due in the next 30 days' })
    expect(within(upcoming).getByText('Water')).toBeInTheDocument()
    expect(within(upcoming).queryByText('Paused gym')).not.toBeInTheDocument()
  })

  it('shows the last schedule at once on a return visit while it is read again', async () => {
    seed()
    const first = renderHome()
    await preview()
    first.unmount()

    addRule({ id: 'i', description: 'Streaming', amount: 500, next_date: '2028-02-02' })
    renderHome()
    expect(screen.queryByText('Loading the schedule')).not.toBeInTheDocument()
    const panel = screen.getByRole('region', { name: 'Coming up' })
    const held = within(panel).getByRole('list')
    expect(within(held).getByText('Insurance')).toBeInTheDocument()
    expect(panel).toHaveAttribute('aria-busy', 'true')
    expect(await within(held).findByText('Streaming')).toBeInTheDocument()
    expect(within(held).queryByText('Insurance')).not.toBeInTheDocument()
    expect(panel).toHaveAttribute('aria-busy', 'false')
  })

  it('points the link at the Upcoming tab', async () => {
    renderHome()
    expect(await screen.findByText('Nothing unsettled is due in this window.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'See everything upcoming' })).toHaveAttribute(
      'href',
      '/transactions?tab=upcoming'
    )
  })

  it('recovers from a failed read with retry', async () => {
    const database = openUpcomingDatabase()
    addAccount({ id: 'checking', name: 'Checking', currency: 'USD' })
    addRule({ id: 'a', description: 'Phone', next_date: '2028-02-02' })
    database.exec('ALTER TABLE transactions RENAME TO transactions_offline')
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderHome()

    expect(await screen.findByText('Couldn’t load the schedule.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'See everything upcoming' })).toBeInTheDocument()
    database.exec('ALTER TABLE transactions_offline RENAME TO transactions')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(within(await preview()).getByText('Phone')).toBeInTheDocument()
  })

  it('renders in Spanish', async () => {
    seed()
    await i18n.changeLanguage('es')
    renderHome()
    const items = within(await preview()).getAllByRole('listitem')
    expect(screen.getByRole('heading', { name: 'Próximos pagos' })).toBeInTheDocument()
    expect(screen.getByText('5 por vencer')).toBeInTheDocument()
    expect(items[0]).toHaveTextContent('Previsto')
    expect(items[1]).toHaveTextContent('65.00 EUR')
    expect(items[2]).toHaveTextContent('12.34 USDT')
    expect(items[3]).toHaveTextContent('Pendiente')
    expect(screen.getByRole('link', { name: 'Ver todo lo próximo' })).toBeInTheDocument()
  })
})

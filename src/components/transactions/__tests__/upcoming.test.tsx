// First import: it is evaluated before anything that loads the mocked database module.
import {
  addAccount,
  addLink,
  addRule,
  addStatement,
  addTransaction,
  closeUpcomingDatabase,
  databaseAdapter,
  openUpcomingDatabase,
  tableCounts,
} from '@/test/upcoming-fixture'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { formatNativeMoney } from '@/lib/money'
import { invalidateTransactionPage } from '@/lib/transaction-query-events'
import { useRecurringStore } from '@/stores/recurring-store'
import { useUIStore } from '@/stores/ui-store'
import { Upcoming } from '../upcoming'

vi.mock('@/lib/database', () => databaseAdapter)

function renderUpcoming(entry = '/transactions?tab=upcoming') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Upcoming />
    </MemoryRouter>
  )
}

const dueList = () => screen.findByRole('list', { name: 'Due in the next 30 days' })
const rulesList = () => screen.findByRole('list', { name: 'Repeating rules' })

function seedSchedule() {
  addAccount({ id: 'card', name: 'Visa', type: 'credit_card' })
  addRule({ id: 'rent', description: 'Rent', amount: 120000, next_date: '2028-02-03' })
  addRule({
    id: 'salary',
    description: 'Salary',
    type: 'income',
    amount: 500000,
    next_date: '2028-02-15',
  })
  addRule({
    id: 'gym',
    description: 'Gym',
    amount: 3700,
    frequency: 'weekly',
    next_date: '2028-01-25',
  })
  addTransaction({ id: 'gym-paid', recurring_rule_id: 'gym', date: '2028-02-01', amount: 3700 })
  addStatement({
    id: 'visa-feb',
    account_id: 'card',
    due_date: '2028-02-12',
    statement_balance: 50000,
    paid_amount: 20000,
  })
  addLink({ id: 'visa-link', statement_id: 'visa-feb', amount: 20000 })
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2028, 1, 1, 12))
  openUpcomingDatabase()
  addAccount({ id: 'checking', name: 'Checking', currency: 'USD' })
  useRecurringStore.setState({ rules: [], fetchError: null, error: null, isLoading: false })
  useUIStore.setState({ recurringDialogOpen: false, editingRecurringId: null })
  await i18n.changeLanguage('en')
})

afterEach(() => {
  closeUpcomingDatabase()
  vi.useRealTimers()
})

describe('Upcoming', () => {
  it('shows due items and repeating rules as two equal-width peers', async () => {
    seedSchedule()
    const { container } = renderUpcoming()
    const due = await dueList()

    // From xl one full-height row: both panels share its edges and only their lists scroll.
    expect(container.firstElementChild).toHaveClass(
      'grid',
      'xl:grid-cols-2',
      'xl:h-full',
      'xl:grid-rows-[minmax(0,1fr)]'
    )
    const duePanel = screen.getByRole('region', { name: 'Due schedule' })
    const rulesPanel = screen.getByRole('region', { name: 'Repeating' })
    for (const panel of [duePanel, rulesPanel]) expect(panel).toHaveClass('h-full', 'xl:min-h-0')
    // The due rows hold no controls: the scroller itself takes keyboard focus.
    const dueScroller = within(duePanel).getByRole('group', { name: 'Due schedule' })
    expect(dueScroller).toHaveAttribute('tabindex', '0')
    expect(dueScroller).toHaveClass('xl:flex-1', 'xl:overflow-y-auto')
    expect(dueScroller).toContainElement(due)
    expect(screen.getByRole('heading', { level: 2, name: 'Due schedule' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Repeating' })).toBeInTheDocument()

    const counts = within(screen.getByLabelText('Unsettled items by due date'))
    const counter = (label: string) => counts.getByText(label).parentElement!
    expect(counts.getByText('Overdue').nextElementSibling).toHaveTextContent('1')
    expect(counts.getByText('Next 7 days').nextElementSibling).toHaveTextContent('1')
    expect(counts.getByText('8–30 days').nextElementSibling).toHaveTextContent('6')
    // Native totals under each count: outflows plain, income green, never combined.
    expect(within(counter('Overdue')).getByText('−$37.00')).toBeInTheDocument()
    expect(within(counter('Next 7 days')).getByText('−$1,200.00')).toBeInTheDocument()
    expect(within(counter('8–30 days')).getByText('−$448.00')).not.toHaveClass('text-success')
    expect(within(counter('8–30 days')).getByText('+$5,000.00')).toHaveClass('text-success')

    const overdue = screen.getByRole('heading', { level: 3, name: 'Overdue' }).closest('section')!
    expect(within(overdue).getByText('Gym')).toBeInTheDocument()
    expect(within(overdue).getByText('7 days overdue')).toBeInTheDocument()

    const rows = within(due).getAllByRole('listitem')
    expect(rows.map((row) => row.querySelector('time')?.getAttribute('dateTime'))).toEqual([
      '2028-02-01',
      '2028-02-03',
      '2028-02-08',
      '2028-02-12',
      '2028-02-15',
      '2028-02-15',
      '2028-02-22',
      '2028-02-29',
    ])
    expect(rows[0]).toHaveTextContent('Paid')
    expect(rows[1]).toHaveTextContent('Rent')
    expect(rows[1]).toHaveTextContent('Projected')
    expect(within(rows[1]).getByText('−$1,200.00')).not.toHaveClass('text-success')
    expect(rows[3]).toHaveTextContent('Visa statement')
    expect(rows[3]).toHaveTextContent('Recorded statement')
    expect(rows[3]).toHaveTextContent('−$300.00')
    const salary = rows.find((row) => row.textContent?.includes('Salary'))!
    expect(within(salary).getByText('+$5,000.00')).toHaveClass('text-success')
  })

  it('re-reads when a transaction change is announced', async () => {
    addRule({ id: 'rent', description: 'Rent', amount: 120000, next_date: '2028-02-03' })
    renderUpcoming()
    const due = await dueList()
    expect(within(due).getByRole('listitem')).toHaveTextContent('Projected')

    addTransaction({ id: 'rent-paid', recurring_rule_id: 'rent', date: '2028-02-03' })
    act(() => invalidateTransactionPage('add'))

    await waitFor(() => expect(within(due).getByRole('listitem')).toHaveTextContent('Paid'))
  })

  it('pages long schedules and rule lists', async () => {
    addRule({ id: 'coffee', description: 'Coffee', amount: 100, frequency: 'daily' })
    for (let index = 0; index < 11; index++)
      addRule({ id: `sub-${index}`, description: `Subscription ${index}`, next_date: '2028-03-02' })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()

    const due = await dueList()
    expect(within(due).getAllByRole('listitem')).toHaveLength(10)
    await user.click(screen.getByRole('button', { name: 'Show 10 more' }))
    expect(within(due).getAllByRole('listitem')).toHaveLength(20)

    const rules = await rulesList()
    expect(within(rules).getAllByRole('listitem')).toHaveLength(10)
    expect(screen.getByText('10 of 12')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show 2 more' }))
    expect(within(rules).getAllByRole('listitem')).toHaveLength(12)
  })

  it('opens the shared rule dialog by exact id, or empty for a new rule, from mouse and keyboard', async () => {
    addRule({ id: 'rent-id', description: 'Rent', amount: 120000 })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()
    await rulesList()
    const before = tableCounts()

    await user.click(screen.getByRole('button', { name: 'Edit Rent' }))
    expect(useUIStore.getState()).toMatchObject({
      recurringDialogOpen: true,
      editingRecurringId: 'rent-id',
    })

    useUIStore.setState({ recurringDialogOpen: false, editingRecurringId: null })
    screen.getByRole('button', { name: 'Edit Rent' }).focus()
    await user.keyboard('{Enter}')
    expect(useUIStore.getState().editingRecurringId).toBe('rent-id')

    useUIStore.setState({ recurringDialogOpen: false, editingRecurringId: null })
    screen.getByRole('button', { name: 'Add rule' }).focus()
    await user.keyboard(' ')
    expect(useUIStore.getState()).toMatchObject({
      recurringDialogOpen: true,
      editingRecurringId: null,
    })
    expect(tableCounts()).toEqual(before)
  })

  it('pauses and resumes a rule and takes it off the schedule while paused', async () => {
    addRule({ id: 'rent', description: 'Rent', amount: 120000, next_date: '2028-02-03' })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()
    await dueList()

    await user.click(screen.getByRole('button', { name: 'Pause Rent' }))
    const rules = await rulesList()
    await waitFor(() => expect(within(rules).getByText('Paused')).toBeInTheDocument())
    expect(await screen.findByText('Nothing is due in the next 30 days.')).toBeInTheDocument()
    expect(screen.getByText('0 active · 1 paused')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Resume Rent' }))
    const due = await dueList()
    expect(within(due).getByText('Rent')).toBeInTheDocument()
    expect(screen.getByText('1 active · 0 paused')).toBeInTheDocument()
  })

  it('deletes a rule only after a plain confirmation, keeping what it already created', async () => {
    addRule({ id: 'rent', description: 'Rent', amount: 120000, next_date: '2028-02-03' })
    addRule({ id: 'gym', description: 'Gym', amount: 3700, next_date: '2028-02-05' })
    addTransaction({ id: 'rent-paid', recurring_rule_id: 'rent', date: '2028-01-03' })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()
    const due = await dueList()
    expect(within(due).getByText('Rent')).toBeInTheDocument()
    const before = tableCounts()

    // Cancelling changes nothing.
    await user.click(screen.getByRole('button', { name: 'Delete Rent' }))
    const confirm = await screen.findByRole('dialog', { name: 'Delete this repeating rule?' })
    expect(confirm).toHaveTextContent(
      '“Rent” will stop creating entries. Entries it already created stay in your transactions, and no future ones will be added.'
    )
    await user.click(within(confirm).getByRole('button', { name: 'Keep rule' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(tableCounts()).toEqual(before)
    expect(screen.getByRole('button', { name: 'Delete Rent' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Delete Rent' }))
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete rule' })
    )

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const rules = await rulesList()
    expect(within(rules).queryByText('Rent')).not.toBeInTheDocument()
    expect(within(rules).getByText('Gym')).toBeInTheDocument()
    expect(within(await dueList()).queryByText('Rent')).not.toBeInTheDocument()
    expect(screen.getByText('1 active · 0 paused')).toBeInTheDocument()
    expect(tableCounts()).toEqual({ ...before, recurring_rules: 1 })
    expect(screen.getByRole('heading', { level: 2, name: 'Repeating' })).toHaveFocus()
  })

  it.each([
    [
      'changed',
      "UPDATE recurring_rules SET amount = 130000 WHERE id = 'rent'",
      '“Rent” was changed elsewhere after you opened it, so nothing was deleted.',
    ],
    [
      'already deleted',
      "DELETE FROM recurring_rules WHERE id = 'rent'",
      '“Rent” was already deleted elsewhere, so there was nothing to delete.',
    ],
  ])(
    'refuses to delete a rule that was %s while the confirmation was open',
    async (kind, sql, message) => {
      addRule({ id: 'rent', description: 'Rent', amount: 120000, next_date: '2028-02-03' })
      addTransaction({ id: 'rent-paid', recurring_rule_id: 'rent', date: '2028-01-03' })
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      renderUpcoming()
      await dueList()
      await user.click(screen.getByRole('button', { name: 'Delete Rent' }))
      const confirm = await screen.findByRole('dialog')
      // Another client writes while the question is on screen.
      if (kind === 'already deleted') {
        await databaseAdapter.execute(
          "UPDATE transactions SET recurring_rule_id = NULL WHERE recurring_rule_id = 'rent'"
        )
      }
      await databaseAdapter.execute(sql)
      const before = tableCounts()

      await user.click(within(confirm).getByRole('button', { name: 'Delete rule' }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent(message)
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(tableCounts()).toEqual(before)
      if (kind === 'changed') {
        const rules = await rulesList()
        // Still there, now with the details another client saved.
        expect(within(rules).getByText('Rent')).toBeInTheDocument()
        expect(within(rules).getByText('−$1,300.00')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Delete Rent' })).toHaveFocus()
      } else {
        expect(await screen.findByText('No repeating rules yet')).toBeInTheDocument()
      }
    }
  )

  it('tells a Spanish reader that the rule changed and nothing was deleted', async () => {
    addRule({ id: 'rent', description: 'Alquiler', amount: 120000 })
    await i18n.changeLanguage('es')
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()
    await screen.findByRole('list', { name: 'Reglas recurrentes' })
    await user.click(screen.getByRole('button', { name: 'Eliminar Alquiler' }))
    const confirm = await screen.findByRole('dialog')
    await databaseAdapter.execute(
      "UPDATE recurring_rules SET frequency = 'weekly' WHERE id = 'rent'"
    )

    await user.click(within(confirm).getByRole('button', { name: 'Eliminar regla' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '«Alquiler» se modificó en otro lugar después de abrirla, así que no se eliminó nada.'
    )
    expect(tableCounts().recurring_rules).toBe(1)
  })

  it('offers delete for a transfer rule that can be neither edited nor resumed', async () => {
    addRule({ id: 'move', description: 'Move money', type: 'transfer', active: 0 })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()
    await rulesList()

    expect(screen.queryByRole('button', { name: 'Edit Move money' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete Move money' }))
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete rule' })
    )

    expect(await screen.findByText('No repeating rules yet')).toBeInTheDocument()
    expect(tableCounts().recurring_rules).toBe(0)
  })

  it('says the same in Spanish and reports a delete that fails', async () => {
    addRule({ id: 'rent', description: 'Alquiler' })
    await i18n.changeLanguage('es')
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()
    await screen.findByRole('list', { name: 'Reglas recurrentes' })

    await user.click(screen.getByRole('button', { name: 'Eliminar Alquiler' }))
    const confirm = await screen.findByRole('dialog', { name: '¿Eliminar esta regla recurrente?' })
    expect(confirm).toHaveTextContent('Los que ya creó se quedan en tus transacciones')

    const realRemove = useRecurringStore.getState().remove
    useRecurringStore.setState({
      remove: vi.fn().mockRejectedValueOnce(new Error('database is locked')),
    })
    try {
      await user.click(within(confirm).getByRole('button', { name: 'Eliminar regla' }))

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'No se pudo eliminar la regla: database is locked'
      )
    } finally {
      useRecurringStore.setState({ remove: realRemove })
    }
    expect(screen.getByRole('button', { name: 'Eliminar Alquiler' })).toBeInTheDocument()
    expect(tableCounts().recurring_rules).toBe(1)
  })

  it('marks archived and missing accounts and unknown currencies without inventing one', async () => {
    addAccount({ id: 'old', name: 'Old bank', is_archived: 1 })
    addRule({ id: 'archived', description: 'Archived rule', account_id: 'old' })
    addRule({ id: 'orphan', description: 'Orphan rule', account_id: 'gone' })
    addRule({ id: 'nocode', description: 'Mystery', amount: 1234, currency: null })
    renderUpcoming()
    const rules = await rulesList()
    const row = (name: string) => within(rules).getByText(name).closest('li')!

    expect(row('Archived rule')).toHaveTextContent('Account archived')
    expect(row('Orphan rule')).toHaveTextContent('Account missing')
    expect(row('Mystery')).toHaveTextContent('12.34 · no currency recorded')
    expect(await screen.findByText(/could not be projected/)).toBeInTheDocument()
  })

  it('shows the monthly estimate per currency only on demand', async () => {
    addRule({ id: 'weekly', description: 'Cleaner', frequency: 'weekly', amount: 3700 })
    addRule({ id: 'rent', description: 'Rent', amount: 120000, currency: 'EUR' })
    addRule({ id: 'bad', description: 'Broken', frequency: 'bogus', currency: 'MXN' })
    addRule({ id: 'salary', description: 'Salary', type: 'income', amount: 900000 })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()
    await rulesList()

    const toggle = screen.getByRole('button', { name: 'Monthly cost estimate' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(/a month/)).not.toBeInTheDocument()
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('≈ €1,200.00 a month')).toBeInTheDocument()
    expect(screen.getByText('≈ $160.77 a month')).toBeInTheDocument()
    expect(screen.getByText(/MXN total withheld/)).toBeInTheDocument()
    expect(screen.getByText('Not estimated: Broken.')).toBeInTheDocument()
    expect(screen.getByText(/From 3 active repeating expenses/)).toBeInTheDocument()
  })

  it('renders in Spanish', async () => {
    seedSchedule()
    addRule({ id: 'eur', description: 'Alquiler', amount: 120000, currency: 'EUR' })
    await i18n.changeLanguage('es')
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()
    await screen.findByRole('list', { name: 'Vencen en los próximos 30 días' })

    expect(screen.getByRole('heading', { name: 'Calendario de vencimientos' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Recurrentes' })).toBeInTheDocument()
    expect(screen.getByText('Vencido hace 7 días')).toBeInTheDocument()
    expect(screen.getByText('Estado de cuenta de Visa')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Costo mensual estimado' }))
    // Testing Library collapses the locale's non-breaking spaces in rendered text.
    const euros = formatNativeMoney(120000, 'EUR', 'es').replace(/\s+/g, ' ')
    expect(screen.getByText(`≈ ${euros} al mes`)).toBeInTheDocument()
  })

  it('shows empty states when nothing repeats or comes due', async () => {
    renderUpcoming()
    expect(await screen.findByText('Nothing is due in the next 30 days.')).toBeInTheDocument()
    expect(screen.getByText('No repeating rules yet')).toBeInTheDocument()
  })

  it('recovers from a failed schedule read with retry', async () => {
    const database = openUpcomingDatabase()
    addAccount({ id: 'checking', name: 'Checking', currency: 'USD' })
    addRule({ id: 'rent', description: 'Rent', next_date: '2028-02-03' })
    database.exec('ALTER TABLE credit_card_statements RENAME TO statements_offline')
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()

    expect(await screen.findByText('Couldn’t load the due schedule.')).toBeInTheDocument()
    database.exec('ALTER TABLE statements_offline RENAME TO credit_card_statements')
    await user.click(screen.getAllByRole('button', { name: 'Try again' })[0])
    expect(within(await dueList()).getByText('Rent')).toBeInTheDocument()
  })

  it('moves focus to the repeating rules when opened at #repeating', async () => {
    addRule({ id: 'rent', description: 'Rent' })
    renderUpcoming('/transactions?tab=upcoming#repeating')
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Repeating' })).toHaveFocus()
    )
  })

  it('keeps the cached rules and says so when a refresh fails, then clears it on retry', async () => {
    addRule({ id: 'rent', description: 'Rent', next_date: '2028-02-03' })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()
    const rules = await rulesList()
    expect(within(rules).getByText('Rent')).toBeInTheDocument()

    act(() => useRecurringStore.setState({ fetchError: 'Database is busy' }))

    const notice = await screen.findByText(/Couldn’t refresh repeating rules/)
    expect(within(rules).getByText('Rent')).toBeInTheDocument()
    expect(screen.queryByText('Couldn’t load repeating rules.')).not.toBeInTheDocument()
    await user.click(within(notice.parentElement!).getByRole('button', { name: 'Try again' }))
    await waitFor(() =>
      expect(screen.queryByText(/Couldn’t refresh repeating rules/)).not.toBeInTheDocument()
    )
    expect(within(await rulesList()).getByText('Rent')).toBeInTheDocument()
  })

  it('gives a transfer rule pause only, and never offers resume for a rule that cannot post', async () => {
    addAccount({ id: 'old', name: 'Old bank', is_archived: 1 })
    addAccount({ id: 'snap', name: 'Broker', account_mode: 'snapshot_only' })
    addRule({
      id: 'move',
      description: 'Move money',
      type: 'transfer',
      to_account_id: 'checking',
    })
    addRule({ id: 'archived', description: 'Old bill', account_id: 'old', active: 0 })
    addRule({ id: 'broker', description: 'Broker fee', account_id: 'snap', active: 0 })
    addRule({ id: 'paused-move', description: 'Paused move', type: 'transfer', active: 0 })
    addRule({ id: 'ok', description: 'Gym', active: 0 })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderUpcoming()
    await rulesList()

    expect(screen.queryByRole('button', { name: 'Edit Move money' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pause Move money' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Edit Gym' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resume Gym' })).not.toHaveAttribute('aria-disabled')

    for (const name of ['Old bill', 'Broker fee', 'Paused move']) {
      const resume = screen.getByRole('button', { name: new RegExp(`Can’t resume ${name}`) })
      expect(resume).toHaveAttribute('aria-disabled', 'true')
      await user.click(resume)
    }
    expect(screen.getByText('Account tracks balance only')).toBeInTheDocument()
    const paused = useRecurringStore.getState().rules.filter((rule) => rule.active === 0)
    expect(paused.map((rule) => rule.id).sort()).toEqual([
      'archived',
      'broker',
      'ok',
      'paused-move',
    ])
  })

  it('moves its window to the new day when the page is back after midnight', async () => {
    addRule({ id: 'rent', description: 'Rent', next_date: '2028-02-03' })
    renderUpcoming()
    await dueList()
    expect(screen.queryByRole('heading', { level: 3, name: 'Overdue' })).not.toBeInTheDocument()

    await act(async () => {
      vi.setSystemTime(new Date(2028, 1, 4, 9))
      window.dispatchEvent(new Event('focus'))
    })

    // Rent was due on the 3rd: opened on the 4th, it is overdue instead of "coming up".
    expect(await screen.findByRole('heading', { level: 3, name: 'Overdue' })).toBeInTheDocument()
  })
})

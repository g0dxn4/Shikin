import type * as ScopedReadModule from '@/lib/scoped-report-read'
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n from '@/i18n'
vi.mock('@/lib/scoped-report-read', async (importOriginal) => ({
  ...(await importOriginal<typeof ScopedReadModule>()),
  readScopedSnapshot: vi.fn(),
}))
import { readScopedSnapshot } from '@/lib/scoped-report-read'
import { scopedFixture, fixtureBudget, deferred } from '@/test/scoped-fixture'
import { BudgetForm } from '../budget-form'
import { useCurrencyStore } from '@/stores/currency-store'
const read = vi.mocked(readScopedSnapshot)
beforeEach(() => {
  read.mockReset()
  read.mockResolvedValue(scopedFixture())
  useCurrencyStore.setState({ mainCurrency: 'MXN', preferredCurrency: 'USD', manualRates: [] })
})
describe('scoped budget form', () => {
  it('uses DB main, not a preference/draft fallback and submits canonical advanced scope', async () => {
    useCurrencyStore.setState({ mainCurrency: 'USD', preferredCurrency: 'USD' })
    const submit = vi.fn()
    const user = userEvent.setup()
    render(<BudgetForm onSubmit={submit} />)
    await screen.findByRole('option', { name: 'Food' })
    expect(screen.getByLabelText('Currency')).toHaveValue('MXN')
    await user.type(screen.getByLabelText('Budget Name'), 'Food plan')
    await user.selectOptions(screen.getByLabelText('Category'), 'food')
    await user.clear(screen.getByLabelText(/Amount.*MXN/))
    await user.type(screen.getByLabelText(/Amount.*MXN/), '1000')
    await user.click(screen.getByText('Advanced scope · accounts, categories & tags'))
    await user.click(
      within(screen.getByRole('group', { name: 'Include source accounts' })).getByLabelText('Bank')
    )
    await user.type(screen.getByLabelText('Include tags'), ' Business, business')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(submit).toHaveBeenCalled())
    expect(submit.mock.calls[0][0]).toMatchObject({
      currency: 'MXN',
      amount: 1000,
      expectedMainCurrency: 'MXN',
      scope: { accountIds: ['bank'], categoryIds: ['food'], tags: ['business'], excludeTags: [] },
    })
  })
  it('clears currency edits, requires re-entry, keeps inactive and net controls editable', async () => {
    const budget = fixtureBudget()
    budget.current.is_active = 0
    const submit = vi.fn()
    const user = userEvent.setup()
    render(<BudgetForm budget={budget} onSubmit={submit} />)
    await screen.findByRole('option', { name: 'Food' })
    await user.click(screen.getByText('Currency, measure & active status'))
    await user.selectOptions(screen.getByLabelText('Currency'), 'EUR')
    expect(screen.getByLabelText(/Amount.*EUR/)).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(submit).not.toHaveBeenCalled()
    await user.type(screen.getByLabelText(/Amount.*EUR/), '50')
    await user.selectOptions(screen.getByLabelText('Measure'), 'net_consumption')
    await user.click(screen.getByLabelText('Active budget'))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          currency: 'EUR',
          amount: 50,
          basis: 'net_consumption',
          isActive: true,
        })
      )
    )
  })
  it('preserves dangling selections and requires explicit resolution', async () => {
    const budget = fixtureBudget()
    budget.current.category_id = null
    budget.current.scope_json = '{"accountIds":["deleted"],"categoryIds":["gone"]}'
    render(<BudgetForm budget={budget} onSubmit={vi.fn()} />)
    await screen.findByRole('option', { name: 'Food' })
    fireEvent.click(screen.getByText('Advanced scope · accounts, categories & tags'))
    expect(screen.getByLabelText('Missing reference: deleted')).toBeChecked()
    expect(screen.getByRole('option', { name: 'Missing reference: gone' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })
  it('guards default currency drafts when DB authority changes and avoids unmounted load updates', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<BudgetForm onSubmit={vi.fn()} />)
    await screen.findByRole('option', { name: 'Food' })
    await user.type(screen.getByLabelText('Budget Name'), 'Draft')
    act(() => useCurrencyStore.setState({ mainCurrency: 'EUR', preferredCurrency: 'EUR' }))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent(/changed/i)
    unmount()
    const pending = deferred<ReturnType<typeof scopedFixture>>()
    read.mockReturnValueOnce(pending.promise)
    const next = render(<BudgetForm onSubmit={vi.fn()} />)
    next.unmount()
    await act(async () => pending.resolve(scopedFixture()))
  })
  it('keeps a currency picked while the first read is still pending', async () => {
    const pending = deferred<ReturnType<typeof scopedFixture>>()
    read.mockReset()
    read.mockReturnValueOnce(pending.promise)
    const submit = vi.fn()
    const user = userEvent.setup()
    render(<BudgetForm onSubmit={submit} />)
    await user.type(screen.getByLabelText('Budget Name'), 'Trip')
    await user.click(screen.getByText('Currency, measure & active status'))
    await user.selectOptions(screen.getByLabelText('Currency'), 'EUR')
    await user.type(screen.getByLabelText(/Amount.*EUR/), '100')
    // The database default (MXN) arrives late and must not replace the chosen currency.
    await act(async () => pending.resolve(scopedFixture()))
    await screen.findByRole('option', { name: 'Food' })
    expect(screen.getByLabelText('Currency')).toHaveValue('EUR')
    expect(screen.getByLabelText(/Amount.*EUR/)).toHaveValue('100')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(submit).toHaveBeenCalled())
    expect(submit.mock.calls[0][0]).toMatchObject({ currency: 'EUR', amount: 100 })
    expect(submit.mock.calls[0][0]).not.toHaveProperty('expectedMainCurrency')
  })

  it('keeps a currency picked after a failed first read when the retry succeeds', async () => {
    read.mockReset()
    read.mockRejectedValueOnce(new Error('Offline'))
    read.mockResolvedValueOnce(scopedFixture())
    const user = userEvent.setup()
    render(<BudgetForm onSubmit={vi.fn()} />)
    await screen.findByRole('alert')
    await user.click(screen.getByText('Currency, measure & active status'))
    await user.selectOptions(screen.getByLabelText('Currency'), 'EUR')
    await user.click(screen.getByRole('button', { name: 'Refresh from database' }))
    await screen.findByRole('option', { name: 'Food' })
    expect(screen.getByLabelText('Currency')).toHaveValue('EUR')
  })

  it('shows snapshot failure and retries without enabling an unconfigured default', async () => {
    read.mockRejectedValueOnce(new Error('Offline'))
    const user = userEvent.setup()
    render(<BudgetForm onSubmit={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Refresh from database' }))
    await screen.findByRole('option', { name: 'Food' })
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })
  it('pins the complete create payload without sparse omission', async () => {
    const submit = vi.fn()
    render(<BudgetForm onSubmit={submit} />)
    expect(screen.queryByLabelText(/apply this change/i)).not.toBeInTheDocument()
    await screen.findByRole('option', { name: 'Food' })
    fireEvent.change(screen.getByLabelText('Budget Name'), { target: { value: ' New ' } })
    fireEvent.change(screen.getByLabelText(/Amount.*MXN/), { target: { value: '12.34' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(submit).toHaveBeenCalled())
    expect(submit.mock.calls[0][0]).toEqual({
      name: 'New',
      amount: 12.34,
      period: 'monthly',
      currency: 'MXN',
      basis: 'gross_cashflow',
      isActive: true,
      expectedMainCurrency: 'MXN',
      scope: {
        accountIds: [],
        excludeAccountIds: [],
        categoryIds: [],
        excludeCategoryIds: [],
        tags: [],
        excludeTags: [],
      },
    })
  })
  it('pins untouched edit fields including raw spaced name and scope', async () => {
    const submit = vi.fn()
    const budget = fixtureBudget()
    budget.current.name = ' Food '
    render(<BudgetForm budget={budget} onSubmit={submit} />)
    await screen.findByRole('option', { name: 'Food' })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(submit).toHaveBeenCalled())
    expect(submit.mock.calls[0][0]).toEqual({})
  })
  it('uses the current plan, never the displayed historical definition, even for an override-only edit', async () => {
    const submit = vi.fn()
    const user = userEvent.setup()
    const budget = fixtureBudget()
    budget.current = {
      ...budget.current,
      amount: 12500,
      currency: 'EUR',
      period: 'yearly',
      basis: 'net_consumption',
      category_id: 'other',
    }
    render(<BudgetForm budget={budget} onSubmit={submit} />)
    await screen.findByRole('option', { name: 'Food' })
    expect(screen.getByLabelText('Budget Amount (EUR)')).toHaveValue('125.00')
    expect(screen.getByLabelText('Period')).toHaveValue('yearly')
    expect(screen.getByLabelText('Category')).toHaveValue('other')
    expect(screen.getByLabelText('Measure')).toHaveValue('net_consumption')
    const checkbox = screen.getByRole('checkbox', { name: 'Also apply this change to past months' })
    expect(checkbox).not.toBeChecked()
    expect(checkbox).toHaveAccessibleDescription(/all past periods/i)
    await user.click(screen.getByText('Also apply this change to past months'))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(submit).toHaveBeenCalledWith({ applyToPastPeriods: true }))
  })

  it('explains the whole-plan override in Spanish', async () => {
    await i18n.changeLanguage('es')
    try {
      render(<BudgetForm budget={fixtureBudget()} onSubmit={vi.fn()} />)
      const checkbox = screen.getByRole('checkbox', {
        name: 'Aplicar este cambio también a los meses anteriores',
      })
      expect(checkbox).toHaveAccessibleDescription(/todos los períodos anteriores/)
    } finally {
      await i18n.changeLanguage('en')
    }
  })

  it('pins changed edit fields and explicit scope clearing', async () => {
    const submit = vi.fn()
    render(<BudgetForm budget={fixtureBudget()} onSubmit={submit} />)
    await screen.findByRole('option', { name: 'Food' })
    fireEvent.change(screen.getByLabelText('Budget Name'), { target: { value: ' Changed ' } })
    fireEvent.change(screen.getByLabelText(/Amount.*MXN/), { target: { value: '25' } })
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: '__all' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(submit).toHaveBeenCalled())
    expect(submit.mock.calls[0][0]).toEqual({
      name: 'Changed',
      amount: 25,
      scope: {},
    })
  })
  it.each(['{"categoryIds":"bad"}', 'bad'])(
    'submits an explicit replacement after clearing damaged scope %j',
    async (scopeJson) => {
      const submit = vi.fn()
      const budget = fixtureBudget()
      budget.current.scope_json = scopeJson
      render(<BudgetForm budget={budget} onSubmit={submit} />)
      await screen.findByRole('option', { name: 'Food' })
      fireEvent.click(screen.getByRole('button', { name: 'Explicitly clear this scope' }))
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(submit).toHaveBeenCalledWith({ scope: {} }))
    }
  )
})

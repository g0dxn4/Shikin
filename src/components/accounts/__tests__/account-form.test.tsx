import { beforeAll, describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AccountForm } from '../account-form'
import { useCurrencyStore } from '@/stores/currency-store'
import type { Account } from '@/types/database'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture ??= () => false
  HTMLElement.prototype.setPointerCapture ??= () => {}
  HTMLElement.prototype.releasePointerCapture ??= () => {}
  HTMLElement.prototype.scrollIntoView ??= () => {}
})

const mockAccount: Account = {
  id: '01ACC001',
  name: 'Savings',
  type: 'savings',
  currency: 'EUR',
  balance: 150050, // 1500.50 in centavos
  icon: null,
  color: null,
  is_archived: 0,
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-01T00:00:00Z',
}

const mockCreditCard: Account = {
  ...mockAccount,
  id: '01CARD001',
  name: 'Main Card',
  type: 'credit_card',
  currency: 'USD',
  balance: -100000,
  credit_limit: 2700000,
  statement_closing_day: 15,
  payment_due_day: 5,
}

describe('AccountForm', () => {
  it('renders all form fields and submit button', () => {
    render(<AccountForm onSubmit={vi.fn()} />)

    expect(screen.getByLabelText('form.name')).toBeInTheDocument()
    expect(screen.getByLabelText('form.balance')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'actions.save' })).toBeInTheDocument()
  })

  it('has correct create mode defaults', () => {
    render(<AccountForm onSubmit={vi.fn()} />)

    expect(screen.getByLabelText('form.name')).toHaveValue('')
    expect(screen.getByLabelText('form.balance')).toHaveValue('0.00')
  })

  it('populates fields in edit mode with centavo conversion', () => {
    render(<AccountForm account={mockAccount} onSubmit={vi.fn()} />)

    expect(screen.getByLabelText('form.name')).toHaveValue('Savings')
    // 150050 centavos are pre-filled in the typed style and read back unchanged
    expect(screen.getByLabelText('form.balance')).toHaveValue('1,500.50')
  })

  it('shows and populates credit card fields for credit card accounts', () => {
    render(<AccountForm account={mockCreditCard} onSubmit={vi.fn()} />)

    expect(screen.getByLabelText('form.creditLimit')).toHaveValue('27,000.00')
    expect(screen.getByLabelText('form.statementClosingDay')).toHaveValue(15)
    expect(screen.getByLabelText('form.paymentDueDay')).toHaveValue(5)
  })

  it('hides credit card fields for non-credit accounts', () => {
    render(<AccountForm account={mockAccount} onSubmit={vi.fn()} />)

    expect(screen.queryByLabelText('form.creditLimit')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('form.statementClosingDay')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('form.paymentDueDay')).not.toBeInTheDocument()
  })

  it('shows validation error for empty name on submit', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<AccountForm onSubmit={onSubmit} />)

    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      // Zod v4 validation error appears
      const errorEl = document.querySelector('.text-destructive.text-xs')
      expect(errorEl).toBeInTheDocument()
      expect(onSubmit).not.toHaveBeenCalled()
    })
  })

  it('denominates a new account in the configured main currency', async () => {
    useCurrencyStore.setState({ mainCurrency: 'MXN' })
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<AccountForm onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText('form.name'), 'My Account')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'My Account',
          type: 'checking',
          currency: 'MXN',
          balance: 0,
        }),
        expect.anything()
      )
    })
  })

  it('requires an explicit currency when no main currency is configured', async () => {
    useCurrencyStore.setState({ mainCurrency: null })
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<AccountForm onSubmit={onSubmit} />)

    await user.type(screen.getByLabelText('form.name'), 'My Account')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    expect(await screen.findByText('form.currencyRequired')).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()

    await user.click(screen.getByLabelText('form.currency'))
    await user.click(await screen.findByRole('option', { name: 'EUR' }))
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ currency: 'EUR' }),
        expect.anything()
      )
    })
  })

  it('keeps an existing account in its own currency whatever the main currency is', () => {
    useCurrencyStore.setState({ mainCurrency: 'MXN' })
    render(<AccountForm account={mockAccount} onSubmit={vi.fn()} />)

    expect(screen.getByLabelText('form.currency')).toHaveTextContent('EUR')
  })

  it('marks a currency-only change as an unsaved edit', async () => {
    useCurrencyStore.setState({ mainCurrency: 'MXN' })
    const user = userEvent.setup()
    const onDirtyChange = vi.fn()
    render(<AccountForm onSubmit={vi.fn()} onDirtyChange={onDirtyChange} />)
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)

    await user.click(screen.getByLabelText('form.currency'))
    await user.click(await screen.findByRole('option', { name: 'EUR' }))

    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))
  })

  it('includes investment and crypto in informed portfolio type choices', async () => {
    const user = userEvent.setup()
    render(<AccountForm onSubmit={vi.fn()} />)

    await user.click(screen.getByLabelText('form.type'))

    expect(await screen.findByRole('option', { name: 'types.checking' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'types.savings' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'types.credit_card' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'types.cash' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'types.other' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'types.investment' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'types.crypto' })).toBeInTheDocument()
  })

  it('disables submit and shows "..." when isLoading', () => {
    render(<AccountForm onSubmit={vi.fn()} isLoading />)

    const btn = screen.getByRole('button', { name: '...' })
    expect(btn).toBeDisabled()
  })

  it('renders currency and balance in a 2-column grid', () => {
    const { container } = render(<AccountForm onSubmit={vi.fn()} />)

    const grid = container.querySelector('.grid.grid-cols-2')
    expect(grid).toBeInTheDocument()
  })

  it('updates color from an accessible swatch with a live card preview', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const onDirtyChange = vi.fn()
    render(<AccountForm onSubmit={onSubmit} onDirtyChange={onDirtyChange} />)

    expect(screen.getByRole('figure', { name: 'form.colorPreview' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'form.colorSwatches' })).toBeInTheDocument()
    expect(screen.getByLabelText('form.colorPicker')).toHaveAttribute('type', 'color')

    await user.click(screen.getByRole('button', { name: 'form.colors.teal' }))
    await waitFor(() => expect(onDirtyChange).toHaveBeenCalledWith(true))
    expect(screen.getByLabelText('form.color')).toHaveValue('#2a7a78')
    expect(screen.getByRole('button', { name: 'form.colors.teal' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(
      screen.getByRole('figure', { name: 'form.colorPreview' }).getAttribute('style')
    ).toContain('#2a7a78')

    await user.type(screen.getByLabelText('form.name'), 'Teal Checking')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Teal Checking',
          color: '#2a7a78',
        }),
        expect.anything()
      )
    })
  })

  describe('accessibility', () => {
    it('has proper label associations for all fields', () => {
      render(<AccountForm onSubmit={vi.fn()} />)

      // Check that all inputs have associated labels
      expect(screen.getByLabelText('form.name')).toHaveAttribute('id', 'name')
      expect(screen.getByLabelText('form.balance')).toHaveAttribute('id', 'balance')
      expect(screen.getByLabelText('form.type')).toBeInTheDocument()
      expect(screen.getByLabelText('form.currency')).toBeInTheDocument()
    })

    it('exposes aria-invalid and aria-describedby when validation fails', async () => {
      const user = userEvent.setup()
      render(<AccountForm onSubmit={vi.fn()} />)

      // Submit empty form
      await user.click(screen.getByRole('button', { name: 'actions.save' }))

      await waitFor(() => {
        // Check error semantics on name field
        const nameInput = screen.getByLabelText('form.name')
        expect(nameInput).toHaveAttribute('aria-invalid', 'true')
        expect(nameInput).toHaveAttribute('aria-describedby', 'name-error')

        // Check error has role="alert"
        const nameError = document.querySelector('#name-error')
        expect(nameError).toHaveAttribute('role', 'alert')
      })
    })

    it('select triggers have proper id for label association', () => {
      render(<AccountForm onSubmit={vi.fn()} />)

      // Select triggers should have ids
      const typeSelect = document.querySelector('#account-type')
      expect(typeSelect).toBeInTheDocument()

      const currencySelect = document.querySelector('#account-currency')
      expect(currencySelect).toBeInTheDocument()
    })
  })
})

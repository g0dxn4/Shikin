import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { InvestmentForm } from '../investment-form'

const mockAccounts: Array<{ id: string; name: string; type: string }> = []
const mockArchivedAccounts: Array<{ id: string; name: string; type: string }> = []
let mockAccountsLoading = false
let mockAccountsFetchError: string | null = null

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))

vi.mock('@/stores/account-store', () => ({
  useAccountStore: () => ({
    accounts: mockAccounts,
    archivedAccounts: mockArchivedAccounts,
    isLoading: mockAccountsLoading,
    fetchError: mockAccountsFetchError,
  }),
}))

describe('InvestmentForm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAccountsLoading = false
    mockAccountsFetchError = null
    mockAccounts.length = 0
    mockArchivedAccounts.length = 0
  })

  it('shows loading skeleton while accounts are loading', () => {
    mockAccountsLoading = true

    render(<InvestmentForm onSubmit={vi.fn()} />)

    // Should show skeleton for account select
    const skeletons = document.querySelectorAll('.skeleton')
    expect(skeletons.length).toBeGreaterThan(0)
  })

  it('shows inline prerequisite error when account loading fails', () => {
    mockAccountsFetchError = 'Accounts unavailable'

    render(<InvestmentForm onSubmit={vi.fn()} />)

    // The ErrorBanner title
    expect(screen.getByText('form.accountsError')).toBeInTheDocument()
    expect(screen.getByText('Accounts unavailable')).toBeInTheDocument()
  })

  it('renders account options when accounts loaded', () => {
    mockAccounts.push(
      { id: 'acc-1', name: 'Brokerage', type: 'investment' },
      { id: 'acc-2', name: 'Crypto Wallet', type: 'crypto' }
    )

    render(<InvestmentForm onSubmit={vi.fn()} />)

    // Should render without error banner
    expect(screen.queryByText('form.accountsError')).not.toBeInTheDocument()
  })

  it('starts a new holding in the given account and currency, never a USD fallback', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    mockAccounts.push({ id: 'acc-1', name: 'Brokerage', type: 'investment' })

    const { unmount } = render(
      <InvestmentForm onSubmit={onSubmit} defaultAccountId="acc-1" defaultCurrency="MXN" />
    )
    expect(screen.getByLabelText('form.currency')).toHaveTextContent('MXN')
    expect(screen.getByLabelText('form.account')).toHaveTextContent('Brokerage')
    unmount()

    render(<InvestmentForm onSubmit={onSubmit} />)
    expect(screen.getByLabelText('form.currency')).not.toHaveTextContent('USD')
    await user.type(screen.getByLabelText('form.symbol'), 'AAPL')
    await user.type(screen.getByLabelText('form.name'), 'Apple')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('form.currencyRequired')).toBeInTheDocument()
  })

  it('keeps the account a holding already belongs to, even when it is not an investment type', () => {
    mockAccounts.push(
      { id: 'acc-1', name: 'Brokerage', type: 'investment' },
      { id: 'acc-2', name: 'Everyday checking', type: 'checking' }
    )

    render(
      <InvestmentForm
        onSubmit={vi.fn()}
        investment={
          {
            id: 'inv-1',
            account_id: 'acc-2',
            symbol: 'VOO',
            name: 'Vanguard',
            type: 'etf',
            currency: 'USD',
            notes: null,
            quantityDecimal: '1',
            costBasisKnown: false,
            avgCostBasisDecimal: null,
            priceProvider: null,
            priceInstrumentId: null,
            priceExchange: null,
            currentPriceCurrency: null,
            currentPriceDecimal: null,
          } as never
        }
      />
    )

    expect(screen.getByLabelText('form.account')).toHaveTextContent('Everyday checking')
  })

  it('does not render the old explanatory guidance block', () => {
    render(<InvestmentForm onSubmit={vi.fn()} />)

    expect(screen.queryByText('form.guidanceTitle')).not.toBeInTheDocument()
    expect(screen.queryByText('form.guidanceAccount')).not.toBeInTheDocument()
  })

  describe('accessibility', () => {
    it('has proper label associations for all fields', () => {
      render(<InvestmentForm onSubmit={vi.fn()} />)

      // Check that all inputs have associated labels
      expect(screen.getByLabelText('form.symbol')).toHaveAttribute('id', 'inv-symbol')
      expect(screen.getByLabelText('form.name')).toHaveAttribute('id', 'inv-name')
      expect(screen.getByLabelText('form.shares')).toHaveAttribute('id', 'inv-shares')
      expect(screen.getByLabelText('form.avgCost')).toHaveAttribute('id', 'inv-avg-cost')
      expect(screen.getByLabelText('form.type')).toBeInTheDocument()
      expect(screen.getByLabelText('form.currency')).toBeInTheDocument()
      expect(screen.getByLabelText('form.account')).toBeInTheDocument()
    })

    it('exposes aria-invalid and aria-describedby when validation fails', async () => {
      const user = userEvent.setup()
      render(<InvestmentForm onSubmit={vi.fn()} />)

      // Submit empty form
      await user.click(screen.getByRole('button', { name: 'actions.save' }))

      // Check error semantics on symbol field
      const symbolInput = screen.getByLabelText('form.symbol')
      expect(symbolInput).toHaveAttribute('aria-invalid', 'true')
      expect(symbolInput).toHaveAttribute('aria-describedby', 'inv-symbol-error')

      // Check error has role="alert"
      const symbolError = document.querySelector('#inv-symbol-error')
      expect(symbolError).toHaveAttribute('role', 'alert')
    })

    it('select triggers have proper id for label association', () => {
      render(<InvestmentForm onSubmit={vi.fn()} />)

      // Select triggers should have ids
      const typeSelect = document.querySelector('#inv-type')
      expect(typeSelect).toBeInTheDocument()

      const currencySelect = document.querySelector('#inv-currency')
      expect(currencySelect).toBeInTheDocument()
    })
  })
})

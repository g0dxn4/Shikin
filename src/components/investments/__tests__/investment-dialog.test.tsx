import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { InvestmentDialog } from '../investment-dialog'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('@/components/shared/confirm-dialog', () => ({
  ConfirmDialog: ({
    open,
    title,
    onConfirm,
  }: {
    open: boolean
    title: string
    onConfirm: () => void
  }) =>
    open ? (
      <div data-testid="discard-confirm">
        <span>{title}</span>
        <button onClick={onConfirm}>Discard</button>
      </div>
    ) : null,
}))

const mockOnOpenChange = vi.fn()
const mockAdd = vi.fn()
const mockUpdate = vi.fn()

vi.mock('@/stores/investment-store', () => ({
  useInvestmentStore: (select: (state: unknown) => unknown) =>
    select({ add: mockAdd, update: mockUpdate }),
}))

vi.mock('@/stores/account-store', () => ({
  useAccountStore: () => ({
    accounts: [{ id: 'acc-1', name: 'Brokerage', type: 'investment' }],
    archivedAccounts: [],
    isLoading: false,
    fetchError: null,
  }),
}))

// Radix Select needs pointer-capture and scroll stubs that jsdom lacks.
HTMLElement.prototype.hasPointerCapture ??= () => false
HTMLElement.prototype.setPointerCapture ??= () => {}
HTMLElement.prototype.releasePointerCapture ??= () => {}
HTMLElement.prototype.scrollIntoView ??= () => {}

const pricedHolding = {
  id: 'inv-2',
  account_id: 'acc-1',
  symbol: 'VOO',
  name: 'Vanguard S&P 500',
  type: 'etf',
  currency: 'USD',
  notes: null,
  quantityDecimal: '3',
  costBasisKnown: false,
  avgCostBasisDecimal: null,
  priceProvider: 'manual',
  priceInstrumentId: 'VOO',
  priceExchange: null,
  currentPriceCurrency: 'USD',
  currentPriceDecimal: '400',
} as never

function renderAddDialog() {
  return render(
    <InvestmentDialog
      open
      onOpenChange={mockOnOpenChange}
      defaultAccountId="acc-1"
      defaultCurrency="MXN"
    />
  )
}

describe('InvestmentDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAdd.mockReset()
    mockUpdate.mockReset()
  })

  it('constrains the dialog with a local vertical scroller', () => {
    renderAddDialog()

    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toMatch(/max-h-\[calc\(100dvh-2rem\)\]/)
    expect(dialog.className).toContain('overflow-y-auto')
    expect(dialog.className).toContain('max-w-md')
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'actions.save' })).toBeInTheDocument()
  })

  it('prevents dialog closure while mutation is in flight', async () => {
    let resolveAdd: () => void = () => {}
    mockAdd.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveAdd = resolve
        })
    )

    renderAddDialog()

    fireEvent.change(screen.getByLabelText('form.symbol'), { target: { value: 'AAPL' } })
    fireEvent.change(screen.getByLabelText('form.name'), { target: { value: 'Apple Inc' } })
    fireEvent.change(screen.getByLabelText('form.shares'), { target: { value: '10' } })
    fireEvent.click(screen.getByRole('button', { name: 'actions.save' }))

    // Verify the button shows loading state (dialog should stay open)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '...' })).toBeInTheDocument()
    })

    // Verify close was NOT called while loading
    expect(mockOnOpenChange).not.toHaveBeenCalled()

    await act(async () => {
      resolveAdd()
    })
  })

  it('asks before closing when the form has unsaved changes', async () => {
    const user = userEvent.setup()

    renderAddDialog()

    await user.type(screen.getByLabelText('form.symbol'), 'AAPL')
    await user.click(screen.getByRole('button', { name: 'Close' }))

    expect(screen.getByTestId('discard-confirm')).toBeInTheDocument()
    expect(mockOnOpenChange).not.toHaveBeenCalled()

    await act(async () => {
      screen.getByText('Discard').click()
    })

    expect(mockOnOpenChange).toHaveBeenCalledWith(false)
  })

  it('closes dialog after successful mutation', async () => {
    mockAdd.mockResolvedValueOnce(undefined)

    renderAddDialog()

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('form.symbol'), 'AAPL')
    await user.type(screen.getByLabelText('form.name'), 'Apple Inc')
    await user.type(screen.getByLabelText('form.shares'), '10')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(mockOnOpenChange).toHaveBeenCalledWith(false)
    })
    expect(mockAdd).toHaveBeenCalledWith(
      expect.objectContaining({ symbol: 'AAPL', accountId: 'acc-1', currency: 'MXN' })
    )
  })

  it('updates the holding it was opened for', async () => {
    mockUpdate.mockResolvedValueOnce(undefined)
    const user = userEvent.setup()
    render(
      <InvestmentDialog
        open
        onOpenChange={mockOnOpenChange}
        investment={
          {
            id: 'inv-1',
            account_id: 'acc-1',
            symbol: 'VOO',
            name: 'Vanguard S&P 500',
            type: 'etf',
            currency: 'USD',
            notes: null,
            quantityDecimal: '3',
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

    expect(screen.getByRole('heading', { name: 'editInvestment' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledWith(
        'inv-1',
        expect.objectContaining({ symbol: 'VOO', accountId: 'acc-1', currency: 'USD' }),
        'keep'
      )
    })
    expect(mockAdd).not.toHaveBeenCalled()
  })

  describe('what saving does to the price of an edited holding', () => {
    async function saveEdit(change: (user: UserEvent) => Promise<void>) {
      mockUpdate.mockResolvedValueOnce(undefined)
      const user = userEvent.setup()
      render(<InvestmentDialog open onOpenChange={mockOnOpenChange} investment={pricedHolding} />)
      await change(user)
      await user.click(screen.getByRole('button', { name: 'actions.save' }))
      await waitFor(() => expect(mockUpdate).toHaveBeenCalledOnce())
      return mockUpdate.mock.calls[0]!
    }

    it('keeps the price when only the notes change', async () => {
      const [, data, intent] = await saveEdit(async (user) => {
        await user.type(screen.getByLabelText('form.notes'), 'Long term')
      })
      expect(intent).toBe('keep')
      expect(data).toMatchObject({ notes: 'Long term', priceProvider: 'manual' })
    })

    it('clears the price when "No verified price yet" is chosen', async () => {
      const [, data, intent] = await saveEdit(async (user) => {
        await user.click(screen.getByLabelText('form.priceProvider'))
        await user.click(await screen.findByRole('option', { name: 'form.noPrice' }))
      })
      expect(intent).toBe('clear')
      expect(data.priceProvider).toBeUndefined()
    })

    it('replaces the price when a new manual price is typed', async () => {
      const [, data, intent] = await saveEdit(async (user) => {
        await user.clear(screen.getByLabelText('form.manualPrice'))
        await user.type(screen.getByLabelText('form.manualPrice'), '410')
      })
      expect(intent).toBe('replace')
      expect(data).toMatchObject({ priceProvider: 'manual', manualPriceDecimal: '410' })
    })
  })

  it('shows specific error toast when mutation throws', async () => {
    const { toast } = await import('sonner')
    const user = userEvent.setup()
    mockAdd.mockRejectedValueOnce(new Error('Investment DB error'))

    renderAddDialog()

    await user.type(screen.getByLabelText('form.symbol'), 'AAPL')
    await user.type(screen.getByLabelText('form.name'), 'Apple Inc')
    await user.type(screen.getByLabelText('form.shares'), '10')
    await user.click(screen.getByRole('button', { name: 'actions.save' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Investment DB error')
    })
    expect(mockOnOpenChange).not.toHaveBeenCalled()
  })
})

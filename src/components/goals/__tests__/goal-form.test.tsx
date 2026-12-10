import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { GoalForm } from '../goal-form'
import { GOAL_ICONS } from '../goal-icons'

import { useCurrencyStore } from '@/stores/currency-store'
import type { GoalWithProgress } from '@/stores/goal-store'
const mockFetchAccounts = vi.fn().mockResolvedValue(undefined)
let mockAccountsFetchError: string | null = null
let mockAccounts: Array<{ id: string; name: string }> = []
const LEGACY_EMOJI_PATTERN = /🎯|🏠|✈️|🚗|🎓|💰|🏖️|💍|🏥|📱/

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { icon?: string; color?: string }) => {
      if (options?.icon) return `${key} ${options.icon}`
      if (options?.color) return `${key} ${options.color}`
      return key
    },
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))

const storedGoal = {
  id: 'goal-1',
  name: 'Rocket fund',
  target_amount: 100000,
  current_amount: 0,
  deadline: null,
  account_id: null,
  icon: '🎯',
  color: '#7C5CFF',
  notes: null,
  currency: 'USD',
  created_at: '2025-01-01',
  updated_at: '2025-01-01',
  accountName: null,
  progress: 0,
  daysRemaining: null,
  monthlyNeeded: 0,
  mainConversion: { status: 'main' },
} as unknown as GoalWithProgress

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture ??= () => false
  HTMLElement.prototype.setPointerCapture ??= () => {}
  HTMLElement.prototype.releasePointerCapture ??= () => {}
  HTMLElement.prototype.scrollIntoView ??= () => {}
})

vi.mock('@/stores/account-store', () => ({
  useAccountStore: () => ({
    accounts: mockAccounts,
    isLoading: false,
    fetchError: mockAccountsFetchError,
    fetch: mockFetchAccounts,
  }),
}))

describe('GoalForm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useCurrencyStore.setState({ mainCurrency: 'USD', preferredCurrency: 'USD', manualRates: [] })
    mockAccountsFetchError = null
    mockAccounts = []
  })

  it('guards a typed draft when main currency changes while the form is open', () => {
    render(<GoalForm onSubmit={vi.fn()} />)
    act(() =>
      useCurrencyStore.setState({ mainCurrency: 'EUR', preferredCurrency: 'EUR', manualRates: [] })
    )
    expect(screen.getByRole('alert')).toHaveTextContent('currency.changedWhileOpen')
    expect(screen.getByRole('button', { name: 'actions.save' })).toBeDisabled()
  })

  describe('accessibility', () => {
    it('has proper label associations for all fields', () => {
      render(<GoalForm onSubmit={vi.fn()} />)

      // Check that all inputs have associated labels
      expect(screen.getByLabelText('form.name')).toHaveAttribute('id', 'goal-name')
      expect(screen.getByLabelText('form.targetAmountWithCurrency')).toHaveAttribute(
        'id',
        'goal-target-amount'
      )
      expect(screen.getByLabelText('form.currentAmountWithCurrency')).toHaveAttribute(
        'id',
        'goal-current-amount'
      )
      expect(screen.getByLabelText('form.deadline')).toBeInTheDocument()
      expect(screen.getByLabelText('form.account')).toBeInTheDocument()
    })

    it('icon and color options expose radio semantics with accessible names', () => {
      render(<GoalForm onSubmit={vi.fn()} />)

      const iconOptions = screen.getAllByRole('radio', { name: /form\.selectIcon/ })
      expect(iconOptions.length).toBeGreaterThan(0)

      expect(iconOptions[0]).toHaveAttribute('aria-checked', 'true')

      const colorOptions = screen.getAllByRole('radio', { name: /form\.selectColor/ })
      expect(colorOptions.length).toBeGreaterThan(0)
    })

    it('exposes aria-invalid and aria-describedby when validation fails', async () => {
      const user = userEvent.setup()
      render(<GoalForm onSubmit={vi.fn()} />)

      // Submit empty form
      await user.click(screen.getByRole('button', { name: 'actions.save' }))

      // Check error semantics on name field
      const nameInput = screen.getByLabelText('form.name')
      expect(nameInput).toHaveAttribute('aria-invalid', 'true')
      expect(nameInput).toHaveAttribute('aria-describedby', 'goal-name-error')

      // Check error has role="alert"
      const nameError = document.querySelector('#goal-name-error')
      expect(nameError).toHaveAttribute('role', 'alert')
    })

    it('select triggers have proper id for label association', () => {
      render(<GoalForm onSubmit={vi.fn()} />)

      // Account select should have id
      const accountSelect = document.querySelector('#goal-account')
      expect(accountSelect).toBeInTheDocument()
    })

    it('icon and color pickers have radiogroup role', () => {
      render(<GoalForm onSubmit={vi.fn()} />)

      // Icon picker should have radiogroup role
      const iconContainer = screen.getByRole('radiogroup', { name: /form\.icon/i })
      expect(iconContainer).toBeInTheDocument()

      // Color picker should have radiogroup role
      const colorContainer = screen.getByRole('radiogroup', { name: /form\.color/i })
      expect(colorContainer).toBeInTheDocument()
    })

    it('shows inline prerequisite error when account loading fails', () => {
      mockAccountsFetchError = 'Accounts unavailable'

      render(<GoalForm onSubmit={vi.fn()} />)

      expect(screen.getByText('form.accountsError')).toBeInTheDocument()
      expect(screen.getByText('Accounts unavailable')).toBeInTheDocument()
    })

    it('announces loading state on submit button', () => {
      render(<GoalForm onSubmit={vi.fn()} isLoading={true} />)

      const submitButton = screen.getByRole('button')
      expect(submitButton).toHaveAttribute('aria-busy', 'true')
      expect(submitButton).toHaveTextContent('actions.saving')
    })

    it('renders icon and color picker targets at accessible size', () => {
      render(<GoalForm onSubmit={vi.fn()} />)

      const firstIcon = screen.getAllByRole('radio', { name: /form\.selectIcon/ })[0]
      expect(firstIcon).toHaveClass('h-11', 'w-11')

      const firstColor = screen.getAllByRole('radio', { name: /form\.selectColor/ })[0]
      expect(firstColor).toHaveClass('h-11', 'w-11')
    })
  })

  describe('icon picker', () => {
    it('renders Lucide SVGs with human-readable labels instead of emoji', () => {
      render(<GoalForm onSubmit={vi.fn()} />)

      const iconOptions = screen.getAllByRole('radio', { name: /form\.selectIcon/ })
      expect(iconOptions).toHaveLength(GOAL_ICONS.length)

      for (const option of iconOptions) {
        const label = option.getAttribute('aria-label') ?? ''
        expect(label).toMatch(/form\.iconLabels\./)
        expect(label).not.toMatch(LEGACY_EMOJI_PATTERN)
        expect(option.querySelector('svg')).toBeInTheDocument()
        expect(option.textContent ?? '').not.toMatch(LEGACY_EMOJI_PATTERN)
      }
    })

    it('keeps the stored emoji icon string in the submit payload', async () => {
      const user = userEvent.setup()
      const onSubmit = vi.fn()
      render(<GoalForm onSubmit={onSubmit} />)

      await user.type(screen.getByLabelText('form.name'), 'Vacation fund')
      const targetAmount = screen.getByLabelText('form.targetAmountWithCurrency')
      await user.clear(targetAmount)
      await user.type(targetAmount, '2500')

      await user.click(screen.getByRole('radio', { name: /form\.iconLabels\.travel/ }))
      await user.click(screen.getByRole('button', { name: 'actions.save' }))

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalled()
      })
      expect(onSubmit.mock.calls[0][0]).toMatchObject({
        name: 'Vacation fund',
        icon: '✈️',
      })
    })

    it('preserves selected state and keyboard selection', async () => {
      const user = userEvent.setup()
      render(<GoalForm onSubmit={vi.fn()} />)

      const iconOptions = screen.getAllByRole('radio', { name: /form\.selectIcon/ })
      expect(iconOptions[0]).toHaveAttribute('aria-checked', 'true')
      expect(iconOptions[0]).toHaveAttribute('tabIndex', '0')
      expect(iconOptions[1]).toHaveAttribute('tabIndex', '-1')

      iconOptions[0].focus()
      await user.keyboard('{ArrowRight}')

      expect(iconOptions[1]).toHaveAttribute('aria-checked', 'true')
      expect(iconOptions[1]).toHaveAttribute('tabIndex', '0')
      expect(iconOptions[0]).toHaveAttribute('aria-checked', 'false')
      expect(iconOptions[0]).toHaveAttribute('tabIndex', '-1')
      await waitFor(() => {
        expect(iconOptions[1]).toHaveFocus()
      })
    })

    it('keeps a stored colour outside the palette selectable and reachable by Tab and arrows', async () => {
      const user = userEvent.setup()
      render(<GoalForm goal={{ ...storedGoal, color: '#bf5af2', icon: '🛸' }} onSubmit={vi.fn()} />)

      const colors = screen.getAllByRole('radio', { name: /form\.selectColor/ })
      const stored = screen.getByRole('radio', { name: 'form.selectColor #bf5af2' })
      expect(stored).toHaveAttribute('aria-checked', 'true')
      expect(stored).toHaveAttribute('tabIndex', '0')
      expect(colors.filter((option) => option.getAttribute('tabindex') === '0')).toHaveLength(1)
      const icons = screen.getAllByRole('radio', { name: /form\.selectIcon/ })
      expect(icons.filter((option) => option.getAttribute('tabindex') === '0')).toHaveLength(1)
      expect(icons[0]).toHaveAttribute('aria-checked', 'true')
      expect(icons[0]).toHaveAttribute('aria-label', 'form.selectIcon form.iconLabels.custom')

      stored.focus()
      await user.keyboard('{ArrowRight}')
      expect(colors[1]).toHaveAttribute('aria-checked', 'true')
      await user.keyboard('{ArrowLeft}')
      expect(stored).toHaveAttribute('aria-checked', 'true')
    })
  })

  describe('unsaved-change tracking', () => {
    it('reports icon, colour and account selections as unsaved edits', async () => {
      const user = userEvent.setup()
      mockAccounts = [{ id: 'acct-1', name: 'Everyday' }]

      const iconDirty = vi.fn()
      const first = render(<GoalForm onSubmit={vi.fn()} onDirtyChange={iconDirty} />)
      expect(iconDirty).toHaveBeenLastCalledWith(false)
      await user.click(screen.getByRole('radio', { name: /form\.iconLabels\.travel/ }))
      await waitFor(() => expect(iconDirty).toHaveBeenLastCalledWith(true))
      first.unmount()

      const colorDirty = vi.fn()
      const second = render(<GoalForm onSubmit={vi.fn()} onDirtyChange={colorDirty} />)
      await user.click(screen.getByRole('radio', { name: 'form.selectColor #22c55e' }))
      await waitFor(() => expect(colorDirty).toHaveBeenLastCalledWith(true))
      second.unmount()

      const accountDirty = vi.fn()
      render(<GoalForm onSubmit={vi.fn()} onDirtyChange={accountDirty} />)
      await user.click(screen.getByLabelText('form.account'))
      await user.click(await screen.findByRole('option', { name: 'Everyday' }))
      await waitFor(() => expect(accountDirty).toHaveBeenLastCalledWith(true))
    })
  })
})

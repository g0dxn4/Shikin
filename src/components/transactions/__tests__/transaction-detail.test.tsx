import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { TransactionDetail } from '../transaction-detail'
import type { TransactionPageRow } from '@/lib/transaction-query'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock('@/components/shared/confirm-dialog', () => ({
  ConfirmDialog: ({
    open,
    description,
    onConfirm,
  }: {
    open: boolean
    description: string
    onConfirm: () => void
  }) =>
    open ? (
      <div role="alertdialog" aria-label={description}>
        <button onClick={onConfirm}>Confirm delete</button>
      </div>
    ) : null,
}))
vi.mock('../legacy-import-identity-dialog', () => ({
  LegacyImportIdentityAction: ({ onChanged }: { onChanged?: () => void }) => (
    <button type="button" onClick={() => onChanged?.()}>
      identity.action
    </button>
  ),
}))
vi.mock('../consumption-classification-dialog', () => ({
  ConsumptionClassificationDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="classification" /> : null,
}))
vi.mock('../transaction-fx-evidence', () => ({
  TransactionFxEvidenceDetails: () => null,
}))

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  getSplits: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  invalidate: vi.fn(),
  openTransactionDialog: vi.fn(),
  refreshError: null as string | null,
  accounts: [] as unknown[],
  categories: [] as unknown[],
  related: vi.fn(),
}))

vi.mock('@/lib/transaction-query', () => ({ getTransactionById: mocks.get }))
vi.mock('@/lib/transaction-related', () => ({ readRelatedTransactions: mocks.related }))
vi.mock('@/lib/transaction-query-events', () => ({
  TRANSACTION_PAGE_INVALIDATION_EVENT: 'test:invalidate',
  invalidateTransactionPage: mocks.invalidate,
}))

function selectorStore<T extends object>(state: () => T, extra: object = {}) {
  return Object.assign(
    (selector?: (value: T) => unknown) => (selector ? selector(state()) : state()),
    extra
  )
}

vi.mock('@/stores/ui-store', () => ({
  useUIStore: selectorStore(() => ({ openTransactionDialog: mocks.openTransactionDialog })),
}))
vi.mock('@/stores/transaction-store', () => ({
  useTransactionStore: selectorStore(
    () => ({ getSplits: mocks.getSplits, updateReviewFields: mocks.update, remove: mocks.remove }),
    { getState: () => ({ fetchError: mocks.refreshError }) }
  ),
}))
vi.mock('@/stores/account-store', () => ({
  useAccountStore: selectorStore(() => ({ accounts: mocks.accounts })),
}))
vi.mock('@/stores/category-store', () => ({
  useCategoryStore: selectorStore(() => ({ categories: mocks.categories })),
}))

function makeRow(overrides: Partial<TransactionPageRow> = {}): TransactionPageRow {
  return {
    id: 'tx-1',
    account_id: 'account-1',
    category_id: null,
    subcategory_id: null,
    type: 'expense',
    amount: 1234,
    currency: 'USD',
    description: 'Coffee',
    notes: null,
    date: '2026-03-01',
    tags: '[]',
    is_recurring: 0,
    transfer_to_account_id: null,
    status: 'posted',
    created_at: '2026-03-01T00:00:00Z',
    updated_at: '2026-03-01T00:00:00Z',
    account_name: 'Checking',
    has_splits: 0,
    ...overrides,
  }
}

async function renderDetail(
  row: TransactionPageRow | null = makeRow(),
  onClose = vi.fn(),
  extra: { onOpen?: (id: string) => void; onShowRelated?: (value: object) => void } = {}
) {
  mocks.get.mockResolvedValue(row)
  render(<TransactionDetail id={row?.id ?? 'missing'} onClose={onClose} {...extra} />)
  if (row) await screen.findByRole('heading', { level: 3, name: row.description })
  return onClose
}

describe('TransactionDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.refreshError = null
    mocks.accounts = [
      {
        id: 'account-1',
        name: 'Checking',
        currency: 'USD',
        is_archived: 0,
        account_mode: 'transactional',
      },
      { id: 'eur', name: 'Euro', currency: 'EUR', is_archived: 0, account_mode: 'transactional' },
      {
        id: 'snapshot',
        name: 'Snapshot',
        currency: 'USD',
        is_archived: 0,
        account_mode: 'snapshot_only',
      },
      { id: 'old', name: 'Old', currency: 'USD', is_archived: 1, account_mode: 'transactional' },
    ]
    mocks.categories = [
      { id: 'food', name: 'Food', type: 'expense' },
      { id: 'salary', name: 'Salary', type: 'income' },
    ]
    mocks.getSplits.mockResolvedValue([])
    mocks.related.mockResolvedValue([])
    mocks.update.mockResolvedValue(undefined)
    mocks.remove.mockResolvedValue(undefined)
  })

  it('reads the record fresh and shows recorded facts first, without inventing missing ones', async () => {
    await renderDetail(
      makeRow({
        notes: 'Shared with Ana',
        tags: '["work","  "]',
        source: 'bank_import',
        status: 'pending',
        date: '2026-03-01',
        is_consumption_unclassified: 1,
      })
    )

    expect(mocks.get).toHaveBeenCalledWith('tx-1')
    const figure = document.querySelector('[data-transaction-figure]')
    expect(figure).toHaveTextContent('−$12.34')
    expect(figure).toHaveClass('text-foreground')
    expect(screen.getByText('March 1, 2026')).toBeInTheDocument()
    expect(screen.getByText('Shared with Ana')).toBeInTheDocument()
    expect(screen.getByText('work')).toBeInTheDocument()
    expect(screen.getByText('tx-1')).toBeInTheDocument()
    expect(screen.getAllByText('status.pending').length).toBeGreaterThan(0)
    // Classification work is flagged here, not on list rows.
    expect(document.querySelector('[data-transaction-flag="unclassified"]')).not.toBeNull()
    // Facts sit in a compact two-column grid: each label directly above its value.
    const date = screen.getByText('March 1, 2026').closest('dd')
    expect(date?.previousElementSibling).toHaveTextContent('ledger.date')
    expect(date?.closest('dl')).toHaveClass('grid-cols-2')
    expect(screen.queryByRole('region', { name: 'detail.related' })).not.toBeInTheDocument()
  })

  it('lists the latest related records with date and native amount, and shows them all', async () => {
    mocks.related.mockResolvedValue([
      { id: 'r1', date: '2026-02-01', amount: 999, currency: 'USD', type: 'expense' },
      { id: 'r2', date: '2026-01-01', amount: 1500, currency: 'USD', type: 'expense' },
    ])
    const onOpen = vi.fn()
    const onShowRelated = vi.fn()
    const user = userEvent.setup()
    await renderDetail(makeRow(), vi.fn(), { onOpen, onShowRelated })

    const related = await screen.findByRole('region', { name: 'detail.related' })
    expect(mocks.related).toHaveBeenCalledWith({
      id: 'tx-1',
      account_id: 'account-1',
      description: 'Coffee',
    })
    const first = related.querySelector('[data-related-transaction="r1"]') as HTMLElement
    expect(first).toHaveTextContent('Feb 1, 2026')
    expect(first).toHaveTextContent('−$9.99')
    expect(related.querySelectorAll('[data-related-transaction]')).toHaveLength(2)

    await user.click(first)
    expect(onOpen).toHaveBeenCalledWith('r1')
    await user.click(within(related).getByRole('button', { name: 'detail.showAllRelated' }))
    expect(onShowRelated).toHaveBeenCalledWith({ description: 'Coffee', account_id: 'account-1' })
  })

  it('reports a failed related read instead of showing an empty section', async () => {
    mocks.related.mockRejectedValue(new Error('related read failed'))
    await renderDetail()
    const related = await screen.findByRole('region', { name: 'detail.related' })
    expect(within(related).getByRole('status')).toHaveTextContent('related read failed')
    expect(
      within(related).queryByRole('button', { name: 'detail.showAllRelated' })
    ).not.toBeInTheDocument()
  })

  it('omits notes and tags when none are recorded and shows income as a green plus', async () => {
    await renderDetail(makeRow({ type: 'income', amount: 5000, currency: 'MXN' }))
    expect(screen.queryByText('detail.notes')).not.toBeInTheDocument()
    expect(screen.queryByText('detail.tags')).not.toBeInTheDocument()
    const figure = document.querySelector('[data-transaction-figure]')
    expect(figure).toHaveClass('text-success')
    expect(figure?.textContent?.startsWith('+')).toBe(true)
    expect(document.querySelector('[data-transaction-money]')).toHaveTextContent('MXN')
  })

  it('lists split parts from the split reader', async () => {
    mocks.getSplits.mockResolvedValue([
      {
        id: 's1',
        transaction_id: 'tx-1',
        category_id: 'food',
        subcategory_id: null,
        amount: 600,
        notes: null,
        created_at: '',
        category_name: 'Food',
        category_color: null,
        subcategory_name: 'Coffee shops',
      },
      {
        id: 's2',
        transaction_id: 'tx-1',
        category_id: 'other',
        subcategory_id: null,
        amount: 634,
        notes: null,
        created_at: '',
        category_name: 'Other',
        category_color: null,
        subcategory_name: null,
      },
    ])
    await renderDetail(makeRow({ has_splits: 1 }))
    expect(mocks.getSplits).toHaveBeenCalledWith('tx-1')
    const parts = document.querySelector('[data-transaction-split-parts]') as HTMLElement
    expect(within(parts).getByText('Food · Coffee shops')).toBeInTheDocument()
    expect(within(parts).getByText('Other')).toBeInTheDocument()
  })

  it('shows a not-found state that closes the selection', async () => {
    const onClose = vi.fn()
    mocks.get.mockResolvedValueOnce(null)
    render(<TransactionDetail id="gone" onClose={onClose} />)
    await userEvent.setup().click(await screen.findByRole('button', { name: 'detail.close' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('retries a failed read', async () => {
    mocks.get.mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce(makeRow())
    render(<TransactionDetail id="tx-1" onClose={vi.fn()} />)
    expect(await screen.findByText('read failed')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'detail.retry' }))
    expect(await screen.findByRole('heading', { level: 3, name: 'Coffee' })).toBeInTheDocument()
    expect(mocks.get).toHaveBeenCalledTimes(2)
  })

  it('refreshes after an invalidation without stealing focus', async () => {
    await renderDetail()
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    mocks.get.mockResolvedValue(makeRow({ description: 'Coffee beans' }))
    act(() => {
      window.dispatchEvent(new Event('test:invalidate'))
    })
    expect(await screen.findByRole('heading', { level: 3, name: 'Coffee beans' })).toBeVisible()
    expect(outside).toHaveFocus()
    outside.remove()
  })

  it('offers only compatible accounts and corrects through the review write', async () => {
    await renderDetail()
    const account = screen.getByLabelText('review.account') as HTMLSelectElement
    expect(Array.from(account.options).map((option) => option.value)).toEqual(['account-1'])
    const category = screen.getByLabelText('review.category') as HTMLSelectElement
    expect(Array.from(category.options).map((option) => option.value)).toEqual(['__none__', 'food'])
    await userEvent.setup().selectOptions(category, 'food')
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledExactlyOnceWith('tx-1', { categoryId: 'food' })
    )
    expect(mocks.invalidate).toHaveBeenCalledExactlyOnceWith('review')
    expect(mocks.update.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.invalidate.mock.invocationCallOrder[0]
    )
    expect(toast.success).toHaveBeenCalledWith('review.updated')
    expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('review.updated')
  })

  it('reports a committed correction separately from a failed refresh', async () => {
    mocks.update.mockImplementationOnce(async () => {
      mocks.refreshError = 'read unavailable'
    })
    await renderDetail()
    await userEvent.setup().selectOptions(screen.getByLabelText('review.category'), 'food')
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith('toast.savedRefreshFailed'))
    expect(toast.success).toHaveBeenCalledWith('review.updated')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it.each<{
    name: string
    patch: Partial<TransactionPageRow>
    edit: boolean
    remove: boolean
    review: string | null
  }>([
    { name: 'ordinary', patch: {}, edit: true, remove: true, review: null },
    {
      name: 'matched',
      patch: { matched_transaction_id: 'linked' },
      edit: false,
      remove: false,
      review: 'review.protected.linked',
    },
    {
      name: 'receivable',
      patch: { is_receivable_payment: 1 },
      edit: false,
      remove: false,
      review: 'review.protected.receivable',
    },
    {
      name: 'reconciliation',
      patch: { is_reconciliation_adjustment: 1 },
      edit: false,
      remove: false,
      review: 'review.protected.reconciliation',
    },
    {
      name: 'workflow',
      patch: { transaction_kind: 'reconciliation_bridge' },
      edit: false,
      remove: false,
      review: 'review.protected.workflow',
    },
    {
      name: 'unresolved placeholder',
      patch: { is_placeholder: 1, placeholder_status: null },
      edit: true,
      remove: true,
      review: null,
    },
    {
      name: 'resolved placeholder',
      patch: { is_placeholder: 1, placeholder_status: 'resolved' },
      edit: false,
      remove: false,
      review: 'review.protected.placeholderLifecycle',
    },
    {
      name: 'finalized projection',
      patch: { is_finalized_statement: 1 },
      edit: true,
      remove: false,
      review: 'review.protected.finalized',
    },
    {
      name: 'finalization ID without projection',
      patch: { finalization_id: 'final' },
      edit: true,
      remove: false,
      review: null,
    },
    {
      name: 'split',
      patch: { has_splits: 1 },
      edit: true,
      remove: true,
      review: 'review.protected.split',
    },
    {
      name: 'transfer',
      patch: { type: 'transfer', transfer_to_account_id: 'other' },
      edit: true,
      remove: true,
      review: 'review.protected.transfer',
    },
    {
      name: 'split before every other review restriction',
      patch: {
        is_archived: 1,
        has_splits: 1,
        is_receivable_payment: 1,
        is_reconciliation_adjustment: 1,
        is_finalized_statement: 1,
        finalization_id: 'final',
        matched_transaction_id: 'linked',
        transaction_kind: 'archived_transfer_mirror',
        is_placeholder: 1,
        placeholder_status: 'cancelled',
        type: 'transfer',
      },
      edit: false,
      remove: false,
      review: 'review.protected.split',
    },
    {
      name: 'receivable before reconciliation and finalization',
      patch: {
        is_receivable_payment: 1,
        is_reconciliation_adjustment: 1,
        is_finalized_statement: 1,
        matched_transaction_id: 'linked',
      },
      edit: false,
      remove: false,
      review: 'review.protected.receivable',
    },
    {
      name: 'reconciliation before finalization and match',
      patch: {
        is_reconciliation_adjustment: 1,
        is_finalized_statement: 1,
        matched_transaction_id: 'linked',
      },
      edit: false,
      remove: false,
      review: 'review.protected.reconciliation',
    },
    {
      name: 'finalization before match',
      patch: { is_finalized_statement: 1, matched_transaction_id: 'linked' },
      edit: false,
      remove: false,
      review: 'review.protected.finalized',
    },
    {
      name: 'match before workflow',
      patch: { matched_transaction_id: 'linked', transaction_kind: 'reconciliation_bridge' },
      edit: false,
      remove: false,
      review: 'review.protected.linked',
    },
    {
      name: 'workflow before placeholder lifecycle',
      patch: {
        transaction_kind: 'reconciliation_bridge',
        is_placeholder: 1,
        placeholder_status: 'split',
      },
      edit: false,
      remove: false,
      review: 'review.protected.workflow',
    },
    {
      name: 'placeholder lifecycle before transfer',
      patch: { is_placeholder: 1, placeholder_status: 'cancelled', type: 'transfer' },
      edit: false,
      remove: false,
      review: 'review.protected.placeholderLifecycle',
    },
    {
      name: 'split before finalized transfer',
      patch: { has_splits: 1, is_finalized_statement: 1, type: 'transfer' },
      edit: true,
      remove: false,
      review: 'review.protected.split',
    },
  ])('applies operation-specific actions for $name', async ({ patch, edit, remove, review }) => {
    const user = userEvent.setup()
    await renderDetail(makeRow(patch))

    expect(screen.queryByRole('button', { name: 'deleteTransaction' }) !== null).toBe(remove)
    if (review) {
      expect(screen.getByText(review)).toBeVisible()
      expect(screen.queryByRole('combobox', { name: 'review.category' })).not.toBeInTheDocument()
      expect(screen.queryByRole('combobox', { name: 'review.account' })).not.toBeInTheDocument()
      const label = patch.has_splits ? 'review.reviewSplit' : 'editTransaction'
      expect(screen.getAllByRole('button', { name: label })).toHaveLength(1)
      await user.click(screen.getByRole('button', { name: label }))
      expect(mocks.openTransactionDialog).toHaveBeenCalledExactlyOnceWith('tx-1')
      expect(mocks.update).not.toHaveBeenCalled()
    } else {
      expect(screen.getByRole('combobox', { name: 'review.category' })).toBeEnabled()
      expect(screen.getByRole('combobox', { name: 'review.account' })).toBeEnabled()
      expect(screen.queryByRole('button', { name: 'editTransaction' }) !== null).toBe(edit)
      if (edit) {
        await user.click(screen.getByRole('button', { name: 'editTransaction' }))
        expect(mocks.openTransactionDialog).toHaveBeenCalledExactlyOnceWith('tx-1')
      }
    }
    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('classifies only unprotected expenses and income', async () => {
    await renderDetail()
    await userEvent.setup().click(screen.getByRole('button', { name: 'actions.classify' }))
    expect(screen.getByRole('dialog', { name: 'classification' })).toBeInTheDocument()
  })

  it('hides classification for transfers', async () => {
    await renderDetail(makeRow({ type: 'transfer', transfer_to_account_id: 'other' }))
    expect(screen.queryByRole('button', { name: 'actions.classify' })).not.toBeInTheDocument()
  })

  it('offers the legacy import identity action only for unbound rows', async () => {
    await renderDetail(
      makeRow({ import_source: null, import_external_id: null, import_fingerprint: null })
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'identity.action' }))
    expect(mocks.invalidate).toHaveBeenCalledWith('review')
  })

  it('hides the legacy import identity action for bound or unknown identities', async () => {
    await renderDetail(makeRow({ import_source: 'ofx', import_external_id: 'ext-1' }))
    expect(screen.queryByRole('button', { name: 'identity.action' })).not.toBeInTheDocument()
  })

  it.each([false, true])(
    'keeps deletion behind confirmation and reports refresh failure separately (incomplete=%s)',
    async (incomplete) => {
      mocks.remove.mockImplementationOnce(async () => {
        mocks.refreshError = incomplete ? 'read unavailable' : null
      })
      const user = userEvent.setup()
      const onClose = await renderDetail()

      await user.click(screen.getByRole('button', { name: 'deleteTransaction' }))
      expect(mocks.remove).not.toHaveBeenCalled()
      expect(screen.getByRole('alertdialog', { name: 'deleteConfirm' })).toBeInTheDocument()
      await user.click(screen.getByText('Confirm delete'))

      await waitFor(() => expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('tx-1'))
      expect(mocks.invalidate).toHaveBeenCalledWith('delete')
      expect(toast.success).toHaveBeenCalledWith('toast.deleted')
      expect(toast.error).not.toHaveBeenCalled()
      if (incomplete) expect(toast.warning).toHaveBeenCalledWith('toast.savedRefreshFailed')
      else expect(toast.warning).not.toHaveBeenCalled()
      expect(onClose).toHaveBeenCalledOnce()
      expect(mocks.openTransactionDialog).not.toHaveBeenCalled()
    }
  )
})

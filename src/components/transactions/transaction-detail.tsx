import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { getTransactionById, type TransactionPageRow } from '@/lib/transaction-query'
import {
  TRANSACTION_PAGE_INVALIDATION_EVENT,
  invalidateTransactionPage,
} from '@/lib/transaction-query-events'
import { getErrorMessage } from '@/lib/errors'
import { useUIStore } from '@/stores/ui-store'
import { useAccountStore } from '@/stores/account-store'
import { useCategoryStore } from '@/stores/category-store'
import { useTransactionStore, type ReviewFieldUpdate } from '@/stores/transaction-store'
import type { TransactionSplitWithCategory } from '@/types/database'
import { ConsumptionClassificationDialog } from './consumption-classification-dialog'
import { LegacyImportIdentityAction } from './legacy-import-identity-dialog'
import { TransactionFxEvidenceDetails } from './transaction-fx-evidence'
import { TransactionFacts } from './transaction-inspection'
import {
  canDeleteTransaction,
  isEligibleLegacyImportIdentityRow,
  transactionProtection,
  transactionReviewProtection,
} from './transaction-inspection-eligibility'
import { transactionErrorMessage } from './transaction-error-message'
import { TransactionAmount, TransactionFlags } from './transaction-list'

type DetailState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error'; message: string }
  | { status: 'ready'; transaction: TransactionPageRow; splits: TransactionSplitWithCategory[] }

const EMPTY_CATEGORY_VALUE = '__none__'
const ACTION_CLASS = '!h-11 !min-h-11 md:!h-9 md:!min-h-9'

/**
 * The selected record, read fresh by id so it never shows another scope's row. Recorded facts
 * come first; quick corrections and actions follow the same gates the editor enforces.
 */
export function TransactionDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useTranslation('transactions')
  const getSplits = useTransactionStore((state) => state.getSplits)
  const [state, setState] = useState<DetailState>({ status: 'loading' })
  const [reloadToken, setReloadToken] = useState(0)
  const sequence = useRef(0)

  useEffect(() => {
    const handleInvalidation = () => setReloadToken((value) => value + 1)
    window.addEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, handleInvalidation)
    return () => window.removeEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, handleInvalidation)
  }, [])

  // A different record starts from a clean loading state; a refresh keeps the shown facts.
  const [loadedId, setLoadedId] = useState(id)
  if (loadedId !== id) {
    setLoadedId(id)
    setState({ status: 'loading' })
  }

  useEffect(() => {
    const current = ++sequence.current
    void (async () => {
      try {
        const transaction = await getTransactionById(id)
        if (current !== sequence.current) return
        if (!transaction) {
          setState({ status: 'missing' })
          return
        }
        const splits = transaction.has_splits ? await getSplits(id) : []
        if (current !== sequence.current) return
        setState({ status: 'ready', transaction, splits })
      } catch (error) {
        if (current !== sequence.current) return
        setState({ status: 'error', message: getErrorMessage(error) })
      }
    })()
    return () => {
      if (current === sequence.current) sequence.current += 1
    }
  }, [getSplits, id, reloadToken])

  if (state.status === 'loading')
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <span className="sr-only" role="status">
          {t('detail.loading')}
        </span>
        <Skeleton className="h-6 w-3/4" />
        <Skeleton className="h-7 w-32" />
        <Skeleton className="h-40 w-full" />
      </div>
    )
  if (state.status === 'missing')
    return (
      <div className="flex flex-col items-start gap-3 text-sm">
        <p className="text-muted-foreground">{t('detail.missing')}</p>
        <Button type="button" variant="outline" className={ACTION_CLASS} onClick={onClose}>
          {t('detail.close')}
        </Button>
      </div>
    )
  if (state.status === 'error')
    return (
      <div className="flex flex-col items-start gap-3 text-sm" role="alert">
        <p className="text-destructive">{t('detail.loadFailed')}</p>
        <p className="text-muted-foreground [overflow-wrap:anywhere]">{state.message}</p>
        <Button
          type="button"
          variant="outline"
          className={ACTION_CLASS}
          onClick={() => setReloadToken((value) => value + 1)}
        >
          {t('detail.retry')}
        </Button>
      </div>
    )

  return <ReadyDetail transaction={state.transaction} splits={state.splits} onClose={onClose} />
}

function ReadyDetail({
  transaction,
  splits,
  onClose,
}: {
  transaction: TransactionPageRow
  splits: TransactionSplitWithCategory[]
  onClose: () => void
}) {
  const { t } = useTranslation('transactions')
  const { t: tConsumption } = useTranslation('consumption')
  const openTransactionDialog = useUIStore((state) => state.openTransactionDialog)
  const updateReviewFields = useTransactionStore((state) => state.updateReviewFields)
  const remove = useTransactionStore((state) => state.remove)
  const accounts = useAccountStore((state) => state.accounts)
  const categories = useCategoryStore((state) => state.categories)
  const [saving, setSaving] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [classifyOpen, setClassifyOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const categoryId = useId()
  const accountId = useId()

  const protection = transactionProtection(transaction)
  const reviewProtection = transactionReviewProtection(transaction)
  const compatibleAccounts = accounts.filter(
    (account) =>
      account.is_archived === 0 &&
      (account.account_mode ?? 'transactional') === 'transactional' &&
      account.currency === transaction.currency
  )
  const categoryOptions = categories.filter((category) => category.type === transaction.type)

  const correct = useCallback(
    async (fields: ReviewFieldUpdate) => {
      setSaving(true)
      try {
        await updateReviewFields(transaction.id, fields)
        invalidateTransactionPage('review')
        const message = t('review.updated', { description: transaction.description })
        setAnnouncement(message)
        toast.success(message)
        if (useTransactionStore.getState().fetchError) toast.warning(t('toast.savedRefreshFailed'))
      } catch (error) {
        const message = transactionErrorMessage(error, t)
        setAnnouncement(message)
        toast.error(message)
      } finally {
        setSaving(false)
      }
    },
    [t, transaction.description, transaction.id, updateReviewFields]
  )

  const handleDelete = async () => {
    setDeleting(true)
    try {
      await remove(transaction.id)
      invalidateTransactionPage('delete')
      toast.success(t('toast.deleted'))
      if (useTransactionStore.getState().fetchError) toast.warning(t('toast.savedRefreshFailed'))
      setConfirmDelete(false)
      onClose()
    } catch (error) {
      toast.error(transactionErrorMessage(error, t))
    } finally {
      setDeleting(false)
    }
  }

  const canClassify =
    (transaction.type === 'expense' || transaction.type === 'income') && !protection

  return (
    <article className="flex min-w-0 flex-col gap-4" data-transaction-detail={transaction.id}>
      <header className="flex min-w-0 flex-col gap-1.5">
        <h3 className="text-base font-semibold break-words">{transaction.description || '—'}</h3>
        <TransactionAmount transaction={transaction} className="text-2xl" />
        <TransactionFlags transaction={transaction} />
      </header>

      <TransactionFacts transaction={transaction} splits={splits} />
      <TransactionFxEvidenceDetails transactionId={transaction.id} />

      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>

      {reviewProtection ? (
        <div className="border-warning/30 bg-warning/10 flex flex-col items-start gap-2 rounded-lg border p-3">
          <p className="text-foreground text-xs">{t(reviewProtection)}</p>
          <Button
            type="button"
            variant="outline"
            className={ACTION_CLASS}
            onClick={() => openTransactionDialog(transaction.id)}
          >
            {transaction.has_splits ? t('review.reviewSplit') : t('editTransaction')}
          </Button>
        </div>
      ) : (
        <section aria-label={t('detail.corrections')} className="grid gap-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={categoryId} className="text-muted-foreground text-xs">
              {t('review.category')}
            </label>
            <select
              id={categoryId}
              className="native-select text-foreground !h-11 w-full min-w-0 md:!h-9"
              value={transaction.category_id ?? EMPTY_CATEGORY_VALUE}
              disabled={saving}
              onChange={(event) =>
                void correct({
                  categoryId:
                    event.target.value === EMPTY_CATEGORY_VALUE ? null : event.target.value,
                })
              }
            >
              <option value={EMPTY_CATEGORY_VALUE}>{t('form.categoryNone')}</option>
              {transaction.category_id &&
              !categoryOptions.some((category) => category.id === transaction.category_id) ? (
                <option value={transaction.category_id}>
                  {transaction.category_name ?? transaction.category_id}
                </option>
              ) : null}
              {categoryOptions.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={accountId} className="text-muted-foreground text-xs">
              {t('review.account')}
            </label>
            <select
              id={accountId}
              className="native-select text-foreground !h-11 w-full min-w-0 md:!h-9"
              value={transaction.account_id}
              disabled={saving || compatibleAccounts.length === 0}
              onChange={(event) => void correct({ accountId: event.target.value })}
            >
              {!compatibleAccounts.some((account) => account.id === transaction.account_id) ? (
                <option value={transaction.account_id}>
                  {transaction.account_name ?? transaction.account_id}
                </option>
              ) : null}
              {compatibleAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </div>
        </section>
      )}

      {protection && protection !== reviewProtection ? (
        <p className="border-warning/30 bg-warning/10 rounded-lg border p-3 text-xs">
          {t(protection)}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {!protection && !reviewProtection ? (
          <Button
            type="button"
            className={ACTION_CLASS}
            onClick={() => openTransactionDialog(transaction.id)}
          >
            {t('editTransaction')}
          </Button>
        ) : null}
        {canClassify ? (
          <Button
            type="button"
            variant="outline"
            className={ACTION_CLASS}
            onClick={() => setClassifyOpen(true)}
          >
            {tConsumption('actions.classify')}
          </Button>
        ) : null}
        {isEligibleLegacyImportIdentityRow(transaction) ? (
          <LegacyImportIdentityAction
            transactionId={transaction.id}
            onChanged={() => invalidateTransactionPage('review')}
          />
        ) : null}
        {canDeleteTransaction(transaction) ? (
          <Button
            type="button"
            variant="outline"
            className={`text-destructive ${ACTION_CLASS}`}
            onClick={() => setConfirmDelete(true)}
          >
            {t('deleteTransaction')}
          </Button>
        ) : null}
      </div>

      {canClassify ? (
        <ConsumptionClassificationDialog
          transactionId={transaction.id}
          open={classifyOpen}
          onOpenChange={setClassifyOpen}
          onChanged={() => invalidateTransactionPage('review')}
        />
      ) : null}
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('deleteTransaction')}
        description={t('deleteConfirm')}
        confirmLabel={t('deleteTransaction')}
        variant="destructive"
        isLoading={deleting}
        onConfirm={handleDelete}
      />
    </article>
  )
}

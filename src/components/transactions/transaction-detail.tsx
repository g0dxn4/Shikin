import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { getTransactionById, type TransactionPageRow } from '@/lib/transaction-query'
import { readRelatedTransactions, type RelatedTransaction } from '@/lib/transaction-related'
import { formatTransactionDate } from '@/lib/transaction-dates'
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

interface TransactionDetailProps {
  id: string
  onClose: () => void
  /** Show another record (a related one) in this detail. */
  onOpen?: (id: string) => void
  /** Apply the list filters that show every record related to this one. */
  onShowRelated?: (transaction: Pick<TransactionPageRow, 'description' | 'account_id'>) => void
}

/**
 * The selected record, read fresh by id so it never shows another scope's row. Recorded facts
 * come first; quick corrections and actions follow the same gates the editor enforces.
 */
export function TransactionDetail({ id, onClose, onOpen, onShowRelated }: TransactionDetailProps) {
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

  return (
    <ReadyDetail
      transaction={state.transaction}
      splits={state.splits}
      reloadToken={reloadToken}
      onClose={onClose}
      onOpen={onOpen}
      onShowRelated={onShowRelated}
    />
  )
}

function ReadyDetail({
  transaction,
  splits,
  reloadToken,
  onClose,
  onOpen,
  onShowRelated,
}: {
  transaction: TransactionPageRow
  splits: TransactionSplitWithCategory[]
  reloadToken: number
} & Omit<TransactionDetailProps, 'id'>) {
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
        <TransactionFlags transaction={transaction} showUnclassified />
      </header>

      <TransactionFacts transaction={transaction} splits={splits} />
      <TransactionFxEvidenceDetails transactionId={transaction.id} />
      <RelatedTransactions
        transaction={transaction}
        reloadToken={reloadToken}
        onOpen={onOpen}
        onShowRelated={onShowRelated}
      />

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

type RelatedState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; rows: RelatedTransaction[] }

/** Earlier records with this description in this account; absent when there are none. */
function RelatedTransactions({
  transaction,
  reloadToken,
  onOpen,
  onShowRelated,
}: {
  transaction: TransactionPageRow
  reloadToken: number
  onOpen?: (id: string) => void
  onShowRelated?: TransactionDetailProps['onShowRelated']
}) {
  const { t, i18n } = useTranslation('transactions')
  const headingId = useId()
  const [state, setState] = useState<RelatedState>({ status: 'loading' })
  const { id, account_id: accountId, description } = transaction

  useEffect(() => {
    let current = true
    readRelatedTransactions({ id, account_id: accountId, description }).then(
      (rows) => {
        if (current) setState({ status: 'ready', rows })
      },
      (error: unknown) => {
        if (current) setState({ status: 'error', message: getErrorMessage(error) })
      }
    )
    return () => {
      current = false
    }
  }, [accountId, description, id, reloadToken])

  if (state.status === 'loading') return null
  if (state.status === 'ready' && state.rows.length === 0) return null
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h4 id={headingId} className="text-muted-foreground text-xs font-medium">
          {t('detail.related')}
        </h4>
        {state.status === 'ready' && onShowRelated ? (
          <Button
            type="button"
            variant="link"
            className="text-accent !h-11 !min-h-11 px-1 md:!h-8 md:!min-h-8"
            onClick={() => onShowRelated({ description, account_id: accountId })}
          >
            {t('detail.showAllRelated')}
          </Button>
        ) : null}
      </div>
      {state.status === 'error' ? (
        <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]" role="status">
          {t('detail.relatedFailed')} {state.message}
        </p>
      ) : (
        <ul className="border-border divide-border divide-y rounded-lg border">
          {state.rows.map((row) => {
            const content = (
              <>
                <span className="text-muted-foreground text-sm tabular-nums">
                  {formatTransactionDate(row.date, i18n.language || 'en', 'medium')}
                </span>
                <TransactionAmount transaction={row} className="text-sm" />
              </>
            )
            return (
              <li key={row.id}>
                {onOpen ? (
                  <button
                    type="button"
                    data-related-transaction={row.id}
                    onClick={() => onOpen(row.id)}
                    className="hover:bg-muted/45 focus-visible:ring-ring flex min-h-11 w-full min-w-0 items-center justify-between gap-3 px-3 py-1.5 text-left outline-none focus-visible:ring-2 md:min-h-9"
                  >
                    {content}
                  </button>
                ) : (
                  <div
                    data-related-transaction={row.id}
                    className="flex min-w-0 items-center justify-between gap-3 px-3 py-1.5"
                  >
                    {content}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

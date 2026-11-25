import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { isRealCalendarDate } from '@shikin/finance-core'
import { Button } from '@/components/ui/button'
import { formatNativeMoney } from '@/lib/money'
import type { TransactionPageRow } from '@/lib/transaction-query'
import type { TransactionSplitWithCategory } from '@/types/database'
import { TransactionFxEvidenceDetails } from './transaction-fx-evidence'
import { LegacyImportIdentityAction } from './legacy-import-identity-dialog'
import {
  canDeleteTransaction,
  isEligibleLegacyImportIdentityRow,
  transactionProtection,
} from './transaction-inspection-eligibility'

function DetailItem({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(6rem,34%)_minmax(0,1fr)] gap-4 py-2">
      <dt className="text-muted-foreground break-words">{label}</dt>
      <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

/** Stored dates are civil calendar days; format them without a local-time shift. */
export function formatLongTransactionDate(date: string, locale: string): string {
  const day = date.slice(0, 10)
  if (!isRealCalendarDate(day)) return date
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`)
  )
}

function recordedTags(tags: string | null | undefined): string[] {
  if (!tags) return []
  try {
    const parsed: unknown = JSON.parse(tags)
    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === 'string' && tag.trim() !== '')
      : []
  } catch {
    return []
  }
}

/** Read-only recorded facts shared by the Transactions detail and the editor's inspection. */
export function TransactionFacts({
  transaction,
  splits,
}: {
  transaction: TransactionPageRow
  splits?: TransactionSplitWithCategory[]
}) {
  const { t, i18n } = useTranslation('transactions')
  const status = transaction.status?.trim()
  const notes = (transaction.notes ?? transaction.note ?? '').trim()
  const tags = recordedTags(transaction.tags)
  return (
    <dl className="border-border divide-border divide-y border-y text-sm">
      <DetailItem label={t('filters.type')}>{t(`types.${transaction.type}`)}</DetailItem>
      <DetailItem label={t('ledger.date')}>
        {formatLongTransactionDate(transaction.date, i18n.language || 'en')}
      </DetailItem>
      <DetailItem label={t('ledger.account')}>
        {transaction.type === 'transfer'
          ? `${transaction.account_name ?? '—'} → ${transaction.transfer_to_account_name ?? '—'}`
          : (transaction.account_name ?? '—')}
      </DetailItem>
      <DetailItem label={t('ledger.category')}>
        {transaction.has_splits && splits && splits.length > 0 ? (
          <ul data-transaction-split-parts="" className="flex flex-col items-end gap-1">
            {splits.map((split) => (
              <li key={split.id} className="flex flex-wrap justify-end gap-x-2">
                <span>
                  {split.subcategory_name
                    ? `${split.category_name} · ${split.subcategory_name}`
                    : split.category_name}
                </span>
                <span className="tabular-nums">
                  {formatNativeMoney(split.amount, transaction.currency)}
                </span>
              </li>
            ))}
          </ul>
        ) : transaction.has_splits ? (
          t('split.badge')
        ) : (
          (transaction.category_name ?? '—')
        )}
      </DetailItem>
      <DetailItem label={t('ledger.status')}>
        {t(`status.${status === 'pending' || status === 'cleared' ? status : 'posted'}`)}
      </DetailItem>
      <DetailItem label={t('ledger.source')}>
        {transaction.source ?? transaction.import_source ?? 'manual'}
      </DetailItem>
      {notes ? (
        <DetailItem label={t('detail.notes')}>
          <span className="whitespace-pre-wrap">{notes}</span>
        </DetailItem>
      ) : null}
      {tags.length > 0 ? <DetailItem label={t('detail.tags')}>{tags.join(', ')}</DetailItem> : null}
      <DetailItem label={t('detail.reference')}>
        <span className="font-mono text-xs">{transaction.id}</span>
      </DetailItem>
    </dl>
  )
}

export function TransactionInspection({
  transaction,
  onClassify,
  onIdentityChanged,
  onIdentityClosed,
  onIdentityOpenChange,
  onDelete,
  actionsDisabled,
  dirty,
}: {
  transaction: TransactionPageRow
  onClassify: () => void
  onIdentityChanged: () => void
  onIdentityClosed: () => void
  onIdentityOpenChange: (open: boolean) => void
  onDelete: () => void
  actionsDisabled: boolean
  dirty: boolean
}) {
  const { t } = useTranslation('transactions')
  const { t: tConsumption } = useTranslation('consumption')
  const protection = transactionProtection(transaction)
  const content = (
    <>
      {protection && (
        <p className="mt-3 font-medium break-words">{transaction.description || '—'}</p>
      )}
      <p className="mt-3 mb-3 font-semibold tabular-nums">
        {transaction.amount < 0 ? '—' : formatNativeMoney(transaction.amount, transaction.currency)}
      </p>
      <TransactionFacts transaction={transaction} />
      <TransactionFxEvidenceDetails transactionId={transaction.id} />
      {protection && (
        <p className="border-warning/30 bg-warning/10 mt-3 rounded-lg border p-3 text-xs">
          {t(protection)}
        </p>
      )}
      {dirty && (
        <p className="text-muted-foreground mt-3 text-xs" role="status">
          {t('dialog.saveOrDiscard')}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {(transaction.type === 'expense' || transaction.type === 'income') && !protection && (
          <Button type="button" variant="outline" disabled={actionsDisabled} onClick={onClassify}>
            {tConsumption('actions.classify')}
          </Button>
        )}
        {isEligibleLegacyImportIdentityRow(transaction) && (
          <div
            className={actionsDisabled ? 'pointer-events-none opacity-50' : ''}
            aria-disabled={actionsDisabled}
          >
            <LegacyImportIdentityAction
              transactionId={transaction.id}
              onChanged={onIdentityChanged}
              onClosed={onIdentityClosed}
              onActionOpenChange={onIdentityOpenChange}
              disabled={actionsDisabled}
            />
          </div>
        )}
        {canDeleteTransaction(transaction) && (
          <Button
            type="button"
            variant="outline"
            className="text-destructive"
            disabled={actionsDisabled}
            onClick={onDelete}
          >
            {t('deleteTransaction')}
          </Button>
        )}
      </div>
    </>
  )
  return protection ? (
    <section
      data-transaction-details-readonly
      tabIndex={-1}
      aria-label={t('detail.details')}
      className="border-border mt-2 rounded-lg border p-3 text-sm"
    >
      {content}
    </section>
  ) : (
    <details className="border-border mt-2 rounded-lg border p-3 text-sm">
      <summary data-transaction-details-summary className="cursor-pointer font-medium">
        {t('detail.details')}
      </summary>
      {content}
    </details>
  )
}

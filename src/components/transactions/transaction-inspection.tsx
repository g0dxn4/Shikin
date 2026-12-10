import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatNativeMoney } from '@/lib/money'
import { formatTransactionDate } from '@/lib/transaction-dates'
import type { TransactionPageRow } from '@/lib/transaction-query'
import { cn } from '@/lib/utils'
import type { TransactionSplitWithCategory } from '@/types/database'
import { TransactionFxEvidenceDetails } from './transaction-fx-evidence'
import { LegacyImportIdentityAction } from './legacy-import-identity-dialog'
import {
  canDeleteTransaction,
  isEligibleLegacyImportIdentityRow,
  transactionProtection,
} from './transaction-inspection-eligibility'
import { formatLocale } from '@/lib/format-locale'

/** One recorded fact: the label sits directly above its value in a compact grid cell. */
function DetailItem({
  label,
  wide,
  children,
}: {
  label: string
  wide?: boolean
  children: ReactNode
}) {
  return (
    <div
      className={cn('flex min-w-0 flex-col gap-0.5', wide && 'col-span-2 max-[479px]:col-span-1')}
    >
      <dt className="text-muted-foreground text-xs break-words">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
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
  const locale = formatLocale(i18n)
  const status = transaction.status?.trim()
  const notes = (transaction.notes ?? transaction.note ?? '').trim()
  const tags = recordedTags(transaction.tags)
  const parts = transaction.has_splits && splits ? splits : []
  return (
    <dl className="grid min-w-0 grid-cols-2 gap-x-6 gap-y-3 text-sm max-[479px]:grid-cols-1">
      <DetailItem label={t('ledger.date')}>
        {formatTransactionDate(transaction.date, locale, 'long')}
      </DetailItem>
      <DetailItem label={t('filters.type')}>{t(`types.${transaction.type}`)}</DetailItem>
      <DetailItem label={t('ledger.account')}>
        {transaction.type === 'transfer'
          ? `${transaction.account_name ?? '—'} → ${transaction.transfer_to_account_name ?? '—'}`
          : (transaction.account_name ?? '—')}
      </DetailItem>
      <DetailItem label={t('ledger.category')}>
        {transaction.has_splits ? t('split.badge') : (transaction.category_name ?? '—')}
      </DetailItem>
      <DetailItem label={t('ledger.status')}>
        {t(`status.${status === 'pending' || status === 'cleared' ? status : 'posted'}`)}
      </DetailItem>
      <DetailItem label={t('ledger.source')}>
        {transaction.source ?? transaction.import_source ?? t('source.manual')}
      </DetailItem>
      {parts.length > 0 ? (
        <DetailItem label={t('detail.splitParts')} wide>
          <ul data-transaction-split-parts="" className="flex flex-col gap-1">
            {parts.map((split) => (
              <li key={split.id} className="flex min-w-0 justify-between gap-3">
                <span className="min-w-0">
                  {split.subcategory_name
                    ? `${split.category_name} · ${split.subcategory_name}`
                    : split.category_name}
                </span>
                <span className="shrink-0 tabular-nums">
                  {formatNativeMoney(split.amount, transaction.currency, locale)}
                </span>
              </li>
            ))}
          </ul>
        </DetailItem>
      ) : null}
      {notes ? (
        <DetailItem label={t('detail.notes')} wide>
          <span className="whitespace-pre-wrap">{notes}</span>
        </DetailItem>
      ) : null}
      {tags.length > 0 ? (
        <DetailItem label={t('detail.tags')} wide>
          {tags.join(', ')}
        </DetailItem>
      ) : null}
      <DetailItem label={t('detail.reference')} wide>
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
  const { t, i18n } = useTranslation('transactions')
  const { t: tConsumption } = useTranslation('consumption')
  const locale = formatLocale(i18n)
  const protection = transactionProtection(transaction)
  const content = (
    <>
      {protection && (
        <p className="mt-3 font-medium break-words">{transaction.description || '—'}</p>
      )}
      <p className="mt-3 mb-3 font-semibold tabular-nums">
        {transaction.amount < 0
          ? '—'
          : formatNativeMoney(transaction.amount, transaction.currency, locale)}
      </p>
      <TransactionFacts transaction={transaction} />
      <TransactionFxEvidenceDetails transactionId={transaction.id} />
      {protection && (
        <p className="native-callout mt-3" data-tone="warning">
          <AlertTriangle aria-hidden="true" />
          <span>{t(protection)}</span>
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
      className="native-inset mt-2 p-3 text-sm"
    >
      {content}
    </section>
  ) : (
    <details className="native-inset mt-2 p-3 text-sm">
      <summary data-transaction-details-summary className="cursor-pointer font-medium">
        {t('detail.details')}
      </summary>
      {content}
    </details>
  )
}

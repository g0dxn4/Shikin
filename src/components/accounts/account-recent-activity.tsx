import { useEffect, useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ArrowRight } from 'lucide-react'
import { isRealCalendarDate, normalizePostingStatus } from '@shikin/finance-core'
import { Button } from '@/components/ui/button'
import { formatAmountWithLabel } from '@/components/accounts/amount-label'
import {
  queryAccountActivityPage,
  type AccountActivityPage,
  type AccountActivityRow,
} from '@/lib/transaction-query'
import { TRANSACTION_PAGE_INVALIDATION_EVENT } from '@/lib/transaction-query-events'
import { cn } from '@/lib/utils'
import { useUIStore } from '@/stores/ui-store'
import { dateTimeFormat, formatLocale } from '@/lib/format-locale'

/** The pane shows the newest few; search, filters and paging live in the Transactions ledger. */
const RECENT_LIMIT = 10

type ActivityResult = {
  account: string
  revision: number
  data: AccountActivityPage | null
}

function nativeActivityAmount(row: AccountActivityRow, account: string, currency: string) {
  if (!Number.isSafeInteger(row.amount) || row.amount < 0) return null
  const fromAccount = row.account_id === account
  const accountCurrency = currency.trim().toUpperCase()
  // The persisted amount is in the source currency. An incoming cross-currency leg has no
  // recorded destination amount, so neither a converted amount nor ledger impact can be inferred.
  if (
    row.currency.trim().toUpperCase() !== accountCurrency ||
    row.source_currency?.trim().toUpperCase() !== accountCurrency ||
    (!fromAccount && row.destination_currency?.trim().toUpperCase() !== accountCurrency)
  ) {
    return null
  }
  return row.type === 'income' || !fromAccount || row.amount === 0 ? row.amount : -row.amount
}

export function AccountRecentActivity({
  account,
  currency,
}: {
  account: string
  currency: string
}) {
  const { t, i18n } = useTranslation('accounts')
  const locale = formatLocale(i18n)
  const openTransactionDialog = useUIStore((state) => state.openTransactionDialog)
  const id = useId()
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<ActivityResult | null>(null)
  const matchingResult = result?.account === account ? result : null
  const loading = matchingResult?.revision !== revision
  const activity = matchingResult?.data
  const dateFormat = useMemo(
    () => dateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
    [locale]
  )

  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1)
    window.addEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, refresh)
    return () => window.removeEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, refresh)
  }, [])

  useEffect(() => {
    let active = true
    void queryAccountActivityPage({
      account,
      page: 1,
      search: '',
      type: 'all',
      dateFrom: '',
      dateTo: '',
    }).then(
      (data) => {
        if (active) setResult({ account, revision, data })
      },
      () => {
        if (active) setResult({ account, revision, data: null })
      }
    )
    return () => {
      active = false
    }
  }, [account, revision])

  return (
    <section aria-labelledby={`${id}-title`} aria-busy={loading} className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id={`${id}-title`} className="text-base font-semibold">
          {t('activity.title')}
        </h3>
        <Link
          to={`/transactions?account=${encodeURIComponent(account)}`}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex min-h-11 items-center gap-1 rounded-md text-sm font-medium outline-none focus-visible:ring-2 md:min-h-8"
        >
          {t('activity.all')}
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>

      {loading && !activity ? (
        <p role="status" className="text-muted-foreground py-3 text-sm">
          {t('activity.loading')}
        </p>
      ) : !activity ? (
        <div className="py-3">
          <p role="alert" className="text-destructive text-sm">
            {t('activity.error')}
          </p>
          <Button
            type="button"
            variant="outline"
            className="mt-2 min-h-11 md:min-h-9"
            onClick={() => setRevision((current) => current + 1)}
          >
            {t('activity.retry')}
          </Button>
        </div>
      ) : activity.rows.length === 0 ? (
        <p className="text-muted-foreground py-3 text-sm">{t('activity.empty')}</p>
      ) : (
        <ul role="list" className="@container -mx-4 mt-1 sm:-mx-5">
          {activity.rows.slice(0, RECENT_LIMIT).map((row) => {
            const rowId = `${id}-${row.id}`
            const amount = nativeActivityAmount(row, account, currency)
            const money =
              amount === null
                ? null
                : { signed: amount, ...formatAmountWithLabel(amount, currency, locale) }
            const detail =
              row.type === 'transfer'
                ? row.account_id === account
                  ? t('activity.transferTo', {
                      account: row.transfer_to_account_name ?? t('activity.unknownAccount'),
                    })
                  : t('activity.transferFrom', {
                      account: row.account_name ?? t('activity.unknownAccount'),
                    })
                : (row.category_name ?? t(`activity.types.${row.type}`))
            const description = row.description.trim() || t('activity.untitled')
            return (
              <li key={row.id}>
                <button
                  type="button"
                  aria-label={t('activity.openTransaction', { description })}
                  aria-describedby={`${rowId}-date ${rowId}-info ${rowId}-amount`}
                  className={cn(
                    'native-row w-full text-left sm:px-5',
                    // Narrow panes put the amount under the description, never squeezing it.
                    '[--table-columns:4.25rem_minmax(0,1fr)] @sm:[--table-columns:4.25rem_minmax(8rem,1fr)_max-content]'
                  )}
                  onClick={() => openTransactionDialog(row.id)}
                >
                  <span id={`${rowId}-date`} className="text-muted-foreground text-sm tabular-nums">
                    {isRealCalendarDate(row.date) ? (
                      <time dateTime={row.date}>
                        {dateFormat.format(new Date(`${row.date}T00:00:00Z`))}
                      </time>
                    ) : (
                      row.date
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate font-medium" title={description}>
                      {description}
                    </span>
                    <span
                      id={`${rowId}-info`}
                      className="text-muted-foreground flex min-w-0 flex-wrap gap-x-2 text-xs"
                    >
                      <span className="min-w-0 break-words">{detail}</span>
                      {row.ledger_treatment === 'staged_no_balance_impact' ? (
                        <span className="text-warning font-medium">{t('activity.staged')}</span>
                      ) : normalizePostingStatus(row.status) === 'pending' ? (
                        <span className="text-warning font-medium">{t('activity.pending')}</span>
                      ) : null}
                    </span>
                  </span>
                  <span
                    id={`${rowId}-amount`}
                    className="col-start-2 flex min-w-0 flex-wrap items-baseline gap-x-1.5 tabular-nums @sm:col-start-auto @sm:block @sm:max-w-36 @sm:text-right"
                  >
                    {money === null ? (
                      <span className="text-muted-foreground block text-xs break-words">
                        {t('activity.amountUnavailable', { currency })}
                      </span>
                    ) : (
                      <>
                        <span
                          className={cn(
                            'block font-semibold whitespace-nowrap',
                            money.signed > 0 && 'text-income'
                          )}
                        >
                          {money.signed > 0 ? '+' : ''}
                          {money.amount}
                        </span>
                        <span className="text-muted-foreground block text-xs whitespace-nowrap">
                          {money.label}
                        </span>
                      </>
                    )}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

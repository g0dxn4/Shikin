import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { isRealCalendarDate, normalizePostingStatus } from '@shikin/finance-core'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativePanel } from '@/components/ui/native-layout'
import { formatNativeMoney } from '@/lib/money'
import {
  queryAccountActivityPage,
  type AccountActivityPage,
  type AccountActivityRow,
  type TransactionQueryType,
} from '@/lib/transaction-query'
import { TRANSACTION_PAGE_INVALIDATION_EVENT } from '@/lib/transaction-query-events'
import { cn } from '@/lib/utils'
import { useUIStore } from '@/stores/ui-store'

const ACTIVITY_TYPES = ['all', 'expense', 'income', 'transfer'] as const
const INITIAL_FILTERS = {
  search: '',
  type: 'all' as TransactionQueryType,
  dateFrom: '',
  dateTo: '',
}
type ActivityFilters = typeof INITIAL_FILTERS

type ActivityResult = {
  account: string
  request: ActivityFilters & { page: number }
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

export function AccountActivity({ account, currency }: { account: string; currency: string }) {
  const { t, i18n } = useTranslation('accounts')
  const openTransactionDialog = useUIStore((state) => state.openTransactionDialog)
  const id = useId()
  const resultsRef = useRef<HTMLDivElement>(null)
  const [request, setRequest] = useState({ ...INITIAL_FILTERS, page: 1 })
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<ActivityResult | null>(null)
  const invalidRange = !!(request.dateFrom && request.dateTo && request.dateFrom > request.dateTo)
  const matchingResult = result?.account === account && result.request === request ? result : null
  const loading = !invalidRange && matchingResult?.revision !== revision
  const activity = matchingResult?.data
  const hasFilters = !!(
    request.search.trim() ||
    request.type !== 'all' ||
    request.dateFrom ||
    request.dateTo
  )
  const showPagination =
    !invalidRange && (request.page > 1 || activity?.hasNext || (loading && result?.data?.hasNext))
  const dateFormat = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeZone: 'UTC' }),
    [i18n.language]
  )

  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1)
    window.addEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, refresh)
    return () => window.removeEventListener(TRANSACTION_PAGE_INVALIDATION_EVENT, refresh)
  }, [])

  useEffect(() => {
    if (invalidRange) return
    let active = true
    const read = () => {
      void queryAccountActivityPage({ ...request, account }).then(
        (data) => {
          if (active) setResult({ account, request, revision, data })
        },
        () => {
          if (active) setResult({ account, request, revision, data: null })
        }
      )
    }
    // Wait for a pause in text entry before reading.
    const timer = request.search.trim() ? window.setTimeout(read, 200) : undefined
    if (timer === undefined) read()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [account, invalidRange, request, revision])

  const updateFilters = (patch: Partial<ActivityFilters>) => {
    setRequest((current) => ({ ...current, ...patch, page: 1 }))
  }
  const goToPage = (page: number) => {
    setRequest((current) => ({ ...current, page }))
    if (resultsRef.current) resultsRef.current.scrollTop = 0
  }

  return (
    <NativePanel aria-labelledby={`${id}-title`} className="flex min-w-0 flex-col lg:min-h-0">
      <div className="border-border shrink-0 border-b px-4 py-3.5 sm:px-5">
        <h2 id={`${id}-title`} className="text-base font-semibold">
          {t('activity.title')}
        </h2>
        <div className="mt-3 grid min-w-0 grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] items-end gap-2 xl:grid-cols-[minmax(0,1.35fr)_repeat(3,minmax(0,1fr))]">
          <label className="text-muted-foreground flex min-w-0 flex-col gap-1 text-xs">
            {t('activity.search')}
            <span className="relative">
              <Search
                size={15}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
                aria-hidden="true"
              />
              <Input
                type="search"
                className="h-11 pr-2 pl-8 md:h-9"
                value={request.search}
                onChange={(event) => updateFilters({ search: event.target.value })}
              />
            </span>
          </label>
          <label className="text-muted-foreground flex min-w-0 flex-col gap-1 text-xs">
            {t('activity.type')}
            <select
              className="border-input bg-surface text-foreground ring-offset-background focus-visible:ring-ring h-11 w-full min-w-0 rounded-lg border px-2 text-base focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none md:h-9 md:text-sm"
              value={request.type}
              onChange={(event) =>
                updateFilters({ type: event.target.value as TransactionQueryType })
              }
            >
              {ACTIVITY_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`activity.types.${type}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-muted-foreground flex min-w-0 flex-col gap-1 text-xs">
            {t('activity.fromDate')}
            <Input
              type="date"
              className="h-11 min-w-0 px-2 md:h-9"
              value={request.dateFrom}
              max={request.dateTo || undefined}
              aria-invalid={invalidRange || undefined}
              aria-describedby={invalidRange ? `${id}-date-error` : undefined}
              onChange={(event) => updateFilters({ dateFrom: event.target.value })}
            />
          </label>
          <label className="text-muted-foreground flex min-w-0 flex-col gap-1 text-xs">
            {t('activity.toDate')}
            <Input
              type="date"
              className="h-11 min-w-0 px-2 md:h-9"
              value={request.dateTo}
              min={request.dateFrom || undefined}
              aria-invalid={invalidRange || undefined}
              aria-describedby={invalidRange ? `${id}-date-error` : undefined}
              onChange={(event) => updateFilters({ dateTo: event.target.value })}
            />
          </label>
        </div>
      </div>

      <div
        ref={resultsRef}
        aria-busy={loading}
        className="min-w-0 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain"
      >
        {invalidRange ? (
          <p id={`${id}-date-error`} role="alert" className="text-destructive px-4 py-5 sm:px-5">
            {t('activity.invalidDates')}
          </p>
        ) : loading && !activity ? (
          <p role="status" className="text-muted-foreground px-4 py-5 text-sm sm:px-5">
            {t('activity.loading')}
          </p>
        ) : !activity ? (
          <div className="px-4 py-5 sm:px-5">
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
          <div className="text-muted-foreground px-4 py-5 text-sm sm:px-5">
            <p>
              {t(
                request.page > 1
                  ? 'activity.emptyPage'
                  : hasFilters
                    ? 'activity.noMatches'
                    : 'activity.empty'
              )}
            </p>
            {hasFilters && (
              <Button
                type="button"
                variant="outline"
                className="mt-2 min-h-11 md:min-h-9"
                onClick={() => updateFilters(INITIAL_FILTERS)}
              >
                {t('activity.clear')}
              </Button>
            )}
          </div>
        ) : (
          <ul role="list" className="divide-border divide-y">
            {activity.rows.map((row) => {
              const rowId = `${id}-${row.id}`
              const amount = nativeActivityAmount(row, account, currency)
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
                    aria-describedby={`${rowId}-info ${rowId}-amount`}
                    className="hover:bg-muted/60 active:bg-muted focus-visible:ring-ring grid min-h-14 w-full min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,auto)_auto] items-center gap-x-2.5 px-4 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset sm:px-5"
                    onClick={() => openTransactionDialog(row.id)}
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-medium wrap-anywhere">{description}</span>
                      <span
                        id={`${rowId}-info`}
                        className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
                      >
                        {isRealCalendarDate(row.date) ? (
                          <time dateTime={row.date}>
                            {dateFormat.format(new Date(`${row.date}T00:00:00Z`))}
                          </time>
                        ) : (
                          <span>{row.date}</span>
                        )}
                        <span className="wrap-anywhere">{detail}</span>
                        {row.ledger_treatment === 'staged_no_balance_impact' ? (
                          <span className="text-warning font-medium">{t('activity.staged')}</span>
                        ) : normalizePostingStatus(row.status) === 'pending' ? (
                          <span className="text-warning font-medium">{t('activity.pending')}</span>
                        ) : null}
                      </span>
                    </span>
                    <span
                      id={`${rowId}-amount`}
                      className="max-w-40 min-w-0 text-right tabular-nums"
                    >
                      {amount === null ? (
                        <span className="text-muted-foreground block text-xs wrap-anywhere">
                          {t('activity.amountUnavailable', { currency })}
                        </span>
                      ) : (
                        <>
                          <span
                            className={cn(
                              'block text-sm font-semibold wrap-anywhere',
                              amount > 0 && 'text-success'
                            )}
                          >
                            {amount > 0 ? '+' : ''}
                            {formatNativeMoney(amount, currency, i18n.language, 'separate')}
                          </span>
                          <span className="text-muted-foreground block text-xs">{currency}</span>
                        </>
                      )}
                    </span>
                    <ChevronRight size={15} className="text-muted-foreground" aria-hidden="true" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      {showPagination ? (
        <nav
          aria-label={t('activity.pagination')}
          className="border-border flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-2 sm:px-5"
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 md:min-h-9"
            disabled={request.page === 1}
            onClick={() => goToPage(request.page - 1)}
          >
            <ChevronLeft aria-hidden="true" />
            {t('activity.previous')}
          </Button>
          <span aria-live="polite" className="text-muted-foreground text-xs tabular-nums">
            {t('activity.page', { page: request.page })}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 md:min-h-9"
            disabled={loading || !activity?.hasNext}
            onClick={() => goToPage(request.page + 1)}
          >
            {t('activity.next')}
            <ChevronRight aria-hidden="true" />
          </Button>
        </nav>
      ) : null}
    </NativePanel>
  )
}

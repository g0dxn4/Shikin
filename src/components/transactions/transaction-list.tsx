import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight, MessageSquareText, Pencil } from 'lucide-react'
import dayjs from 'dayjs'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { NativePanel } from '@/components/ui/native-layout'
import { Skeleton } from '@/components/ui/skeleton'
import { formatNativeMoney } from '@/lib/money'
import {
  formatTransactionDate,
  storedTransactionDate,
  transactionDayHeading,
} from '@/lib/transaction-dates'
import { cn } from '@/lib/utils'
import {
  TRANSACTION_PAGE_SIZES,
  type NativeSum,
  type TransactionPageResult,
  type TransactionPageRow,
  type TransactionPageSize,
  type TransactionSort,
  type TransactionSortDirection,
} from '@/lib/transaction-query'
import { transactionProtection } from './transaction-inspection-eligibility'

/** The docking breakpoint is a CSS-pixel width, deliberately not a Tailwind screen. */
export const TRANSACTION_DOCK_QUERY = '(min-width: 1920px)'

/** The UI language drives separators; the denomination stays the record's own code. */
function useMoneyLocale(): string {
  const { i18n } = useTranslation()
  return i18n.language || 'en'
}

/**
 * The UI-language amount and, unless the formatter already wrote it, the native code: a symbol
 * alone ($, kr) does not identify the denomination, and a code is never written twice.
 */
function NativeAmountText({
  centavos,
  currency,
  sign,
  figureClassName,
}: {
  centavos: number
  currency: string
  sign: string
  figureClassName: string
}) {
  const locale = useMoneyLocale()
  const formatted = formatNativeMoney(centavos, currency, locale)
  return (
    <>
      <span data-transaction-figure="" className={cn('font-semibold', figureClassName)}>
        {`${sign}${formatted}`}
      </span>
      {formatted.includes(currency) ? null : (
        <span className="text-muted-foreground text-xs font-medium">{currency}</span>
      )}
    </>
  )
}

/** Income is a green `+`, spending an ordinary `−`, transfers stay neutral and unsigned. */
export function TransactionAmount({
  transaction,
  className,
}: {
  transaction: Pick<TransactionPageRow, 'type' | 'amount' | 'currency'>
  className?: string
}) {
  const known = Number.isSafeInteger(transaction.amount) && transaction.amount >= 0
  const tone =
    transaction.type === 'income'
      ? 'text-success'
      : transaction.type === 'transfer'
        ? 'text-muted-foreground'
        : 'text-foreground'
  return (
    <span
      data-transaction-money=""
      className={cn(
        'inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap tabular-nums',
        className
      )}
    >
      {known ? (
        <NativeAmountText
          centavos={transaction.amount}
          currency={transaction.currency}
          sign={transaction.type === 'income' ? '+' : transaction.type === 'expense' ? '−' : ''}
          figureClassName={tone}
        />
      ) : (
        <>
          <span data-transaction-figure="" className={cn('font-semibold', tone)}>
            —
          </span>
          <span className="text-muted-foreground text-xs font-medium">{transaction.currency}</span>
        </>
      )}
    </span>
  )
}

function transactionAccountLabel(transaction: TransactionPageRow): string {
  const source = transaction.account_name ?? '—'
  return transaction.type === 'transfer'
    ? `${source} → ${transaction.transfer_to_account_name ?? '—'}`
    : source
}

function isUnresolvedPlaceholder(transaction: TransactionPageRow): boolean {
  return (
    transaction.is_placeholder === 1 &&
    (transaction.placeholder_status ?? 'unresolved') === 'unresolved'
  )
}

/**
 * Recorded exception flags, shown only when true. Rows keep them sparse: classification work
 * is covered by the pointer and the reason filter, so its flag appears only in the detail.
 * Import-source labels and technical fingerprints are never flags.
 */
export function TransactionFlags({
  transaction,
  showUnclassified = false,
  className,
}: {
  transaction: TransactionPageRow
  showUnclassified?: boolean
  className?: string
}) {
  const { t } = useTranslation('transactions')
  const { t: tConsumption } = useTranslation('consumption')
  const status = transaction.status?.trim()
  const flags: { id: string; label: string; title?: string; srLabel?: string; tone: string }[] = []
  if (status === 'pending' || status === 'cleared')
    flags.push({
      id: `status-${status}`,
      label: t(`status.${status}`),
      tone:
        status === 'pending' ? 'border-warning/50 text-warning' : 'border-success/50 text-success',
    })
  if (transaction.ledger_treatment === 'staged_no_balance_impact')
    flags.push({ id: 'staged', label: t('review.reasons.staged'), tone: 'border-warning/50' })
  if (isUnresolvedPlaceholder(transaction))
    flags.push({
      id: 'placeholder',
      label: t('review.reasons.placeholder'),
      tone: 'border-warning/50',
    })
  if (showUnclassified && transaction.is_consumption_unclassified)
    flags.push({
      id: 'unclassified',
      label: t('flags.unclassified'),
      title: tConsumption('review.reason'),
      srLabel: tConsumption('review.reason'),
      tone: 'border-warning/50',
    })
  if (transaction.reporting_treatment === 'exclude_from_cashflow')
    flags.push({ id: 'excluded', label: t('correction.excluded'), tone: 'text-muted-foreground' })
  if (flags.length === 0) return null
  return (
    <span className={cn('flex max-w-full min-w-0 flex-wrap items-center gap-1', className)}>
      {flags.map((flag) => (
        <Badge
          key={flag.id}
          variant="outline"
          data-transaction-flag={flag.id}
          title={flag.title}
          className={cn(
            'border-border bg-muted/40 text-foreground max-w-full min-w-0 text-xs font-medium whitespace-normal',
            flag.tone
          )}
        >
          {flag.srLabel ? <span className="sr-only">{flag.srLabel}</span> : null}
          <span className="line-clamp-2 break-words">{flag.label}</span>
        </Badge>
      ))}
    </span>
  )
}

function CategoryCell({ transaction }: { transaction: TransactionPageRow }) {
  const { t } = useTranslation('transactions')
  if (transaction.type === 'transfer')
    return <span className="text-muted-foreground">{t('types.transfer')}</span>
  if (transaction.has_splits)
    return (
      <span data-transaction-split="" className="text-foreground">
        {t('split.badge')}
      </span>
    )
  const name = transaction.category_name?.trim()
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden="true"
        className="border-border size-2.5 shrink-0 rounded-full border"
        style={{ backgroundColor: transaction.category_color || 'transparent' }}
      />
      <span className={cn('truncate', !name && 'text-muted-foreground')}>
        {name || t('form.categoryNone')}
      </span>
    </span>
  )
}

/* ------------------------------------------------------------------ totals */

/**
 * Narrow: one card with a row per module (label left, figures right). From the width where
 * every amount fits on one line, three equal cards.
 */
function SummaryModule({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      className="@3xl:bg-surface @3xl:border-border flex min-w-0 items-baseline justify-between gap-3 px-3 py-2 @3xl:flex-col @3xl:items-stretch @3xl:justify-start @3xl:gap-1 @3xl:rounded-xl @3xl:border @3xl:px-4 @3xl:py-3 @3xl:shadow-(--shadow-panel)"
      role="group"
      aria-label={label}
    >
      <span className="text-muted-foreground shrink-0 text-xs font-medium @3xl:truncate">
        {label}
      </span>
      <div className="min-w-0 text-right @3xl:text-left">{children}</div>
    </div>
  )
}

const FIGURE_SIZE = 'text-sm @3xl:text-xl'

function NativeSumFigures({
  sum,
  direction,
}: {
  sum: NativeSum
  direction: 'income' | 'spending'
}) {
  const { t } = useTranslation('transactions')
  if (!sum.complete)
    return (
      <p className="text-sm" data-totals-incomplete={sum.reason}>
        <span className="text-warning font-semibold">{t('totals.incomplete')}</span>
        <span className="text-muted-foreground block text-xs">
          {t(`totals.incompleteReason.${sum.reason}`)}
        </span>
      </p>
    )
  if (sum.amounts.length === 0)
    return (
      <p className={cn('text-muted-foreground font-semibold', FIGURE_SIZE)}>{t('totals.none')}</p>
    )
  return (
    <ul className="flex flex-col items-end gap-0.5 @3xl:items-start">
      {sum.amounts.map((amount) => (
        <li
          key={amount.currency}
          className={cn(
            'flex items-baseline gap-x-1.5 whitespace-nowrap tabular-nums',
            sum.amounts.length === 1 ? FIGURE_SIZE : 'text-sm @3xl:text-base'
          )}
        >
          <NativeAmountText
            centavos={amount.centavos}
            currency={amount.currency}
            sign={direction === 'income' ? '+' : '−'}
            figureClassName={direction === 'income' ? 'text-success' : 'text-foreground'}
          />
        </li>
      ))}
    </ul>
  )
}

/**
 * Matching / Income / Spending for the whole filtered scope. Figures appear only for the
 * settled current scope; unlike currencies are listed, never added.
 */
export function TransactionTotals({
  result,
  state,
}: {
  result: Pick<TransactionPageResult, 'total' | 'money'>
  state: 'ready' | 'loading' | 'unavailable'
}) {
  const { t } = useTranslation('transactions')
  const placeholder =
    state === 'loading' ? (
      <Skeleton className="h-5 w-20 @3xl:mt-1 @3xl:h-6 @3xl:w-24" />
    ) : (
      <p className={cn('text-muted-foreground font-semibold', FIGURE_SIZE)}>
        <span aria-hidden="true">—</span>
        <span className="sr-only">{t('totals.unavailable')}</span>
      </p>
    )
  return (
    <section
      aria-label={t('totals.label')}
      aria-busy={state === 'loading' || undefined}
      className="@container min-w-0"
    >
      <div
        data-totals-modules=""
        className="bg-surface border-border divide-border grid min-w-0 grid-cols-1 divide-y rounded-xl border shadow-(--shadow-panel) @3xl:grid-cols-3 @3xl:gap-3 @3xl:divide-y-0 @3xl:rounded-none @3xl:border-0 @3xl:bg-transparent @3xl:shadow-none"
      >
        <SummaryModule label={t('totals.matching')}>
          {state === 'ready' ? (
            <p
              className={cn('font-semibold whitespace-nowrap tabular-nums', FIGURE_SIZE)}
              data-totals-count=""
            >
              {t('totals.count', { count: result.total })}
            </p>
          ) : (
            placeholder
          )}
        </SummaryModule>
        <SummaryModule label={t('totals.income')}>
          {state === 'ready' ? (
            <NativeSumFigures sum={result.money.income} direction="income" />
          ) : (
            placeholder
          )}
        </SummaryModule>
        <SummaryModule label={t('totals.spending')}>
          {state === 'ready' ? (
            <NativeSumFigures sum={result.money.spending} direction="spending" />
          ) : (
            placeholder
          )}
        </SummaryModule>
      </div>
    </section>
  )
}

/**
 * Points to the assistant for classification work; it never selects records for a write.
 * Phones get one short line; the assistant hint appears from the `sm` screen up.
 */
export function ClassificationPointer({
  count,
  active,
  onShow,
  onClear,
}: {
  count: number | null
  active: boolean
  onShow: () => void
  onClear: () => void
}) {
  const { t } = useTranslation('transactions')
  if (!active && !count) return null
  return (
    <p
      data-testid="classification-pointer"
      className="text-muted-foreground flex min-w-0 items-center gap-x-2 text-sm"
    >
      <MessageSquareText size={16} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 truncate sm:hidden">
        {active
          ? t('pointer.showingShort')
          : t('pointer.needClassifyingShort', { count: count ?? 0 })}
      </span>
      <span className="min-w-0 max-sm:hidden">
        {active ? t('pointer.showing') : t('pointer.needClassifying', { count: count ?? 0 })}
      </span>
      <Button
        type="button"
        variant="link"
        className="text-accent !h-11 !min-h-11 shrink-0 px-1 md:!h-8 md:!min-h-8"
        onClick={active ? onClear : onShow}
      >
        {active ? t('pointer.clear') : t('pointer.showThem')}
      </Button>
    </p>
  )
}

/* -------------------------------------------------------------------- list */

const SORT_OPTIONS = [
  { value: 'date:desc', sort: 'date', direction: 'desc', label: 'list.sorts.date-desc' },
  { value: 'date:asc', sort: 'date', direction: 'asc', label: 'list.sorts.date-asc' },
  { value: 'amount:desc', sort: 'amount', direction: 'desc', label: 'list.sorts.amount-desc' },
  { value: 'amount:asc', sort: 'amount', direction: 'asc', label: 'list.sorts.amount-asc' },
  {
    value: 'description:asc',
    sort: 'description',
    direction: 'asc',
    label: 'list.sorts.description-asc',
  },
  {
    value: 'description:desc',
    sort: 'description',
    direction: 'desc',
    label: 'list.sorts.description-desc',
  },
] as const satisfies readonly {
  value: string
  sort: TransactionSort
  direction: TransactionSortDirection
  label: string
}[]

function pageNumbers(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1)
  const ordered = [...new Set([1, total, current - 1, current, current + 1])]
    .filter((value) => value >= 1 && value <= total)
    .sort((a, b) => a - b)
  const result: Array<number | 'ellipsis'> = []
  ordered.forEach((value, index) => {
    if (index > 0 && value - ordered[index - 1] > 1) result.push('ellipsis')
    result.push(value)
  })
  return result
}

/** One focusable record button per row; J/K move between them, never from inside a control. */
function moveRowFocus(event: KeyboardEvent<HTMLElement>, onStep?: (id: string) => void) {
  if (event.metaKey || event.ctrlKey || event.altKey) return
  const key = event.key.toLowerCase()
  if (key !== 'j' && key !== 'k') return
  const target = event.target as HTMLElement
  if (!target.matches('[data-transaction-row]')) return
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-transaction-row]')
  )
  const index = rows.indexOf(target as HTMLButtonElement)
  const next = rows[index + (key === 'j' ? 1 : -1)]
  event.preventDefault()
  if (!next) return
  next.focus()
  onStep?.(next.dataset.transactionRow ?? '')
}

interface TransactionListProps {
  rows: TransactionPageRow[]
  total: number
  page: number
  pageSize: TransactionPageSize
  sort: TransactionSort
  direction: TransactionSortDirection
  selectedId: string | null
  headingRef: RefObject<HTMLHeadingElement | null>
  emptyState: ReactNode
  onSelect: (id: string) => void
  /** In the docked layout, J/K also move the shown record. */
  onStep?: (id: string) => void
  onEdit: (id: string) => void
  onSort: (sort: TransactionSort, direction: TransactionSortDirection) => void
  onPage: (page: number) => void
  onPageSize: (size: TransactionPageSize) => void
}

export function TransactionList({
  rows,
  total,
  page,
  pageSize,
  sort,
  direction,
  selectedId,
  headingRef,
  emptyState,
  onSelect,
  onStep,
  onEdit,
  onSort,
  onPage,
  onPageSize,
}: TransactionListProps) {
  const { t, i18n } = useTranslation('transactions')
  const locale = i18n.language || 'en'
  const today = dayjs().format('YYYY-MM-DD')
  const headingId = useId()
  const scrollRef = useRef<HTMLDivElement>(null)
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const firstVisible = total === 0 ? 0 : (page - 1) * pageSize + 1
  const lastVisible = Math.min(page * pageSize, total)
  const groups = new Map<string, TransactionPageRow[]>()
  for (const row of rows) {
    const key = sort === 'date' ? storedTransactionDate(row.date) : ''
    groups.set(key, [...(groups.get(key) ?? []), row])
  }

  // A new page or scope starts at its first record rather than the previous scroll offset.
  const firstRowId = rows[0]?.id
  useEffect(() => {
    scrollRef.current?.scrollTo?.({ top: 0 })
  }, [page, firstRowId])

  const pager = (
    <div className="flex min-w-0 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <p
        className="text-muted-foreground min-w-0 flex-1 text-xs tabular-nums sm:flex-none"
        aria-live="polite"
      >
        {t('pagination.range', { from: firstVisible, to: lastVisible, total })}
      </p>
      <nav className="flex items-center gap-1" aria-label={t('pagination.label')}>
        <Button
          variant="ghost"
          size="icon"
          className="!h-11 !w-11 md:!h-8 md:!w-8"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
          aria-label={t('pagination.previous')}
        >
          <ChevronLeft size={16} aria-hidden="true" />
        </Button>
        {pageNumbers(page, totalPages).map((value, index) =>
          value === 'ellipsis' ? (
            <span
              key={`gap-${index}`}
              className="text-muted-foreground px-1 max-sm:hidden"
              aria-hidden="true"
            >
              …
            </span>
          ) : (
            <Button
              key={value}
              variant={value === page ? 'secondary' : 'ghost'}
              size="icon"
              className="!h-11 !w-11 tabular-nums max-sm:hidden md:!h-8 md:!w-8"
              aria-current={value === page ? 'page' : undefined}
              aria-label={t('pagination.page', { page: value })}
              onClick={() => onPage(value)}
            >
              {value}
            </Button>
          )
        )}
        <Button
          variant="ghost"
          size="icon"
          className="!h-11 !w-11 md:!h-8 md:!w-8"
          disabled={page >= totalPages}
          onClick={() => onPage(page + 1)}
          aria-label={t('pagination.next')}
        >
          <ChevronRight size={16} aria-hidden="true" />
        </Button>
      </nav>
      <label className="text-muted-foreground flex items-center gap-2 text-xs">
        <span className="max-sm:sr-only">{t('pagination.rows')}</span>
        <select
          value={pageSize}
          onChange={(event) => onPageSize(Number(event.target.value) as TransactionPageSize)}
          className="native-select text-foreground !h-11 md:!h-8"
        >
          {TRANSACTION_PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </label>
    </div>
  )

  return (
    <NativePanel
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col overflow-clip min-[1920px]:min-h-0 min-[1920px]:flex-1"
    >
      <div className="border-border flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2">
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="focus-visible:ring-ring min-w-0 flex-1 rounded-sm text-sm font-semibold outline-none focus-visible:ring-2"
        >
          {t('list.heading')}
        </h2>
        {totalPages > 1 ? (
          // Phones reach the next page here without scrolling past every row.
          <nav className="flex items-center sm:hidden" aria-label={t('pagination.quick')}>
            <Button
              variant="ghost"
              size="icon"
              className="!h-11 !w-11"
              disabled={page <= 1}
              onClick={() => onPage(page - 1)}
              aria-label={t('pagination.previous')}
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="!h-11 !w-11"
              disabled={page >= totalPages}
              onClick={() => onPage(page + 1)}
              aria-label={t('pagination.next')}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </Button>
          </nav>
        ) : null}
        <label className="text-muted-foreground flex min-w-0 items-center gap-2 text-xs max-sm:basis-full">
          {t('list.sort')}
          <select
            value={`${sort}:${direction}`}
            onChange={(event) => {
              const option = SORT_OPTIONS.find(({ value }) => value === event.target.value)
              if (option) onSort(option.sort, option.direction)
            }}
            className="native-select text-foreground !h-11 min-w-0 max-sm:flex-1 md:!h-8"
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.label)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div
        ref={scrollRef}
        data-transaction-rows=""
        className="@container min-w-0 min-[1920px]:min-h-0 min-[1920px]:flex-1 min-[1920px]:overflow-y-auto min-[1920px]:overscroll-contain"
        onKeyDown={(event) => moveRowFocus(event, onStep)}
      >
        {rows.length === 0
          ? emptyState
          : [...groups.entries()].map(([day, group]) => (
              <section key={day || 'records'}>
                {day ? (
                  <h3 className="bg-surface text-muted-foreground border-border sticky top-0 z-[1] border-b px-3 py-1.5 text-xs font-medium tabular-nums">
                    {transactionDayHeading(day, {
                      locale,
                      today,
                      labels: {
                        today: t('dateHeaders.today'),
                        yesterday: t('dateHeaders.yesterday'),
                      },
                    })}
                  </h3>
                ) : null}
                <ul className="divide-border divide-y">
                  {group.map((row) => (
                    <TransactionListRow
                      key={row.id}
                      transaction={row}
                      showDate={!day}
                      selected={row.id === selectedId}
                      onSelect={onSelect}
                      onEdit={onEdit}
                    />
                  ))}
                </ul>
              </section>
            ))}
      </div>
      {rows.length > 0 ? (
        <div className="border-border border-t px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:pb-2">
          {pager}
        </div>
      ) : null}
    </NativePanel>
  )
}

function TransactionListRow({
  transaction,
  showDate,
  selected,
  onSelect,
  onEdit,
}: {
  transaction: TransactionPageRow
  showDate: boolean
  selected: boolean
  onSelect: (id: string) => void
  onEdit: (id: string) => void
}) {
  const { t, i18n } = useTranslation('transactions')
  const metaId = useId()
  const accountLabel = transactionAccountLabel(transaction)
  const categoryLabel =
    transaction.type === 'transfer'
      ? t('types.transfer')
      : transaction.has_splits
        ? t('split.badge')
        : transaction.category_name?.trim() || t('form.categoryNone')
  const canEdit = !transactionProtection(transaction)
  // Narrow: the title takes the full first line; account · category and the amount share the
  // second, and the row itself opens the detail (which offers Edit). Wide (@3xl): one line of
  // columns. The stretched title button makes the whole row the target.
  return (
    <li
      data-transaction-item={transaction.id}
      className={cn(
        'group/row relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 px-3 py-2 transition-colors',
        '@3xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(8rem,auto)_2.75rem] @3xl:gap-x-3 @3xl:py-2.5',
        selected ? 'bg-muted' : 'hover:bg-muted/45 focus-within:bg-muted/40'
      )}
    >
      <button
        type="button"
        data-transaction-row={transaction.id}
        aria-current={selected ? 'true' : undefined}
        aria-describedby={metaId}
        title={transaction.description}
        onClick={() => onSelect(transaction.id)}
        className="focus-visible:ring-ring col-span-2 flex w-full min-w-0 items-center rounded-sm pt-0.5 text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2 @3xl:col-span-1 @3xl:min-h-8"
      >
        <span className="line-clamp-2 text-sm leading-5 font-medium break-words">
          {transaction.description}
        </span>
      </button>
      <div
        id={metaId}
        className="text-muted-foreground col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-4"
      >
        {showDate ? (
          <span className="shrink-0 tabular-nums">
            {formatTransactionDate(transaction.date, i18n.language || 'en', 'medium')}
          </span>
        ) : null}
        {/* Narrow: one line that ellipsizes; the detail shows the full account and category. */}
        <span
          data-transaction-meta=""
          className="min-w-0 flex-1 basis-0 truncate @3xl:hidden"
          title={`${accountLabel} · ${categoryLabel}`}
        >
          {showDate ? '· ' : ''}
          {accountLabel} · {categoryLabel}
        </span>
        <TransactionFlags transaction={transaction} />
      </div>
      <span
        className="hidden min-w-0 text-sm break-words @3xl:col-start-2 @3xl:row-span-2 @3xl:row-start-1 @3xl:block"
        title={accountLabel}
      >
        {accountLabel}
      </span>
      <span className="hidden min-w-0 text-sm @3xl:col-start-3 @3xl:row-span-2 @3xl:row-start-1 @3xl:block">
        <CategoryCell transaction={transaction} />
      </span>
      <div className="col-start-2 row-start-2 flex min-w-0 items-center justify-end gap-1 @3xl:contents">
        <TransactionAmount
          transaction={transaction}
          className="text-sm @3xl:col-start-4 @3xl:row-span-2 @3xl:row-start-1 @3xl:justify-self-end"
        />
        <div className="flex justify-end max-md:hidden @3xl:col-start-5 @3xl:row-span-2 @3xl:row-start-1">
          {canEdit ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="relative z-[2] md:!h-8 md:!w-8 md:opacity-0 md:group-focus-within/row:opacity-100 md:group-hover/row:opacity-100"
              aria-label={t('list.edit', { description: transaction.description })}
              onClick={() => onEdit(transaction.id)}
            >
              <Pencil size={14} aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  )
}

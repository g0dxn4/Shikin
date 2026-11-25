import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight, MessageSquareText, Pencil } from 'lucide-react'
import dayjs from 'dayjs'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { NativePanel } from '@/components/ui/native-layout'
import { Skeleton } from '@/components/ui/skeleton'
import { formatNativeMoney } from '@/lib/money'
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

function storedTransactionDate(date: string): string {
  return /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(date)?.[1] ?? date
}

/** Income is a green `+`, spending an ordinary `−`, transfers stay neutral and unsigned. */
export function TransactionAmount({
  transaction,
  className,
}: {
  transaction: Pick<TransactionPageRow, 'type' | 'amount' | 'currency'>
  className?: string
}) {
  const sign = transaction.type === 'income' ? '+' : transaction.type === 'expense' ? '−' : ''
  const known = Number.isSafeInteger(transaction.amount) && transaction.amount >= 0
  return (
    <span
      data-transaction-money=""
      className={cn(
        'inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap tabular-nums',
        className
      )}
    >
      <span
        data-transaction-figure=""
        className={cn(
          'font-semibold',
          transaction.type === 'income'
            ? 'text-success'
            : transaction.type === 'transfer'
              ? 'text-muted-foreground'
              : 'text-foreground'
        )}
      >
        {known
          ? `${sign}${formatNativeMoney(transaction.amount, transaction.currency, undefined, 'separate')}`
          : '—'}
      </span>
      <span className="text-muted-foreground text-xs font-medium">{transaction.currency}</span>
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

/** Recorded exception flags, shown only when true. Technical import fingerprints never are. */
export function TransactionFlags({
  transaction,
  className,
}: {
  transaction: TransactionPageRow
  className?: string
}) {
  const { t } = useTranslation('transactions')
  const { t: tConsumption } = useTranslation('consumption')
  const status = transaction.status?.trim()
  const source = transaction.source ?? transaction.import_source ?? 'manual'
  const sourceLabel = source === 'manual' ? '' : source.replace(/[_-]+/g, ' ').trim()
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
  if (transaction.is_consumption_unclassified)
    flags.push({
      id: 'unclassified',
      label: t('flags.unclassified'),
      title: tConsumption('review.reason'),
      srLabel: tConsumption('review.reason'),
      tone: 'border-warning/50',
    })
  if (transaction.reporting_treatment === 'exclude_from_cashflow')
    flags.push({ id: 'excluded', label: t('correction.excluded'), tone: 'text-muted-foreground' })
  if (sourceLabel)
    flags.push({ id: 'source', label: sourceLabel, title: source, tone: 'text-muted-foreground' })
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

function SummaryModule({ label, children }: { label: string; children: ReactNode }) {
  return (
    <NativePanel
      as="div"
      className="flex min-w-0 flex-col gap-1 px-4 py-3"
      role="group"
      aria-label={label}
    >
      <span className="text-muted-foreground text-xs font-medium">{label}</span>
      <div className="min-w-0">{children}</div>
    </NativePanel>
  )
}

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
    return <p className="text-muted-foreground text-xl font-semibold">{t('totals.none')}</p>
  return (
    <ul className="flex flex-col gap-0.5">
      {sum.amounts.map((amount) => (
        <li
          key={amount.currency}
          className={cn(
            'flex min-w-0 flex-wrap items-baseline gap-x-1.5 tabular-nums',
            sum.amounts.length === 1 ? 'text-xl' : 'text-base'
          )}
        >
          <span
            className={cn(
              'font-semibold [overflow-wrap:anywhere]',
              direction === 'income' ? 'text-success' : 'text-foreground'
            )}
          >
            {`${direction === 'income' ? '+' : '−'}${formatNativeMoney(amount.centavos, amount.currency, undefined, 'separate')}`}
          </span>
          <span className="text-muted-foreground text-xs font-medium">{amount.currency}</span>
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
      <Skeleton className="mt-1 h-6 w-24" />
    ) : (
      <p className="text-muted-foreground text-xl font-semibold">
        <span aria-hidden="true">—</span>
        <span className="sr-only">{t('totals.unavailable')}</span>
      </p>
    )
  return (
    <section
      aria-label={t('totals.label')}
      aria-busy={state === 'loading' || undefined}
      className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-3"
    >
      <SummaryModule label={t('totals.matching')}>
        {state === 'ready' ? (
          <p className="text-xl font-semibold tabular-nums" data-totals-count="">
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
    </section>
  )
}

/** Points to the assistant for classification work; it never selects records for a write. */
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
      className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm"
    >
      <MessageSquareText size={16} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0">
        {active ? t('pointer.showing') : t('pointer.needClassifying', { count: count ?? 0 })}
      </span>
      <Button
        type="button"
        variant="link"
        className="text-accent !h-11 !min-h-11 px-1 md:!h-8 md:!min-h-8"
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

function dayLabel(date: string, labels: { today: string; yesterday: string }): string {
  const iso = storedTransactionDate(date)
  if (iso === dayjs().format('YYYY-MM-DD')) return `${iso} · ${labels.today}`
  if (iso === dayjs().subtract(1, 'day').format('YYYY-MM-DD')) return `${iso} · ${labels.yesterday}`
  return iso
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
  const { t } = useTranslation('transactions')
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
    <div className="flex min-w-0 flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
      <p className="text-muted-foreground text-xs tabular-nums" aria-live="polite">
        {t('pagination.range', { from: firstVisible, to: lastVisible, total })}
      </p>
      <nav className="flex flex-wrap items-center gap-1" aria-label={t('pagination.label')}>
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
            <span key={`gap-${index}`} className="text-muted-foreground px-1" aria-hidden="true">
              …
            </span>
          ) : (
            <Button
              key={value}
              variant={value === page ? 'secondary' : 'ghost'}
              size="icon"
              className="!h-11 !w-11 tabular-nums md:!h-8 md:!w-8"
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
        {t('pagination.rows')}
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
      className="flex min-w-0 flex-col overflow-hidden min-[1920px]:min-h-0 min-[1920px]:flex-1"
    >
      <div className="border-border flex min-w-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="focus-visible:ring-ring rounded-sm text-sm font-semibold outline-none focus-visible:ring-2"
        >
          {t('list.heading')}
        </h2>
        <label className="text-muted-foreground flex min-w-0 items-center gap-2 text-xs">
          {t('list.sort')}
          <select
            value={`${sort}:${direction}`}
            onChange={(event) => {
              const option = SORT_OPTIONS.find(({ value }) => value === event.target.value)
              if (option) onSort(option.sort, option.direction)
            }}
            className="native-select text-foreground !h-11 min-w-0 md:!h-8"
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
                    {dayLabel(day, {
                      today: t('dateHeaders.today'),
                      yesterday: t('dateHeaders.yesterday'),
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
  const { t } = useTranslation('transactions')
  const metaId = useId()
  const accountLabel = transactionAccountLabel(transaction)
  const canEdit = !transactionProtection(transaction)
  return (
    <li
      data-transaction-item={transaction.id}
      className={cn(
        'group/row relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1 px-3 py-2.5 transition-colors',
        '@3xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(8rem,auto)_2.75rem] @3xl:gap-x-3',
        selected ? 'bg-muted' : 'hover:bg-muted/45 focus-within:bg-muted/40'
      )}
    >
      <div className="min-w-0">
        <button
          type="button"
          data-transaction-row={transaction.id}
          aria-current={selected ? 'true' : undefined}
          aria-describedby={metaId}
          title={transaction.description}
          onClick={() => onSelect(transaction.id)}
          className="focus-visible:ring-ring flex min-h-11 w-full min-w-0 items-center rounded-sm text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2 md:min-h-8"
        >
          <span className="line-clamp-2 text-sm leading-5 font-medium break-words">
            {transaction.description}
          </span>
        </button>
        <div
          id={metaId}
          className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-4"
        >
          {showDate ? (
            <span className="tabular-nums">{storedTransactionDate(transaction.date)}</span>
          ) : null}
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 @3xl:hidden">
            {showDate ? <span aria-hidden="true">·</span> : null}
            <span className="min-w-0 break-words">{accountLabel}</span>
            <span aria-hidden="true">·</span>
            <CategoryCell transaction={transaction} />
          </span>
          <TransactionFlags transaction={transaction} />
        </div>
      </div>
      <span className="hidden min-w-0 text-sm break-words @3xl:block" title={accountLabel}>
        {accountLabel}
      </span>
      <span className="hidden min-w-0 text-sm @3xl:block">
        <CategoryCell transaction={transaction} />
      </span>
      <div className="flex min-w-0 justify-end">
        <TransactionAmount transaction={transaction} className="text-sm" />
      </div>
      <div className="flex justify-end">
        {canEdit ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="relative z-[2] !h-11 !w-11 opacity-100 md:!h-8 md:!w-8 md:opacity-0 md:group-focus-within/row:opacity-100 md:group-hover/row:opacity-100"
            aria-label={t('list.edit', { description: transaction.description })}
            onClick={() => onEdit(transaction.id)}
          >
            <Pencil size={14} aria-hidden="true" />
          </Button>
        ) : null}
      </div>
    </li>
  )
}

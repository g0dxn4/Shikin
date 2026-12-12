import {
  useEffect,
  useId,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight, MessageSquareText, Pencil } from 'lucide-react'
import dayjs from 'dayjs'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatNativeMoney } from '@/lib/money'
import {
  formatTransactionDate,
  storedTransactionDate,
  transactionDayHeading,
} from '@/lib/transaction-dates'
import { cn } from '@/lib/utils'
import {
  TRANSACTION_PAGE_SIZES,
  type TransactionPageRow,
  type TransactionPageSize,
  type TransactionSort,
  type TransactionSortDirection,
} from '@/lib/transaction-query'
import { AssistiveCurrencyCode } from './assistive-currency-code'
import { transactionProtection } from './transaction-inspection-eligibility'
import { formatLocale } from '@/lib/format-locale'

/** The docking breakpoint is a CSS-pixel width, deliberately not a Tailwind screen. */
export const TRANSACTION_DOCK_QUERY = '(min-width: 1920px)'

/** The UI language drives separators; the denomination stays the record's own code. */
function useMoneyLocale(): string {
  const { i18n } = useTranslation()
  return formatLocale(i18n)
}

/**
 * The UI-language amount, carrying one visible currency marker like every other figure. A symbol
 * alone ($, €) does not identify the denomination, so when the formatter did not write the code
 * it follows as screen-reader text instead of a second visible marker.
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
      <span data-transaction-figure="" className={figureClassName}>
        {`${sign}${formatted}`}
      </span>
      <AssistiveCurrencyCode formatted={formatted} currency={currency} />
    </>
  )
}

/**
 * The hero figure shrinks with its container instead of truncating: the step is the smaller of
 * the hero size and the width per character the container allows (tabular digits run about
 * 0.62em). The code is reserved first.
 */
function heroFontSize(characters: number): string {
  return `min(var(--text-hero), calc((100cqi - 3rem) / ${(characters * 0.62).toFixed(2)}))`
}

/** Income is a green `+`, spending an ordinary `−`, transfers stay neutral and unsigned. */
export function TransactionAmount({
  transaction,
  className,
  variant = 'row',
}: {
  transaction: Pick<TransactionPageRow, 'type' | 'amount' | 'currency'>
  className?: string
  /** `hero` is the detail's headline figure; it fits its container without truncating. */
  variant?: 'row' | 'hero'
}) {
  const locale = useMoneyLocale()
  const known = Number.isSafeInteger(transaction.amount) && transaction.amount >= 0
  const tone =
    transaction.type === 'income'
      ? 'text-success'
      : transaction.type === 'transfer'
        ? 'text-muted-foreground'
        : 'text-foreground'
  const sign = transaction.type === 'income' ? '+' : transaction.type === 'expense' ? '−' : ''
  const hero = variant === 'hero'
  const figureClassName = cn(!hero && 'font-medium', tone)
  const codeClassName = cn(
    'text-muted-foreground font-medium',
    hero ? 'text-sm tracking-normal' : 'text-xs'
  )
  const money = (
    <span
      data-transaction-money=""
      className={cn(
        'inline-flex shrink-0 items-baseline whitespace-nowrap tabular-nums',
        hero ? 'text-hero gap-2' : 'gap-1',
        className
      )}
      style={
        hero
          ? {
              fontSize: heroFontSize(
                known
                  ? sign.length +
                      formatNativeMoney(transaction.amount, transaction.currency, locale).length
                  : 1
              ),
            }
          : undefined
      }
    >
      {known ? (
        <NativeAmountText
          centavos={transaction.amount}
          currency={transaction.currency}
          sign={sign}
          figureClassName={figureClassName}
        />
      ) : (
        <>
          <span data-transaction-figure="" className={figureClassName}>
            —
          </span>
          <span className={codeClassName}>{transaction.currency}</span>
        </>
      )}
    </span>
  )
  return hero ? <span className="@container block min-w-0">{money}</span> : money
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
  // Exceptions only: a cleared record is the ordinary case and carries no chip.
  const warning = 'bg-warning/12 text-warning'
  const flags: { id: string; label: string; title?: string; srLabel?: string; tone: string }[] = []
  if (status === 'pending')
    flags.push({ id: 'status-pending', label: t('status.pending'), tone: warning })
  if (transaction.ledger_treatment === 'staged_no_balance_impact')
    flags.push({ id: 'staged', label: t('review.reasons.staged'), tone: warning })
  if (isUnresolvedPlaceholder(transaction))
    flags.push({ id: 'placeholder', label: t('review.reasons.placeholder'), tone: warning })
  if (showUnclassified && transaction.is_consumption_unclassified)
    flags.push({
      id: 'unclassified',
      label: t('flags.unclassified'),
      title: tConsumption('review.reason'),
      srLabel: tConsumption('review.reason'),
      tone: warning,
    })
  if (transaction.reporting_treatment === 'exclude_from_cashflow')
    flags.push({
      id: 'excluded',
      label: t('correction.excluded'),
      tone: 'bg-muted text-muted-foreground',
    })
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
            'max-w-full min-w-0 rounded-md border-transparent px-1.5 py-0 text-xs leading-5 font-medium whitespace-normal',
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

/**
 * Points to the assistant for classification work; it never selects records for a write.
 * Phones get one short line; the assistant hint appears from the `sm` screen up.
 */
export function ClassificationPointer({
  count,
  busy = false,
  active,
  onShow,
  onClear,
}: {
  count: number | null
  /** The count belongs to a read being replaced; it stays, marked as updating. */
  busy?: boolean
  active: boolean
  onShow: () => void
  onClear: () => void
}) {
  const { t } = useTranslation('transactions')
  if (!active && !count) return null
  return (
    <p
      data-testid="classification-pointer"
      aria-busy={busy || undefined}
      className="text-muted-foreground refresh-hold flex min-w-0 items-center gap-x-2 text-sm"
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

/** Previous and Next: muted and inert to the pointer at the ends, yet still focusable. */
const PAGER_EDGE_INERT = 'aria-disabled:pointer-events-none aria-disabled:opacity-50'
const PAGER_EDGE = `!h-11 !w-11 md:!h-8 md:!w-8 ${PAGER_EDGE_INERT}`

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
  /**
   * The rows on screen are not yet this page's, order's or filter's: they stay until the next
   * rows arrive and swap in place, marked busy (and dimmed once the read is slow).
   */
  busy: boolean
  /** `total`, and so the page count, still answers the previous filter while the new one reads. */
  totalBusy: boolean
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

/**
 * Description, account, category, amount, edit. The amount column is never narrower than its
 * figure; its 9rem floor keeps the other columns aligned across rows of ordinary amounts.
 */
const TABLE_COLUMNS =
  'minmax(0,1.6fr) minmax(0,1fr) minmax(0,0.9fr) minmax(9rem,max-content) 2.75rem'

export function TransactionList({
  rows,
  busy,
  totalBusy,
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
  const locale = formatLocale(i18n)
  const today = dayjs().format('YYYY-MM-DD')
  const headingId = useId()
  const sectionRef = useRef<HTMLElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const firstVisible = total === 0 ? 0 : (page - 1) * pageSize + 1
  const lastVisible = Math.min(page * pageSize, total)
  const groups = new Map<string, TransactionPageRow[]>()
  for (const row of rows) {
    const key = sort === 'date' ? storedTransactionDate(row.date) : ''
    groups.set(key, [...(groups.get(key) ?? []), row])
  }

  // A new page or scope starts at its first record rather than the previous scroll offset, once
  // its rows have arrived; after a page change on a scrolling page, the list's top comes back
  // into view. Focus stays where it was, on the pagination control.
  const firstRowId = rows[0]?.id
  const scrolledTo = useRef({ page, firstRowId })
  useEffect(() => {
    if (busy) return
    const last = scrolledTo.current
    if (last.page === page && last.firstRowId === firstRowId) return
    scrolledTo.current = { page, firstRowId }
    scrollRef.current?.scrollTo?.({ top: 0 })
    const section = sectionRef.current
    if (last.page !== page && section && section.getBoundingClientRect().top < 0) {
      section.scrollIntoView?.({ block: 'start' })
    }
  }, [busy, page, firstRowId])

  const pager = (
    <div
      aria-busy={totalBusy || undefined}
      className="refresh-hold flex min-w-0 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1"
    >
      <p
        className="text-muted-foreground min-w-0 flex-1 text-xs tabular-nums sm:flex-none"
        aria-live="polite"
      >
        {t('pagination.range', { from: firstVisible, to: lastVisible, total })}
      </p>
      {/* The edge buttons stay focusable at the first and last page (`aria-disabled`, not
          `disabled`): reaching the last page with Next keeps keyboard focus on Next. */}
      <nav className="flex items-center gap-1" aria-label={t('pagination.label')}>
        <Button
          variant="ghost"
          size="icon"
          className={PAGER_EDGE}
          aria-disabled={page <= 1 || undefined}
          onClick={() => page > 1 && onPage(page - 1)}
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
          className={PAGER_EDGE}
          aria-disabled={page >= totalPages || undefined}
          onClick={() => page < totalPages && onPage(page + 1)}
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
    <section
      ref={sectionRef}
      aria-labelledby={headingId}
      className="@container flex min-w-0 flex-col min-[1920px]:min-h-0 min-[1920px]:flex-1"
      style={{ '--table-columns': TABLE_COLUMNS } as CSSProperties}
    >
      <div className="flex min-w-0 items-center gap-x-2 px-3 pb-2">
        {/* Phones already show the route title; the heading stays for focus and landmarks. */}
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="focus-visible:ring-ring min-w-0 flex-1 rounded-sm text-base font-semibold outline-none focus-visible:ring-2 max-sm:sr-only"
        >
          {t('list.heading')}
        </h2>
        <label className="text-muted-foreground flex min-w-0 items-center gap-2 text-xs max-sm:flex-1">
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
        {totalPages > 1 ? (
          // Phones reach the next page here without scrolling past every row.
          <nav className="flex shrink-0 items-center sm:hidden" aria-label={t('pagination.quick')}>
            <Button
              variant="ghost"
              size="icon"
              className={`!h-11 !w-11 ${PAGER_EDGE_INERT}`}
              aria-disabled={page <= 1 || undefined}
              onClick={() => page > 1 && onPage(page - 1)}
              aria-label={t('pagination.previous')}
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className={`!h-11 !w-11 ${PAGER_EDGE_INERT}`}
              aria-disabled={page >= totalPages || undefined}
              onClick={() => page < totalPages && onPage(page + 1)}
              aria-label={t('pagination.next')}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </Button>
          </nav>
        ) : null}
      </div>
      {rows.length > 0 ? (
        <div aria-hidden="true" className="native-table-head hidden px-3 @3xl:grid">
          <span>{t('list.columns.description')}</span>
          <span>{t('list.columns.account')}</span>
          <span>{t('list.columns.category')}</span>
          <span className="text-right">{t('list.columns.amount')}</span>
          <span />
        </div>
      ) : null}
      <div
        ref={scrollRef}
        data-transaction-rows=""
        aria-busy={busy || undefined}
        className="border-border refresh-hold min-w-0 border-t min-[1920px]:min-h-0 min-[1920px]:flex-1 min-[1920px]:overflow-y-auto min-[1920px]:overscroll-contain @3xl:border-t-0"
        onKeyDown={(event) => moveRowFocus(event, onStep)}
      >
        {rows.length === 0
          ? emptyState
          : [...groups.entries()].map(([day, group]) => (
              <section key={day || 'records'}>
                {day ? (
                  <h3 className="native-day bg-background sticky top-0 z-[1] px-3 tabular-nums">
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
                <ul>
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
    </section>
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
  const locale = formatLocale(i18n)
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
  // table columns, exception chips beside the title. The stretched title button makes the
  // whole row the target. Scrolled into view, a row stops below the sticky day heading
  // (2.5rem: 1rem + 0.375rem padding, 18px line), never half under it.
  return (
    <li
      data-transaction-item={transaction.id}
      data-selected={selected ? 'true' : undefined}
      className={cn(
        'native-row group/row relative min-w-0 scroll-mt-10 grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 px-3 py-2 transition-colors first:border-t-0',
        '@3xl:grid-cols-(--table-columns) @3xl:gap-x-4 @3xl:gap-y-0 @3xl:py-1.5',
        !selected && 'focus-within:bg-row-selected/40 hover:bg-row-selected/55'
      )}
    >
      <div className="contents @3xl:col-start-1 @3xl:row-start-1 @3xl:flex @3xl:min-w-0 @3xl:items-center @3xl:gap-2">
        <button
          type="button"
          data-transaction-row={transaction.id}
          aria-current={selected ? 'true' : undefined}
          aria-describedby={metaId}
          title={transaction.description}
          onClick={() => onSelect(transaction.id)}
          className="focus-visible:ring-ring col-span-2 flex w-full min-w-0 scroll-mt-12 items-center rounded-sm pt-0.5 text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2 @3xl:col-span-1 @3xl:min-h-8 @3xl:w-auto @3xl:scroll-mt-[3.125rem] @3xl:pt-0"
        >
          <span className="line-clamp-2 text-sm leading-5 break-words @3xl:line-clamp-1">
            {transaction.description}
          </span>
        </button>
        <div
          id={metaId}
          className="text-muted-foreground col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-4 @3xl:shrink-0 @3xl:flex-nowrap"
        >
          {showDate ? (
            <span className="shrink-0 tabular-nums">
              {formatTransactionDate(transaction.date, locale, 'medium')}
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
          <TransactionFlags transaction={transaction} className="@3xl:flex-nowrap" />
        </div>
      </div>
      <span
        className="text-muted-foreground hidden min-w-0 truncate text-sm @3xl:col-start-2 @3xl:row-start-1 @3xl:block"
        title={accountLabel}
      >
        {accountLabel}
      </span>
      <span className="hidden min-w-0 text-sm @3xl:col-start-3 @3xl:row-start-1 @3xl:block">
        <CategoryCell transaction={transaction} />
      </span>
      <div className="col-start-2 row-start-2 flex min-w-0 items-center justify-end gap-1 @3xl:contents">
        <TransactionAmount
          transaction={transaction}
          className="text-sm @3xl:col-start-4 @3xl:row-start-1 @3xl:justify-self-end"
        />
        <div className="flex justify-end max-md:hidden @3xl:col-start-5 @3xl:row-start-1">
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

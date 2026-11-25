import { useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Search, X } from 'lucide-react'
import { isRealCalendarDate } from '@shikin/finance-core'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import {
  getTransactionDatePreset,
  transactionDateBounds,
  type TransactionDatePreset,
} from '@/lib/transaction-date-presets'
import {
  TRANSACTION_REVIEW_REASONS,
  TRANSACTION_URL_DATE_PRESETS,
  countActiveTransactionFilters,
  type TransactionListLocation,
  type TransactionScopePatch,
} from '@/lib/transaction-list-location'
import type {
  TransactionQueryStatus,
  TransactionReviewCounts,
  TransactionReviewReason,
} from '@/lib/transaction-query'

const CONTROL_CLASS = '!h-11 !min-h-11 w-full min-w-0 text-sm md:!h-9 md:!min-h-9'
const SELECT_CLASS = cn('native-select text-foreground', CONTROL_CLASS)

/**
 * Review counts are independent and overlapping, and cover the filters without the reason.
 * Show them only for a settled, internally consistent result: never while loading, after an
 * error, for a stale search, when the union is smaller than one of its reasons, or (with no
 * reason applied) when the union exceeds the matching total.
 */
export function settledReviewCounts(
  counts: TransactionReviewCounts,
  { settled, unfilteredTotal }: { settled: boolean; unfilteredTotal: number | null }
): TransactionReviewCounts | null {
  if (!settled) return null
  const values = TRANSACTION_REVIEW_REASONS.map((reason) => counts[reason])
  if (values.some((value) => !Number.isSafeInteger(value) || value < 0)) return null
  if (values.some((value) => value > counts.all)) return null
  if (
    unfilteredTotal !== null &&
    (!Number.isSafeInteger(unfilteredTotal) || counts.all > unfilteredTotal)
  )
    return null
  return counts
}

export interface FilterAccountOption {
  id: string
  name: string
  is_archived?: number
}

interface TransactionFiltersProps {
  location: TransactionListLocation
  searchDraft: string
  accounts: FilterAccountOption[]
  categories: { id: string; name: string }[]
  currencies: string[]
  reviewCounts: TransactionReviewCounts | null
  onSearchChange: (search: string) => void
  onScope: (patch: TransactionScopePatch, options?: { replace?: boolean }) => void
  onClear: () => void
}

export function TransactionFilters({
  location,
  searchDraft,
  accounts,
  categories,
  currencies,
  reviewCounts,
  onSearchChange,
  onScope,
  onClear,
}: TransactionFiltersProps) {
  const { t } = useTranslation('transactions')
  const { t: tConsumption } = useTranslation('consumption')
  const moreId = useId()
  const hasMoreFilters =
    location.status !== 'all' || location.currency !== 'all' || location.reviewReason !== null
  const [moreOpen, setMoreOpen] = useState(hasMoreFilters)
  const [customRequested, setCustomRequested] = useState(false)
  const activeCount = countActiveTransactionFilters(location)
  const moreCount =
    Number(location.status !== 'all') +
    Number(location.currency !== 'all') +
    Number(location.reviewReason !== null)

  const derivedPreset: TransactionDatePreset =
    location.datePreset &&
    (() => {
      const bounds = transactionDateBounds(location.datePreset)
      return bounds.dateFrom === location.dateFrom && bounds.dateTo === location.dateTo
    })()
      ? location.datePreset
      : getTransactionDatePreset(location.dateFrom, location.dateTo)
  const showCustom = customRequested || derivedPreset === 'custom'
  const periodValue: TransactionDatePreset = showCustom ? 'custom' : derivedPreset
  const periodOptions: TransactionDatePreset[] = [
    'all',
    'this-month',
    'three-months',
    'six-months',
    'this-year',
    ...(derivedPreset === 'month' || derivedPreset === '30-days' || derivedPreset === '90-days'
      ? [derivedPreset]
      : []),
    'custom',
  ]

  const handlePeriod = (preset: TransactionDatePreset) => {
    if (preset === 'custom') {
      setCustomRequested(true)
      return
    }
    setCustomRequested(false)
    onScope({
      ...transactionDateBounds(preset),
      datePreset: TRANSACTION_URL_DATE_PRESETS.find((value) => value === preset) ?? null,
    })
  }

  const handleClear = () => {
    setCustomRequested(false)
    setMoreOpen(false)
    onClear()
  }

  const reasonLabel = (reason: TransactionReviewReason) =>
    reason === 'all'
      ? t('filters.reasons.all')
      : reason === 'unclassified'
        ? tConsumption('review.filter')
        : t(`review.filters.${reason}`)

  const moreChips = [
    location.status !== 'all'
      ? {
          key: 'status',
          text: `${t('filters.status')}: ${t(`status.${location.status}`)}`,
          clear: () => onScope({ status: 'all' }),
        }
      : null,
    location.currency !== 'all'
      ? {
          key: 'currency',
          text: `${t('filters.currency')}: ${location.currency}`,
          clear: () => onScope({ currency: 'all' }),
        }
      : null,
    location.reviewReason !== null
      ? {
          key: 'reason',
          text: `${t('filters.reason')}: ${reasonLabel(location.reviewReason)}`,
          clear: () => onScope({ reviewReason: null }),
        }
      : null,
  ].filter((chip): chip is { key: string; text: string; clear: () => void } => chip !== null)

  return (
    <div role="search" aria-label={t('filters.toolbar')} className="flex min-w-0 flex-col gap-2">
      <div className="grid min-w-0 grid-cols-2 items-end gap-2 md:grid-cols-[minmax(12rem,1.6fr)_repeat(4,minmax(0,1fr))_auto]">
        <label className="col-span-2 flex min-w-0 flex-col gap-1 md:col-span-1">
          <span className="text-muted-foreground text-xs">{t('filters.search')}</span>
          <span className="relative block min-w-0">
            <Search
              size={15}
              aria-hidden="true"
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
            />
            <Input
              type="search"
              value={searchDraft}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={t('filters.searchPlaceholder')}
              className={cn(CONTROL_CLASS, 'pl-8')}
            />
          </span>
        </label>
        <FilterField label={t('filters.type')}>
          <select
            className={SELECT_CLASS}
            value={location.type}
            onChange={(event) =>
              onScope({ type: event.target.value as TransactionListLocation['type'] })
            }
          >
            {(['all', 'expense', 'income', 'transfer'] as const).map((type) => (
              <option key={type} value={type}>
                {type === 'all' ? t('filters.anyType') : t(`types.${type}`)}
              </option>
            ))}
          </select>
        </FilterField>
        <FilterField label={t('filters.category')}>
          <select
            className={SELECT_CLASS}
            value={location.category}
            title={categories.find((category) => category.id === location.category)?.name}
            onChange={(event) => onScope({ category: event.target.value })}
          >
            <option value="all">{t('filters.anyCategory')}</option>
            {location.category !== 'all' &&
            !categories.some((category) => category.id === location.category) ? (
              <option value={location.category}>{location.category}</option>
            ) : null}
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </FilterField>
        <FilterField label={t('filters.account')}>
          <select
            className={SELECT_CLASS}
            value={location.account}
            title={accounts.find((account) => account.id === location.account)?.name}
            onChange={(event) => onScope({ account: event.target.value })}
          >
            <option value="all">{t('filters.anyAccount')}</option>
            {location.account !== 'all' &&
            !accounts.some((account) => account.id === location.account) ? (
              <option value={location.account}>{location.account}</option>
            ) : null}
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.is_archived === 1
                  ? t('filters.archivedAccount', { name: account.name })
                  : account.name}
              </option>
            ))}
          </select>
        </FilterField>
        <FilterField label={t('filters.period')}>
          <select
            className={SELECT_CLASS}
            value={periodValue}
            onChange={(event) => handlePeriod(event.target.value as TransactionDatePreset)}
          >
            {periodOptions.map((preset) => (
              <option key={preset} value={preset}>
                {t(`filters.dates.${preset}`)}
              </option>
            ))}
          </select>
        </FilterField>
        <div className="col-span-2 flex min-w-0 items-center gap-2 md:col-span-1">
          <Button
            type="button"
            variant="outline"
            className="!h-11 !min-h-11 flex-1 justify-between gap-1.5 px-3 md:!h-9 md:!min-h-9 md:flex-none"
            aria-expanded={moreOpen}
            aria-controls={moreId}
            onClick={() => setMoreOpen((open) => !open)}
          >
            <span className="truncate">
              {t('filters.more')}
              {moreCount > 0 ? (
                <span className="text-muted-foreground ml-1 tabular-nums">{moreCount}</span>
              ) : null}
            </span>
            <ChevronDown
              aria-hidden="true"
              className={cn('shrink-0 transition-transform', moreOpen && 'rotate-180')}
            />
          </Button>
          {activeCount > 0 ? (
            <Button
              type="button"
              variant="ghost"
              className="!h-11 !min-h-11 shrink-0 px-3 md:!h-9 md:!min-h-9"
              onClick={handleClear}
            >
              {t('filters.clear')}
            </Button>
          ) : null}
        </div>
      </div>

      {showCustom ? (
        <CustomDateRange
          dateFrom={location.dateFrom}
          dateTo={location.dateTo}
          onCommit={(dateFrom, dateTo) => onScope({ dateFrom, dateTo, datePreset: null })}
        />
      ) : null}

      <div
        id={moreId}
        hidden={!moreOpen}
        className="grid min-w-0 grid-cols-2 items-end gap-2 md:grid-cols-[repeat(3,minmax(0,14rem))]"
      >
        <FilterField label={t('filters.status')}>
          <select
            className={SELECT_CLASS}
            value={location.status}
            onChange={(event) => onScope({ status: event.target.value as TransactionQueryStatus })}
          >
            <option value="all">{t('filters.anyStatus')}</option>
            {(['posted', 'pending', 'cleared'] as const).map((status) => (
              <option key={status} value={status}>
                {t(`status.${status}`)}
              </option>
            ))}
          </select>
        </FilterField>
        <FilterField label={t('filters.currency')}>
          <select
            className={SELECT_CLASS}
            value={location.currency}
            onChange={(event) => onScope({ currency: event.target.value })}
          >
            <option value="all">{t('filters.anyCurrency')}</option>
            {location.currency !== 'all' && !currencies.includes(location.currency) ? (
              <option value={location.currency}>{location.currency}</option>
            ) : null}
            {currencies.map((currency) => (
              <option key={currency} value={currency}>
                {currency}
              </option>
            ))}
          </select>
        </FilterField>
        <div className="col-span-2 flex min-w-0 flex-col gap-1 md:col-span-1">
          <FilterField label={t('filters.reason')}>
            <select
              className={SELECT_CLASS}
              value={location.reviewReason ?? ''}
              aria-describedby={`${moreId}-overlap`}
              onChange={(event) =>
                onScope({
                  reviewReason: (event.target.value || null) as TransactionReviewReason | null,
                })
              }
            >
              <option value="">{t('filters.reasons.none')}</option>
              {TRANSACTION_REVIEW_REASONS.map((reason) => (
                <option key={reason} value={reason}>
                  {reviewCounts
                    ? t('filters.reasonCount', {
                        reason: reasonLabel(reason),
                        count: reviewCounts[reason],
                      })
                    : reasonLabel(reason)}
                </option>
              ))}
            </select>
          </FilterField>
        </div>
        <p
          id={`${moreId}-overlap`}
          className="text-muted-foreground col-span-2 text-xs md:col-span-3"
        >
          {t('filters.reasonOverlap')}
        </p>
      </div>

      {!moreOpen && moreChips.length > 0 ? (
        <div className="flex min-w-0 flex-wrap gap-1.5" aria-label={t('filters.activeMore')}>
          {moreChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              className="border-border bg-muted text-foreground focus-visible:ring-ring inline-flex !h-11 max-w-full items-center gap-1 rounded-lg border px-2.5 text-xs focus-visible:ring-2 focus-visible:outline-none md:!h-8"
              aria-label={t('filters.remove', { filter: chip.text })}
              onClick={chip.clear}
            >
              <span className="truncate">{chip.text}</span>
              <X size={13} aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function FilterField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-muted-foreground truncate text-xs">{label}</span>
      {children}
    </label>
  )
}

type DateDraftError = 'invalid' | 'reversed' | null

function dateDraftError(draft: string): DateDraftError {
  const value = draft.trim()
  if (!value) return null
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && isRealCalendarDate(value) ? null : 'invalid'
}

/**
 * Typed inclusive bounds. Either side may stay open. Only a complete, ordered range reaches
 * the address, so an invalid draft never produces a misleading query.
 */
function CustomDateRange({
  dateFrom,
  dateTo,
  onCommit,
}: {
  dateFrom: string
  dateTo: string
  onCommit: (dateFrom: string, dateTo: string) => void
}) {
  const { t } = useTranslation('transactions')
  const id = useId()
  const [fromDraft, setFromDraft] = useState(dateFrom)
  const [toDraft, setToDraft] = useState(dateTo)

  const [committed, setCommitted] = useState({ dateFrom, dateTo })
  if (committed.dateFrom !== dateFrom || committed.dateTo !== dateTo) {
    // The address changed (commit, Back, or Clear): show what is actually applied.
    setCommitted({ dateFrom, dateTo })
    setFromDraft(dateFrom)
    setToDraft(dateTo)
  }

  const fromError = dateDraftError(fromDraft)
  const toFormatError = dateDraftError(toDraft)
  const toError: DateDraftError =
    toFormatError ?? (!fromError && fromDraft && toDraft && toDraft < fromDraft ? 'reversed' : null)

  const update = (nextFrom: string, nextTo: string) => {
    setFromDraft(nextFrom)
    setToDraft(nextTo)
    const from = nextFrom.trim()
    const to = nextTo.trim()
    if (dateDraftError(from) || dateDraftError(to) || (from && to && to < from)) return
    if (from === dateFrom && to === dateTo) return
    onCommit(from, to)
  }

  const field = (
    which: 'from' | 'to',
    value: string,
    error: DateDraftError,
    onChange: (value: string) => void
  ) => (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={`${id}-${which}`} className="text-muted-foreground text-xs">
        {t(`filters.${which}`)}
      </label>
      <Input
        id={`${id}-${which}`}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        placeholder={t('filters.datePlaceholder')}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-${which}-error` : `${id}-hint`}
        onChange={(event) => onChange(event.target.value)}
        className={cn(CONTROL_CLASS, 'tabular-nums')}
      />
      {error ? (
        <p id={`${id}-${which}-error`} className="text-destructive text-xs" role="alert">
          {t(error === 'reversed' ? 'filters.dateReversed' : 'filters.dateInvalid')}
        </p>
      ) : null}
    </div>
  )

  return (
    <fieldset className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 md:max-w-lg">
      <legend className="sr-only">{t('filters.dates.custom')}</legend>
      {field('from', fromDraft, fromError, (value) => update(value, toDraft))}
      {field('to', toDraft, toError, (value) => update(fromDraft, value))}
      <p id={`${id}-hint`} className="text-muted-foreground text-xs sm:col-span-2">
        {t('filters.dateHint')}
      </p>
    </fieldset>
  )
}

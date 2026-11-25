import { isRealCalendarDate } from '@shikin/finance-core'
import {
  TRANSACTION_PAGE_SIZES,
  type TransactionPageSize,
  type TransactionQueryStatus,
  type TransactionQueryType,
  type TransactionReviewReason,
  type TransactionSort,
  type TransactionSortDirection,
} from '@/lib/transaction-query'

export type TransactionsTab = 'all' | 'upcoming'

/** Presets that may be written to the URL to disambiguate overlapping calendar windows. */
export const TRANSACTION_URL_DATE_PRESETS = [
  'this-month',
  'three-months',
  'six-months',
  'this-year',
] as const
export type TransactionUrlDatePreset = (typeof TRANSACTION_URL_DATE_PRESETS)[number]

export const TRANSACTION_REVIEW_REASONS: readonly TransactionReviewReason[] = [
  'all',
  'needs-category',
  'pending',
  'placeholder',
  'staged',
  'unclassified',
]

const TRANSACTION_LIST_SORTS: readonly TransactionSort[] = ['date', 'description', 'amount']

/** Everything the Transactions route keeps in its address. The URL is the only owner. */
export interface TransactionListLocation {
  tab: TransactionsTab
  search: string
  type: TransactionQueryType
  account: string
  category: string
  dateFrom: string
  dateTo: string
  datePreset: TransactionUrlDatePreset | null
  status: TransactionQueryStatus
  currency: string
  reviewReason: TransactionReviewReason | null
  sort: TransactionSort
  direction: TransactionSortDirection
  page: number
  pageSize: TransactionPageSize
  selected: string | null
}

export const DEFAULT_TRANSACTION_LIST_LOCATION: TransactionListLocation = {
  tab: 'all',
  search: '',
  type: 'all',
  account: 'all',
  category: 'all',
  dateFrom: '',
  dateTo: '',
  datePreset: null,
  status: 'all',
  currency: 'all',
  reviewReason: null,
  sort: 'date',
  direction: 'desc',
  page: 1,
  pageSize: 50,
  selected: null,
}

/** Parameters that are not part of the list scope but may share its address. */
const PASSTHROUGH_PARAMS = ['action'] as const

function oneOf<T extends string>(value: string | null, values: readonly T[]): T | null {
  return values.includes(value as T) ? (value as T) : null
}

function positiveInt(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function realDate(value: string | null): string {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) && isRealCalendarDate(value) ? value : ''
}

/**
 * Read the address, translating retired `view=` links. `view=review` becomes its reason
 * filter (the union when none was given); `view=timeline|ledger` becomes All. Invalid
 * values fall back to defaults so the writer can canonicalize them with a replace. A missing
 * page size means the screen's default (narrow screens read fewer rows).
 */
export function parseTransactionListLocation(
  input: string | URLSearchParams,
  defaultPageSize: TransactionPageSize = DEFAULT_TRANSACTION_LIST_LOCATION.pageSize
): TransactionListLocation {
  const params = typeof input === 'string' ? new URLSearchParams(input) : input
  const fallback = DEFAULT_TRANSACTION_LIST_LOCATION
  const reviewReason =
    oneOf(params.get('reviewReason'), TRANSACTION_REVIEW_REASONS) ??
    (params.get('view') === 'review' ? 'all' : null)
  return {
    tab: params.get('tab') === 'upcoming' ? 'upcoming' : 'all',
    search: params.get('search') ?? '',
    type: oneOf(params.get('type'), ['all', 'expense', 'income', 'transfer'] as const) ?? 'all',
    account: params.get('account') || 'all',
    category: params.get('category') || 'all',
    dateFrom: realDate(params.get('dateFrom')),
    dateTo: realDate(params.get('dateTo')),
    datePreset: oneOf(params.get('datePreset'), TRANSACTION_URL_DATE_PRESETS),
    status: oneOf(params.get('status'), ['all', 'posted', 'pending', 'cleared'] as const) ?? 'all',
    currency: params.get('currency') || 'all',
    reviewReason,
    sort: oneOf(params.get('sort'), TRANSACTION_LIST_SORTS) ?? fallback.sort,
    direction: oneOf(params.get('direction'), ['asc', 'desc'] as const) ?? fallback.direction,
    page: positiveInt(params.get('page')) ?? fallback.page,
    pageSize:
      (TRANSACTION_PAGE_SIZES.find((size) => String(size) === params.get('pageSize')) as
        | TransactionPageSize
        | undefined) ?? defaultPageSize,
    selected: params.get('selected') || null,
  }
}

/** Write the canonical query string (without `?`); defaults are omitted. */
export function serializeTransactionListLocation(
  location: TransactionListLocation,
  passthrough?: URLSearchParams,
  defaultPageSize: TransactionPageSize = DEFAULT_TRANSACTION_LIST_LOCATION.pageSize
): string {
  const params = new URLSearchParams()
  if (location.tab !== 'all') params.set('tab', location.tab)
  if (location.search) params.set('search', location.search)
  if (location.type !== 'all') params.set('type', location.type)
  if (location.account !== 'all') params.set('account', location.account)
  if (location.category !== 'all') params.set('category', location.category)
  if (location.dateFrom) params.set('dateFrom', location.dateFrom)
  if (location.dateTo) params.set('dateTo', location.dateTo)
  if (location.datePreset) params.set('datePreset', location.datePreset)
  if (location.status !== 'all') params.set('status', location.status)
  if (location.currency !== 'all') params.set('currency', location.currency)
  if (location.reviewReason) params.set('reviewReason', location.reviewReason)
  if (location.sort !== 'date') params.set('sort', location.sort)
  if (location.direction !== 'desc') params.set('direction', location.direction)
  if (location.page !== 1) params.set('page', String(location.page))
  if (location.pageSize !== defaultPageSize) params.set('pageSize', String(location.pageSize))
  if (location.selected) params.set('selected', location.selected)
  for (const key of PASSTHROUGH_PARAMS) {
    const value = passthrough?.get(key)
    if (value) params.set(key, value)
  }
  return params.toString()
}

function sortedQuery(params: URLSearchParams): string {
  return [...params.entries()]
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .sort()
    .join('&')
}

/** The canonical replacement for an address, or null when it is already canonical. */
export function canonicalTransactionListSearch(
  current: URLSearchParams,
  defaultPageSize: TransactionPageSize = DEFAULT_TRANSACTION_LIST_LOCATION.pageSize
): string | null {
  const canonical = serializeTransactionListLocation(
    parseTransactionListLocation(current, defaultPageSize),
    current,
    defaultPageSize
  )
  return sortedQuery(new URLSearchParams(canonical)) === sortedQuery(current) ? null : canonical
}

/** Filters, sort and size define the scope; changing any of them restarts paging and selection. */
export type TransactionScopePatch = Partial<
  Pick<
    TransactionListLocation,
    | 'search'
    | 'type'
    | 'account'
    | 'category'
    | 'dateFrom'
    | 'dateTo'
    | 'datePreset'
    | 'status'
    | 'currency'
    | 'reviewReason'
    | 'sort'
    | 'direction'
    | 'pageSize'
  >
>

export function withTransactionScope(
  location: TransactionListLocation,
  patch: TransactionScopePatch
): TransactionListLocation {
  return { ...location, ...patch, page: 1, selected: null }
}

export const CLEARED_TRANSACTION_FILTERS: TransactionScopePatch = {
  search: '',
  type: 'all',
  account: 'all',
  category: 'all',
  dateFrom: '',
  dateTo: '',
  datePreset: null,
  status: 'all',
  currency: 'all',
  reviewReason: null,
}

export function countActiveTransactionFilters(location: TransactionListLocation): number {
  return (
    Number(!!location.search) +
    Number(location.type !== 'all') +
    Number(location.account !== 'all') +
    Number(location.category !== 'all') +
    Number(!!location.dateFrom || !!location.dateTo) +
    Number(location.status !== 'all') +
    Number(location.currency !== 'all') +
    Number(location.reviewReason !== null)
  )
}

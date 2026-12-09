import { CASH_FLOW_SQL, LINKED_REPAYMENT_SQL, SQL_WHITESPACE } from '@shikin/finance-core'
import { query, withTransaction, type TransactionClient } from '@/lib/database'
import type { TransactionWithDetails } from '@/stores/transaction-store'

export const TRANSACTION_PAGE_SIZES = [25, 50, 100] as const

export type TransactionPageSize = (typeof TRANSACTION_PAGE_SIZES)[number]
export type TransactionQueryType = 'all' | 'expense' | 'income' | 'transfer'
export type TransactionQueryStatus = 'all' | 'posted' | 'pending' | 'cleared'
export type TransactionReviewReason =
  | 'all'
  | 'needs-category'
  | 'pending'
  | 'placeholder'
  | 'staged'
  | 'unclassified'
export type TransactionSort =
  | 'date'
  | 'description'
  | 'amount'
  | 'account'
  | 'category'
  | 'type'
  | 'status'
  | 'source'
export type TransactionSortDirection = 'asc' | 'desc'

export interface TransactionPageRequest {
  search?: string
  type?: TransactionQueryType
  account?: string
  category?: string
  dateFrom?: string
  dateTo?: string
  status?: TransactionQueryStatus
  currency?: string
  reviewReason?: TransactionReviewReason
  sort?: TransactionSort
  direction?: TransactionSortDirection
  page?: number
  pageSize?: TransactionPageSize
}

export type TransactionQueryScope = Omit<
  TransactionPageRequest,
  'sort' | 'direction' | 'page' | 'pageSize'
>

export interface TransactionReviewCounts {
  all: number
  'needs-category': number
  pending: number
  placeholder: number
  staged: number
  unclassified: number
}

export interface TransactionPageRow extends TransactionWithDetails {
  has_splits: number
  is_consumption_unclassified?: number
}

export type NativeSum =
  | { complete: true; amounts: { currency: string; centavos: number }[] }
  | { complete: false; reason: 'currency' | 'allocation' | 'overflow' }

type NativeSumFailure = Extract<NativeSum, { complete: false }>
type TransactionBucket = 'day' | 'month'
type TransactionTotalPoint = { date: string; value: number }
type TransactionMoneySeries =
  | { complete: true; byCurrency: { currency: string; points: TransactionTotalPoint[] }[] }
  | NativeSumFailure

export interface TransactionDailyTotals {
  granularity: TransactionBucket
  income: TransactionMoneySeries
  spending: TransactionMoneySeries
  matching: TransactionTotalPoint[]
}

export interface TransactionPageResult {
  rows: TransactionPageRow[]
  total: number
  currencies: string[]
  reviewCounts: TransactionReviewCounts
  /** Gross recorded cash flow over the whole filtered result, per native currency. */
  money: { income: NativeSum; spending: NativeSum }
}

const ACCOUNT_ACTIVITY_PAGE_SIZE = 25

export type AccountActivityRequest = Pick<
  TransactionPageRequest,
  'search' | 'type' | 'dateFrom' | 'dateTo' | 'page'
> & { account: string }

export interface AccountActivityRow extends Pick<
  TransactionPageRow,
  | 'id'
  | 'date'
  | 'description'
  | 'type'
  | 'amount'
  | 'currency'
  | 'account_id'
  | 'account_name'
  | 'category_name'
  | 'transfer_to_account_name'
  | 'status'
  | 'ledger_treatment'
> {
  source_currency: string | null
  destination_currency: string | null
}

export interface AccountActivityPage {
  rows: AccountActivityRow[]
  hasNext: boolean
}

type CountRow = { total: number }
type CurrencyRow = { currency: string }
type NativeSumRow = {
  currency: string | null
  bad_currency_count: number
  bad_allocation_count: number
  total: number
}
type NativeSeriesRow = NativeSumRow & { date: string; currency_total: number }
type ReviewCountRow = {
  all_count: number | null
  needs_category_count: number | null
  pending_count: number | null
  placeholder_count: number | null
  staged_count: number | null
  unclassified_count: number | null
}

const NORMALIZED_STATUS_SQL = "COALESCE(NULLIF(TRIM(t.status), ''), 'posted')"
const HAS_SPLITS_SQL =
  'EXISTS(SELECT 1 FROM transaction_splits split_check WHERE split_check.transaction_id = t.id)'
const NEEDS_CATEGORY_SQL = `(t.type IN ('expense', 'income') AND t.category_id IS NULL AND NOT ${HAS_SPLITS_SQL})`
const PENDING_SQL = `${NORMALIZED_STATUS_SQL} = 'pending'`
const PLACEHOLDER_SQL = `(COALESCE(t.is_placeholder, 0) = 1 AND COALESCE(t.placeholder_status, 'unresolved') = 'unresolved')`
const STAGED_SQL = `COALESCE(t.ledger_treatment, 'normal') = 'staged_no_balance_impact'`
const CONSUMPTION_ELIGIBLE_SQL = `(t.type IN ('expense', 'income')
  AND ${NORMALIZED_STATUS_SQL} IN ('posted', 'cleared')
  AND COALESCE(t.ledger_treatment, 'normal') = 'normal'
  AND COALESCE(t.reporting_treatment, 'normal') = 'normal'
  AND COALESCE(t.transaction_kind, 'standard') = 'standard'
  AND COALESCE(t.is_archived, 0) = 0
  AND t.matched_transaction_id IS NULL
  AND COALESCE(t.is_placeholder, 0) = 0
  AND NOT EXISTS(SELECT 1 FROM receivables consumption_receivable WHERE consumption_receivable.matched_transaction_id = t.id)
  AND NOT EXISTS(SELECT 1 FROM account_reconciliations consumption_reconciliation WHERE consumption_reconciliation.adjustment_transaction_id = t.id))`
const UNCLASSIFIED_SQL = `(${CONSUMPTION_ELIGIBLE_SQL} AND (
  (${HAS_SPLITS_SQL} AND EXISTS(
    SELECT 1 FROM transaction_splits consumption_split
    WHERE consumption_split.transaction_id = t.id
      AND NOT EXISTS(
        SELECT 1 FROM transaction_consumption_classifications consumption_classification
        WHERE consumption_classification.transaction_id = t.id
          AND consumption_classification.split_id = consumption_split.id
      )
  ))
  OR (NOT ${HAS_SPLITS_SQL} AND NOT EXISTS(
    SELECT 1 FROM transaction_consumption_classifications consumption_classification
    WHERE consumption_classification.transaction_id = t.id
      AND consumption_classification.split_id IS NULL
  ))
))`
const NEEDS_REVIEW_SQL = `(${NEEDS_CATEGORY_SQL} OR ${PENDING_SQL} OR ${PLACEHOLDER_SQL} OR ${STAGED_SQL} OR ${UNCLASSIFIED_SQL})`

const SORT_SQL: Record<TransactionSort, string> = {
  date: 't.date',
  description: 'LOWER(t.description)',
  amount: 't.amount',
  account: "LOWER(COALESCE(a.name, ''))",
  category: "LOWER(COALESCE(c.name, ''))",
  type: 't.type',
  status: NORMALIZED_STATUS_SQL,
  source: "LOWER(COALESCE(t.source, t.import_source, 'manual'))",
}

function normalizePageSize(value: number | undefined): TransactionPageSize {
  return TRANSACTION_PAGE_SIZES.includes(value as TransactionPageSize)
    ? (value as TransactionPageSize)
    : 50
}

function normalizePositiveInteger(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && (value ?? 0) > 0 ? (value as number) : fallback
}

/** Escape a user value for a literal SQLite LIKE substring using `\\` as ESCAPE. */
export function escapeLikeLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

function reviewReasonSql(reason: TransactionReviewReason | undefined): string | null {
  switch (reason) {
    case 'all':
      return NEEDS_REVIEW_SQL
    case 'needs-category':
      return NEEDS_CATEGORY_SQL
    case 'pending':
      return PENDING_SQL
    case 'placeholder':
      return PLACEHOLDER_SQL
    case 'staged':
      return STAGED_SQL
    case 'unclassified':
      return UNCLASSIFIED_SQL
    default:
      return null
  }
}

/**
 * Positional binder: every placeholder is `$n` in strictly increasing textual order and is
 * used once, so the browser adapter's `$n` → `?` conversion stays aligned with the values.
 */
interface Binder {
  readonly values: unknown[]
  bind(value: unknown): string
}

function createBinder(): Binder {
  const values: unknown[] = []
  return {
    values,
    bind(value) {
      values.push(value)
      return `$${values.length}`
    },
  }
}

function buildBaseWhere(
  request: TransactionQueryScope,
  binder: Binder,
  account = request.account === 'all' ? undefined : request.account
): string {
  const { bind } = binder
  const clauses = ['COALESCE(t.is_archived, 0) = 0']
  const search = request.search?.trim()

  if (search) {
    const literal = `%${escapeLikeLiteral(search.toLocaleLowerCase())}%`
    clauses.push(`(
      LOWER(t.description) LIKE ${bind(literal)} ESCAPE '\\'
      OR LOWER(COALESCE(t.notes, t.note, '')) LIKE ${bind(literal)} ESCAPE '\\'
      OR LOWER(COALESCE(a.name, '')) LIKE ${bind(literal)} ESCAPE '\\'
      OR LOWER(COALESCE(ta.name, '')) LIKE ${bind(literal)} ESCAPE '\\'
      OR LOWER(COALESCE(c.name, '')) LIKE ${bind(literal)} ESCAPE '\\'
      OR LOWER(COALESCE(t.source, t.import_source, 'manual')) LIKE ${bind(literal)} ESCAPE '\\'
      OR EXISTS(
        SELECT 1
        FROM transaction_splits search_split
        JOIN categories search_category ON search_category.id = search_split.category_id
        WHERE search_split.transaction_id = t.id
          AND LOWER(search_category.name) LIKE ${bind(literal)} ESCAPE '\\'
      )
    )`)
  }

  if (request.type && request.type !== 'all') {
    clauses.push(`t.type = ${bind(request.type)}`)
  }
  if (account) {
    clauses.push(`(t.account_id = ${bind(account)} OR t.transfer_to_account_id = ${bind(account)})`)
  }
  if (request.category && request.category !== 'all') {
    clauses.push(`(
      (${HAS_SPLITS_SQL} AND EXISTS(
        SELECT 1 FROM transaction_splits category_split
        WHERE category_split.transaction_id = t.id AND category_split.category_id = ${bind(request.category)}
      ))
      OR (NOT ${HAS_SPLITS_SQL} AND t.category_id = ${bind(request.category)})
    )`)
  }
  if (request.dateFrom) {
    clauses.push(`t.date >= ${bind(request.dateFrom)}`)
  }
  if (request.dateTo) {
    clauses.push(`t.date <= ${bind(request.dateTo)}`)
  }
  if (request.status && request.status !== 'all') {
    clauses.push(`${NORMALIZED_STATUS_SQL} = ${bind(request.status)}`)
  }
  if (request.currency && request.currency !== 'all') {
    clauses.push(`t.currency = ${bind(request.currency)}`)
  }

  return clauses.join('\n AND ')
}

const TRANSACTION_JOINS_SQL = `FROM transactions t
  LEFT JOIN accounts a ON a.id = t.account_id
  LEFT JOIN categories c ON c.id = t.category_id
  LEFT JOIN accounts ta ON ta.id = t.transfer_to_account_id`

/** Read only account activity, with one look-ahead row and no global facets or total. */
export async function queryAccountActivityPage(
  request: AccountActivityRequest
): Promise<AccountActivityPage> {
  if (!request.account) return { rows: [], hasNext: false }
  const binder = createBinder()
  const where = buildBaseWhere(request, binder, request.account)
  const page = normalizePositiveInteger(request.page, 1)
  const rows = await query<AccountActivityRow>(
    `SELECT t.id, t.date, t.description, t.type, t.amount, t.currency, t.account_id,
            a.name AS account_name, c.name AS category_name, ta.name AS transfer_to_account_name,
            a.currency AS source_currency, ta.currency AS destination_currency,
            ${NORMALIZED_STATUS_SQL} AS status, t.ledger_treatment
     ${TRANSACTION_JOINS_SQL}
     WHERE ${where}
       AND COALESCE(t.transaction_kind, 'standard') <> 'archived_transfer_mirror'
     ORDER BY t.date DESC, t.id ASC
     LIMIT ${binder.bind(ACCOUNT_ACTIVITY_PAGE_SIZE + 1)} OFFSET ${binder.bind((page - 1) * ACCOUNT_ACTIVITY_PAGE_SIZE)}`,
    binder.values
  )
  const hasNext = rows.length > ACCOUNT_ACTIVITY_PAGE_SIZE
  if (hasNext) rows.length = ACCOUNT_ACTIVITY_PAGE_SIZE
  return { rows, hasNext }
}

const JOINED_TRANSACTION_SELECT = `
  SELECT t.*,
         ${NORMALIZED_STATUS_SQL} AS status,
         a.name AS account_name,
         c.name AS category_name,
         c.color AS category_color,
         ta.name AS transfer_to_account_name,
         ${HAS_SPLITS_SQL} AS has_splits,
         ${UNCLASSIFIED_SQL} AS is_consumption_unclassified,
         EXISTS(SELECT 1 FROM receivables r WHERE r.matched_transaction_id = t.id) AS is_receivable_payment,
         EXISTS(SELECT 1 FROM account_reconciliations ar WHERE ar.adjustment_transaction_id = t.id) AS is_reconciliation_adjustment,
         (t.finalization_id IS NOT NULL OR EXISTS(
           SELECT 1 FROM account_reconciliations ar
           WHERE ar.account_id = t.account_id AND ar.staging_batch_id = t.staging_batch_id AND ar.selection_mode = 'legacy_batch' AND COALESCE(t.ledger_treatment, 'normal') = 'normal' AND COALESCE(t.status, 'posted') != 'pending'
         )) AS is_finalized_statement
  ${TRANSACTION_JOINS_SQL}`

/** Read one current transaction without relying on the global transaction cache. */
export async function getTransactionById(id: string): Promise<TransactionPageRow | null> {
  const rows = await query<TransactionPageRow>(
    `${JOINED_TRANSACTION_SELECT}
     WHERE t.id = $1 AND COALESCE(t.is_archived, 0) = 0
     LIMIT 1`,
    [id]
  )
  return rows[0] ?? null
}

const MAX_SAFE_CENTAVOS_SQL = String(Number.MAX_SAFE_INTEGER)
const NORMALIZED_CURRENCY_SQL = `UPPER(TRIM(t.currency, ${SQL_WHITESPACE}))`
const VALID_CURRENCY_SQL = `${NORMALIZED_CURRENCY_SQL} GLOB '[A-Z][A-Z][A-Z]'`
const VALID_SPLIT_AMOUNT_SQL = (alias: string) =>
  `(typeof(${alias}.amount) = 'integer' AND ${alias}.amount BETWEEN 1 AND ${MAX_SAFE_CENTAVOS_SQL})`
// Invalid split amounts count as zero so SUM can never overflow on corrupt stored values;
// the same rows are rejected by the allocation check, so the clamped sum is never published.
const SPLIT_SUM_SQL = (alias: string) =>
  `SUM(CASE WHEN ${VALID_SPLIT_AMOUNT_SQL(alias)} THEN ${alias}.amount ELSE 0 END)`

const CONTRIBUTION_SUM_SQL =
  'SUM(CASE WHEN scoped.bad_currency = 0 AND scoped.bad_allocation = 0 THEN scoped.contribution ELSE 0 END)'

function transactionBucketSql(granularity: TransactionBucket): string {
  return granularity === 'day' ? 't.date' : "substr(t.date, 1, 7) || '-01'"
}

/**
 * Parents are validated whole (currency, safe centavos, split allocation) before the
 * matching-category contribution is summed, and each parent contributes at most once.
 */
function buildNativeSumQuery(
  request: TransactionQueryScope,
  direction: 'income' | 'expense',
  granularity?: TransactionBucket
) {
  const binder = createBinder()
  const categoryFilter = request.category && request.category !== 'all' ? request.category : null
  // Placeholders must be bound in textual order: the select list precedes the WHERE clause.
  const contribution = categoryFilter
    ? `CASE WHEN ${HAS_SPLITS_SQL}
        THEN (SELECT ${SPLIT_SUM_SQL('matching_split')} FROM transaction_splits matching_split
              WHERE matching_split.transaction_id = t.id AND matching_split.category_id = ${binder.bind(categoryFilter)})
        ELSE t.amount END`
    : 't.amount'
  const where = filteredWhere(request, binder)
  const date = granularity ? ', scoped.date' : ''
  // A currency total across all buckets detects overflow under exactly the same rules as the
  // unbucketed sum, including SQLite integer overflow even when all individual buckets fit.
  const currencyTotal = granularity
    ? `, SUM(${CONTRIBUTION_SUM_SQL}) OVER (PARTITION BY scoped.currency) AS currency_total`
    : ''
  return {
    sql: `SELECT scoped.currency${date},
                 SUM(scoped.bad_currency) AS bad_currency_count,
                 SUM(scoped.bad_allocation) AS bad_allocation_count,
                 ${CONTRIBUTION_SUM_SQL} AS total${currencyTotal}
          FROM (
            SELECT CASE WHEN ${VALID_CURRENCY_SQL} THEN ${NORMALIZED_CURRENCY_SQL} ELSE NULL END AS currency,
                   CASE WHEN ${VALID_CURRENCY_SQL} THEN 0 ELSE 1 END AS bad_currency,
                   CASE WHEN typeof(t.amount) = 'integer'
                          AND t.amount BETWEEN 0 AND ${MAX_SAFE_CENTAVOS_SQL}
                          AND (NOT ${HAS_SPLITS_SQL} OR (
                            NOT EXISTS(
                              SELECT 1 FROM transaction_splits invalid_split
                              WHERE invalid_split.transaction_id = t.id AND NOT ${VALID_SPLIT_AMOUNT_SQL('invalid_split')}
                            )
                            AND (SELECT ${SPLIT_SUM_SQL('allocation')} FROM transaction_splits allocation
                                 WHERE allocation.transaction_id = t.id) = t.amount
                          ))
                        THEN 0 ELSE 1 END AS bad_allocation,
                   ${contribution} AS contribution${granularity ? `, ${transactionBucketSql(granularity)} AS date` : ''}
            ${TRANSACTION_JOINS_SQL}
            WHERE ${where}
              AND ${CASH_FLOW_SQL}
              AND NOT ${LINKED_REPAYMENT_SQL}
              AND t.type = '${direction}'
          ) scoped
          GROUP BY scoped.currency${date}
          ORDER BY scoped.currency${date}`,
    values: binder.values,
  }
}

async function readNativeSumRows<Row extends NativeSumRow>(
  tx: TransactionClient,
  request: TransactionQueryScope,
  direction: 'income' | 'expense',
  granularity?: TransactionBucket
): Promise<Row[] | NativeSumFailure> {
  const { sql, values } = buildNativeSumQuery(request, direction, granularity)
  let rows: Row[]
  try {
    rows = await tx.query<Row>(sql, values)
  } catch (error) {
    if (error instanceof Error && /overflow/i.test(error.message)) {
      return { complete: false, reason: 'overflow' }
    }
    throw error
  }

  if (rows.some((row) => Number(row.bad_currency_count) > 0)) {
    return { complete: false, reason: 'currency' }
  }
  if (rows.some((row) => Number(row.bad_allocation_count) > 0)) {
    return { complete: false, reason: 'allocation' }
  }
  return rows
}

async function readNativeSum(
  tx: TransactionClient,
  request: TransactionQueryScope,
  direction: 'income' | 'expense'
): Promise<NativeSum> {
  const rows = await readNativeSumRows(tx, request, direction)
  if (!Array.isArray(rows)) return rows
  const amounts: { currency: string; centavos: number }[] = []
  for (const row of rows) {
    const centavos = Number(row.total)
    if (row.currency === null || !Number.isSafeInteger(centavos) || centavos < 0) {
      return { complete: false, reason: 'overflow' }
    }
    amounts.push({ currency: row.currency, centavos })
  }
  return { complete: true, amounts }
}

/** Filters plus the optional review reason: the complete result that paging slices. */
function filteredWhere(request: TransactionQueryScope, binder: Binder): string {
  const base = buildBaseWhere(request, binder)
  const reviewReason = reviewReasonSql(request.reviewReason)
  return reviewReason ? `${base}\n AND ${reviewReason}` : base
}

async function readNativeSeries(
  tx: TransactionClient,
  scope: TransactionQueryScope,
  direction: 'income' | 'expense',
  granularity: TransactionBucket
): Promise<TransactionMoneySeries> {
  const rows = await readNativeSumRows<NativeSeriesRow>(tx, scope, direction, granularity)
  if (!Array.isArray(rows)) return rows
  const byCurrency: { currency: string; points: TransactionTotalPoint[] }[] = []
  for (const row of rows) {
    const value = Number(row.total)
    if (
      row.currency === null ||
      !Number.isSafeInteger(Number(row.currency_total)) ||
      !Number.isSafeInteger(value) ||
      value < 0
    ) {
      return { complete: false, reason: 'overflow' }
    }
    const last = byCurrency[byCurrency.length - 1]
    if (last?.currency === row.currency) {
      last.points.push({ date: row.date, value })
    } else {
      byCurrency.push({ currency: row.currency, points: [{ date: row.date, value }] })
    }
  }
  return { complete: true, byCurrency }
}

/** Read unpaged cash-flow buckets and matching ledger counts in one snapshot. */
export function queryTransactionDailyTotals(
  scope: TransactionQueryScope
): Promise<TransactionDailyTotals> {
  // Treat stored calendar dates as dates, independent of local offsets and DST.
  const days =
    scope.dateFrom && scope.dateTo
      ? (Date.parse(`${scope.dateTo}T00:00:00Z`) - Date.parse(`${scope.dateFrom}T00:00:00Z`)) /
          86_400_000 +
        1
      : 0
  const granularity = days > 0 && days <= 92 ? 'day' : 'month'
  const bucket = transactionBucketSql(granularity)
  return withTransaction(async (tx) => {
    const binder = createBinder()
    const counts = await tx.query<TransactionTotalPoint>(
      `SELECT ${bucket} AS date, COUNT(*) AS value
       ${TRANSACTION_JOINS_SQL}
       WHERE ${filteredWhere(scope, binder)}
       GROUP BY ${bucket}
       ORDER BY ${bucket}`,
      binder.values
    )
    return {
      granularity,
      income: await readNativeSeries(tx, scope, 'income', granularity),
      spending: await readNativeSeries(tx, scope, 'expense', granularity),
      matching: counts.map(({ date, value }) => ({ date, value: Number(value) })),
    }
  })
}

/** One page of rows, filtered before LIMIT/OFFSET in a deterministic order. */
function readPageRows(
  client: Pick<TransactionClient, 'query'>,
  request: TransactionPageRequest
): Promise<TransactionPageRow[]> {
  const page = normalizePositiveInteger(request.page, 1)
  const pageSize = normalizePageSize(request.pageSize)
  const sort = request.sort && request.sort in SORT_SQL ? request.sort : 'date'
  const direction = request.direction === 'asc' ? 'ASC' : 'DESC'
  const binder = createBinder()
  const where = filteredWhere(request, binder)
  return client.query<TransactionPageRow>(
    `${JOINED_TRANSACTION_SELECT}
     WHERE ${where}
     ORDER BY ${SORT_SQL[sort]} ${direction}, t.id ASC
     LIMIT ${binder.bind(pageSize)} OFFSET ${binder.bind((page - 1) * pageSize)}`,
    binder.values
  )
}

/**
 * Only the rows of another page or order within a scope whose counts and money are already
 * read: paging never re-reads figures that cover the whole filtered result.
 */
export function queryTransactionRows(
  request: TransactionPageRequest
): Promise<TransactionPageRow[]> {
  return readPageRows({ query }, request)
}

/**
 * Execute one bounded, deterministic transaction page read inside one read snapshot. All filters
 * are applied before LIMIT/OFFSET; counts, review counts and money cover the complete filtered
 * result rather than the visible page. A money failure never hides the rows.
 */
export async function queryTransactionPage(
  request: TransactionPageRequest
): Promise<TransactionPageResult> {
  return withTransaction(async (tx) => {
    const rows = await readPageRows(tx, request)

    const countBinder = createBinder()
    const countRows = await tx.query<CountRow>(
      `SELECT COUNT(*) AS total
       ${TRANSACTION_JOINS_SQL}
       WHERE ${filteredWhere(request, countBinder)}`,
      countBinder.values
    )

    const currencyRows = await tx.query<CurrencyRow>(
      `SELECT DISTINCT t.currency AS currency
       FROM transactions t
       WHERE COALESCE(t.is_archived, 0) = 0 AND TRIM(COALESCE(t.currency, '')) != ''
       ORDER BY t.currency ASC`
    )

    const reviewBinder = createBinder()
    const reviewRows = await tx.query<ReviewCountRow>(
      `SELECT
         SUM(CASE WHEN ${NEEDS_REVIEW_SQL} THEN 1 ELSE 0 END) AS all_count,
         SUM(CASE WHEN ${NEEDS_CATEGORY_SQL} THEN 1 ELSE 0 END) AS needs_category_count,
         SUM(CASE WHEN ${PENDING_SQL} THEN 1 ELSE 0 END) AS pending_count,
         SUM(CASE WHEN ${PLACEHOLDER_SQL} THEN 1 ELSE 0 END) AS placeholder_count,
         SUM(CASE WHEN ${STAGED_SQL} THEN 1 ELSE 0 END) AS staged_count,
         SUM(CASE WHEN ${UNCLASSIFIED_SQL} THEN 1 ELSE 0 END) AS unclassified_count
       ${TRANSACTION_JOINS_SQL}
       WHERE ${buildBaseWhere(request, reviewBinder)}`,
      reviewBinder.values
    )

    const money = {
      income: await readNativeSum(tx, request, 'income'),
      spending: await readNativeSum(tx, request, 'expense'),
    }

    const review = reviewRows[0]
    return {
      rows,
      total: Number(countRows[0]?.total ?? 0),
      currencies: currencyRows.map((row) => row.currency),
      reviewCounts: {
        all: Number(review?.all_count ?? 0),
        'needs-category': Number(review?.needs_category_count ?? 0),
        pending: Number(review?.pending_count ?? 0),
        placeholder: Number(review?.placeholder_count ?? 0),
        staged: Number(review?.staged_count ?? 0),
        unclassified: Number(review?.unclassified_count ?? 0),
      },
      money,
    }
  })
}

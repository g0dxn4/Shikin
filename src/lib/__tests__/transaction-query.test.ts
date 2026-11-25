import { beforeEach, describe, expect, it, vi } from 'vitest'
import { query } from '@/lib/database'
import {
  escapeLikeLiteral,
  getTransactionById,
  queryAccountActivityPage,
  queryTransactionPage,
  type TransactionPageSize,
} from '@/lib/transaction-query'

vi.mock('@/lib/database', () => {
  const read = vi.fn()
  return {
    query: read,
    withTransaction: vi.fn(async (fn: (tx: { query: typeof read }) => Promise<unknown>) =>
      fn({ query: read })
    ),
  }
})

const mockQuery = vi.mocked(query)

function arrangePageResponses() {
  mockQuery.mockImplementation(async (sql) => {
    if (sql.includes('COUNT(*) AS total')) return [{ total: 87 }] as never
    if (sql.includes('SELECT DISTINCT t.currency'))
      return [{ currency: 'EUR' }, { currency: 'USD' }] as never
    if (sql.includes('bad_currency_count')) {
      return [
        {
          currency: 'USD',
          bad_currency_count: 0,
          bad_allocation_count: 0,
          total: sql.includes("t.type = 'income'") ? 9000 : 1234,
        },
      ] as never
    }
    if (sql.includes('needs_category_count'))
      return [
        {
          all_count: 11,
          needs_category_count: 5,
          pending_count: 4,
          placeholder_count: 1,
          staged_count: 2,
          unclassified_count: 3,
        },
      ] as never
    return [{ id: 'row-1', has_splits: 0 }] as never
  })
}

/** The browser adapter turns every `$n` into `?`, so values must follow textual order. */
function expectPositionalPlaceholders(sql: string, params: readonly unknown[] | undefined) {
  const numbers = [...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]))
  expect(numbers).toEqual(Array.from({ length: params?.length ?? 0 }, (_, index) => index + 1))
  expect(sql).not.toContain('?')
}

describe('transaction query boundary', () => {
  beforeEach(() => {
    mockQuery.mockReset()
  })

  it('escapes LIKE wildcard and escape characters as literals', () => {
    expect(escapeLikeLiteral(String.raw`50%_off\today`)).toBe(String.raw`50\%\_off\\today`)
  })

  it('applies parameterized filters before pagination with source/destination and split semantics', async () => {
    arrangePageResponses()

    const result = await queryTransactionPage({
      search: String.raw`50%_off\today`,
      type: 'expense',
      account: 'account-2',
      category: 'category-food',
      dateFrom: '2026-01-01',
      dateTo: '2026-03-01',
      status: 'posted',
      currency: 'USD',
      page: 2,
      pageSize: 50,
      sort: 'description',
      direction: 'asc',
    })

    const [rowSql, rowParams] = mockQuery.mock.calls[0]
    expect(rowSql).toContain("LIKE $1 ESCAPE '\\'")
    expect(rowSql).toContain('(t.account_id = $9 OR t.transfer_to_account_id = $10)')
    expect(rowSql).toContain('category_split.transaction_id = t.id')
    expect(rowSql).toContain('NOT EXISTS(SELECT 1 FROM transaction_splits')
    expect(rowSql.indexOf('WHERE')).toBeLessThan(rowSql.indexOf('LIMIT $17 OFFSET $18'))
    expect(rowSql).toContain('ORDER BY LOWER(t.description) ASC, t.id ASC')
    expect(rowParams).toContain(String.raw`%50\%\_off\\today%`)
    expect(rowParams?.slice(-2)).toEqual([50, 50])
    for (const [sql, params] of mockQuery.mock.calls) expectPositionalPlaceholders(sql, params)
    expect(result.total).toBe(87)
    expect(result.currencies).toEqual(['EUR', 'USD'])
    expect(result.reviewCounts.all).toBe(11)
    expect(result.reviewCounts.unclassified).toBe(3)
    expect(result.money.spending).toEqual({
      complete: true,
      amounts: [{ currency: 'USD', centavos: 1234 }],
    })
  })

  it('normalizes null, empty, and whitespace statuses in page filters and full review counts', async () => {
    arrangePageResponses()

    await queryTransactionPage({ status: 'posted', reviewReason: 'pending' })

    const pageSql = mockQuery.mock.calls[0][0]
    const reviewSql = mockQuery.mock.calls.find(([sql]) => sql.includes('pending_count'))?.[0]
    expect(pageSql).toMatch(/COALESCE\(NULLIF\(TRIM\(t\.status\), ''\), 'posted'\) = \$1/)
    expect(pageSql).toContain("COALESCE(NULLIF(TRIM(t.status), ''), 'posted') = 'pending'")
    expect(reviewSql).toContain("COALESCE(NULLIF(TRIM(t.status), ''), 'posted') = 'pending'")
    expect(reviewSql).not.toContain('LIMIT')
  })

  it('uses all matching review rows for the all queue while keeping currency facets global', async () => {
    arrangePageResponses()

    await queryTransactionPage({ account: 'account-2', reviewReason: 'all' })

    const pageSql = mockQuery.mock.calls[0][0]
    expect(pageSql).toContain('staged_no_balance_impact')
    expect(pageSql).toContain('placeholder_status')
    const currencyCall = mockQuery.mock.calls.find(([sql]) => sql.includes('DISTINCT t.currency'))
    expect(currencyCall?.[0]).toContain('COALESCE(t.is_archived, 0) = 0')
    expect(currencyCall?.[0]).not.toContain('account_id = $')
    expect(currencyCall?.[1]).toBeUndefined()
  })

  it('filters and counts unclassified allocations across the full result before pagination', async () => {
    arrangePageResponses()

    await queryTransactionPage({
      account: 'account-2',
      reviewReason: 'unclassified',
      page: 2,
      pageSize: 25,
    })

    const pageSql = mockQuery.mock.calls[0][0]
    const countSql = mockQuery.mock.calls.find(([sql]) => sql.includes('COUNT(*) AS total'))?.[0]
    const reviewSql = mockQuery.mock.calls.find(([sql]) => sql.includes('unclassified_count'))?.[0]
    expect(pageSql).toContain('transaction_consumption_classifications')
    expect(pageSql).toContain('consumption_split.id')
    expect(pageSql).toContain('consumption_receivable')
    expect(countSql).toContain('transaction_consumption_classifications')
    expect(reviewSql).toContain('unclassified_count')
    expect(reviewSql).not.toContain('LIMIT')
  })

  it('aggregates gross cash flow per direction over the whole filtered result before paging', async () => {
    arrangePageResponses()

    const result = await queryTransactionPage({
      category: 'category-food',
      account: 'account-2',
      page: 3,
      pageSize: 25,
    })

    const moneyCalls = mockQuery.mock.calls.filter(([sql]) => sql.includes('bad_currency_count'))
    expect(moneyCalls).toHaveLength(2)
    for (const [sql, params] of moneyCalls) {
      expect(sql).toContain("t.type IN ('income', 'expense')")
      expect(sql).toContain('card_statement_payment_links')
      expect(sql).toContain("COALESCE(t.transaction_kind, 'standard') = 'standard'")
      expect(sql).not.toContain('LIMIT')
      expect(sql).not.toContain('OFFSET')
      // The matching-allocation placeholder precedes the WHERE placeholders in the text.
      expect(params?.slice(0, 1)).toEqual(['category-food'])
      expectPositionalPlaceholders(sql, params)
    }
    expect(moneyCalls.map(([sql]) => sql.includes("t.type = 'income'"))).toEqual([true, false])
    expect(result.money).toEqual({
      income: { complete: true, amounts: [{ currency: 'USD', centavos: 9000 }] },
      spending: { complete: true, amounts: [{ currency: 'USD', centavos: 1234 }] },
    })
  })

  it('publishes incomplete money, not zero, when a direction cannot be verified', async () => {
    mockQuery.mockImplementation(async (sql) => {
      if (sql.includes('bad_currency_count')) {
        return (
          sql.includes("t.type = 'income'")
            ? [{ currency: null, bad_currency_count: 1, bad_allocation_count: 0, total: 0 }]
            : [{ currency: 'USD', bad_currency_count: 0, bad_allocation_count: 0, total: 2 ** 60 }]
        ) as never
      }
      if (sql.includes('COUNT(*) AS total')) return [{ total: 1 }] as never
      return [{ id: 'row-1' }] as never
    })

    const result = await queryTransactionPage({})

    expect(result.rows).toHaveLength(1)
    expect(result.money).toEqual({
      income: { complete: false, reason: 'currency' },
      spending: { complete: false, reason: 'overflow' },
    })
  })

  it('maps a database integer overflow to an incomplete total and keeps the rows', async () => {
    mockQuery.mockImplementation(async (sql) => {
      if (sql.includes('bad_currency_count')) throw new Error('integer overflow')
      if (sql.includes('COUNT(*) AS total')) return [{ total: 1 }] as never
      return [{ id: 'row-1' }] as never
    })

    const result = await queryTransactionPage({})

    expect(result.rows).toHaveLength(1)
    expect(result.money.income).toEqual({ complete: false, reason: 'overflow' })
    expect(result.money.spending).toEqual({ complete: false, reason: 'overflow' })
  })

  it('accepts only 25, 50 and 100 as page sizes', async () => {
    arrangePageResponses()

    for (const [requested, applied] of [
      [25, 25],
      [100, 100],
      [30, 50],
      [500, 50],
    ] as const) {
      mockQuery.mockClear()
      await queryTransactionPage({ pageSize: requested as TransactionPageSize, page: 2 })
      expect(mockQuery.mock.calls[0][1]?.slice(-2)).toEqual([applied, applied])
    }
  })

  it('reads only the selected account’s activity in stable bounded pages', async () => {
    const rows = Array.from({ length: 26 }, (_, index) => ({
      id: `transfer-${index}`,
      source_currency: 'EUR',
      destination_currency: 'USD',
    }))
    mockQuery.mockResolvedValueOnce(rows)

    const result = await queryAccountActivityPage({
      account: 'all',
      search: 'Invoice_%',
      type: 'transfer',
      dateFrom: '2026-01-01',
      dateTo: '2026-02-28',
      page: 2,
    })

    expect(mockQuery).toHaveBeenCalledOnce()
    const [sql, params] = mockQuery.mock.calls[0]
    expect(sql).toContain('a.currency AS source_currency, ta.currency AS destination_currency')
    expect(sql).toContain('AND (t.account_id = $9 OR t.transfer_to_account_id = $10)')
    expect(sql).toContain('AND t.type = $8')
    expect(sql).toContain('AND t.date >= $11')
    expect(sql).toContain('AND t.date <= $12')
    expect(sql).toContain(
      "AND COALESCE(t.transaction_kind, 'standard') <> 'archived_transfer_mirror'"
    )
    expect(sql).toContain('ORDER BY t.date DESC, t.id ASC')
    expect(sql).toContain('LIMIT $13 OFFSET $14')
    expectPositionalPlaceholders(sql, params)
    expect(params).toEqual([
      ...Array(7).fill(String.raw`%invoice\_\%%`),
      'transfer',
      'all',
      'all',
      '2026-01-01',
      '2026-02-28',
      26,
      25,
    ])
    expect(result.rows).toHaveLength(25)
    expect(result.rows[0]).toMatchObject({ source_currency: 'EUR', destination_currency: 'USD' })
    expect(result.hasNext).toBe(true)

    mockQuery.mockResolvedValueOnce([])
    await expect(queryAccountActivityPage({ account: 'all' })).resolves.toEqual({
      rows: [],
      hasNext: false,
    })
  })

  it('performs a bounded joined lookup by ID for safe edit mode', async () => {
    mockQuery.mockResolvedValueOnce([{ id: 'page-2-row', description: 'Correct row' }] as never)

    const result = await getTransactionById('page-2-row')

    expect(result?.description).toBe('Correct row')
    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('WHERE t.id = $1'), [
      'page-2-row',
    ])
    expect(mockQuery.mock.calls[0][0]).toContain('LIMIT 1')
    expect(mockQuery.mock.calls[0][0]).toContain('is_finalized_statement')
  })
})

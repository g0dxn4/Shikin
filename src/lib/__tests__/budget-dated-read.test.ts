import type * as ScopedReadModule from '@/lib/scoped-report-read'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/database', () => ({ query: vi.fn() }))
vi.mock('@/lib/reporting-read', () => ({
  assertReportingReadComplete: vi.fn(async () => {}),
}))
vi.mock('@/lib/scoped-report-read', async (original) => ({
  ...(await original<typeof ScopedReadModule>()),
  readScopedSnapshot: vi.fn(),
}))

import { query } from '@/lib/database'
import { assertReportingReadComplete } from '@/lib/reporting-read'
import { projectBudget, readScopedSnapshot } from '@/lib/scoped-report-read'
import { scopedFixture } from '@/test/scoped-fixture'
import { readBudgetMonthlySpending, readBudgetSpending } from '../budget-dated-read'

const mockQuery = vi.mocked(query)
const rates = [
  {
    id: 'rate-1',
    fromCurrency: 'USD',
    toCurrency: 'MXN',
    rateDecimal: '1.5',
    effectiveFrom: '2024-09-01',
    supersedesRateId: null,
    createdAt: '2024-09-01T00:00:00Z',
    sourceNote: null,
  },
  {
    id: 'rate-2',
    fromCurrency: 'USD',
    toCurrency: 'MXN',
    rateDecimal: '2',
    effectiveFrom: '2024-09-15',
    supersedesRateId: null,
    createdAt: '2024-09-15T00:00:00Z',
    sourceNote: null,
  },
]

describe('budget dated spending read', () => {
  beforeEach(() => vi.clearAllMocks())

  it('uses an unbounded lower date but validates only through today for all time', async () => {
    mockQuery.mockResolvedValue([])
    await readBudgetSpending({
      categoryId: 'food',
      start: null,
      end: '2026-03-01',
      currency: 'USD',
      rates,
    })
    expect(assertReportingReadComplete).toHaveBeenCalledWith(undefined, '2026-03-01')
    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining("AND t.type = 'expense' AND t.date <= ?"),
      ['2026-03-01']
    )
  })

  it('converts every parent at its own date before summing', async () => {
    mockQuery.mockResolvedValue([
      {
        transaction_id: 'tx-1',
        amount: 1,
        currency: 'USD',
        date: '2024-09-14',
        category_id: 'food',
        split_id: null,
        split_amount: null,
        split_category_id: null,
      },
      {
        transaction_id: 'tx-2',
        amount: 1,
        currency: 'USD',
        date: '2024-09-14',
        category_id: 'food',
        split_id: null,
        split_amount: null,
        split_category_id: null,
      },
      {
        transaction_id: 'tx-3',
        amount: 100,
        currency: 'USD',
        date: '2024-09-15',
        category_id: 'food',
        split_id: null,
        split_amount: null,
        split_category_id: null,
      },
    ])

    const result = await readBudgetSpending({
      categoryId: 'food',
      start: '2024-09-01',
      end: '2024-09-30',
      currency: 'MXN',
      rates,
    })

    expect(assertReportingReadComplete).toHaveBeenCalledWith('2024-09-01', '2024-09-30')
    expect(result).toMatchObject({ complete: true, totalCentavos: 204 })
    expect(result.conversions.map((conversion) => conversion.rateId)).toEqual([
      'rate-1',
      'rate-1',
      'rate-2',
    ])
  })

  it('converts a split parent once and apportions by stable split ID', async () => {
    mockQuery.mockResolvedValue([
      {
        transaction_id: 'tx-split',
        amount: 2,
        currency: 'USD',
        date: '2024-09-14',
        category_id: null,
        split_id: 'split-b',
        split_amount: 1,
        split_category_id: 'other',
      },
      {
        transaction_id: 'tx-split',
        amount: 2,
        currency: 'USD',
        date: '2024-09-14',
        category_id: null,
        split_id: 'split-a',
        split_amount: 1,
        split_category_id: 'food',
      },
    ])

    const result = await readBudgetSpending({
      categoryId: 'food',
      start: '2024-09-01',
      end: '2024-09-30',
      currency: 'MXN',
      rates,
    })

    expect(result).toMatchObject({
      complete: true,
      totalCentavos: 2,
      nativeTotals: [{ currency: 'USD', amountCentavos: 1 }],
    })
    expect(result.conversions).toHaveLength(1)
    expect(result.conversions[0]).toMatchObject({ amountCentavos: 3 })
  })

  it('keeps split native evidence and a nullable total when one parent lacks dated FX', async () => {
    mockQuery.mockResolvedValue([
      {
        transaction_id: 'missing',
        amount: 200,
        currency: 'EUR',
        date: '2024-09-14',
        category_id: null,
        split_id: 'a',
        split_amount: 50,
        split_category_id: 'food',
      },
      {
        transaction_id: 'missing',
        amount: 200,
        currency: 'EUR',
        date: '2024-09-14',
        category_id: null,
        split_id: 'b',
        split_amount: 150,
        split_category_id: 'other',
      },
      {
        transaction_id: 'known',
        amount: 100,
        currency: 'MXN',
        date: '2024-09-14',
        category_id: 'food',
        split_id: null,
        split_amount: null,
        split_category_id: null,
      },
    ])
    const result = await readBudgetSpending({
      categoryId: 'food',
      start: null,
      end: '2024-09-14',
      currency: 'MXN',
      rates,
    })
    expect(result).toMatchObject({
      complete: false,
      totalCentavos: null,
      knownTotalCentavos: 100,
      unresolvedIds: ['missing'],
      nativeTotals: [
        { currency: 'EUR', amountCentavos: 50 },
        { currency: 'MXN', amountCentavos: 100 },
      ],
    })
  })

  it('returns known and native evidence without claiming a missing direct rate complete', async () => {
    mockQuery.mockResolvedValue([
      {
        transaction_id: 'known',
        amount: 100,
        currency: 'MXN',
        date: '2024-09-14',
        category_id: 'food',
        split_id: null,
        split_amount: null,
        split_category_id: null,
      },
      {
        transaction_id: 'missing',
        amount: 100,
        currency: 'EUR',
        date: '2024-09-14',
        category_id: 'food',
        split_id: null,
        split_amount: null,
        split_category_id: null,
      },
    ])

    const result = await readBudgetSpending({
      categoryId: 'food',
      start: '2024-09-01',
      end: '2024-09-30',
      currency: 'MXN',
      rates,
    })

    expect(result).toMatchObject({
      complete: false,
      totalCentavos: null,
      knownTotalCentavos: 100,
      unresolvedIds: ['missing'],
      nativeTotals: [
        { currency: 'EUR', amountCentavos: 100 },
        { currency: 'MXN', amountCentavos: 100 },
      ],
    })
  })
})

describe('budget monthly spending read', () => {
  const snapshotRead = vi.mocked(readScopedSnapshot)
  const transaction = scopedFixture().dataset.transactions[0]

  function snapshotWith(rows: Array<Record<string, unknown>>) {
    const snapshot = scopedFixture()
    snapshot.dataset.transactions = [
      { ...transaction, description: 'Market' },
      ...rows.map((row) => ({ ...transaction, ...row })),
    ]
    return snapshot
  }

  beforeEach(() => snapshotRead.mockReset())

  it('reads the plan scope per month and matches the plan usage for the current month', async () => {
    const snapshot = snapshotWith([
      { id: 'february', date: '2026-02-03', amount: 4000, description: 'Bakery' },
      { id: 'other-category', date: '2026-02-04', amount: 9000, category_id: 'other' },
      { id: 'income', type: 'income', date: '2026-03-01', amount: 70000 },
    ])
    snapshotRead.mockResolvedValue(snapshot)
    const budget = snapshot.budgets[0]

    const result = await readBudgetMonthlySpending(budget, {
      through: '2026-03-15',
      months: 4,
      timeZone: 'UTC',
      describe: ['expense', 'other-category', 'missing'],
    })

    expect(result).toEqual({
      currency: 'MXN',
      months: [
        { month: '2025-12-01', spentCentavos: 0 },
        { month: '2026-01-01', spentCentavos: 25000 },
        { month: '2026-02-01', spentCentavos: 4000 },
        { month: '2026-03-01', spentCentavos: 0 },
      ],
      // Only requested IDs that carry a description.
      descriptions: { expense: 'Market' },
    })
    const january = projectBudget(snapshot, budget, { asOf: '2026-01-31', timeZone: 'UTC' })
    const read = await readBudgetMonthlySpending(budget, { through: '2026-01-31', months: 1 })
    expect(read.months).toEqual([{ month: '2026-01-01', spentCentavos: january.spent }])
  })

  it('leaves only the month with unresolved FX unknown, never a partial zero', async () => {
    const snapshot = snapshotWith([
      { id: 'usd', date: '2026-02-10', amount: 1000, currency: 'USD' },
    ])
    snapshotRead.mockResolvedValue(snapshot)

    const result = await readBudgetMonthlySpending(snapshot.budgets[0], {
      through: '2026-02-28',
      months: 2,
    })

    expect(result.months).toEqual([
      { month: '2026-01-01', spentCentavos: 25000 },
      { month: '2026-02-01', spentCentavos: null },
    ])
  })

  it('marks every month unknown when unresolved usage sits on a malformed date', async () => {
    const snapshot = snapshotWith([
      { id: 'slashed', date: '2026/02/03', amount: 1000, currency: 'USD' },
    ])
    snapshotRead.mockResolvedValue(snapshot)

    const result = await readBudgetMonthlySpending(snapshot.budgets[0], {
      through: '2026-02-28',
      months: 2,
    })

    expect(result.months.map((month) => month.spentCentavos)).toEqual([null, null])
  })

  it('marks every month unknown when the stored scope is malformed', async () => {
    const snapshot = snapshotWith([])
    snapshot.budgets[0].scope_json = '{not json'
    snapshotRead.mockResolvedValue(snapshot)

    const result = await readBudgetMonthlySpending(snapshot.budgets[0], {
      through: '2026-01-31',
      months: 2,
    })

    expect(result.months.map((month) => month.spentCentavos)).toEqual([null, null])
  })
})

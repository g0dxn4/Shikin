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

    expect(result.currency).toBe('MXN')
    expect(result.months).toMatchObject([
      { month: '2025-12-01', spentCentavos: 0, limitCentavos: 100000 },
      { month: '2026-01-01', spentCentavos: 25000, limitCentavos: 100000 },
      { month: '2026-02-01', spentCentavos: 4000, limitCentavos: 100000 },
      { month: '2026-03-01', end: '2026-03-15', spentCentavos: 0, limitCentavos: 100000 },
    ])
    expect(result.descriptions).toEqual({ expense: 'Market' })
    const january = projectBudget(snapshot, budget, { asOf: '2026-01-31', timeZone: 'UTC' })
    const read = await readBudgetMonthlySpending(budget, { through: '2026-01-31', months: 1 })
    expect(read.months).toMatchObject([
      { month: '2026-01-01', spentCentavos: january.spent, limitCentavos: january.limitCentavos },
    ])
  })

  it('resolves each month with its own limit and scope, leaving other currencies unconverted', async () => {
    const snapshot = snapshotWith([
      { id: 'other', date: '2026-01-05', category_id: 'other', amount: 2000 },
      { id: 'feb', date: '2026-02-01', amount: 1000 },
      { id: 'late', date: '2026-02-20', amount: 800 },
    ])
    const budget = snapshot.budgets[0]
    const revision = {
      ...budget,
      id: 'old',
      budget_id: budget.id,
      superseded_on: '2026-02-15',
      amount: 20000,
      category_id: 'other',
      origin: 'recorded' as const,
      recorded_at: '2026-02-15T00:00:00Z',
      overridden_at: null,
      override_audit_id: null,
    }
    snapshot.budgetRevisions.set(budget.id, [
      {
        ...revision,
        id: 'base',
        currency: 'EUR',
        origin: 'upgrade_baseline',
        superseded_on: '2026-01-08',
      },
      revision,
    ])
    snapshotRead.mockResolvedValue(snapshot)
    const result = await readBudgetMonthlySpending(budget, { through: '2026-02-03', months: 3 })
    expect(result.months).toMatchObject([
      {
        month: '2025-12-01',
        currency: 'EUR',
        limitCentavos: null,
        spentCentavos: null,
        reason: 'different_currency',
        limitSource: { provenance: 'upgrade_baseline' },
      },
      { month: '2026-01-01', limitCentavos: 20000, spentCentavos: 2000 },
      { month: '2026-02-01', limitCentavos: 100000, spentCentavos: 1000 },
    ])
    budget.currency = 'USD'
    const january = projectBudget(snapshot, budget, { asOf: '2026-01-20' })
    const historical = await readBudgetMonthlySpending(january, {
      through: '2026-01-20',
      months: 1,
    })
    expect(historical).toMatchObject({
      currency: 'MXN',
      months: [{ limitCentavos: 20000, spentCentavos: 2000 }],
    })
  })

  it('does not assign monthly limits to yearly or weekly usage', async () => {
    const snapshot = snapshotWith([])
    const budget = snapshot.budgets[0]
    budget.period = 'weekly'
    snapshot.budgetRevisions.set(budget.id, [
      {
        ...budget,
        id: 'old',
        budget_id: budget.id,
        superseded_on: '2026-01-01',
        period: 'yearly',
        origin: 'recorded',
        recorded_at: '2026-01-01T00:00:00Z',
        overridden_at: null,
        override_audit_id: null,
      },
    ])
    snapshotRead.mockResolvedValue(snapshot)
    const result = await readBudgetMonthlySpending(budget, { through: '2026-01-20', months: 2 })
    expect(result.months).toMatchObject([
      { period: 'yearly', spentCentavos: 0, limitCentavos: null },
      { period: 'weekly', spentCentavos: 25000, limitCentavos: null },
    ])
  })

  function weeklySnapshot() {
    const snapshot = snapshotWith([
      { id: 'old-week', date: '2026-11-27', amount: 1000 },
      { id: 'old-week-travel', category_id: 'other', date: '2026-11-28', amount: 9000 },
      { id: 'sunday', category_id: 'other', date: '2026-11-29', amount: 500 },
      { id: 'monday-food', date: '2026-11-30', amount: 8000 },
      { id: 'monday', category_id: 'other', date: '2026-11-30', amount: 1500 },
      { id: 'tuesday', category_id: 'other', date: '2026-12-01', amount: 300 },
      { id: 'after-cutoff', category_id: 'other', date: '2026-12-02', amount: 600 },
    ])
    const budget = snapshot.budgets[0]
    budget.period = 'weekly'
    const previous = {
      ...budget,
      id: 'food-week',
      budget_id: budget.id,
      superseded_on: '2026-12-02',
      origin: 'recorded' as const,
      recorded_at: '2026-12-02T00:00:00Z',
      overridden_at: null,
      override_audit_id: null,
    }
    budget.category_id = 'other'
    snapshot.budgetRevisions.set(budget.id, [previous])
    snapshotRead.mockResolvedValue(snapshot)
    return { snapshot, budget, previous }
  }

  it.each([
    [0, 3000],
    [1, 2500],
  ])(
    'uses whole weeks starting on %i before splitting spending by calendar month',
    async (weekStartsOn, november) => {
      const { snapshot, budget } = weeklySnapshot()
      const result = await readBudgetMonthlySpending(budget, {
        through: '2026-12-01',
        months: 2,
        weekStartsOn,
      })
      expect(result.months).toMatchObject([
        { spentCentavos: november, limitCentavos: null },
        { spentCentavos: 300, limitCentavos: null },
      ])
      const status = projectBudget(snapshot, budget, { asOf: '2026-11-30', weekStartsOn })
      expect(status.spent).toBe(november - 1000)
    }
  )

  it.each([
    { currency: 'EUR' },
    { basis: 'net_consumption' as const },
    { period: 'monthly' as const, superseded_on: '2026-11-29' },
  ])('leaves a gap instead of combining incompatible weekly changes: %j', async (patch) => {
    const { budget, previous } = weeklySnapshot()
    Object.assign(previous, patch)
    const result = await readBudgetMonthlySpending(budget, { through: '2026-12-01', months: 2 })
    expect(result.months).toMatchObject([
      { spentCentavos: null, limitCentavos: null, reason: 'mixed_definitions' },
      { spentCentavos: 300, limitCentavos: null, reason: null },
    ])
  })

  it('never substitutes zero for unresolved FX inside a clipped weekly scope', async () => {
    const { snapshot, budget } = weeklySnapshot()
    snapshot.dataset.transactions.find((row) => row.id === 'monday')!.currency = 'EUR'
    const result = await readBudgetMonthlySpending(budget, { through: '2026-12-01', months: 2 })
    expect(result.months).toMatchObject([
      { spentCentavos: null, reason: 'incomplete' },
      { spentCentavos: 300, reason: null },
    ])
  })

  it('keeps a covered NET month when the earlier month lacks coverage', async () => {
    const snapshot = snapshotWith([])
    snapshot.budgets[0].basis = 'net_consumption'
    snapshot.dataset.coverage = [
      {
        account_id: 'bank',
        source_namespace: 'bank',
        period_start: '2026-01-01',
        period_end: '2026-01-20',
        status: 'verified',
      },
    ]
    snapshot.dataset.classifications = [
      {
        id: 'purchase',
        transaction_id: 'expense',
        split_id: null,
        role: 'purchase',
        referenced_purchase_id: null,
      },
    ]
    snapshotRead.mockResolvedValue(snapshot)
    const result = await readBudgetMonthlySpending(snapshot.budgets[0], {
      through: '2026-01-20',
      months: 2,
    })
    expect(result.months.map((entry) => entry.spentCentavos)).toEqual([null, 25000])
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

    expect(result.months).toMatchObject([
      { month: '2026-01-01', spentCentavos: 25000, limitCentavos: 100000 },
      { month: '2026-02-01', spentCentavos: null, limitCentavos: 100000, reason: 'incomplete' },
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

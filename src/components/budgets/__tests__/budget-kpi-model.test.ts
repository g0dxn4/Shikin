import { describe, expect, it } from 'vitest'
import { budgetKpiModel } from '@/components/budgets/budget-kpi-model'
import { budgetFixture } from './budget-fixture'

const food = budgetFixture()
// Overlaps Food on the same transaction and adds one of its own: same currency, period, window.
const dining = budgetFixture({
  id: 'dining',
  name: 'Dining plan',
  amount: 50000,
  limitCentavos: 50000,
  spent: 40000,
  knownSpent: 40000,
  remaining: 10000,
  percentUsed: 80,
  allocations: [
    { id: 'expense', date: '2026-01-10', centavos: 25000 },
    { id: 'dinner', date: '2026-01-15', centavos: 15000 },
  ],
})
const rent = budgetFixture({
  id: 'rent',
  name: 'Rent plan',
  currency: 'EUR',
  amount: 80000,
  limitCentavos: 80000,
  spent: 90000,
  knownSpent: 90000,
  remaining: -10000,
  percentUsed: 113,
  allocations: [{ id: 'rent', date: '2026-01-02', centavos: 90000 }],
})

describe('budget KPI model', () => {
  it('totals one plan per currency with its Left, limit and even-pace guide', () => {
    const model = budgetKpiModel([food], 'USD')
    expect(model.spent).toEqual({
      status: 'amounts',
      amounts: [{ currency: 'USD', centavos: 25000 }],
    })
    expect(model.left).toEqual({
      status: 'amounts',
      amounts: [{ currency: 'USD', centavos: 75000 }],
    })
    expect(model.limits).toEqual([{ currency: 'USD', centavos: 100000 }])
    expect(model.over).toMatchObject({ status: 'count', n: 0 })
    expect(model.series.status).toBe('ready')
    expect(model.series.window).toEqual({ start: '2026-01-01', end: '2026-01-20' })
    expect(model.series.byCurrency).toEqual([
      {
        currency: 'USD',
        points: [{ date: '2026-01-10', value: 25000 }],
        guide: [
          { date: '2026-01-01', value: 3226 },
          { date: '2026-01-20', value: 64516 },
        ],
      },
    ])
    expect(model.planPeriodEnd).toBe('2026-01-31')
  })

  it('unions overlapping plans once and drops the aggregate Left and guide', () => {
    const model = budgetKpiModel([food, dining], 'USD')
    // 25000 shared + 15000 dining only: never 65000.
    expect(model.spent).toEqual({
      status: 'amounts',
      amounts: [{ currency: 'USD', centavos: 40000 }],
    })
    expect(model.left).toBeNull()
    expect(model.limits).toBeNull()
    expect(model.series.byCurrency).toEqual([
      {
        currency: 'USD',
        points: [
          { date: '2026-01-10', value: 25000 },
          { date: '2026-01-15', value: 15000 },
        ],
      },
    ])
  })

  it('keeps currencies apart, main currency first, and counts over plans', () => {
    const model = budgetKpiModel([rent, food], 'USD')
    expect(model.spent).toEqual({
      status: 'amounts',
      amounts: [
        { currency: 'USD', centavos: 25000 },
        { currency: 'EUR', centavos: 90000 },
      ],
    })
    expect(model.left).toEqual({
      status: 'amounts',
      amounts: [
        { currency: 'USD', centavos: 75000 },
        { currency: 'EUR', centavos: -10000 },
      ],
    })
    expect(model.over).toMatchObject({ status: 'count', n: 1 })
    expect(model.over.status === 'count' && model.over.plans.map((plan) => plan.id)).toEqual([
      'rent',
    ])
  })

  it('lists a currency with several periods without a total', () => {
    const yearly = budgetFixture({
      id: 'yearly',
      period: 'yearly',
      window: { start: '2026-01-01', end: '2026-01-20' },
      planPeriod: { start: '2026-01-01', end: '2026-12-31' },
    })
    const model = budgetKpiModel([food, yearly], 'USD')
    expect(model.separate).toEqual(['USD'])
    expect(model.totalled).toEqual([])
    expect(model.spent).toEqual({ status: 'unavailable', reason: 'separate' })
    expect(model.left).toBeNull()
    expect(model.series.status).toBe('unavailable')

    const mixed = budgetKpiModel([food, yearly, rent], 'USD')
    expect(mixed.spent).toEqual({
      status: 'amounts',
      amounts: [{ currency: 'EUR', centavos: 90000 }],
    })
    expect(mixed.separate).toEqual(['USD'])
  })

  it('never turns incomplete or incomparable usage into zero', () => {
    const incomplete = budgetFixture({
      usageComplete: false,
      spent: null,
      remaining: null,
      percentUsed: null,
    })
    const model = budgetKpiModel([incomplete], 'USD')
    expect(model.spent).toEqual({ status: 'incomplete' })
    expect(model.left).toEqual({ status: 'incomplete' })
    expect(model.over).toEqual({ status: 'incomplete' })
    expect(model.series.status).toBe('incomplete')

    const spanning = budgetFixture({
      limitComparable: false,
      limitCentavos: null,
      remaining: null,
      percentUsed: null,
    })
    const range = budgetKpiModel([spanning], 'USD')
    expect(range.spent).toEqual({
      status: 'amounts',
      amounts: [{ currency: 'USD', centavos: 25000 }],
    })
    expect(range.left).toEqual({ status: 'unavailable', reason: 'notComparable' })
    expect(range.limits).toBeNull()
    expect(range.over).toEqual({ status: 'incomplete' })
  })
})

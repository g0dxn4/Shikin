import { describe, expect, it } from 'vitest'
import {
  projectScopedRecurringEstimate,
  recurringEquivalentCentavos,
  subscriptionDailyRateCentavos,
  totalSubscriptionEquivalents,
  type ScopedEstimateDataset,
} from './scoped-estimates.js'

const dataset = (): ScopedEstimateDataset => ({
  accounts: [{ id: 'bank' }],
  categories: [{ id: 'food' }],
  rates: [],
  recurringRules: [
    {
      id: 'rule',
      amount: 10000,
      currency: 'MXN',
      account_id: 'bank',
      category_id: 'food',
      is_active: 1,
      type: 'expense',
      frequency: 'monthly',
      tags: ['business'],
    },
  ],
  subscriptions: [
    {
      id: 'subscription',
      amount: 10000,
      currency: 'MXN',
      account_id: 'bank',
      category_id: 'food',
      is_active: 1,
      billing_cycle: 'monthly',
    },
  ],
})
const project = (data = dataset(), scope: unknown = {}) =>
  projectScopedRecurringEstimate({ dataset: data, scope, currency: 'MXN', asOf: '2026-01-20' })

describe('separate read-only current-definition recurring estimates', () => {
  it('returns separate source subtotals, never a combined amount with unknown overlap', () => {
    const data = dataset()
    const before = JSON.stringify(data)
    const result = project(data)
    expect(result).toMatchObject({
      basis: 'recurring_estimate',
      combinedMonthlyCentavos: null,
      combinedYearlyCentavos: null,
      combinedComplete: false,
      combinedReason: 'cross_source_overlap_unknown',
      recurringRules: { complete: true, monthlyCentavos: 10000, yearlyCentavos: 120000 },
      subscriptions: { complete: true, monthlyCentavos: 10000, yearlyCentavos: 120000 },
    })
    expect(JSON.stringify(data)).toBe(before)
  })
  it('uses persisted rule currency, not the account denomination', () => {
    const data = dataset()
    const result = project({
      ...data,
      recurringRules: [{ ...data.recurringRules[0]!, currency: 'USD' }],
    })
    expect(result.recurringRules).toMatchObject({
      complete: false,
      monthlyCentavos: null,
      known: { monthlyCentavos: 0 },
      nativeTotals: [{ currency: 'USD', monthlyCentavos: 10000 }],
    })
    expect(result.subscriptions.complete).toBe(true)
  })
  it('keeps missing persisted currency unresolved without inheriting the account or summing unknown denominations', () => {
    const data = dataset()
    const result = project({
      ...data,
      recurringRules: [{ ...data.recurringRules[0]!, currency: null }],
    })
    expect(result.recurringRules).toMatchObject({
      complete: false,
      monthlyCentavos: null,
      nativeTotals: [],
      allocations: [{ currency: null, nativeAmountCentavos: 10000 }],
    })
  })
  it('selects only active expense rules and active subscriptions', () => {
    const data = dataset()
    const result = project({
      ...data,
      recurringRules: [
        data.recurringRules[0]!,
        { ...data.recurringRules[0]!, id: 'income', type: 'income' },
        { ...data.recurringRules[0]!, id: 'inactive', is_active: 0 },
      ],
      subscriptions: [
        data.subscriptions[0]!,
        { ...data.subscriptions[0]!, id: 'inactive', is_active: 0 },
      ],
    })
    expect(result.recurringRules.allocations.map((row) => row.id)).toEqual(['rule'])
    expect(result.subscriptions.allocations.map((row) => row.id)).toEqual(['subscription'])
  })
  it('does not fabricate complete subscription selection under include OR exclude tags', () => {
    for (const scope of [{ tags: ['business'] }, { excludeTags: ['personal'] }]) {
      const result = project(dataset(), scope)
      expect(result.recurringRules.complete).toBe(true)
      expect(result.subscriptions).toMatchObject({
        complete: false,
        monthlyCentavos: null,
        issues: [{ code: 'unsupported_subscription_tags', id: null }],
        known: { monthlyCentavos: 0 },
      })
    }
  })
  it('explicitly discloses unsupported subscription tags even in an empty captured source', () => {
    expect(
      project({ ...dataset(), subscriptions: [] }, { tags: ['business'] }).subscriptions
    ).toMatchObject({
      complete: false,
      monthlyCentavos: null,
      issues: [{ code: 'unsupported_subscription_tags' }],
    })
  })
  it('ports existing source frequency policies using exact centavos rather than floating math', () => {
    expect(recurringEquivalentCentavos(100, 'weekly', 'subscription')).toEqual({
      monthlyCentavos: 433,
      yearlyCentavos: 5200,
    })
    expect(recurringEquivalentCentavos(100, 'weekly', 'recurring_rule')).toEqual({
      monthlyCentavos: 435,
      yearlyCentavos: 5214,
    })
    expect(recurringEquivalentCentavos(100, 'biweekly', 'recurring_rule')).toEqual({
      monthlyCentavos: 217,
      yearlyCentavos: 2607,
    })
    expect(recurringEquivalentCentavos(100, 'daily', 'recurring_rule')).toEqual({
      monthlyCentavos: 3000,
      yearlyCentavos: 36000,
    })
    expect(recurringEquivalentCentavos(1, 'quarterly', 'subscription')).toEqual({
      monthlyCentavos: 0,
      yearlyCentavos: 4,
    })
    expect(recurringEquivalentCentavos(Number.MAX_SAFE_INTEGER, 'yearly', 'subscription')).toEqual({
      monthlyCentavos: 750599937895083,
      yearlyCentavos: Number.MAX_SAFE_INTEGER,
    })
    expect(() =>
      recurringEquivalentCentavos(Number.MAX_SAFE_INTEGER, 'weekly', 'subscription')
    ).toThrow('safe integer')
  })
  it.each([
    [3700, 'weekly', 16077, 192918],
    [7400, 'biweekly', 16077, 192918],
    [172750273393471, 'weekly', 750599937894631, 9007199254735578],
    [345500546786971, 'biweekly', 750599937894694, 9007199254736334],
    [120000, 'monthly', 120000, 1440000],
    [-0, 'monthly', 0, 0],
  ] as const)(
    'pins exact rule equivalents for %s centavos / %s',
    (amount, frequency, monthlyCentavos, yearlyCentavos) => {
      expect(recurringEquivalentCentavos(amount, frequency, 'recurring_rule')).toEqual({
        monthlyCentavos,
        yearlyCentavos,
      })
    }
  )
  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid rule amount %s',
    (amount) => {
      expect(() => recurringEquivalentCentavos(amount, 'monthly', 'recurring_rule')).toThrow(
        'Estimate amounts require non-negative safe integer centavos.'
      )
    }
  )
  it('rejects an unsupported rule frequency instead of treating it as monthly', () => {
    expect(() => recurringEquivalentCentavos(100, 'bogus' as 'monthly', 'recurring_rule')).toThrow(
      'Unsupported recurring frequency.'
    )
  })
  it('keeps the yearly overflow guard even when the monthly equivalent would be safe', () => {
    expect(() =>
      recurringEquivalentCentavos(Number.MAX_SAFE_INTEGER, 'monthly', 'recurring_rule')
    ).toThrow('Estimate exceeds safe integer centavos.')
    expect(() =>
      recurringEquivalentCentavos(Number.MAX_SAFE_INTEGER, 'daily', 'recurring_rule')
    ).toThrow('Estimate exceeds safe integer centavos.')
  })
  it.each([
    ['weekly', 1000 / 7],
    ['monthly', 1000 / 30],
    ['quarterly', 1000 / 90],
    ['yearly', 1000 / 365],
  ] as const)('keeps the %s subscription forecast run-rate policy', (cycle, rate) => {
    expect(subscriptionDailyRateCentavos(1000, cycle)).toBe(rate)
  })
  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid subscription amount %s in every subscription rule',
    (amount) => {
      const message = 'Estimate amounts require non-negative safe integer centavos.'
      expect(() => recurringEquivalentCentavos(amount, 'monthly', 'subscription')).toThrow(message)
      expect(() => subscriptionDailyRateCentavos(amount, 'monthly')).toThrow(message)
      expect(() =>
        totalSubscriptionEquivalents([
          { amountCentavos: 1000, cycle: 'monthly' },
          { amountCentavos: amount, cycle: 'monthly' },
        ])
      ).toThrow(message)
    }
  )
  it.each(['bogus', 'daily', 'biweekly', 'toString'])(
    'rejects unknown subscription cycle %s the same way in every subscription rule',
    (cycle) => {
      const unknown = cycle as 'monthly'
      const message = 'Unsupported subscription cycle.'
      expect(() => recurringEquivalentCentavos(1000, unknown, 'subscription')).toThrow(message)
      expect(() => subscriptionDailyRateCentavos(1000, unknown)).toThrow(message)
      expect(() =>
        totalSubscriptionEquivalents([{ amountCentavos: 1000, cycle: unknown }])
      ).toThrow(message)
    }
  )
  it('totals subscriptions as the sum of per-row rounded equivalents (probe P)', () => {
    const rows = (['weekly', 'monthly', 'quarterly', 'yearly'] as const).map((cycle) => ({
      amountCentavos: 1000,
      cycle,
    }))
    const perRow = rows.map((row) =>
      recurringEquivalentCentavos(row.amountCentavos, row.cycle, 'subscription')
    )
    expect(perRow.map((row) => row.monthlyCentavos)).toEqual([4333, 1000, 333, 83])
    expect(perRow.map((row) => row.yearlyCentavos)).toEqual([52000, 12000, 4000, 1000])
    const total = totalSubscriptionEquivalents(rows)
    expect(total).toEqual({
      monthlyCentavos: 5749,
      yearlyCentavos: 69000,
      dailyRateCentavos: 1000 / 7 + 1000 / 30 + 1000 / 90 + 1000 / 365,
    })
    expect(Math.round(total.dailyRateCentavos * 30)).toBe(5701)
  })
  it('totals three quarterly subscriptions as their listed rows, not the exact total (probe Q)', () => {
    expect(
      totalSubscriptionEquivalents(
        Array.from({ length: 3 }, () => ({ amountCentavos: 1000, cycle: 'quarterly' as const }))
      )
    ).toEqual({
      monthlyCentavos: 999,
      yearlyCentavos: 12000,
      dailyRateCentavos: 1000 / 90 + 1000 / 90 + 1000 / 90,
    })
    expect(totalSubscriptionEquivalents([])).toEqual({
      monthlyCentavos: 0,
      yearlyCentavos: 0,
      dailyRateCentavos: 0,
    })
  })
  it('matches the scoped recurring estimate subscription subtotal', () => {
    const data = dataset()
    const subscriptions = (['weekly', 'monthly', 'quarterly', 'yearly'] as const).map(
      (billing_cycle, index) => ({
        ...data.subscriptions[0]!,
        id: `s${index}`,
        amount: 1000,
        billing_cycle,
      })
    )
    const total = totalSubscriptionEquivalents(
      subscriptions.map((row) => ({ amountCentavos: row.amount, cycle: row.billing_cycle }))
    )
    expect(project({ ...data, subscriptions }).subscriptions).toMatchObject({
      complete: true,
      monthlyCentavos: total.monthlyCentavos,
      yearlyCentavos: total.yearlyCentavos,
    })
  })
  it('exposes unresolved scope and limits FX authority to direct manual asOf rates', () => {
    expect(project(dataset(), { categoryIds: ['gone'] }).recurringRules).toMatchObject({
      complete: false,
      monthlyCentavos: null,
      issues: [{ code: 'missing_category' }],
    })
    const data = dataset()
    const result = project({
      ...data,
      recurringRules: [{ ...data.recurringRules[0]!, currency: 'USD' }],
      rates: [
        {
          id: 'dated',
          fromCurrency: 'USD',
          toCurrency: 'MXN',
          rateDecimal: '2',
          effectiveFrom: '2026-01-21',
          supersedesRateId: null,
          createdAt: '2026-01-21',
          sourceNote: null,
        },
      ],
    })
    expect(result.recurringRules.complete).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import type { Budget } from '@/types/database'
import { budgetPeriodTotals } from '../budget-period-totals'
import { projectBudget, type ScopedSnapshot } from '../scoped-report-read'

const window = { asOf: '2026-01-20', timeZone: 'UTC' }
const accounts: ScopedSnapshot['accounts'] = [
  { id: 'euro', name: 'Euro', type: 'checking', currency: 'EUR', account_mode: 'transactional' },
  { id: 'peso', name: 'Peso', type: 'checking', currency: 'MXN', account_mode: 'transactional' },
]
const categories = [
  { id: 'food', name: 'Food', color: null },
  { id: 'travel', name: 'Travel', color: null },
]
const snapshot: ScopedSnapshot = {
  accounts,
  categories,
  mainCurrency: 'MXN',
  budgets: [],
  budgetRevisions: new Map(),
  estimates: { accounts, categories, rates: [], recurringRules: [], subscriptions: [] },
  dataset: {
    accounts,
    categories,
    transactions: [
      {
        id: 'groceries',
        account_id: 'euro',
        category_id: 'food',
        type: 'expense',
        amount: 800,
        currency: 'EUR',
        date: '2026-01-05',
      },
      {
        id: 'train',
        account_id: 'euro',
        category_id: 'travel',
        type: 'expense',
        amount: 400,
        currency: 'EUR',
        date: '2026-01-10',
      },
      {
        id: 'return',
        account_id: 'euro',
        category_id: null,
        type: 'income',
        amount: 250,
        currency: 'EUR',
        date: '2026-01-18',
      },
      {
        id: 'market',
        account_id: 'peso',
        category_id: 'food',
        type: 'expense',
        amount: 1500,
        currency: 'MXN',
        date: '2026-01-12',
      },
    ],
    classifications: [
      {
        id: 'purchase-food',
        transaction_id: 'groceries',
        split_id: null,
        role: 'purchase',
        referenced_purchase_id: null,
      },
      {
        id: 'purchase-train',
        transaction_id: 'train',
        split_id: null,
        role: 'purchase',
        referenced_purchase_id: null,
      },
      {
        id: 'return-food',
        transaction_id: 'return',
        split_id: null,
        role: 'refund',
        referenced_purchase_id: 'purchase-food',
      },
    ],
    coverage: [
      {
        account_id: 'euro',
        source_namespace: 'bank-statement',
        status: 'verified',
        period_start: '2026-01-01',
        period_end: '2026-01-31',
      },
    ],
    splits: [],
    rates: [],
    activePaymentLinks: [],
  },
}

function plan(id: string, overrides: Partial<Budget> = {}, source = snapshot) {
  return projectBudget(
    source,
    {
      id,
      name: id,
      category_id: null,
      amount: 3100,
      currency: 'EUR',
      scope_json: '{"accountIds":["euro"]}',
      period: 'monthly',
      basis: 'gross_cashflow',
      is_active: 1,
      created_at: window.asOf,
      updated_at: window.asOf,
      ...overrides,
    },
    window
  )
}

function pesoPlan() {
  return plan('peso-all', { currency: 'MXN', scope_json: '{"accountIds":["peso"]}' })
}

describe('budget period totals', () => {
  it('unions overlapping EUR plans without combining limits, alongside complete MXN', () => {
    const a = plan('euro-food', { category_id: 'food' })
    const b = plan('euro-all', { amount: 1000 })
    const groups = budgetPeriodTotals([a, b, pesoPlan()])
    expect(groups).toHaveLength(2)
    const eur = groups.find((group) => group.currency === 'EUR')
    expect(eur).toMatchObject({
      spentCentavos: 1200,
      overBudgetCount: 1,
      plans: [
        { id: 'euro-food', spentCentavos: 800, remainingCentavos: 2300 },
        { id: 'euro-all', spentCentavos: 1200, remainingCentavos: -200 },
      ],
    })
    expect(eur).not.toHaveProperty('remainingCentavos')
    expect(eur?.series).toEqual({
      complete: true,
      byCurrency: [
        {
          currency: 'EUR',
          points: [
            { date: '2026-01-05', value: 800 },
            { date: '2026-01-10', value: 400 },
          ],
        },
      ],
    })
    expect(groups.find((group) => group.currency === 'MXN')).toMatchObject({
      spentCentavos: 1500,
      series: { complete: true },
    })
  })

  it('counts both a transaction and an unrelated split with its ID across active plans', () => {
    const source = {
      ...snapshot,
      dataset: {
        ...snapshot.dataset,
        splits: [
          { id: 'groceries', transaction_id: 'train', category_id: 'travel', amount: 300 },
          { id: 'seat', transaction_id: 'train', category_id: 'travel', amount: 100 },
        ],
      },
    }
    const groups = budgetPeriodTotals([
      plan('food', { category_id: 'food' }, source),
      plan('travel', { category_id: 'travel' }, source),
    ])
    expect(groups).toMatchObject([
      {
        spentCentavos: 1200,
        plans: [{ spentCentavos: 800 }, { spentCentavos: 400 }],
        series: {
          complete: true,
          byCurrency: [
            {
              currency: 'EUR',
              points: [
                { date: '2026-01-05', value: 800 },
                { date: '2026-01-10', value: 400 },
              ],
            },
          ],
        },
      },
    ])
  })

  it('unions complete NET usage including a shared refund, separately from gross', () => {
    const groups = budgetPeriodTotals([
      plan('net-food', { category_id: 'food', basis: 'net_consumption' }),
      plan('net-all', { basis: 'net_consumption' }),
      plan('gross-all'),
    ])
    expect(groups).toHaveLength(2)
    expect(groups.find((group) => group.basis === 'net_consumption')).toMatchObject({
      currency: 'EUR',
      spentCentavos: 950,
      plans: [{ spentCentavos: 550 }, { spentCentavos: 950 }],
      series: {
        complete: true,
        byCurrency: [
          {
            currency: 'EUR',
            points: [
              { date: '2026-01-05', value: 800 },
              { date: '2026-01-10', value: 400 },
              { date: '2026-01-18', value: -250 },
            ],
          },
        ],
      },
    })
    expect(groups.find((group) => group.basis === 'gross_cashflow')).toMatchObject({
      currency: 'EUR',
      spentCentavos: 1200,
    })
  })

  it('exposes exact Left and even pace for a single plan', () => {
    const [group] = budgetPeriodTotals([pesoPlan()])
    const guide = [
      { date: '2026-01-01', value: 100 },
      { date: '2026-01-20', value: 2000 },
    ]
    expect(group.plans).toEqual([
      {
        id: 'peso-all',
        limitCentavos: 3100,
        spentCentavos: 1500,
        remainingCentavos: 1600,
        overBudget: false,
        guide,
      },
    ])
    expect(group.series).toEqual({
      complete: true,
      byCurrency: [{ currency: 'MXN', points: [{ date: '2026-01-12', value: 1500 }], guide }],
    })
  })
})

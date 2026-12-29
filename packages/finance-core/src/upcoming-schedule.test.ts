import { describe, expect, it } from 'vitest'
import {
  estimateMonthlyCost,
  projectRuleDates,
  projectUpcomingRules,
  reconcileUpcomingSchedule,
  sumUpcomingByCurrency,
  type UpcomingLinkedTransactionRow,
  type UpcomingRule,
  type UpcomingStatementRow,
} from './upcoming-schedule.js'

const bill: UpcomingRule = {
  id: 'bill',
  account_id: 'a',
  account_is_archived: 0,
  description: 'Daily pass',
  active: 1,
  type: 'expense',
  amount: 100,
  currency: ' usd ',
  next_date: '2024-02-28',
  end_date: null,
  frequency: 'daily',
}

describe('recurring calendar windows', () => {
  it.each([
    ['daily', 1],
    ['weekly', 7],
    ['biweekly', 14],
  ] as const)('matches a day-by-day %s recount across leap day and year end', (frequency, days) => {
    const rule = { ...bill, frequency, next_date: '2023-12-17', end_date: '2024-03-11' }
    const dates: string[] = []
    const cursor = new Date(rule.next_date)
    const end = new Date(rule.end_date)
    for (let day = 0; cursor <= end; day++) {
      if (day % days === 0) dates.push(cursor.toISOString().slice(0, 10))
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    }
    for (const from of ['2023-12-01', '2023-12-31', '2024-02-29', '2024-03-11', '2024-03-12']) {
      expect(projectRuleDates(rule, '2024-04-01', from)).toEqual({
        dates: dates.filter((date) => date >= from),
        unresolved: false,
      })
    }
  })

  it('recovers a quarterly fixed day after February and clips at the inclusive report end', () => {
    const rule = {
      ...bill,
      frequency: 'quarterly',
      next_date: '2023-11-30',
      anchor_kind: 'fixed_day',
      anchor_day: 30,
    } as const
    expect(projectRuleDates(rule, '2024-05-30', '2024-01-01')).toEqual({
      dates: ['2024-02-29', '2024-05-30'],
      unresolved: false,
    })
    const end = { ...rule, anchor_kind: 'end_of_month', anchor_day: null }
    expect(projectRuleDates(end, '2024-05-30').dates).toEqual(['2023-11-30', '2024-02-29'])
  })

  it.each([
    { anchor_kind: 'fixed_day', anchor_day: null },
    { anchor_kind: 'fixed_day', anchor_day: 0 },
    { anchor_kind: 'invalid', anchor_day: 15 },
  ])('never treats an invalid explicit anchor as a legacy schedule (%j)', (anchor) => {
    const rule = { ...bill, ...anchor, frequency: 'monthly', next_date: '2024-01-15' } as const
    expect(projectRuleDates(rule, '2024-02-29', '2024-02-01')).toEqual({
      dates: [],
      unresolved: true,
    })
    expect(
      projectRuleDates({ ...rule, anchor_kind: null, anchor_day: null }, '2024-02-29')
    ).toEqual({
      dates: ['2024-01-15', '2024-02-15'],
      unresolved: false,
    })
  })

  it('flags a legacy anchor only once the earliest possible next date matters', () => {
    const rule = { ...bill, frequency: 'monthly' } as const
    expect(projectRuleDates(rule, '2024-03-27')).toEqual({
      dates: [bill.next_date],
      unresolved: false,
    })
    const incomplete = { dates: [], unresolved: true }
    expect(projectRuleDates(rule, '2024-03-28', '2024-03-01')).toEqual(incomplete)
    const invalid = { ...rule, end_date: '2024-02-30' }
    expect(projectRuleDates(invalid, '2024-03-01')).toEqual(incomplete)
  })
})

const from = '2024-03-01'
const to = '2024-03-02'
const card: UpcomingStatementRow = {
  id: 'card',
  account_id: 'b',
  account_name: 'Card',
  currency: 'USD',
  due_date: from,
  statement_balance: 1000,
  unattributed_paid_amount: 200,
  active_linked_amount: 125,
  paid_amount: 325,
  invalid_link_count: 0,
}

it('replaces each occurrence once, keeps overdue pending entries and excludes settled history', () => {
  const projection = projectUpcomingRules(
    [bill, { ...bill, id: 'pay', type: 'income', currency: 'EUR', next_date: to, amount: 500 }],
    from,
    to
  )
  expect(projection.lower).toBe('2024-02-28')
  const paid: UpcomingLinkedTransactionRow = {
    ...bill,
    id: 'paid',
    recurring_rule_id: bill.id,
    date: from,
    status: 'cleared',
  }
  const linked: UpcomingLinkedTransactionRow[] = [
    { ...paid, id: 'past', date: '2024-02-28' },
    { ...paid, id: 'waiting', date: '2024-02-29', status: ' pending ', amount: 150 },
    paid,
    { ...paid, id: 'hold', status: 'pending' },
    { ...paid, id: 'staged', date: to, ledger_treatment: 'staged_no_balance_impact' },
  ]
  for (const peers of [linked, [...linked].reverse()]) {
    const schedule = reconcileUpcomingSchedule(projection, peers, [card], from)
    expect(schedule.unresolved).toBe(false)
    expect(schedule.items.map((item) => [item.id, item.amountCentavos, item.settled])).toEqual([
      ['waiting', 150, false],
      ['card', 675, false],
      ['paid', 100, true],
      ['bill:2024-03-02', 100, false],
      ['pay:2024-03-02', 500, false],
    ])
    expect(sumUpcomingByCurrency(schedule.items.filter((item) => !item.settled))).toEqual({
      due: [{ currency: 'USD', centavos: 925 }],
      expected: [{ currency: 'EUR', centavos: 500 }],
      unknownCurrency: 0,
    })
  }
})

it.each([
  { invalid_link_count: 1 },
  { active_linked_amount: 124 },
  { unattributed_paid_amount: -1, active_linked_amount: 326 },
  { unattributed_paid_amount: 199.5, active_linked_amount: 125.5 },
])('withholds only the affected total for inconsistent card evidence %j', (patch) => {
  const projection = projectUpcomingRules(
    [
      { ...bill, next_date: from },
      { ...bill, next_date: from, id: 'other', currency: 'MXN' },
      { ...bill, next_date: from, id: 'unknown', currency: '???' },
      { ...bill, id: 'missing', account_is_archived: null },
    ],
    from,
    from
  )
  const schedule = reconcileUpcomingSchedule(projection, [], [{ ...card, ...patch }], from)
  expect(schedule.unresolved).toBe(true)
  expect(sumUpcomingByCurrency(schedule.items)).toEqual({
    due: [
      { currency: 'MXN', centavos: 100 },
      { currency: 'USD', centavos: null },
    ],
    expected: [],
    unknownCurrency: 1,
  })
})

it('rounds each monthly equivalent before summing and withholds only unsafe denominations', () => {
  const annual = { ...bill, frequency: 'yearly', amount: 6 } as const
  expect(
    estimateMonthlyCost([
      annual,
      { ...annual, id: 'second' },
      { ...bill, id: 'bad', description: 'Broken', currency: 'EUR', amount: 1.5 },
      { ...bill, id: 'other', currency: 'EUR' },
      { ...bill, id: 'unknown', currency: null },
      { ...bill, id: 'ended', end_date: '2024-02-27' },
      { ...bill, id: 'archived', account_is_archived: 1 },
      { ...bill, id: 'income', type: 'income' },
    ])
  ).toEqual({
    ruleCount: 5,
    totals: [{ currency: 'USD', centavos: 2 }],
    withheldCurrencies: ['EUR'],
    invalidRules: ['Broken'],
    unknownCurrencyRules: ['Daily pass'],
  })
})

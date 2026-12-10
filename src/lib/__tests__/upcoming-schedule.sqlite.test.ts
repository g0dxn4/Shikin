// @vitest-environment node
// First import: it is evaluated before anything that loads the mocked database module.
import {
  addAccount,
  addLink,
  addRule,
  addStatement,
  addTransaction,
  closeUpcomingDatabase,
  databaseAdapter,
  openUpcomingDatabase,
  sqlLog,
  tableCounts,
} from '@/test/upcoming-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { estimateMonthlyCost, sumUpcomingByCurrency, type UpcomingItem } from '@shikin/finance-core'
import { readUpcomingSchedule } from '@/lib/upcoming-schedule'
import { useRecurringStore } from '@/stores/recurring-store'

vi.mock('@/lib/database', () => databaseAdapter)

async function schedule(from: string, to: string) {
  await useRecurringStore.getState().fetch()
  const before = tableCounts()
  sqlLog.length = 0
  // One read: the schedule loads its own rules in the same transaction as their occurrences.
  const result = await readUpcomingSchedule(from, to)
  // Report reads do not materialize or write anything.
  expect(tableCounts()).toEqual(before)
  expect(sqlLog.every((sql) => /^\s*SELECT/i.test(sql))).toBe(true)
  return result
}

const dates = (items: { date: string; ruleId: string | null }[], ruleId: string) =>
  items.filter((item) => item.ruleId === ruleId).map((item) => item.date)

beforeEach(() => {
  openUpcomingDatabase()
  addAccount({ id: 'checking', name: 'Checking', currency: 'USD' })
  useRecurringStore.setState({ rules: [], fetchError: null, isLoading: false })
})

afterEach(() => closeUpcomingDatabase())

describe('readUpcomingSchedule against real SQLite', () => {
  it('loads account state through the rule store and uses only the rule’s stored currency', async () => {
    addAccount({ id: 'archived', name: 'Old bank', is_archived: 1 })
    addRule({ id: 'eur', description: 'Rent', amount: 6500, currency: 'EUR' })
    addRule({ id: 'none', description: 'Unknown', currency: null })
    addRule({ id: 'blank', description: 'Blank', currency: ' ' })
    addRule({ id: 'bad', description: 'Malformed', currency: 'US-D' })
    addRule({ id: 'token', description: 'Token', currency: ' usdt ' })
    addRule({ id: 'gone', description: 'Old gym', account_id: 'archived' })
    addRule({ id: 'orphan', description: 'Orphan', account_id: 'missing' })

    const result = await schedule('2028-02-01', '2028-02-29')
    const byRule = new Map(result.items.map((item) => [item.ruleId, item]))
    expect(useRecurringStore.getState().rules.find((rule) => rule.id === 'gone')).toMatchObject({
      account_is_archived: 1,
    })
    expect(useRecurringStore.getState().rules.find((rule) => rule.id === 'orphan')).toMatchObject({
      account_is_archived: null,
    })
    expect(byRule.get('eur')).toMatchObject({ amountCentavos: 6500, currency: 'EUR' })
    expect(byRule.get('none')?.currency).toBeNull()
    expect(byRule.get('blank')?.currency).toBeNull()
    expect(byRule.get('bad')?.currency).toBeNull()
    expect(byRule.get('token')?.currency).toBe('USDT')
    // Archived accounts are not scheduled; a missing account makes the schedule incomplete.
    expect(byRule.has('gone')).toBe(false)
    expect(byRule.has('orphan')).toBe(false)
    expect(result.unresolved).toBe(true)
  })

  it('honours fixed-day and end-of-month anchors across February and a year boundary', async () => {
    addRule({ id: 'day31', description: 'Day 31', next_date: '2028-01-31', anchor_day: 31 })
    addRule({
      id: 'eom',
      description: 'Month end',
      next_date: '2027-12-31',
      anchor_kind: 'end_of_month',
      anchor_day: null,
    })
    const result = await schedule('2027-12-31', '2028-03-31')
    expect(dates(result.items, 'day31')).toEqual(['2028-01-31', '2028-02-29', '2028-03-31'])
    expect(dates(result.items, 'eom')).toEqual([
      '2027-12-31',
      '2028-01-31',
      '2028-02-29',
      '2028-03-31',
    ])
    expect(result.unresolved).toBe(false)
  })

  it('lists every daily date across a leap month end, ignoring a stored day anchor', async () => {
    addRule({
      id: 'daily',
      description: 'Parking',
      frequency: 'daily',
      next_date: '2028-02-28',
      end_date: '2028-03-02',
      anchor_kind: 'fixed_day',
      anchor_day: 28,
    })
    const result = await schedule('2028-02-28', '2028-03-10')
    expect(dates(result.items, 'daily')).toEqual([
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
      '2028-03-02',
    ])
    expect(result.unresolved).toBe(false)
  })

  it('lists every weekly date through the end date and skips paused and transfer rules', async () => {
    addRule({
      id: 'weekly',
      description: 'Cleaner',
      frequency: 'weekly',
      next_date: '2028-02-01',
      end_date: '2028-02-15',
    })
    addRule({ id: 'paused', description: 'Paused', active: 0 })
    addRule({ id: 'transfer', description: 'Savings', type: 'transfer', to_account_id: 'checking' })
    const result = await schedule('2028-02-01', '2028-03-01')
    expect(dates(result.items, 'weekly')).toEqual(['2028-02-01', '2028-02-08', '2028-02-15'])
    expect(result.items.map((item) => item.ruleId)).toEqual(['weekly', 'weekly', 'weekly'])
  })

  it('marks an ambiguous legacy date unresolved only when it could fall inside the window', async () => {
    addRule({
      id: 'legacy',
      description: 'Legacy',
      next_date: '2028-01-30',
      anchor_kind: null,
      anchor_day: null,
    })
    const inside = await schedule('2028-01-30', '2028-03-01')
    expect(dates(inside.items, 'legacy')).toEqual(['2028-01-30'])
    expect(inside.unresolved).toBe(true)

    const outside = await schedule('2028-01-30', '2028-02-15')
    expect(outside.unresolved).toBe(false)
  })

  it('warns about an impossible stored end date instead of projecting through it', async () => {
    addRule({
      id: 'legacy',
      description: 'Legacy',
      frequency: 'daily',
      end_date: '2028-02-30',
    })
    expect(await schedule('2028-02-01', '2028-02-02')).toEqual({
      items: [],
      unresolved: true,
    })
  })

  it('marks the daily occurrence limit incomplete only when an eligible date remains', async () => {
    addRule({
      id: 'old-daily',
      description: 'Old daily bill',
      frequency: 'daily',
      next_date: '1900-01-01',
      end_date: '2009-07-08',
      anchor_kind: null,
      anchor_day: null,
    })
    const exact = await schedule('2009-07-07', '2009-07-07')
    expect(exact.unresolved).toBe(false)
    expect(exact.items[exact.items.length - 1]?.date).toBe('2009-07-07')
    const capped = await schedule('2009-07-07', '2009-07-10')
    expect(capped.unresolved).toBe(true)
    expect(capped.items[capped.items.length - 1]?.date).toBe('2009-07-07')
  })

  it('reconciles recorded occurrences by rule and date', async () => {
    addRule({ id: 'posted', description: 'Posted', next_date: '2028-02-03' })
    addRule({ id: 'blank', description: 'Blank status', next_date: '2028-02-04' })
    addRule({ id: 'cleared', description: 'Cleared', next_date: '2028-02-05' })
    addRule({ id: 'pending', description: 'Pending', next_date: '2028-02-06' })
    addRule({ id: 'staged', description: 'Staged', next_date: '2028-02-07' })
    addRule({ id: 'excluded', description: 'Excluded', next_date: '2028-02-08' })
    addRule({ id: 'otherday', description: 'Other day', next_date: '2028-02-09' })
    addTransaction({ id: 'tx-posted', recurring_rule_id: 'posted', date: '2028-02-03' })
    addTransaction({ id: 'tx-blank', recurring_rule_id: 'blank', date: '2028-02-04', status: '' })
    addTransaction({
      id: 'tx-cleared',
      recurring_rule_id: 'cleared',
      date: '2028-02-05',
      status: 'cleared',
    })
    addTransaction({
      id: 'tx-pending',
      recurring_rule_id: 'pending',
      date: '2028-02-06',
      status: 'pending',
      amount: 1234,
      currency: 'EUR',
    })
    addTransaction({
      id: 'tx-staged',
      recurring_rule_id: 'staged',
      date: '2028-02-07',
      ledger_treatment: 'staged_no_balance_impact',
    })
    addTransaction({
      id: 'tx-excluded',
      recurring_rule_id: 'excluded',
      date: '2028-02-08',
      reporting_treatment: 'exclude_from_cashflow',
    })
    // A record on another date does not settle this occurrence.
    addTransaction({ id: 'tx-otherday', recurring_rule_id: 'otherday', date: '2028-03-09' })

    const result = await schedule('2028-02-01', '2028-02-29')
    const byRule = new Map(result.items.map((item) => [item.ruleId, item]))
    for (const id of ['posted', 'blank', 'cleared'])
      expect(byRule.get(id)).toMatchObject({ id: `tx-${id}`, source: 'transaction', settled: true })
    expect(byRule.get('pending')).toMatchObject({
      id: 'tx-pending',
      source: 'transaction',
      settled: false,
      amountCentavos: 1234,
      currency: 'EUR',
    })
    for (const id of ['staged', 'excluded', 'otherday'])
      expect(byRule.get(id)).toMatchObject({ source: 'projection', settled: false })
  })

  it('keeps old unpaid occurrences as overdue and never treats age as payment', async () => {
    addRule({ id: 'late', description: 'Late', frequency: 'weekly', next_date: '2028-01-18' })
    addTransaction({ id: 'tx-late', recurring_rule_id: 'late', date: '2028-01-25' })
    const result = await schedule('2028-02-01', '2028-02-10')
    expect(result.items.filter((item) => item.ruleId === 'late')).toEqual([
      expect.objectContaining({ date: '2028-01-18', settled: false, source: 'projection' }),
      expect.objectContaining({ date: '2028-02-01', settled: false }),
      expect.objectContaining({ date: '2028-02-08', settled: false }),
    ])
  })

  it('keeps an older pending bill after the rule advances unless a settled peer exists', async () => {
    addRule({ id: 'advanced', description: 'Advanced', next_date: '2028-03-01' })
    addRule({ id: 'inactive', description: 'Inactive', active: 0 })
    addTransaction({
      id: 'still-due',
      recurring_rule_id: 'advanced',
      date: '2028-02-01',
      status: '\u00a0Pending\t',
    })
    addTransaction({
      id: 'no-longer-due',
      recurring_rule_id: 'advanced',
      date: '2028-01-01',
      status: 'pending',
    })
    addTransaction({
      id: 'settled-peer',
      recurring_rule_id: 'advanced',
      date: '2028-01-01',
      status: 'cleared',
    })
    addTransaction({
      id: 'staged-peer',
      recurring_rule_id: 'advanced',
      date: '2028-02-01',
      ledger_treatment: 'staged_no_balance_impact',
    })
    addTransaction({
      id: 'inactive-pending',
      recurring_rule_id: 'inactive',
      date: '2028-02-01',
      status: 'pending',
    })
    const result = await schedule('2028-02-02', '2028-03-01')
    expect(result.items).toMatchObject([
      { id: 'still-due', date: '2028-02-01', source: 'transaction', settled: false },
      { id: 'advanced:2028-03-01', date: '2028-03-01', source: 'projection', settled: false },
    ])
  })

  it('schedules income with its own kind and sorts by date then id', async () => {
    addRule({ id: 'salary', description: 'Salary', type: 'income', next_date: '2028-02-02' })
    addRule({ id: 'b-rent', description: 'Rent', next_date: '2028-02-02' })
    addRule({ id: 'a-gym', description: 'Gym', next_date: '2028-02-02' })
    const result = await schedule('2028-02-01', '2028-02-10')
    expect(result.items.map((item) => [item.ruleId, item.kind])).toEqual([
      ['a-gym', 'expense'],
      ['b-rent', 'expense'],
      ['salary', 'income'],
    ])
  })

  it('includes recorded card statements with remaining balances from active links only', async () => {
    addAccount({ id: 'card', name: 'Visa', type: 'credit_card' })
    addAccount({ id: 'old-card', name: 'Old card', type: 'credit_card', is_archived: 1 })
    addStatement({
      id: 'partial',
      account_id: 'card',
      due_date: '2028-02-12',
      statement_balance: 50000,
      paid_amount: 20000,
      unattributed_paid_amount: 5000,
      status: 'partial',
    })
    addLink({ id: 'active', statement_id: 'partial', amount: 15000 })
    addLink({ id: 'voided', statement_id: 'partial', amount: 9999, voided_at: '2028-01-01' })
    addStatement({
      id: 'mismatch',
      account_id: 'card',
      due_date: '2028-01-20',
      statement_balance: 40000,
      paid_amount: 20000,
      status: 'overdue',
    })
    addLink({ id: 'short', statement_id: 'mismatch', amount: 15000 })
    addStatement({
      id: 'covered',
      account_id: 'card',
      due_date: '2028-02-14',
      statement_balance: 1000,
      paid_amount: 1000,
      unattributed_paid_amount: 1000,
    })
    addStatement({ id: 'paid', account_id: 'card', due_date: '2028-02-15', status: 'paid' })
    addStatement({ id: 'later', account_id: 'card', due_date: '2028-03-15', statement_balance: 1 })
    addStatement({
      id: 'archived',
      account_id: 'old-card',
      due_date: '2028-02-15',
      statement_balance: 1,
    })

    const result = await schedule('2028-02-01', '2028-02-29')
    expect(result.items).toEqual([
      expect.objectContaining({
        id: 'mismatch',
        kind: 'statement',
        date: '2028-01-20',
        amountCentavos: null,
      }),
      expect.objectContaining({
        id: 'partial',
        kind: 'statement',
        source: 'statement',
        description: 'Visa',
        amountCentavos: 30000,
        currency: 'USD',
        settled: false,
      }),
    ])
  })
})

describe('sumUpcomingByCurrency', () => {
  const item = (
    id: string,
    kind: UpcomingItem['kind'],
    amountCentavos: number | null,
    currency: string | null
  ): UpcomingItem => ({
    id,
    ruleId: null,
    accountId: 'checking',
    description: id,
    date: '2028-02-01',
    kind,
    source: 'projection',
    settled: false,
    amountCentavos,
    currency,
  })

  it('keeps due and expected totals per native currency and withholds unknowns', () => {
    expect(
      sumUpcomingByCurrency([
        item('rent', 'expense', 120000, 'MXN'),
        item('card', 'statement', 30000, 'MXN'),
        item('netflix', 'expense', 1599, 'USD'),
        item('mystery', 'expense', null, 'EUR'),
        item('gym', 'expense', 5000, 'EUR'),
        item('salary', 'income', 500000, 'MXN'),
        item('huge', 'income', Number.MAX_SAFE_INTEGER, 'USD'),
        item('bonus', 'income', 1, 'USD'),
        item('token', 'expense', 100, null),
      ])
    ).toEqual({
      due: [
        { currency: 'EUR', centavos: null },
        { currency: 'MXN', centavos: 150000 },
        { currency: 'USD', centavos: 1599 },
      ],
      expected: [
        { currency: 'MXN', centavos: 500000 },
        { currency: 'USD', centavos: null },
      ],
      unknownCurrency: 1,
    })
  })
})

describe('estimateMonthlyCost', () => {
  it('keeps exact per-currency totals for active, unended expense rules only', async () => {
    addAccount({ id: 'archived', name: 'Old', is_archived: 1 })
    addRule({ id: 'weekly', description: 'Weekly', frequency: 'weekly', amount: 3700 })
    addRule({ id: 'eur', description: 'Rent', amount: 120000, currency: 'EUR' })
    addRule({ id: 'income', description: 'Salary', type: 'income', amount: 999999 })
    addRule({ id: 'paused', description: 'Paused', active: 0, amount: 5000 })
    addRule({ id: 'archived', description: 'Archived', account_id: 'archived', amount: 5000 })
    addRule({ id: 'ended', description: 'Ended', end_date: '2028-01-01', amount: 5000 })
    addRule({ id: 'unknown', description: 'No currency', currency: null, amount: 5000 })
    addRule({ id: 'bogus', description: 'Bogus', frequency: 'bogus', currency: 'MXN' })
    await useRecurringStore.getState().fetch()
    expect(estimateMonthlyCost(useRecurringStore.getState().rules)).toEqual({
      totals: [
        { currency: 'EUR', centavos: 120000 },
        { currency: 'USD', centavos: 16077 },
      ],
      withheldCurrencies: ['MXN'],
      invalidRules: ['Bogus'],
      unknownCurrencyRules: ['No currency'],
      ruleCount: 4,
    })
  })

  it.each([
    ['weekly', 3700, 16077],
    ['biweekly', 7400, 16077],
    ['weekly', 172750273393471, 750599937894631],
    ['biweekly', 345500546786971, 750599937894694],
    ['monthly', 120000, 120000],
    ['daily', 100, 3000],
    ['quarterly', 100, 33],
    ['yearly', 100, 8],
    ['monthly', -0, 0],
  ])('rounds %s %d to exactly %d a month', async (frequency, amount, monthly) => {
    addRule({ id: 'rule', description: 'Rule', frequency, amount })
    await useRecurringStore.getState().fetch()
    expect(estimateMonthlyCost(useRecurringStore.getState().rules).totals).toEqual([
      { currency: 'USD', centavos: monthly },
    ])
  })

  it.each([
    ['bogus', 100],
    ['', 100],
    [null, 100],
    ['toString', 100],
    ['constructor', 100],
    ['__proto__', 100],
    ['monthly', -100],
    ['monthly', 1.5],
    ['monthly', Number.NaN],
    ['monthly', Number.POSITIVE_INFINITY],
    ['monthly', 2 ** 53],
  ])('withholds the total for frequency %s with amount %d', async (frequency, amount) => {
    addRule({ id: 'good', description: 'Good', amount: 100 })
    addRule({ id: 'bad', description: 'Bad', frequency, amount })
    await useRecurringStore.getState().fetch()
    expect(estimateMonthlyCost(useRecurringStore.getState().rules)).toMatchObject({
      totals: [],
      withheldCurrencies: ['USD'],
      invalidRules: ['Bad'],
    })
  })

  it('does not let one unsafe currency total hide another currency', async () => {
    // Each rule is a valid exact figure; only their MXN sum passes the safe-integer limit.
    for (let index = 0; index < 13; index++)
      addRule({ id: `huge-${index}`, description: 'Huge', amount: 700e12, currency: 'MXN' })
    addRule({ id: 'c', description: 'Rent', amount: 120000, currency: 'EUR' })
    await useRecurringStore.getState().fetch()
    expect(estimateMonthlyCost(useRecurringStore.getState().rules)).toMatchObject({
      totals: [{ currency: 'EUR', centavos: 120000 }],
      withheldCurrencies: ['MXN'],
      invalidRules: [],
    })
  })
})

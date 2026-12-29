// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from '../backend-foundation-test-schema.js'

const holder = vi.hoisted(() => ({ db: null as unknown as Database.Database }))

vi.mock('../database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    holder.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => ({
    rowsAffected: holder.db.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  }),
  transaction: (fn: () => unknown) => holder.db.transaction(fn).immediate(),
}))

import { recurringTools } from './recurring.js'

const call = (name: string, input: Record<string, unknown>) => {
  const tool = recurringTools.find((item) => item.name === name)!
  return tool.execute(tool.schema.parse(input))
}

const ruleRow = () =>
  holder.db.prepare('SELECT * FROM recurring_rules WHERE id = ?').get('rule-1') as Record<
    string,
    unknown
  >

beforeEach(() => {
  holder.db = new Database(':memory:')
  holder.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(holder.db)
  holder.db.exec(`
    INSERT INTO accounts (id, name, type, currency, balance)
    VALUES ('a', 'Checking', 'checking', 'USD', 0);
    INSERT INTO subcategories (id, category_id, name)
    VALUES ('rent-sub', '01HOUSING00000000000000000', 'Rent');
    INSERT INTO recurring_rules (
      id, description, amount, currency, type, frequency, next_date, end_date,
      account_id, category_id, subcategory_id, notes, active, anchor_kind, anchor_day
    ) VALUES (
      'rule-1', 'Rent', 150000, 'USD', 'expense', 'monthly', '2026-04-01', '2027-12-31',
      'a', '01HOUSING00000000000000000', 'rent-sub', 'keep notes', 1, 'fixed_day', 1
    );
    INSERT INTO transactions (id, account_id, type, amount, currency, description, date, recurring_rule_id)
    VALUES ('tx-old', 'a', 'expense', 150000, 'USD', 'Rent', '2026-03-01', 'rule-1');
  `)
})

afterEach(() => holder.db.close())

const manage = (input: Record<string, unknown>) => call('manage-recurring-transaction', input)
const createInput = {
  action: 'create',
  description: 'Daily bill',
  amount: 10,
  type: 'expense',
  frequency: 'daily',
  nextDate: '2026-11-08',
  accountId: 'a',
}

describe('recurring rule write eligibility', () => {
  it.each([true, false])(
    'rejects unsafe centavos on create and update without writes (dryRun %s)',
    async (dryRun) => {
      const amount = 90071992547409.92
      const before = holder.db.serialize()
      expect(await manage({ ...createInput, amount, dryRun })).toMatchObject({
        success: false,
        reason: 'unsafe_amount',
      })
      expect(holder.db.serialize().equals(before)).toBe(true)
      expect(await manage({ action: 'update', ruleId: 'rule-1', amount, dryRun })).toMatchObject({
        success: false,
        reason: 'unsafe_amount',
      })
      expect(holder.db.serialize().equals(before)).toBe(true)
    }
  )

  it('allows pausing and repairing a bad amount but refuses to reactivate it unchanged', async () => {
    holder.db.exec('UPDATE recurring_rules SET amount = 9007199254740992')
    const toggle = { action: 'toggle', ruleId: 'rule-1' }
    expect(await manage(toggle)).toMatchObject({ success: true })
    expect(ruleRow().active).toBe(0)
    const paused = holder.db.serialize()
    for (const dryRun of [true, false]) {
      expect(await manage({ ...toggle, dryRun })).toMatchObject({
        success: false,
        reason: 'unsafe_amount',
      })
      expect(holder.db.serialize().equals(paused)).toBe(true)
    }
    expect(await manage({ action: 'update', ruleId: 'rule-1', amount: 1.25 })).toMatchObject({
      success: true,
    })
    expect(await manage(toggle)).toMatchObject({ success: true })
    expect(ruleRow()).toMatchObject({ active: 1, amount: 125 })
  })

  it('rejects impossible billing dates on creation and update', async () => {
    const before = ruleRow()
    expect(await manage({ ...createInput, nextDate: '2026-02-31' })).toMatchObject({
      success: false,
      message: expect.stringMatching(/calendar date/),
    })
    expect(
      await manage({ action: 'update', ruleId: 'rule-1', nextDate: '2026-02-31' })
    ).toMatchObject({ success: false })
    expect(holder.db.prepare('SELECT id FROM recurring_rules').all()).toEqual([{ id: 'rule-1' }])
    expect(ruleRow()).toEqual(before)
  })

  it('rejects creating, moving and resuming rules on snapshot-only accounts, including dry runs', async () => {
    holder.db.exec(`INSERT INTO accounts (id, name, type, currency, account_mode)
      VALUES ('snapshot', 'Portfolio', 'investment', 'USD', 'snapshot_only');
      DELETE FROM transactions`)
    const before = ruleRow()
    for (const input of [
      { ...createInput, accountId: 'snapshot' },
      { action: 'update', ruleId: 'rule-1', accountId: 'snapshot', dryRun: true },
      { action: 'update', ruleId: 'rule-1', accountId: 'snapshot' },
    ]) {
      expect(await manage(input)).toMatchObject({
        success: false,
        message: expect.stringMatching(/snapshot-only/),
      })
    }
    expect(ruleRow()).toEqual(before)
    holder.db.exec("UPDATE recurring_rules SET active = 0, account_id = 'snapshot'")
    expect(await manage({ action: 'toggle', ruleId: 'rule-1' })).toMatchObject({
      success: false,
      message: expect.stringMatching(/snapshot-only/),
    })
    expect(ruleRow().active).toBe(0)
  })

  it('checks the final category direction on create and on a type-only update', async () => {
    holder.db.exec('DELETE FROM transactions')
    expect(await manage({ ...createInput, category: 'Salary' })).toMatchObject({
      success: false,
      message: expect.stringMatching(/Category direction/),
    })
    expect(await manage({ action: 'update', ruleId: 'rule-1', type: 'income' })).toMatchObject({
      success: false,
      message: expect.stringMatching(/Category direction/),
    })
    expect(ruleRow()).toMatchObject({ type: 'expense', category_id: '01HOUSING00000000000000000' })
  })

  it('preserves the 31st when the February cursor and monthly frequency are re-saved unchanged', async () => {
    holder.db.exec("UPDATE recurring_rules SET next_date = '2026-02-28', anchor_day = 31")
    expect(
      await manage({
        action: 'update',
        ruleId: 'rule-1',
        frequency: 'monthly',
        nextDate: '2026-02-28',
        anchorKind: 'fixed_day',
      })
    ).toMatchObject({ success: true })
    expect(ruleRow()).toMatchObject({ anchor_kind: 'fixed_day', anchor_day: 31 })
  })

  it('does not match today’s explicitly linked payment to tomorrow’s daily bill', async () => {
    holder.db.exec(`UPDATE recurring_rules SET frequency = 'daily', next_date = '2026-11-09';
      UPDATE transactions SET date = '2026-11-08', status = 'posted'`)
    const result = await call('get-recurring-expected-vs-paid', {
      startDate: '2026-11-09',
      endDate: '2026-11-09',
      asOfDate: '2026-11-08',
    })
    expect(result).toMatchObject({
      expected: [{ dueDate: '2026-11-09', status: 'unpaid', paid: false }],
    })
  })
})

describe('manage-recurring-transaction nullable maintenance', () => {
  it('omits endDate, notes, and category without changing schedule, subcategory, or generated transactions', async () => {
    const beforeTx = holder.db.prepare('SELECT * FROM transactions WHERE id = ?').get('tx-old')
    const result = await call('manage-recurring-transaction', {
      action: 'update',
      ruleId: 'rule-1',
      description: 'Monthly rent',
    })
    expect(result).toMatchObject({ success: true })
    expect(ruleRow()).toMatchObject({
      description: 'Monthly rent',
      end_date: '2027-12-31',
      notes: 'keep notes',
      category_id: '01HOUSING00000000000000000',
      subcategory_id: 'rent-sub',
      next_date: '2026-04-01',
      anchor_kind: 'fixed_day',
      anchor_day: 1,
      amount: 150000,
    })
    expect(holder.db.prepare('SELECT * FROM transactions WHERE id = ?').get('tx-old')).toEqual(
      beforeTx
    )
  })

  it('sets endDate, notes, and a matching category while preserving a valid subcategory', async () => {
    const result = await call('manage-recurring-transaction', {
      action: 'update',
      ruleId: 'rule-1',
      endDate: '2028-01-31',
      notes: 'null',
      category: 'Housing',
    })
    expect(result).toMatchObject({ success: true })
    expect(ruleRow()).toMatchObject({
      end_date: '2028-01-31',
      notes: 'null',
      category_id: '01HOUSING00000000000000000',
      subcategory_id: 'rent-sub',
    })
  })

  it('clears endDate, notes, and category with actual null or flags, including dependent subcategory', async () => {
    const byNull = await call('manage-recurring-transaction', {
      action: 'update',
      ruleId: 'rule-1',
      endDate: null,
      notes: null,
      category: null,
    })
    expect(byNull).toMatchObject({ success: true })
    expect(ruleRow()).toMatchObject({
      end_date: null,
      notes: null,
      category_id: null,
      subcategory_id: null,
      next_date: '2026-04-01',
    })

    holder.db
      .prepare(
        "UPDATE recurring_rules SET end_date = '2027-12-31', notes = 'keep notes', category_id = '01HOUSING00000000000000000', subcategory_id = 'rent-sub' WHERE id = 'rule-1'"
      )
      .run()
    const byFlag = await call('manage-recurring-transaction', {
      action: 'update',
      ruleId: 'rule-1',
      clearEndDate: true,
      clearNotes: true,
      clearCategory: true,
    })
    expect(byFlag).toMatchObject({ success: true })
    expect(ruleRow()).toMatchObject({
      end_date: null,
      notes: null,
      category_id: null,
      subcategory_id: null,
    })
  })

  it('rejects supplied values plus clear flags, including null, without writing', async () => {
    const before = ruleRow()
    for (const input of [
      { clearEndDate: true, endDate: '2028-01-01' },
      { clearEndDate: true, endDate: null },
      { clearNotes: true, notes: 'x' },
      { clearNotes: true, notes: null },
      { clearCategory: true, category: 'Housing' },
      { clearCategory: true, category: null },
    ]) {
      const result = await call('manage-recurring-transaction', {
        action: 'update',
        ruleId: 'rule-1',
        ...input,
      })
      expect(result).toMatchObject({ success: false })
      expect(String((result as { message: string }).message)).toMatch(/conflicts with/)
    }
    expect(ruleRow()).toEqual(before)
  })

  it('rejects opposite-direction categories and clears subcategory when the parent category changes', async () => {
    const direction = await call('manage-recurring-transaction', {
      action: 'update',
      ruleId: 'rule-1',
      category: 'Salary',
    })
    expect(direction).toMatchObject({
      success: false,
      message: 'Category direction must match the recurring rule type.',
    })
    expect(ruleRow()).toMatchObject({
      category_id: '01HOUSING00000000000000000',
      subcategory_id: 'rent-sub',
    })

    const changed = await call('manage-recurring-transaction', {
      action: 'update',
      ruleId: 'rule-1',
      category: 'Utilities',
    })
    expect(changed).toMatchObject({ success: true })
    expect(ruleRow()).toMatchObject({
      category_id: '01UTILITIES000000000000000',
      subcategory_id: null,
      end_date: '2027-12-31',
      notes: 'keep notes',
      next_date: '2026-04-01',
    })
  })
})

describe('expected recurring bills', () => {
  const report = async (startDate: string, endDate: string) => {
    const before = holder.db.serialize()
    const result = await call('get-recurring-expected-vs-paid', {
      startDate,
      endDate,
      asOfDate: '2026-05-01',
    })
    expect(holder.db.serialize().equals(before)).toBe(true)
    return result
  }

  it('uses the recorded linked amount for paid totals and keeps the scheduled amount separate', async () => {
    const april = () => report('2026-04-01', '2026-04-01')
    holder.db.exec("UPDATE transactions SET date='2026-04-01', status='posted', amount=125000")
    expect(await april()).toMatchObject({
      expected: [
        {
          status: 'paid',
          amountCentavos: 150000,
          match: { transactionId: 'tx-old', amountCentavos: 125000 },
        },
      ],
      summary: {
        totalsByCurrency: [{ currency: 'USD', amountCentavos: 150000 }],
        paidTotalsByCurrency: [{ currency: 'USD', amountCentavos: 125000 }],
      },
    })
    holder.db.exec('UPDATE transactions SET recurring_rule_id=NULL')
    expect(await april()).toMatchObject({
      expected: [{ match: null, paid: false }],
      summary: { paidTotalsByCurrency: [] },
    })
  })

  it('selects the same settled linked peer as Upcoming without counting a second payment', async () => {
    holder.db.exec(`UPDATE transactions SET date='2026-04-01', status='posted';
      INSERT INTO transactions (id, account_id, type, amount, currency, description, date, recurring_rule_id, status)
      VALUES ('y', 'a', 'expense', 155555, 'USD', 'Rent', '2026-04-01', 'rule-1', 'cleared'),
             ('z', 'a', 'expense', 100000, 'USD', 'Rent', '2026-04-01', 'rule-1', 'pending')`)
    expect(await report('2026-04-01', '2026-04-01')).toMatchObject({
      expected: [{ match: { transactionId: 'y', amountCentavos: 155555 } }],
      summary: {
        paidCount: 1,
        paidTotalsByCurrency: [{ currency: 'USD', amountCentavos: 155555 }],
      },
    })
  })

  it('refuses unsafe linked amounts even when the scheduled amount is safe', async () => {
    holder.db.exec(
      "UPDATE transactions SET date='2026-04-01', status='posted', amount=9007199254740992"
    )
    expect(await report('2026-04-01', '2026-04-01')).toMatchObject({
      success: false,
      reason: 'unsafe_amount',
    })
  })

  it('refuses an unsafe daily total with or without recorded payments', async () => {
    // Three individually safe amounts total 9,007,199,254,740,993 centavos (2^53 + 1).
    holder.db.exec("UPDATE recurring_rules SET frequency = 'daily', amount = 3002399751580331")
    const april = (end: string) => report('2026-04-01', end)
    const safe = [{ currency: 'USD', amountCentavos: 6004799503160662 }]
    expect(await april('2026-04-02')).toMatchObject({
      success: true,
      summary: { expectedCount: 2, totalsByCurrency: safe, paidTotalsByCurrency: [] },
    })
    const unpaid = await april('2026-04-03')
    expect(unpaid).toMatchObject({ success: false, reason: 'unsafe_amount' })
    expect(unpaid).not.toHaveProperty('summary')

    holder.db.exec(`INSERT INTO transactions
      (id, account_id, type, amount, currency, description, date, recurring_rule_id, status)
      SELECT d.day, r.account_id, r.type, r.amount, r.currency, r.description, d.day, r.id, 'posted'
      FROM recurring_rules r CROSS JOIN (
        SELECT '2026-04-01' AS day UNION ALL SELECT '2026-04-02' UNION ALL SELECT '2026-04-03'
      ) d`)
    expect(await april('2026-04-02')).toMatchObject({
      success: true,
      summary: { paidCount: 2, totalsByCurrency: safe, paidTotalsByCurrency: safe },
    })
    const paid = await april('2026-04-03')
    expect(paid).toMatchObject({ success: false, reason: 'unsafe_amount' })
    expect(paid).not.toHaveProperty('summary')
  })

  it.each([-1, 0.5, 9007199254740992, 'bad'])(
    'refuses a stored rule amount of %s centavos even for a single day',
    async (amount) => {
      holder.db.prepare('UPDATE recurring_rules SET amount = ?').run(amount)
      const result = await report('2026-04-01', '2026-04-01')
      expect(result).toMatchObject({ success: false, reason: 'unsafe_amount' })
      expect(result).not.toHaveProperty('summary')
    }
  )

  it.each([
    { frequency: 'daily', end: '2026-05-03', dates: ['2026-05-01', '2026-05-02', '2026-05-03'] },
    { frequency: 'weekly', end: '2026-05-13', dates: ['2026-05-06', '2026-05-13'] },
    { frequency: 'biweekly', end: '2026-05-13', dates: ['2026-05-06'] },
  ])(
    'keeps the $frequency cadence from an old cursor and respects both bounds',
    async ({ frequency, end, dates }) => {
      holder.db
        .prepare("UPDATE recurring_rules SET frequency = ?, next_date = '1800-01-01', end_date = ?")
        .run(frequency, end)
      expect(await report('2026-05-01', '2026-05-31')).toMatchObject({
        success: true,
        expected: dates.map((dueDate) => ({ dueDate, status: 'unpaid' })),
        summary: {
          expectedCount: dates.length,
          totalsByCurrency: [{ currency: 'USD', amountCentavos: 150000 * dates.length }],
        },
      })
    }
  )

  it('returns a long window in full and refuses a partial projection beyond the bound', async () => {
    holder.db.exec(
      "UPDATE recurring_rules SET frequency = 'daily', next_date = '2000-01-01', end_date = NULL"
    )
    const result = await report('2000-01-01', '2015-01-01')
    expect(result.summary.expectedCount).toBe(5480)
    expect(result.expected.at(-1).dueDate).toBe('2015-01-01')
    expect(await report('2000-01-01', '2115-01-01')).toMatchObject({
      success: false,
      reason: 'recurring_dates_unresolved',
    })
  })

  it('keeps the saved anchor after a short month and refuses an ambiguous legacy date', async () => {
    holder.db.exec("UPDATE recurring_rules SET next_date = '2026-02-28', anchor_day = 30")
    const march = () => report('2026-03-01', '2026-03-31')
    expect(await march()).toMatchObject({ expected: [{ dueDate: '2026-03-30' }] })
    holder.db.exec("UPDATE recurring_rules SET anchor_kind = 'end_of_month', anchor_day = NULL")
    expect(await march()).toMatchObject({ expected: [{ dueDate: '2026-03-31' }] })
    holder.db.exec('UPDATE recurring_rules SET anchor_kind = NULL')
    expect(await march()).toMatchObject({ success: false, reason: 'recurring_dates_unresolved' })
  })

  it.each([
    { method: 'recurring_rule_id', link: 'rule-1', status: 'posted' },
    { method: 'fallback_heuristic', link: null, status: 'cleared' },
  ])('prefers a settled $method peer regardless of ID order', async ({ method, link, status }) => {
    holder.db
      .prepare(
        "UPDATE transactions SET id = 'a', date = '2026-04-01', status = 'pending', recurring_rule_id = ?"
      )
      .run(link)
    holder.db
      .prepare(
        `INSERT INTO transactions (id, account_id, type, amount, currency, description, date, recurring_rule_id, status)
        VALUES ('m', 'a', 'expense', 150000, 'USD', 'Rent', '2026-04-01', ?, ?)`
      )
      .run(link, status)
    const april = () => report('2026-04-01', '2026-04-01')
    const paid = {
      expected: [{ status: 'paid', match: { transactionId: 'm', method } }],
      summary: {
        paidCount: 1,
        lateCount: 0,
        paidTotalsByCurrency: [{ currency: 'USD', amountCentavos: 150000 }],
      },
    }
    expect(await april()).toMatchObject(paid)
    holder.db.exec("UPDATE transactions SET id = 'z' WHERE id = 'a'")
    expect(await april()).toMatchObject(paid)

    // Explicit links and nearer fallback dates retain priority over weaker settled evidence.
    holder.db.exec(
      "UPDATE transactions SET recurring_rule_id = NULL, date = '2026-04-02' WHERE id = 'm'"
    )
    expect(await april()).toMatchObject({
      expected: [{ status: 'late', match: { transactionId: 'z', method } }],
      summary: { paidCount: 0, lateCount: 1, paidTotalsByCurrency: [] },
    })
  })

  it('preserves literal dates and exact links across a local date-line skip', async () => {
    vi.stubEnv('TZ', 'Pacific/Apia')
    try {
      holder.db.exec(`UPDATE recurring_rules SET frequency='daily', next_date='2011-12-30';
        UPDATE transactions SET date='2011-12-30', status='posted'`)
      const read = (startDate: string, endDate: string) =>
        call('get-recurring-expected-vs-paid', {
          startDate,
          endDate,
          asOfDate: '2011-12-31',
          fallbackWindowDays: 0,
        })
      const before = holder.db.serialize()
      expect(await read('2011-12-30', '2011-12-30')).toMatchObject({
        expected: [{ dueDate: '2011-12-30', status: 'paid', match: { transactionId: 'tx-old' } }],
      })
      expect(await read('2011-12-31', '2011-12-30')).toMatchObject({
        success: false,
        reason: 'invalid_report_range',
      })
      expect(holder.db.serialize().equals(before)).toBe(true)
      holder.db.exec("UPDATE transactions SET status='pending'")
      expect(await read('2011-12-30', '2011-12-30')).toMatchObject({
        expected: [{ dueDate: '2011-12-30', status: 'late', match: { transactionId: 'tx-old' } }],
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each([null, '  '])('refuses to infer currency %s from the account', async (currency) => {
    holder.db.prepare('UPDATE recurring_rules SET currency = ?').run(currency)
    const result = await report('2026-04-01', '2026-04-30')
    expect(result).toMatchObject({ success: false, reason: 'unknown_rule_currency' })
    expect(result).not.toHaveProperty('summary')
  })

  it.each([0, 1])(
    'measures fallback window %i by civil date across a skipped midnight',
    async (fallbackWindowDays) => {
      vi.stubEnv('TZ', 'Africa/Cairo')
      try {
        holder.db.exec(`UPDATE recurring_rules SET frequency='daily', next_date='2025-04-25';
        UPDATE transactions SET recurring_rule_id=NULL, date='2025-04-25', status='pending';
        INSERT INTO transactions(id,account_id,type,amount,currency,description,date,status)
        VALUES ('later','a','expense',150000,'USD','Rent','2025-04-26','posted')`)
        const before = holder.db.serialize()
        expect(
          await call('get-recurring-expected-vs-paid', {
            startDate: '2025-04-25',
            endDate: '2025-04-26',
            asOfDate: '2025-04-27',
            fallbackWindowDays,
          })
        ).toMatchObject({
          expected: [
            { dueDate: '2025-04-25', status: 'late', match: { transactionId: 'tx-old' } },
            { dueDate: '2025-04-26', status: 'paid', match: { transactionId: 'later' } },
          ],
        })
        expect(holder.db.serialize().equals(before)).toBe(true)
      } finally {
        vi.unstubAllEnvs()
      }
    }
  )

  it('does not count one fallback payment twice', async () => {
    holder.db.exec(`UPDATE recurring_rules SET frequency = 'daily';
      UPDATE transactions SET recurring_rule_id = NULL, date = '2026-04-01', status = 'posted'`)
    expect(await report('2026-04-01', '2026-04-02')).toMatchObject({
      expected: [
        { status: 'paid', match: { transactionId: 'tx-old' } },
        { status: 'late', match: null },
      ],
      summary: { paidCount: 1, fallbackMatches: 1 },
    })
  })
})

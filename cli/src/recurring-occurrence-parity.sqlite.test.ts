// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
// @ts-expect-error CLI tsconfig has no '@' alias; Vitest root config resolves this import.
import type { TransactionClient } from '@/lib/database'

const holder = vi.hoisted(() => ({
  db: null as unknown as Database.Database,
  trace: [] as string[],
  id: 0,
  loseClaim: false,
}))

vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) => {
    holder.trace.push(sql.startsWith('SELECT status FROM transactions') ? 'evidence' : 'select')
    return holder.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params)
  },
  execute: (sql: string, params: unknown[] = []) => ({
    rowsAffected:
      holder.loseClaim && sql.includes('UPDATE recurring_rules')
        ? 0
        : holder.db.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  }),
  transaction: (fn: () => unknown) => {
    holder.trace.push('begin')
    try {
      const result = holder.db.transaction(fn).immediate()
      holder.trace.push('commit')
      return result
    } catch (error) {
      holder.trace.push('rollback')
      throw error
    }
  },
}))
vi.mock('./ulid.js', () => ({
  generateId: () => `occurrence-${++holder.id}`,
}))
vi.mock('@/lib/ulid', () => ({ generateId: () => `occurrence-${++holder.id}` }))
vi.mock('@/lib/runtime', () => ({ isTauri: true }))
vi.mock('@/stores/account-store', () => ({
  useAccountStore: { getState: () => ({ fetch: async () => {} }) },
}))
vi.mock('@/stores/transaction-store', () => ({
  useTransactionStore: { getState: () => ({ fetch: async () => {} }) },
}))
vi.mock('@/lib/database', () => {
  const query = async (sql: string, params: unknown[] = []) => {
    holder.trace.push(sql.startsWith('SELECT status FROM transactions') ? 'evidence' : 'select')
    return holder.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params)
  }
  const execute = async (sql: string, params: unknown[] = []) => ({
    rowsAffected:
      holder.loseClaim && sql.includes('UPDATE recurring_rules')
        ? 0
        : holder.db.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  })
  return {
    query,
    execute,
    withTransaction: async (fn: (tx: TransactionClient) => Promise<unknown>) => {
      holder.trace.push('begin')
      holder.db.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn({ query, execute } as TransactionClient)
        holder.db.exec('COMMIT')
        holder.trace.push('commit')
        return result
      } catch (error) {
        holder.db.exec('ROLLBACK')
        holder.trace.push('rollback')
        throw error
      }
    },
  }
})

import { recurringTools } from './tools/recurring.js'
import { addTransactionInputSchema, executeAddTransaction } from './transaction-mutations.js'
// @ts-expect-error CLI tsconfig has no '@' alias; Vitest root config resolves this import.
import { useRecurringStore } from '@/stores/recurring-store'

const materialize = (client: 'cli' | 'native') =>
  client === 'native'
    ? useRecurringStore.getState().materializeTransactions()
    : recurringTools.find((tool) => tool.name === 'materialize-recurring')!.execute({})
const state = () => ({
  count: holder.db
    .prepare<
      [],
      { count: number }
    >('SELECT COUNT(*) AS count FROM transactions WHERE is_recurring = 1')
    .get()!.count,
  balance: holder.db
    .prepare<[], { balance: number }>("SELECT balance FROM accounts WHERE id = 'a'")
    .get()!.balance,
  rules: holder.db.prepare('SELECT id, next_date, active FROM recurring_rules ORDER BY id').all(),
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-08T12:00:00Z'))
  holder.db = new Database(':memory:')
  holder.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(holder.db)
  holder.db.exec(`
    INSERT INTO accounts (id, name, type, currency, balance) VALUES ('a', 'A', 'checking', 'USD', 1000), ('b', 'B', 'checking', 'USD', 0);
    INSERT INTO subcategories (id, category_id, name) VALUES ('s', '01HOUSING00000000000000000', 'Subcategory');
    INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, account_id, category_id, subcategory_id, tags, to_account_id, notes, active, anchor_kind, anchor_day)
      VALUES ('r1', 'R', 100, 'USD', 'expense', 'monthly', '2026-11-08', 'a', '01HOUSING00000000000000000', 's', '["x"]', 'b', 'note', 1, 'fixed_day', 8);
    INSERT INTO transactions (id, account_id, type, amount, currency, description, date, recurring_rule_id)
      VALUES ('historical', 'a', 'expense', 100, 'USD', 'Old details', '2026-10-08', 'r1');
  `)
  holder.trace = []
  holder.id = 0
  holder.loseClaim = false
  useRecurringStore.setState({ rules: [], error: null, fetchError: null })
})
afterEach(() => {
  holder.db.close()
  vi.useRealTimers()
})

const appRule = {
  description: 'Rent',
  amount: 100,
  type: 'expense',
  frequency: 'daily',
  nextDate: '2026-11-08',
  endDate: null,
  accountId: 'a',
  toAccountId: null,
  categoryId: null,
  subcategoryId: null,
  tags: '',
  notes: 'New note',
} as const

describe('native recurring rule maintenance', () => {
  it('refuses unsafe centavos in store writes before changing the schedule', async () => {
    const store = useRecurringStore.getState()
    const unsafe = { ...appRule, amount: 90071992547409.92 }
    const before = holder.db.serialize()
    await expect(store.create(unsafe)).rejects.toThrow(/safe centavo/)
    expect(holder.db.serialize().equals(before)).toBe(true)
    await expect(store.update('r1', unsafe)).rejects.toThrow(/safe centavo/)
    expect(holder.db.serialize().equals(before)).toBe(true)
  })

  it('keeps an unsafe rule paused so another account’s due bill can post', async () => {
    holder.db.exec(`INSERT INTO recurring_rules
      (id, description, amount, currency, type, frequency, next_date, account_id, active)
      VALUES ('bad', 'Bad amount', 9007199254740992, 'USD', 'expense', 'daily', '2026-11-08', 'b', 1)`)
    const store = useRecurringStore.getState()
    await expect(store.materializeTransactions()).rejects.toThrow(/safe integer/)
    expect(state()).toMatchObject({ count: 0, balance: 1000 })
    await store.toggleActive('bad')
    const paused = holder.db.serialize()
    await expect(store.toggleActive('bad')).rejects.toThrow(/safe centavo/)
    expect(holder.db.serialize().equals(paused)).toBe(true)
    expect(await store.materializeTransactions()).toBe(1)
    expect(state()).toMatchObject({ count: 1, balance: 900 })
  })

  it('refuses snapshot-only creation and reassignment', async () => {
    holder.db.exec("UPDATE accounts SET account_mode = 'snapshot_only' WHERE id = 'b'")
    const store = useRecurringStore.getState()
    const before = state()
    await expect(store.create({ ...appRule, accountId: 'b' })).rejects.toThrow(/snapshot-only/)
    await expect(store.update('r1', { ...appRule, accountId: 'b' })).rejects.toThrow(
      /snapshot-only/
    )
    expect(state()).toEqual(before)
    expect(
      holder.db.prepare("SELECT account_id FROM recurring_rules WHERE id = 'r1'").get()
    ).toEqual({ account_id: 'a' })
  })

  it('refuses to resume a rule on an archived account', async () => {
    holder.db.exec(
      "UPDATE recurring_rules SET active = 0; UPDATE accounts SET is_archived = 1 WHERE id = 'a'"
    )
    await useRecurringStore.getState().fetch()
    await expect(useRecurringStore.getState().toggleActive('r1')).rejects.toThrow(/archived/)
    expect(state().rules).toEqual([{ id: 'r1', next_date: '2026-11-08', active: 0 }])
  })

  it('refuses the editor payload that would silently convert a legacy transfer on a notes edit', async () => {
    holder.db.exec(`DELETE FROM transactions; UPDATE recurring_rules SET type = 'transfer'`)
    await expect(useRecurringStore.getState().update('r1', appRule)).rejects.toThrow(
      /transfers are not supported/
    )
    expect(
      holder.db
        .prepare("SELECT type, to_account_id, notes FROM recurring_rules WHERE id = 'r1'")
        .get()
    ).toEqual({ type: 'transfer', to_account_id: 'b', notes: 'note' })
  })

  it('rejects impossible dates and opposite-direction categories on save', async () => {
    const store = useRecurringStore.getState()
    await expect(store.create({ ...appRule, nextDate: '2026-02-30' })).rejects.toThrow(
      /calendar date/
    )
    await expect(store.update('r1', { ...appRule, endDate: '2026-11-31' })).rejects.toThrow(
      /calendar date/
    )
    const salary = holder.db
      .prepare<[], { id: string }>("SELECT id FROM categories WHERE name = 'Salary'")
      .get()!
    await expect(store.create({ ...appRule, categoryId: salary.id })).rejects.toThrow(
      /Category direction/
    )
    expect(state().rules).toEqual([{ id: 'r1', next_date: '2026-11-08', active: 1 }])
  })
})

// Civil dates around daylight-saving transitions must post on the stored day.
const dateFormatCases = [
  {
    zone: 'America/Mexico_City',
    date: '2026-11-01',
    next: ['2026-11-02', '2026-11-08', '2026-11-15', '2026-12-01'],
  },
  {
    zone: 'America/New_York',
    date: '2026-03-07',
    next: ['2026-03-08', '2026-03-14', '2026-03-21', '2026-04-01'],
  },
].flatMap((entry) =>
  ['daily', 'weekly', 'biweekly', 'monthly'].map((frequency, index) => ({
    ...entry,
    frequency,
    nextDate: entry.next[index],
  }))
)

describe.each(['cli', 'native'] as const)('%s recurring occurrence contract', (client) => {
  it('rolls back an overflowing second occurrence and retries to the exact balance limit', async () => {
    holder.db.exec(`
      UPDATE recurring_rules SET frequency = 'daily', next_date = '2026-11-07', end_date = '2026-11-08';
    `)
    const setBalance = holder.db.prepare("UPDATE accounts SET balance = ? WHERE id = 'a'")
    setBalance.run(Number.MIN_SAFE_INTEGER + 100)
    const before = holder.db.serialize()
    await expect(materialize(client)).rejects.toMatchObject({
      name: 'RangeError',
      message: expect.stringMatching(/safe.*centavo/i),
    })
    expect(holder.db.serialize().equals(before)).toBe(true)
    setBalance.run(Number.MIN_SAFE_INTEGER + 200)
    await materialize(client)
    expect(state()).toEqual({
      count: 2,
      balance: Number.MIN_SAFE_INTEGER,
      rules: [{ id: 'r1', next_date: '2026-11-09', active: 0 }],
    })
  })

  it.each(['posted', 'cleared', 'pending'])(
    'advances an already recorded %s occurrence without a second charge',
    async (status) => {
      const recorded = executeAddTransaction(
        addTransactionInputSchema.parse({
          type: 'expense',
          amount: 1.25,
          description: 'Manually paid rent',
          status,
          accountId: 'a',
          date: '2026-11-08',
          recurringRuleId: 'r1',
        })
      )
      expect(recorded).toMatchObject({ success: true })
      const balance = status === 'pending' ? 1000 : 875
      const beforeTransactions = holder.db.prepare('SELECT * FROM transactions ORDER BY id').all()
      const result = await materialize(client)
      expect(result).toEqual(
        client === 'native' ? 0 : expect.objectContaining({ success: true, created: 0 })
      )
      expect(state()).toEqual({
        count: 0,
        balance,
        rules: [{ id: 'r1', next_date: '2026-12-08', active: 1 }],
      })
      expect(holder.db.prepare('SELECT * FROM transactions ORDER BY id').all()).toEqual(
        beforeTransactions
      )
      if (client === 'native')
        expect(useRecurringStore.getState().getById('r1')?.next_date).toBe('2026-12-08')
    }
  )

  it('leaves the entire due batch unchanged when a legacy daily cursor is not a real date', async () => {
    holder.db
      .exec(`INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, end_date, account_id)
      VALUES ('r2', 'Impossible date', 100, 'USD', 'expense', 'daily', '2026-02-30', '2026-03-01', 'a')`)
    const before = state()
    const revision = holder.db.prepare('SELECT * FROM app_data_state').all()
    if (client === 'native') {
      await expect(materialize(client)).rejects.toThrow(
        /Impossible date.*2026-02-30.*calendar date/
      )
    } else {
      expect(await materialize(client)).toMatchObject({
        success: false,
        message: expect.stringMatching(/Impossible date.*2026-02-30.*calendar date/),
      })
    }
    expect(state()).toEqual(before)
    expect(holder.db.prepare('SELECT * FROM app_data_state').all()).toEqual(revision)
  })

  it.each([
    [
      'UPDATE recurring_rules SET amount = -1',
      'amountCentavos must be a non-negative safe integer',
    ],
    [
      'UPDATE recurring_rules SET amount = 0.5',
      'amountCentavos must be a non-negative safe integer',
    ],
    [
      'UPDATE recurring_rules SET amount = 9007199254740992',
      'amountCentavos must be a non-negative safe integer',
    ],
    ["UPDATE recurring_rules SET type = 'refund'", 'Unsupported transaction type: refund'],
    [
      "UPDATE accounts SET account_mode = 'hybrid' WHERE id = 'a'",
      'Unsupported account mode: hybrid',
    ],
    [
      "UPDATE accounts SET currency = 'US-D' WHERE id = 'a'; UPDATE recurring_rules SET currency = 'US-D'",
      'account.currency must be a 2-10 character asset or currency code',
    ],
  ])('refuses unsafe occurrence evidence: %s', async (sql, detail) => {
    holder.db.pragma('ignore_check_constraints = ON')
    holder.db.exec(sql)
    const before = {
      state: state(),
      transactions: holder.db.prepare('SELECT * FROM transactions ORDER BY id').all(),
      rules: holder.db.prepare('SELECT * FROM recurring_rules ORDER BY id').all(),
      revision: holder.db.prepare('SELECT * FROM app_data_state').all(),
    }
    if (client === 'cli')
      expect(await materialize(client)).toMatchObject({
        success: false,
        reason: 'invalid_ledger_evidence',
        message: expect.stringContaining(detail),
      })
    else await expect(materialize(client)).rejects.toThrow(detail)
    expect({
      state: state(),
      transactions: holder.db.prepare('SELECT * FROM transactions ORDER BY id').all(),
      rules: holder.db.prepare('SELECT * FROM recurring_rules ORDER BY id').all(),
      revision: holder.db.prepare('SELECT * FROM app_data_state').all(),
    }).toEqual(before)
  })
  it.each(dateFormatCases)(
    'posts a $frequency occurrence on its civil date $date in $zone',
    async ({ zone, frequency, date, nextDate }) => {
      vi.stubEnv('TZ', zone)
      try {
        holder.db
          .prepare(
            'UPDATE recurring_rules SET frequency = ?, next_date = ?, end_date = ?, anchor_day = 1'
          )
          .run(frequency, date, date)
        expect(await materialize(client)).toEqual(
          client === 'native'
            ? 1
            : {
                success: true,
                created: 1,
                message: 'Created 1 transaction(s) from recurring rules.',
              }
        )
        expect(state()).toEqual({
          count: 1,
          balance: 900,
          rules: [{ id: 'r1', next_date: nextDate, active: 0 }],
        })
        expect(
          holder.db
            .prepare(
              'SELECT date, amount, currency, notes FROM transactions WHERE is_recurring = 1 ORDER BY id'
            )
            .all()
        ).toEqual([{ date, amount: 100, currency: 'USD', notes: 'note' }])
        expect(
          holder.db.prepare("SELECT end_date FROM recurring_rules WHERE id = 'r1'").get()
        ).toEqual({ end_date: date })
      } finally {
        vi.unstubAllEnvs()
      }
    }
  )

  it.each(['daily', 'weekly', 'biweekly', 'monthly'])(
    'rejects a legacy timestamp rather than materializing it as a %s ledger date',
    async (frequency) => {
      holder.db
        .prepare('UPDATE recurring_rules SET frequency = ?, next_date = ?')
        .run(frequency, '2026-11-01T00:00:00Z')
      const before = state()
      const revision = holder.db.prepare('SELECT * FROM app_data_state').all()
      if (client === 'cli') {
        expect(await materialize(client)).toMatchObject({
          success: false,
          message: expect.stringContaining('must be a real calendar date in YYYY-MM-DD format'),
        })
      } else {
        await expect(materialize(client)).rejects.toThrow(
          'must be a real calendar date in YYYY-MM-DD format'
        )
      }
      expect(state()).toEqual(before)
      expect(holder.db.prepare('SELECT * FROM app_data_state').all()).toEqual(revision)
    }
  )

  it('posts a due bill if only staged or unlinked entries exist on that date', async () => {
    holder.db.exec(`INSERT INTO transactions
        (id, account_id, type, amount, currency, description, date, status, recurring_rule_id, ledger_treatment)
      VALUES ('staged', 'a', 'expense', 100, 'USD', 'R', '2026-11-08', 'posted', 'r1', 'staged_no_balance_impact'),
             ('unlinked', 'a', 'expense', 100, 'USD', 'R', '2026-11-08', 'pending', NULL, 'normal')`)
    await materialize(client)
    expect(state()).toEqual({
      count: 1,
      balance: 900,
      rules: [{ id: 'r1', next_date: '2026-12-08', active: 1 }],
    })
  })

  it('pins committed metadata, read/transaction order, and immutable old occurrences', async () => {
    const old = holder.db.prepare("SELECT * FROM transactions WHERE id = 'historical'").get()
    const result = await materialize(client)
    expect(result).toEqual(
      client === 'native'
        ? 1
        : {
            success: true,
            created: 1,
            message: 'Created 1 transaction(s) from recurring rules.',
          }
    )
    expect(holder.trace).toEqual(
      client === 'native'
        ? ['begin', 'select', 'evidence', 'commit', 'select']
        : ['begin', 'select', 'evidence', 'commit']
    )
    expect(
      holder.db
        .prepare(
          'SELECT account_id, category_id, subcategory_id, tags, transfer_to_account_id, amount, currency, type, description, notes, date, status, recurring_rule_id FROM transactions WHERE is_recurring = 1'
        )
        .get()
    ).toEqual({
      account_id: 'a',
      category_id: '01HOUSING00000000000000000',
      subcategory_id: 's',
      tags: '["x"]',
      transfer_to_account_id: 'b',
      amount: 100,
      currency: 'USD',
      type: 'expense',
      description: 'R',
      notes: 'note',
      date: '2026-11-08',
      status: 'posted',
      recurring_rule_id: 'r1',
    })
    expect(state()).toEqual({
      count: 1,
      balance: 900,
      rules: [{ id: 'r1', next_date: '2026-12-08', active: 1 }],
    })
    expect(holder.db.prepare("SELECT * FROM transactions WHERE id = 'historical'").get()).toEqual(
      old
    )
  })

  it('pins the second-rule insertion fault and both dates', async () => {
    holder.db.exec(`
      INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, account_id, active, anchor_kind, anchor_day)
        VALUES ('r2', 'Second', 100, 'USD', 'expense', 'monthly', '2026-11-08', 'a', 1, 'fixed_day', 8);
      CREATE TRIGGER fail_second BEFORE INSERT ON transactions WHEN NEW.recurring_rule_id = 'r2'
        BEGIN SELECT RAISE(ABORT, 'injected insert failure'); END;
    `)
    const beforeRevision = holder.db.prepare('SELECT * FROM app_data_state').all()
    const beforeRules = holder.db.prepare('SELECT * FROM recurring_rules ORDER BY id').all()
    await expect(materialize(client)).rejects.toThrow('injected insert failure')
    expect(state()).toEqual({
      count: 0,
      balance: 1000,
      rules: [
        { id: 'r1', next_date: '2026-11-08', active: 1 },
        { id: 'r2', next_date: '2026-11-08', active: 1 },
      ],
    })
    expect(holder.trace).toEqual(['begin', 'select', 'evidence', 'evidence', 'rollback'])
    expect(holder.db.prepare('SELECT * FROM app_data_state').all()).toEqual(beforeRevision)
    expect(holder.db.prepare('SELECT * FROM recurring_rules ORDER BY id').all()).toEqual(
      beforeRules
    )
  })

  it('pins empty due reads', async () => {
    holder.db.exec('UPDATE recurring_rules SET active = 0')
    expect(await materialize(client)).toEqual(
      client === 'native'
        ? 0
        : {
            success: true,
            created: 0,
            message: 'No recurring transactions were due.',
          }
    )
    expect(holder.trace).toEqual(['begin', 'select', 'commit'])
  })

  it('keeps a lost claim balance-neutral', async () => {
    holder.loseClaim = true
    await materialize(client)
    expect(state()).toEqual({
      count: 0,
      balance: 1000,
      rules: [{ id: 'r1', next_date: '2026-11-08', active: 1 }],
    })
  })

  it('catches up through the end date without reposting the historical occurrence', async () => {
    holder.db.exec("UPDATE recurring_rules SET next_date = '2026-09-08', end_date = '2026-10-08'")
    await materialize(client)
    expect(state()).toEqual({
      count: 1,
      balance: 900,
      rules: [{ id: 'r1', next_date: '2026-11-08', active: 0 }],
    })
    expect(
      holder.db.prepare('SELECT date FROM transactions WHERE is_recurring = 1 ORDER BY date').all()
    ).toEqual([{ date: '2026-09-08' }])
  })

  it('rolls back a later occurrence of the same rule', async () => {
    holder.db.exec(`UPDATE recurring_rules SET next_date = '2026-10-08';
      CREATE TRIGGER fail_later BEFORE INSERT ON transactions WHEN NEW.date = '2026-11-08'
        BEGIN SELECT RAISE(ABORT, 'later occurrence failure'); END;`)
    await expect(materialize(client)).rejects.toThrow('later occurrence failure')
    expect(state()).toEqual({
      count: 0,
      balance: 1000,
      rules: [{ id: 'r1', next_date: '2026-10-08', active: 1 }],
    })
  })

  it('pins unsupported legacy frequency handling without rewriting the rule', async () => {
    holder.db.pragma('ignore_check_constraints = ON')
    holder.db.exec("UPDATE recurring_rules SET frequency = 'bogus'")
    await expect(materialize(client)).rejects.toThrow('Unsupported recurring frequency: bogus')
    expect(state().count).toBe(0)
    expect(
      holder.db.prepare("SELECT frequency FROM recurring_rules WHERE id = 'r1'").get()
    ).toEqual({ frequency: 'bogus' })
  })

  it('rolls back the whole due set when a later rule has an invalid explicit anchor', async () => {
    holder.db
      .exec(`INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, account_id, active, anchor_kind, anchor_day)
      VALUES ('r2', 'Invalid anchor', 100, 'USD', 'expense', 'monthly', '2026-11-08', 'a', 1, 'fixed_day', 8.5);`)
    const beforeRevision = holder.db.prepare('SELECT * FROM app_data_state').all()
    const beforeRules = holder.db.prepare('SELECT * FROM recurring_rules ORDER BY id').all()
    await expect(materialize(client)).rejects.toThrow(
      'day-of-month recurrence anchor must be an integer from 1 through 31'
    )
    expect(state()).toEqual({
      count: 0,
      balance: 1000,
      rules: [
        { id: 'r1', next_date: '2026-11-08', active: 1 },
        { id: 'r2', next_date: '2026-11-08', active: 1 },
      ],
    })
    expect(holder.db.prepare('SELECT * FROM app_data_state').all()).toEqual(beforeRevision)
    expect(holder.db.prepare('SELECT * FROM recurring_rules ORDER BY id').all()).toEqual(
      beforeRules
    )
  })
})

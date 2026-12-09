// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
const state = vi.hoisted(() => ({ db: null as Database.Database | null }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db!.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => ({
    rowsAffected: state.db!.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  }),
  transaction: (fn: () => unknown) => state.db!.transaction(fn).immediate(),
  DATABASE_BACKUP_SETTING_KEY: 'database_backups',
}))
vi.mock('./notebook.js', () => ({
  readNote: vi.fn(),
  writeNote: vi.fn(),
  appendNote: vi.fn(),
  noteExists: vi.fn(),
  listNotes: vi.fn(),
}))
import { builtInTools as tools } from './tools/index.js'
import { APPLY_GATE_CONFLICT_MESSAGE, APPLY_GATE_REQUIRED_MESSAGE } from './tools/shared.js'

// Tool results are untyped JSON records.
type ToolResult = Record<string, unknown>
const run = async (name: string, input: Record<string, unknown>): Promise<ToolResult> => {
  const tool = tools.find((item) => item.name === name)!
  return (await tool.execute(tool.schema.parse(input))) as ToolResult
}
const get = (sql: string, ...params: unknown[]) =>
  state.db!.prepare(sql).get(...params) as Record<string, unknown> | undefined
const count = (sql: string, ...params: unknown[]) => {
  // Every caller selects `COUNT(*) AS count`.
  const row = state.db!.prepare(sql).get(...params) as { count: number }
  return row.count
}
function snapshot() {
  return (
    state
      .db!.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { name: string }[]
  ).map(({ name }) => [name, state.db!.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()])
}

beforeEach(() => {
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec(
    `INSERT INTO settings (key, value) VALUES ('main_currency', 'USD');
     INSERT INTO accounts (id, name, type, currency, balance) VALUES
       ('a', 'Synthetic bank', 'checking', 'USD', -1000),
       ('spare', 'Synthetic spare', 'savings', 'USD', 0);
     INSERT INTO categories (id, name, type) VALUES ('food', 'Synthetic food', 'expense');
     INSERT INTO transactions (id, account_id, type, amount, currency, description, category_id, date)
       VALUES ('t1', 'a', 'expense', 1000, 'USD', 'Synthetic coffee', 'food', '2026-01-15');
     INSERT INTO subscriptions (id, account_id, name, amount, currency, billing_cycle, next_billing_date)
       VALUES ('sub-1', 'a', 'Synthetic stream', 999, 'USD', 'monthly', '2026-02-01');`
  )
})
afterEach(() => state.db?.close())

type DeleteCase = {
  tool: string
  /** Seed (through the tool's own create path where it has one) and return the delete input. */
  seed: () => Promise<Record<string, unknown>>
  exists: (input: Record<string, unknown>) => boolean
  /** Audit entity written on delete, or null when the tool family writes no audit rows. */
  auditEntity: string | null
}

const cases: DeleteCase[] = [
  {
    tool: 'delete-transaction',
    seed: async () => ({ transactionId: 't1' }),
    exists: () => count("SELECT COUNT(*) AS count FROM transactions WHERE id = 't1'") === 1,
    auditEntity: 'transaction',
  },
  {
    tool: 'delete-account',
    seed: async () => ({ accountId: 'spare' }),
    exists: () => count("SELECT COUNT(*) AS count FROM accounts WHERE id = 'spare'") === 1,
    auditEntity: 'account',
  },
  {
    tool: 'delete-subscription',
    seed: async () => ({ subscriptionId: 'sub-1' }),
    exists: () => count("SELECT COUNT(*) AS count FROM subscriptions WHERE id = 'sub-1'") === 1,
    auditEntity: 'subscription',
  },
  {
    tool: 'manage-investment',
    seed: async () => {
      expect(
        await run('manage-investment', { action: 'add', name: 'Synthetic fund', symbol: 'SYN' })
      ).toMatchObject({ success: true })
      const { id } = get('SELECT id FROM investments')!
      return { action: 'delete', investmentId: id }
    },
    exists: (input) =>
      count('SELECT COUNT(*) AS count FROM investments WHERE id = ?', input.investmentId) === 1,
    auditEntity: 'investment',
  },
  {
    tool: 'manage-recurring-transaction',
    seed: async () => {
      expect(
        await run('manage-recurring-transaction', {
          action: 'create',
          description: 'Synthetic rent',
          amount: 10,
          type: 'expense',
          frequency: 'monthly',
          nextDate: '2026-02-01',
          accountId: 'a',
        })
      ).toMatchObject({ success: true })
      const { id } = get('SELECT id FROM recurring_rules')!
      // A linked transaction: preview must leave the link; delete unlinks it.
      state.db!.prepare("UPDATE transactions SET recurring_rule_id = ? WHERE id = 't1'").run(id)
      return { action: 'delete', ruleId: id }
    },
    exists: (input) =>
      count('SELECT COUNT(*) AS count FROM recurring_rules WHERE id = ?', input.ruleId) === 1,
    auditEntity: null,
  },
  {
    tool: 'manage-category-rules',
    seed: async () => {
      expect(
        await run('manage-category-rules', {
          action: 'create',
          pattern: 'synthetic coffee',
          categoryId: 'food',
        })
      ).toMatchObject({ success: true })
      const { id } = get('SELECT id FROM category_rules')!
      return { action: 'delete', ruleId: id }
    },
    exists: (input) =>
      count('SELECT COUNT(*) AS count FROM category_rules WHERE id = ?', input.ruleId) === 1,
    auditEntity: null,
  },
]

const deleteAudits = (entity: string) =>
  count("SELECT COUNT(*) AS count FROM audit_log WHERE entity = ? AND action = 'delete'", entity)

describe.each(cases)('$tool apply gate', ({ tool, seed, exists, auditEntity }) => {
  it('previews when apply and dryRun are omitted and writes nothing', async () => {
    const input = await seed()
    expect(exists(input)).toBe(true)
    const before = snapshot()

    const result = await run(tool, input)

    expect(result).toMatchObject({ success: true, dryRun: true, requiresApply: true })
    expect(result.wouldDelete).toBeTruthy()
    expect(result.message).toMatch(
      / Re-run with apply:true \(--apply on the command line\) to delete it\.$/
    )
    // A preview never claims the delete happened.
    if ('action' in result) expect(result.action).toBe('would_delete')
    expect(result).not.toHaveProperty('warning')
    expect(snapshot()).toEqual(before)
  })

  it.each([undefined, true, false])(
    'previews with explicit apply:false (dryRun %s) and writes nothing',
    async (dryRun) => {
      const input = await seed()
      const before = snapshot()

      const result = await run(tool, { ...input, apply: false, dryRun })

      expect(result).toMatchObject({ success: true, dryRun: true, requiresApply: true })
      expect(result).not.toHaveProperty('warning')
      expect(snapshot()).toEqual(before)
    }
  )

  it('previews with explicit dryRun:true and writes nothing', async () => {
    const input = await seed()
    const before = snapshot()

    expect(await run(tool, { ...input, dryRun: true })).toMatchObject({
      success: true,
      dryRun: true,
      requiresApply: true,
    })
    expect(snapshot()).toEqual(before)
  })

  it('deletes with apply:true', async () => {
    const input = await seed()

    const result = await run(tool, { ...input, apply: true })

    expect(result).toMatchObject({ success: true })
    expect(result.dryRun).not.toBe(true)
    expect(result).not.toHaveProperty('warning')
    expect(exists(input)).toBe(false)
    if (auditEntity) expect(deleteAudits(auditEntity)).toBe(1)
  })

  it('refuses dryRun:false without apply and deletes nothing', async () => {
    const input = await seed()
    const before = snapshot()

    expect(await run(tool, { ...input, dryRun: false })).toEqual({
      success: false,
      reason: 'apply_required',
      message: APPLY_GATE_REQUIRED_MESSAGE,
    })
    expect(exists(input)).toBe(true)
    expect(snapshot()).toEqual(before)
  })

  it('previews with apply:false even when dryRun:false is also given', async () => {
    const input = await seed()
    const before = snapshot()

    expect(await run(tool, { ...input, apply: false, dryRun: false })).toMatchObject({
      success: true,
      dryRun: true,
      requiresApply: true,
    })
    expect(snapshot()).toEqual(before)
  })

  it('refuses apply:true with dryRun:true and writes nothing', async () => {
    const input = await seed()
    const before = snapshot()

    expect(await run(tool, { ...input, apply: true, dryRun: true })).toEqual({
      success: false,
      reason: 'delete_apply_conflict',
      message: APPLY_GATE_CONFLICT_MESSAGE,
    })
    expect(snapshot()).toEqual(before)
  })
})

describe('delete side effects only happen on apply', () => {
  it('delete-transaction restores the account balance only on apply', async () => {
    await run('delete-transaction', { transactionId: 't1' })
    expect(get("SELECT balance FROM accounts WHERE id = 'a'")).toEqual({ balance: -1000 })

    await run('delete-transaction', { transactionId: 't1', apply: true })
    expect(get("SELECT balance FROM accounts WHERE id = 'a'")).toEqual({ balance: 0 })
  })

  it('delete-account previews an archive, then archives and pauses dependents on apply', async () => {
    const before = snapshot()
    const preview = await run('delete-account', { accountId: 'a' })
    expect(preview).toMatchObject({
      success: true,
      dryRun: true,
      requiresApply: true,
      action: 'would_archive',
      wouldDelete: null,
      wouldArchive: { linkedTransactionCount: 1, linkedSubscriptionCount: 1 },
    })
    expect(preview.message).toMatch(
      / Re-run with apply:true \(--apply on the command line\) to archive it\.$/
    )
    expect(snapshot()).toEqual(before)

    expect(await run('delete-account', { accountId: 'a', apply: true })).toMatchObject({
      success: true,
      action: 'archived',
    })
    expect(get("SELECT is_archived FROM accounts WHERE id = 'a'")).toEqual({ is_archived: 1 })
    expect(get("SELECT is_active FROM subscriptions WHERE id = 'sub-1'")).toEqual({
      is_active: 0,
    })
  })

  it('manage-recurring-transaction unlinks transactions only on apply', async () => {
    const input = await cases.find((c) => c.tool === 'manage-recurring-transaction')!.seed()
    const preview = await run('manage-recurring-transaction', input)
    expect(preview).toMatchObject({ wouldDelete: { linkedTransactionCount: 1 } })
    expect(get("SELECT recurring_rule_id FROM transactions WHERE id = 't1'")).toEqual({
      recurring_rule_id: input.ruleId,
    })

    await run('manage-recurring-transaction', { ...input, apply: true })
    expect(get("SELECT recurring_rule_id FROM transactions WHERE id = 't1'")).toEqual({
      recurring_rule_id: null,
    })
  })

  it('manage-category-rules previews the rule it would delete and reports unknown rules', async () => {
    const input = await cases.find((c) => c.tool === 'manage-category-rules')!.seed()
    expect(await run('manage-category-rules', input)).toMatchObject({
      wouldDelete: { id: input.ruleId, pattern: 'synthetic coffee', category_id: 'food' },
    })
    expect(
      await run('manage-category-rules', { action: 'delete', ruleId: 'missing', apply: true })
    ).toMatchObject({ success: false, reason: 'category_rule_not_found' })
  })
})

describe('non-delete actions of multi-action tools still write without flags', () => {
  it('manage-investment add and update write when apply and dryRun are omitted', async () => {
    await run('manage-investment', { action: 'add', name: 'Synthetic fund', symbol: 'SYN' })
    const { id } = get('SELECT id FROM investments')!
    expect(
      await run('manage-investment', { action: 'update', investmentId: id, notes: 'kept' })
    ).toMatchObject({ success: true, dryRun: false })
    expect(get('SELECT notes FROM investments WHERE id = ?', id)).toEqual({ notes: 'kept' })
  })

  it('manage-recurring-transaction create, update and toggle write when flags are omitted', async () => {
    await run('manage-recurring-transaction', {
      action: 'create',
      description: 'Synthetic rent',
      amount: 10,
      type: 'expense',
      frequency: 'monthly',
      nextDate: '2026-02-01',
      accountId: 'a',
    })
    const { id } = get('SELECT id FROM recurring_rules')!
    expect(
      await run('manage-recurring-transaction', {
        action: 'update',
        ruleId: id,
        description: 'Synthetic rent v2',
      })
    ).toMatchObject({ success: true })
    expect(
      await run('manage-recurring-transaction', { action: 'toggle', ruleId: id })
    ).toMatchObject({ success: true })
    expect(get('SELECT description, active FROM recurring_rules WHERE id = ?', id)).toEqual({
      description: 'Synthetic rent v2',
      active: 0,
    })
  })

  it('manage-category-rules create writes without flags', async () => {
    await run('manage-category-rules', {
      action: 'create',
      pattern: 'synthetic tea',
      categoryId: 'food',
    })
    expect(count('SELECT COUNT(*) AS count FROM category_rules')).toBe(1)
  })
})

// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

const state = vi.hoisted(() => ({ db: null as unknown as Database.Database }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => ({
    rowsAffected: state.db.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes,
  }),
  transaction: (fn: () => unknown) => state.db.transaction(fn).immediate(),
}))
import { setMainCurrency } from './fx-service.js'
import { builtInTools as tools } from './tools/index.js'

type Result = Record<string, unknown>

const run = async (name: string, input: Record<string, unknown>) => {
  const tool = tools.find((item) => item.name === name)!
  return (await tool.execute(tool.schema.parse(input))) as Result
}
const rows = (table: string) =>
  state.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[]
const row = (table: string, id: string) =>
  state.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as
    | Record<string, unknown>
    | undefined
const LEDGER_TABLES = [
  'accounts',
  'transactions',
  'budgets',
  'budget_periods',
  'cashflow_buckets',
  'cashflow_bucket_allocations',
  'credit_card_statements',
  'card_statement_payment_links',
  'audit_log',
  'app_data_state',
]
const ledger = () => Object.fromEntries(LEDGER_TABLES.map((table) => [table, rows(table)]))

const LEGACY_DELETE_WARNING = 'dryRun:false is deprecated; use apply:true for future deletes.'
const LEGACY_UNLINK_WARNING = 'dryRun:false is deprecated; use apply:true for future unlinks.'

beforeEach(() => {
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec(
    `INSERT INTO accounts (id,name,type,currency,balance,account_mode,is_archived)
     VALUES ('bank','Synthetic bank','checking','USD',5000,'transactional',0),
            ('card','Synthetic card','credit_card','USD',-1000,'transactional',0);
     INSERT INTO categories (id, name, type) VALUES ('food', 'Food fixture', 'expense');`
  )
  setMainCurrency('USD')
})
afterEach(() => state.db.close())

async function seedBudget() {
  expect(
    await run('create-budget', { budgetId: 'plan', categoryId: 'food', name: 'Food', amount: 300 })
  ).toMatchObject({ success: true })
  state.db.exec(
    `INSERT INTO budget_periods (id,budget_id,start_date,end_date,spent)
     VALUES ('p1','plan','2026-01-01','2026-01-31',100), ('p2','plan','2026-02-01','2026-02-28',50)`
  )
  return { budgetId: 'plan' }
}

async function seedBuckets() {
  for (const name of ['Spare', 'Savings']) {
    expect(await run('create-bucket', { name, currency: 'USD' })).toMatchObject({ success: true })
  }
  expect(
    await run('allocate-income', { bucketName: 'Savings', amount: 25, source: 'manual' })
  ).toMatchObject({ success: true })
  expect(rows('cashflow_bucket_allocations')).toHaveLength(1)
  return { bucketName: 'Spare' }
}

function insertStatement() {
  state.db.exec(
    `INSERT INTO credit_card_statements
      (id,account_id,statement_end_date,due_date,statement_balance,minimum_payment,paid_amount,unattributed_paid_amount,currency,status)
     VALUES ('s1','card','2026-01-31','2026-02-15',1000,0,0,0,'USD','open');
     INSERT INTO transactions
      (id,account_id,transfer_to_account_id,type,amount,currency,description,status,ledger_treatment,reporting_treatment,transaction_kind,is_archived,date)
     VALUES ('pay','bank','card','transfer',1000,'USD','pay','posted','normal','normal','standard',0,'2026-02-01')`
  )
}

async function linkPayment() {
  const linked = await run('link-card-statement-payment', {
    statementId: 's1',
    transactionId: 'pay',
    amount: 4,
    auditSource: 'operator',
    auditNote: 'verified receipt',
  })
  expect(linked).toMatchObject({ success: true })
  return String(rows('card_statement_payment_links')[0].id)
}

const unlinkAudit = { auditSource: 'operator', auditNote: 'wrong statement' }

async function seedVoidedLinkStatement() {
  insertStatement()
  const linkId = await linkPayment()
  expect(
    await run('unlink-card-statement-payment', { linkId, ...unlinkAudit, apply: true })
  ).toMatchObject({ success: true, dryRun: false })
  expect(row('card_statement_payment_links', linkId)).toMatchObject({ statement_id: 's1' })
  return { statementId: 's1', linkId }
}

async function seedActiveLink() {
  insertStatement()
  const linkId = await linkPayment()
  expect(row('credit_card_statements', 's1')).toMatchObject({ paid_amount: 400 })
  return { linkId, ...unlinkAudit }
}

type Case = {
  name: string
  seed: () => Promise<Record<string, unknown>>
  warning: string
  preview: (result: Result) => void
  applied: (seeded: Record<string, unknown>) => void
}

const cases: Case[] = [
  {
    name: 'delete-budget',
    seed: seedBudget,
    warning: LEGACY_DELETE_WARNING,
    preview: (result) =>
      expect(result).toMatchObject({
        wouldDelete: { id: 'plan', name: 'Food', budgetPeriodCount: 2 },
        undoSupport: 'unsupported_budget_undo',
        message: expect.stringContaining('This cannot be undone.'),
      }),
    applied: () => {
      expect(row('budgets', 'plan')).toBeUndefined()
      expect(rows('budget_periods')).toEqual([])
      expect(
        rows('audit_log').filter((entry) => entry.entity === 'budget' && entry.action === 'delete')
      ).toHaveLength(1)
    },
  },
  {
    name: 'delete-bucket',
    seed: seedBuckets,
    warning: LEGACY_DELETE_WARNING,
    preview: (result) =>
      expect(result).toMatchObject({ action: 'would_delete', wouldDelete: { name: 'Spare' } }),
    applied: () => {
      expect(rows('cashflow_buckets').map((bucket) => bucket.name)).toEqual(['Savings'])
      expect(rows('cashflow_bucket_allocations')).toHaveLength(1)
    },
  },
  {
    name: 'delete-credit-card-statement',
    seed: seedVoidedLinkStatement,
    warning: LEGACY_DELETE_WARNING,
    preview: (result) =>
      expect(result).toMatchObject({ action: 'would_delete', wouldDelete: { id: 's1' } }),
    applied: ({ linkId }) => {
      expect(row('credit_card_statements', 's1')).toBeUndefined()
      expect(row('card_statement_payment_links', String(linkId))).toMatchObject({
        statement_id: null,
        original_statement_id: 's1',
      })
    },
  },
  {
    name: 'unlink-card-statement-payment',
    seed: seedActiveLink,
    warning: LEGACY_UNLINK_WARNING,
    preview: (result) =>
      expect(result).toMatchObject({
        wouldVoid: { voidedAt: null },
        wouldUpdateStatement: { before: { paidAmount: 4 }, after: { paidAmount: 0 } },
      }),
    applied: ({ linkId }) => {
      expect(row('card_statement_payment_links', String(linkId))?.voided_at).toEqual(
        expect.any(String)
      )
      expect(row('credit_card_statements', 's1')).toMatchObject({ paid_amount: 0 })
    },
  },
]

describe.each(cases)(
  '$name apply gate on real SQLite',
  ({ name, seed, warning, preview, applied }) => {
    it('declares destructive effects and an optional apply flag', () => {
      const tool = tools.find((item) => item.name === name)!
      expect(tool.effects?.destructive).toBe(true)
      expect(tool.schema.shape.apply.isOptional()).toBe(true)
      expect(tool.schema.shape.dryRun.isOptional()).toBe(true)
    })

    it('previews without writing when apply and dryRun are omitted', async () => {
      const seeded = await seed()
      const before = ledger()
      const result = await run(name, seeded)
      expect(result).toMatchObject({
        success: true,
        dryRun: true,
        requiresApply: true,
        message: expect.stringMatching(
          /Re-run with apply:true \(--apply on the command line\) to \w+ it\.$/
        ),
      })
      expect(result).not.toHaveProperty('warning')
      preview(result)
      expect(ledger()).toEqual(before)
    })

    it('previews with explicit apply:false even with legacy dryRun:false', async () => {
      const seeded = await seed()
      const before = ledger()
      const result = await run(name, { ...seeded, apply: false, dryRun: false })
      expect(result).toMatchObject({ success: true, dryRun: true, requiresApply: true })
      expect(result).not.toHaveProperty('warning')
      expect(ledger()).toEqual(before)
    })

    it('acts with apply:true and no warning', async () => {
      const seeded = await seed()
      const result = await run(name, { ...seeded, apply: true })
      expect(result).toMatchObject({ success: true })
      expect(result).not.toHaveProperty('requiresApply')
      expect(result).not.toHaveProperty('warning')
      applied(seeded)
    })

    it('still acts with legacy dryRun:false and warns', async () => {
      const seeded = await seed()
      const result = await run(name, { ...seeded, dryRun: false })
      expect(result).toMatchObject({ success: true, warning })
      applied(seeded)
    })

    it('refuses apply:true with dryRun:true without writing', async () => {
      const seeded = await seed()
      const before = ledger()
      expect(await run(name, { ...seeded, apply: true, dryRun: true })).toEqual({
        success: false,
        reason:
          name === 'unlink-card-statement-payment'
            ? 'unlink_apply_conflict'
            : 'delete_apply_conflict',
        message: 'Use either apply:true or dryRun:true, not both.',
      })
      expect(ledger()).toEqual(before)
    })
  }
)

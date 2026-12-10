// @vitest-environment node
import { createHash } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createStorageContext } from './app-data-dir.js'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import type * as DatabaseModule from './database.js'
import { ACTION_TO_TIP } from './insights/education-content.js'
import { parseToolInput, unwrapSchema } from './tool-input.js'
import type { ToolDefinition } from './tools.js'

const witnessInputs: Partial<Record<string, Record<string, unknown>>> = {
  'audit-show': { id: 'audit' },
  'convert-currency': { amount: 12.5, from: 'USD', to: 'USD' },
  'credit-card-cycle-explain': { accountId: 'card', purchaseDate: '2026-05-14' },
  'export-data': { format: 'csv' },
  'get-budget-status': { budgetId: 'budget' },
  'get-credit-card-status': { accountId: 'card' },
  'get-goal-status': { goalId: 'goal' },
  'get-recurring-expected-vs-paid': { startDate: '2026-05-01', endDate: '2026-05-31' },
  'get-spending-recap': { type: 'monthly' },
  'list-card-statement-payment-links': { statementId: 'statement' },
  'list-source-coverage': { accountId: 'bank' },
  'preview-consumption-classifications': {
    allocations: [{ transactionId: 'purchase', builtinRole: 'purchase' }],
  },
  'read-notebook': { path: 'fixture.md' },
}

const actionWitnesses: Partial<
  Record<string, { freeTextAction?: true; inputs: Record<string, unknown>[] }>
> = {
  // These action strings select data rather than dispatch commands. Exercise meaningful
  // selectors, a nonmatching string and omission; arbitrary filter text has no finite enum.
  'audit-list': {
    freeTextAction: true,
    inputs: [
      {},
      ...['create', 'update', 'delete', 'fixture-unknown'].map((action) => ({ action })),
    ],
  },
  'get-education-tip': {
    freeTextAction: true,
    inputs: [
      {},
      ...[...Object.keys(ACTION_TO_TIP), 'fixture-unknown'].map((action) => ({ action })),
    ],
  },
}

function seedLedger(dbPath: string) {
  const db = new Database(dbPath)
  try {
    db.pragma('foreign_keys = ON')
    runHostedTestMigrations(db)
    db.exec(`
      INSERT INTO settings (key, value) VALUES ('main_currency', 'USD');
      INSERT INTO accounts (id, name, type, currency, balance)
        VALUES ('bank', 'Fixture Bank', 'checking', 'USD', 8750);
      INSERT INTO accounts (id, name, type, currency, balance, credit_limit, statement_closing_day, payment_due_day)
        VALUES ('card', 'Fixture Card', 'credit_card', 'USD', -4000, 50000, 10, 25);
      INSERT INTO categories (id, name, type) VALUES ('fixture-food', 'Fixture Food', 'expense');
      INSERT INTO transactions (id, account_id, category_id, type, amount, currency, description, date, status, tags)
        VALUES ('purchase', 'bank', 'fixture-food', 'expense', 1250, 'USD', 'Groceries', '2026-05-14', 'posted', '["Fixture"]'),
               ('income', 'bank', NULL, 'income', 10000, 'USD', 'Payday', '2026-05-01', 'posted', '[]');
      INSERT INTO audit_log (id, entity, entity_id, action, before_json, after_json)
        VALUES ('audit', 'transaction', 'purchase', 'update', '{}', '{"amount":1250}');
      INSERT INTO category_suggestions
        (id, transaction_id, description, suggested_category_id, confidence, status)
        VALUES ('suggestion', 'purchase', 'Groceries', 'fixture-food', 0.75, 'pending');
      INSERT INTO budgets (id, name, amount, currency, period)
        VALUES ('budget', 'Food Budget', 6000, 'USD', 'monthly');
      INSERT INTO credit_card_statements
        (id, account_id, statement_start_date, statement_end_date, due_date, statement_balance, minimum_payment, currency)
        VALUES ('statement', 'card', '2026-04-11', '2026-05-10', '2026-05-25', 4000, 2500, 'USD');
      INSERT INTO goals (id, name, target_amount, current_amount, currency)
        VALUES ('goal', 'Emergency Fund', 20000, 5000, 'USD');
      INSERT INTO instrument_prices
        (id, instrument_key, asset_type, provider, instrument_id, exchange, quote_currency, unit_price_decimal, quote_date)
        VALUES ('quote', 'v1|stock|manual|TEST|XNAS|USD', 'stock', 'manual', 'TEST', 'XNAS', 'USD', '15', '2026-05-14');
      INSERT INTO investments
        (id, symbol, name, type, quantity_decimal, avg_cost_basis_decimal, cost_basis_known, currency, instrument_key)
        VALUES ('holding', 'TEST', 'Fixture Holding', 'stock', '1', '10', 1, 'USD', 'v1|stock|manual|TEST|XNAS|USD');
      INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, account_id, active)
        VALUES ('rule', 'Fixture Bill', 2000, 'USD', 'expense', 'monthly', '2026-05-12', 'bank', 1);
      INSERT INTO subscriptions (id, name, amount, currency, billing_cycle, next_billing_date, account_id)
        VALUES ('subscription', 'Fixture Subscription', 800, 'USD', 'monthly', '2026-05-20', 'bank');
      INSERT INTO receivables (id, payer, amount, currency, due_date, status)
        VALUES ('receivable', 'Fixture Payer', 2000, 'USD', '2026-05-20', 'open');
    `)
  } finally {
    db.close()
  }
}

function snapshotHome(root: string) {
  const snapshot = new Map<string, { content: string | null; mtime: bigint; ctime: bigint }>()
  function visit(path: string) {
    const stats = lstatSync(path, { bigint: true })
    snapshot.set(relative(root, path), {
      content: stats.isFile()
        ? createHash('sha256').update(readFileSync(path)).digest('hex')
        : null,
      mtime: stats.mtimeNs,
      ctime: stats.ctimeNs,
    })
    if (stats.isDirectory()) for (const name of readdirSync(path).sort()) visit(join(path, name))
  }
  visit(root)
  return snapshot
}

let home: string | undefined
let registry: ToolDefinition[]
let database: typeof DatabaseModule | undefined

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'shikin-tool-effects-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('APPDATA', join(home, 'AppData', 'Roaming'))
  vi.stubEnv('XDG_DATA_HOME', join(home, '.local', 'share'))
  vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
  vi.stubEnv('SHIKIN_RESPECT_XDG_DATA_HOME', '0')
  vi.stubEnv('SHIKIN_MIGRATE_LEGACY_DATA', '0')
  const temp = join(home, 'tmp')
  mkdirSync(temp)
  vi.stubEnv('TMPDIR', temp)
  vi.stubEnv('TMP', temp)
  vi.stubEnv('TEMP', temp)
  expect(tmpdir()).toBe(temp)
  vi.setSystemTime(new Date('2026-05-15T12:00:00.000Z'))

  const storage = createStorageContext()
  mkdirSync(storage.notebookDir, { recursive: true })
  writeFileSync(join(storage.notebookDir, 'fixture.md'), '# Fixture note\n')
  seedLedger(storage.databasePath)
  // Resolve the registry and database only after all paths point into the temp HOME.
  const { tools } = await import('./tools.js')
  registry = tools
  database = await import('./database.js')
  expect(database.getDatabasePath()).toBe(storage.databasePath)
})

afterAll(() => {
  try {
    database?.close()
  } finally {
    if (home) rmSync(home, { recursive: true, force: true })
    vi.unstubAllEnvs()
    vi.useRealTimers()
  }
})

it('declares read-only behavior or a write target for every registered tool', () => {
  const undeclared = registry
    .filter(({ effects }) => effects?.readOnly !== true && !effects?.writesTo?.length)
    .map(({ name }) => name)
  expect(undeclared).toEqual([])
})

it('executes every declared read-only tool without changing SQLite or any file in HOME', async () => {
  const readOnlyTools = registry.filter(({ effects }) => effects?.readOnly === true)
  expect(readOnlyTools.length).toBeGreaterThan(0)
  // Open the database before observing effects: storage preparation and WAL setup are connection work.
  database!.query('SELECT data_revision FROM app_data_state WHERE id = 1')
  const changesBefore = database!.query('SELECT total_changes() AS changes')
  const filesBefore = snapshotHome(home!)

  for (const tool of readOnlyTools) {
    expect(tool.effects?.writesTo ?? [], tool.name).toEqual([])
    expect(tool.effects?.destructive, tool.name).not.toBe(true)
    const { action, apply, dryRun } = tool.schema.shape
    const witnesses = actionWitnesses[tool.name]
    if ((action || apply || dryRun) && !witnesses) {
      throw new Error(
        `${tool.name} is declared read-only but has untested action/apply/dryRun options.`
      )
    }
    if (action && witnesses) {
      const actionSchema = unwrapSchema(action)
      if (actionSchema instanceof z.ZodEnum) {
        expect(
          new Set(witnesses.inputs.map((input) => input.action)),
          `${tool.name} actions`
        ).toEqual(new Set(actionSchema.options))
      } else {
        expect(witnesses.freeTextAction, `${tool.name} needs enumerable action values`).toBe(true)
        expect(actionSchema, `${tool.name} must still use a free-text action`).toBeInstanceOf(
          z.ZodString
        )
      }
    }

    // An empty input lets the real schema supply defaults; tools that need more get a witness above.
    let inputs = witnesses?.inputs ?? [witnessInputs[tool.name] ?? {}]
    expect(inputs.length, `${tool.name} needs a witness input`).toBeGreaterThan(0)
    for (const flag of ['apply', 'dryRun'] as const) {
      if (!tool.schema.shape[flag]) continue
      expect(unwrapSchema(tool.schema.shape[flag]), `${tool.name} ${flag}`).toBeInstanceOf(
        z.ZodBoolean
      )
      inputs = inputs.flatMap((input) => [
        input,
        { ...input, [flag]: true },
        { ...input, [flag]: false },
      ])
    }

    for (const input of inputs) {
      const witness = `${tool.name} ${JSON.stringify(input)}`
      const result = await tool.execute(parseToolInput(tool.schema, input))
      expect(result, witness).toBeTruthy()
      expect(result, witness).not.toMatchObject({ success: false })
      expect(
        database!.query('SELECT total_changes() AS changes'),
        `${witness} changed SQLite rows`
      ).toEqual(changesBefore)
      expect(snapshotHome(home!), `${witness} changed files under HOME`).toEqual(filesBefore)
    }
  }
})

// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createStorageContext } from './app-data-dir.js'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { close, execute, getDatabasePath, query } from './database.js'
import { createMcpServer } from './mcp-server.js'
import { builtInTools } from './tools.js'
import * as ulid from './ulid.js'

const server = createMcpServer()
const client = new Client({ name: 'call-through-sqlite-test', version: '1.0.0' })

beforeAll(async () => {
  // The Vitest hermetic setup assigns a separate temporary HOME to each test file.
  const { databasePath, notebookDir } = createStorageContext()
  expect(getDatabasePath()).toBe(databasePath)
  mkdirSync(dirname(databasePath), { recursive: true })
  mkdirSync(notebookDir, { recursive: true })
  writeFileSync(join(notebookDir, 'fixture.md'), '# Fixture note\n')
  const db = new Database(databasePath)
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
      INSERT INTO transactions (id, account_id, category_id, type, amount, currency, description, date, status)
        VALUES ('purchase', 'bank', 'fixture-food', 'expense', 1250, 'USD', 'Groceries', '2026-05-14', 'posted');
      INSERT INTO audit_log (id, entity, entity_id, action, before_json, after_json)
        VALUES ('audit', 'transaction', 'purchase', 'update', '{}', '{"amount":1250}');
      INSERT INTO budgets (id, name, amount, currency, period)
        VALUES ('budget', 'Fixture Budget', 6000, 'USD', 'monthly');
      INSERT INTO goals (id, name, target_amount, current_amount, currency)
        VALUES ('goal', 'Emergency Fund', 20000, 5000, 'USD');
      INSERT INTO credit_card_statements
        (id, account_id, statement_start_date, statement_end_date, due_date, statement_balance, minimum_payment, currency)
        VALUES ('statement', 'card', '2026-04-11', '2026-05-10', '2026-05-25', 4000, 2500, 'USD');
    `)
  } finally {
    db.close()
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
})

afterAll(async () => {
  try {
    await client.close()
    await server.close()
  } finally {
    close()
  }
})

const direct = (name: string, args: Record<string, unknown>) =>
  client.callTool({ name, arguments: args }).then((result) => CallToolResultSchema.parse(result))
const delegated = (name: string, args: Record<string, unknown>, readOnly = false) =>
  direct(readOnly ? 'call-read-only-tool' : 'call-tool', { name, arguments: args })

function text(result: CallToolResult): string {
  const first = result.content[0]
  if (first?.type !== 'text') throw new Error('Expected an MCP text result')
  return first.text
}

it('keeps the same reads, dry runs, domain failures and plugin refusals as direct calls', async () => {
  const count = () => query('SELECT total_changes() AS changes')
  const before = count()
  const addInputs = {
    amount: 7.5,
    type: 'expense',
    description: 'Coffee',
    category: 'Fixture Food',
    accountId: 'bank',
    date: '2026-05-15',
    dryRun: true,
  }
  // The real preview includes a newly generated transaction ID, so give both calls the same ID.
  const id = vi.spyOn(ulid, 'generateId').mockReturnValue('01KJMHCS9B7AMNCQSY23BGPNT1')
  try {
    const accounts = await direct('list-accounts', {})
    expect(accounts.isError).toBeUndefined()
    expect(JSON.parse(text(accounts)).accounts).toHaveLength(2)
    expect(await delegated('list-accounts', {})).toEqual(accounts)
    const add = await direct('add-transaction', addInputs)
    expect(add.isError).toBeUndefined()
    expect(JSON.parse(text(add))).toMatchObject({ success: true, dryRun: true })
    expect(await delegated('add-transaction', addInputs)).toEqual(add)
  } finally {
    id.mockRestore()
  }

  const missing = { transactionId: 'missing-purchase' }
  const failure = await direct('delete-transaction', missing)
  expect(failure.isError).toBe(true)
  expect(JSON.parse(text(failure))).toMatchObject({ errorType: 'execution_error' })
  expect(await delegated('delete-transaction', missing)).toEqual(failure)

  const plugin = { pluginId: 'not-enabled', trustedLocal: true, approvePermissions: true }
  const refusal = await direct('enable-plugin', plugin)
  expect(refusal.isError).toBe(true)
  expect(JSON.parse(text(refusal))).toMatchObject({ errorType: 'unavailable_error' })
  expect(await delegated('enable-plugin', plugin)).toEqual(refusal)
  expect(count()).toEqual(before)
})

it('reads hidden card statements through the read-only helper without opening cards', async () => {
  const name = 'list-credit-card-statements'
  expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain(name)
  const args = { accountId: 'card' }
  const statements = await direct(name, args)
  expect(statements.isError).toBeUndefined()
  expect(JSON.parse(text(statements)).statements).toMatchObject([{ id: 'statement' }])
  expect(await delegated(name, args, true)).toEqual(statements)
})

it('rejects extra top-level arguments on every path, even for strict target schemas', async () => {
  const name = 'preview-consumption-classifications'
  const args = { allocations: [{ transactionId: 'purchase', builtinRole: 'purchase' }] }
  const withExtra = { ...args, clientExtra: 'ignored' }
  expect((await direct(name, args)).isError).toBeUndefined()
  const rejected = await direct(name, withExtra)
  expect(rejected.isError).toBe(true)
  expect(JSON.parse(text(rejected))).toMatchObject({
    errorType: 'validation_error',
    issues: [
      { code: 'unrecognized_keys', message: "Unrecognized key(s) in object: 'clientExtra'" },
    ],
  })
  expect(await delegated(name, withExtra)).toEqual(rejected)
  expect(await delegated(name, withExtra, true)).toEqual(rejected)
})

it('rejects a misplaced category filter instead of answering for all categories', async () => {
  const name = 'get-spending-summary'
  const window = { period: 'custom', startDate: '2026-05-01', endDate: '2026-05-31' }
  const misplaced = { ...window, categoryId: 'fixture-food' }
  const changes = query('SELECT total_changes() AS changes')
  const rejected = await direct(name, misplaced)
  expect(rejected.isError).toBe(true)
  const payload = JSON.parse(text(rejected))
  expect(payload).toMatchObject({ errorType: 'validation_error' })
  expect(payload.issues[0].message).toContain("'scope.categoryIds' instead of 'categoryId'")
  expect(await delegated(name, misplaced)).toEqual(rejected)
  expect(await delegated(name, misplaced, true)).toEqual(rejected)

  const scoped = await direct(name, { ...window, scope: { categoryIds: ['fixture-food'] } })
  expect(scoped.isError).toBeUndefined()
  expect(query('SELECT total_changes() AS changes')).toEqual(changes)
})

it('rejects tool inputs placed beside the arguments of a call-through helper', async () => {
  for (const helper of ['call-tool', 'call-read-only-tool']) {
    const result = await direct(helper, { name: 'list-accounts', arguments: {}, accountId: 'bank' })
    expect(result.isError).toBe(true)
    const { issues } = JSON.parse(text(result))
    expect(issues[0]).toMatchObject({ code: 'unrecognized_keys' })
    expect(issues[0].message).toContain('inside "arguments"')
  }
})

it('accepts an omitted arguments object through both helpers', async () => {
  const expected = await direct('list-accounts', {})
  for (const helper of ['call-tool', 'call-read-only-tool']) {
    expect(await direct(helper, { name: 'list-accounts' })).toEqual(expected)
  }
})

it('executes every declared built-in read through MCP without changing the SQLite dump', async () => {
  // List every read that needs inputs for a successful execution rather than skipping it.
  const witnesses: Partial<Record<string, Record<string, unknown>>> = {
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
  const reads = builtInTools.filter(({ effects }) => effects?.readOnly === true)
  expect(reads.length).toBeGreaterThan(0)
  const changes = query('SELECT total_changes() AS changes')
  const db = new Database(getDatabasePath(), { readonly: true })
  try {
    const before = db.serialize()
    for (const { name } of reads) {
      const result = await delegated(name, witnesses[name] ?? {}, true)
      expect(result.isError, `${name}: ${text(result)}`).toBeUndefined()
      expect(JSON.parse(text(result)), name).toMatchObject({ success: true })
      expect(db.serialize().equals(before), `${name} changed the SQLite dump`).toBe(true)
      expect(query('SELECT total_changes() AS changes'), name).toEqual(changes)
    }
  } finally {
    db.close()
  }
  process.stdout.write(`MCP SQLite read-only sweep: ${reads.length} built-in tools\n`)
})

it('previews the same delete without changing rows, and deletes only on explicit apply', async () => {
  const name = 'delete-transaction'
  const args = { transactionId: 'purchase' }
  const rows = () => query('SELECT * FROM transactions WHERE id = ?', ['purchase'])
  const count = () => query('SELECT total_changes() AS changes')
  const before = rows()
  const countBefore = count()
  expect(before).toHaveLength(1)
  const preview = await direct(name, args)
  expect(preview.isError).toBeUndefined()
  expect(JSON.parse(text(preview))).toMatchObject({
    success: true,
    dryRun: true,
    requiresApply: true,
  })
  expect(await delegated(name, args)).toEqual(preview)
  expect(rows()).toEqual(before)
  expect(count()).toEqual(countBefore)

  // dryRun:false alone is not consent: nothing is deleted and the failure says what to pass.
  const legacy = await direct(name, { ...args, dryRun: false })
  expect(legacy.isError).toBe(true)
  expect(JSON.parse(text(legacy))).toMatchObject({ success: false, reason: 'apply_required' })
  expect(await delegated(name, { ...args, dryRun: false })).toEqual(legacy)
  expect(rows()).toEqual(before)
  expect(count()).toEqual(countBefore)

  // Roll back the direct call so the delegated apply starts against the identical rows.
  const apply = { ...args, apply: true }
  execute('SAVEPOINT direct_delete')
  let expected
  try {
    expected = await direct(name, apply)
    expect(expected.isError).toBeUndefined()
    expect(rows()).toEqual([])
  } finally {
    execute('ROLLBACK TO direct_delete')
    execute('RELEASE direct_delete')
  }
  expect(rows()).toEqual(before)
  expect(await delegated(name, apply)).toEqual(expected)
  expect(rows()).toEqual([])
})

it('fails schema errors with the same envelope on direct and delegated calls', async () => {
  const name = 'delete-transaction'
  const args = { transactionId: 42, apply: true }
  const before = query('SELECT total_changes() AS changes')
  const directFailure = await direct(name, args)
  expect(directFailure.isError).toBe(true)
  expect(JSON.parse(text(directFailure))).toMatchObject({
    errorType: 'validation_error',
    issues: [{ field: 'transactionId', code: 'invalid_type' }],
  })
  expect(await delegated(name, args)).toEqual(directFailure)
  expect(query('SELECT total_changes() AS changes')).toEqual(before)
})

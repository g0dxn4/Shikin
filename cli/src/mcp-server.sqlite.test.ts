// @vitest-environment node
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createStorageContext } from './app-data-dir.js'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { close, execute, getDatabasePath, query } from './database.js'
import { createMcpServer } from './mcp-server.js'
import * as ulid from './ulid.js'

const server = createMcpServer()
const client = new Client({ name: 'call-through-sqlite-test', version: '1.0.0' })

beforeAll(async () => {
  // The Vitest hermetic setup assigns a separate temporary HOME to each test file.
  const { databasePath } = createStorageContext()
  expect(getDatabasePath()).toBe(databasePath)
  mkdirSync(dirname(databasePath), { recursive: true })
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

it('pins the SDK-versus-Shikin schema failure difference without changing rows', async () => {
  const name = 'delete-transaction'
  const args = { transactionId: 42, apply: true }
  const before = query('SELECT total_changes() AS changes')
  const sdkFailure = await direct(name, args)
  expect(sdkFailure.isError).toBe(true)
  expect(text(sdkFailure)).toContain('Input validation error')
  const delegatedFailure = await delegated(name, args)
  expect(delegatedFailure.isError).toBe(true)
  expect(JSON.parse(text(delegatedFailure))).toMatchObject({
    errorType: 'validation_error',
    issues: [{ field: 'transactionId', code: 'invalid_type' }],
  })
  expect(query('SELECT total_changes() AS changes')).toEqual(before)
})

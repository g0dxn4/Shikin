// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createStorageContext } from './app-data-dir.js'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { close, execute, getDatabasePath, query } from './database.js'
import { createMcpServer } from './mcp-server.js'
import { builtInTools, tools } from './tools.js'

const readsOnly = ({ effects }: { effects?: (typeof builtInTools)[number]['effects'] }) =>
  effects?.readOnly === true && !effects.writesTo?.length && effects.destructive !== true
const readNames = builtInTools
  .filter((tool) => readsOnly(tool) && !tool.mcpUnavailableMessage)
  .map(({ name }) => name)

const defaultServer = createMcpServer(tools, { readOnly: true })
const allServer = createMcpServer(tools, { readOnly: true, toolsets: 'all' })
const client = new Client({ name: 'questions-only-test', version: '1.0.0' })
const allClient = new Client({ name: 'questions-only-all-test', version: '1.0.0' })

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
  for (const [server, connected] of [
    [defaultServer, client],
    [allServer, allClient],
  ] as const) {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await connected.connect(clientTransport)
  }
})

afterAll(async () => {
  try {
    await client.close()
    await allClient.close()
    await defaultServer.close()
    await allServer.close()
  } finally {
    close()
  }
})

const parse = (result: unknown) => CallToolResultSchema.parse(result)
function text(result: CallToolResult): string {
  const first = result.content[0]
  if (first?.type !== 'text') throw new Error('Expected an MCP text result')
  return first.text
}
const rows = () => query('SELECT * FROM transactions WHERE id = ?', ['purchase'])

it('lists only audited read tools and no way to run anything else', async () => {
  expect(readNames.length).toBeGreaterThan(0)
  const everyday = (await client.listTools()).tools
  const names = everyday.map(({ name }) => name)
  expect(names).toEqual(expect.arrayContaining(['automation-context', 'open-tool-group']))
  expect(names).toContain('call-read-only-tool')
  expect(names).not.toContain('call-tool')

  const all = (await allClient.listTools()).tools
  expect(all.map(({ name }) => name).sort()).toEqual([...readNames].sort())
  for (const listed of [...everyday, ...all]) {
    expect(listed.annotations, listed.name).toMatchObject({ readOnlyHint: true })
    expect(listed.annotations?.destructiveHint, listed.name).toBeUndefined()
  }
  for (const write of [
    'add-transaction',
    'delete-transaction',
    'update-transaction',
    'restore-database',
    'enable-plugin',
    'call-tool',
  ]) {
    expect(all.map(({ name }) => name)).not.toContain(write)
  }
  expect(client.getInstructions()).toContain('for questions only')
  expect(client.getInstructions()).not.toContain('apply:true')
})

it('advertises each read tool with its full input schema', async () => {
  const summary = (await allClient.listTools()).tools.find(
    ({ name }) => name === 'get-spending-summary'
  )
  expect(summary?.inputSchema).toMatchObject({
    type: 'object',
    additionalProperties: false,
    properties: {
      period: { type: 'string', enum: ['week', 'month', 'year', 'custom'] },
      scope: { type: 'object', properties: { categoryIds: { type: 'array' } } },
    },
  })
  const group = JSON.parse(
    text(parse(await client.callTool({ name: 'open-tool-group', arguments: { group: 'cards' } })))
  ) as { tools: Array<{ name: string; inputSchema: { properties: object } }> }
  expect(group.tools.length).toBeGreaterThan(0)
  const hidden = group.tools.map(({ name }) => name)
  expect(hidden).not.toContain('create-credit-card-statement')
  expect(group.tools.every(({ inputSchema }) => 'properties' in inputSchema)).toBe(true)
})

it('refuses every write route and leaves the ledger untouched', async () => {
  const changes = query('SELECT total_changes() AS changes')
  const before = rows()
  expect(before).toHaveLength(1)

  for (const route of [
    { name: 'call-tool', arguments: { name: 'delete-transaction', arguments: {} } },
    { name: 'delete-transaction', arguments: { transactionId: 'purchase', apply: true } },
    { name: 'add-transaction', arguments: { amount: 1, type: 'expense', description: 'x' } },
  ]) {
    const outcome = await client.callTool(route).then(
      (result) => parse(result),
      (error: unknown) => error
    )
    expect(outcome instanceof Error || (outcome as CallToolResult).isError === true).toBe(true)
  }

  const viaReadHelper = parse(
    await client.callTool({
      name: 'call-read-only-tool',
      arguments: {
        name: 'delete-transaction',
        arguments: { transactionId: 'purchase', apply: true },
      },
    })
  )
  expect(viaReadHelper.isError).toBe(true)
  expect(JSON.parse(text(viaReadHelper))).toMatchObject({
    errorType: 'unavailable_error',
    reason: 'unknown_tool',
    message: expect.stringContaining('questions-only'),
  })
  expect(rows()).toEqual(before)
  expect(query('SELECT total_changes() AS changes')).toEqual(changes)
})

it('opens the ledger read-only so SQLite itself refuses a write', () => {
  expect(query("SELECT description FROM transactions WHERE id = 'purchase'")).toEqual([
    { description: 'Groceries' },
  ])
  expect(() =>
    execute("UPDATE transactions SET description = 'changed' WHERE id = 'purchase'")
  ).toThrow(/readonly/i)
  expect(() => execute("DELETE FROM transactions WHERE id = 'purchase'")).toThrow(/readonly/i)
  expect(() => execute("INSERT INTO settings (key, value) VALUES ('x', 'y')")).toThrow(/readonly/i)
  expect(query("SELECT description FROM transactions WHERE id = 'purchase'")).toEqual([
    { description: 'Groceries' },
  ])
})

it('executes every declared built-in read on the read-only ledger without changing it', async () => {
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
  const db = new Database(getDatabasePath(), { readonly: true })
  try {
    const before = db.serialize()
    for (const name of readNames) {
      const result = parse(await allClient.callTool({ name, arguments: witnesses[name] ?? {} }))
      expect(result.isError, `${name}: ${text(result)}`).toBeUndefined()
      expect(JSON.parse(text(result)), name).toMatchObject({ success: true })
      expect(db.serialize().equals(before), `${name} changed the SQLite dump`).toBe(true)
    }
  } finally {
    db.close()
  }
})

it('rejects unknown keys on read tools here too', async () => {
  const result = parse(
    await client.callTool({
      name: 'call-read-only-tool',
      arguments: { name: 'get-spending-summary', arguments: { categoryId: 'fixture-food' } },
    })
  )
  expect(result.isError).toBe(true)
  expect(JSON.parse(text(result))).toMatchObject({ errorType: 'validation_error' })
})

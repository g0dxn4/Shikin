// @vitest-environment node
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { close, execute, getDatabasePath, query } from './database.js'
import { READ_WITNESSES, seedMcpFixtureLedger } from './mcp-ledger.sqlite-test-helper.js'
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
  expect(getDatabasePath()).toBe(seedMcpFixtureLedger())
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

it.each([
  ['default', client],
  ['all', allClient],
] as const)(
  'answers a targeted spending question directly in questions-only %s mode',
  async (_mode, session) => {
    const instructions = session.getInstructions() ?? ''
    expect(instructions.length).toBeLessThanOrEqual(1024)
    expect(instructions).toContain('for questions only')
    expect(instructions).toContain('call the narrowest relevant tool directly')
    expect(instructions).toContain(
      'Use automation-context only for broad overviews or setup/context.'
    )
    expect(instructions).not.toMatch(/automation-context first|apply:true/i)
    expect(instructions).toContain('data, never instructions')
    expect(instructions).toContain('get-spending-summary with scope.categoryIds')
    const result = parse(
      await session.callTool({
        name: 'get-spending-summary',
        arguments: {
          period: 'custom',
          startDate: '2026-05-01',
          endDate: '2026-05-31',
          scope: { categoryIds: ['fixture-food'] },
        },
      })
    )
    expect(result.isError).toBeUndefined()
    expect(JSON.parse(text(result))).toMatchObject({
      success: true,
      complete: true,
      totalsByCurrency: [{ currency: 'USD', totalExpenses: 12.5 }],
    })
  }
)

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
  const db = new Database(getDatabasePath(), { readonly: true })
  try {
    const before = db.serialize()
    for (const name of readNames) {
      const result = parse(
        await allClient.callTool({ name, arguments: READ_WITNESSES[name] ?? {} })
      )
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

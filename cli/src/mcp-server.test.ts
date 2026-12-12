// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import {
  CallToolResultSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { describe, expect, it, vi, type Mock } from 'vitest'
import { z } from 'zod'
import { enableTrustedLocalPlugin, loadEnabledPluginToolDefinitions } from './plugins.js'

vi.mock('./database.js', () => ({
  query: vi.fn(),
  execute: vi.fn(),
  transaction: vi.fn(),
  close: vi.fn(),
  backupDatabase: vi.fn(),
  restoreDatabase: vi.fn(),
  DATABASE_BACKUP_SETTING_KEY: 'database_backups',
}))

const { query, execute, transaction } = await import('./database.js')
const { builtInTools, tools } = await import('./tools.js')
const { createMcpServer, createMcpToolHandler, registerMcpResources, registerMcpTools } =
  await import('./mcp-server.js')

describe('MCP tool registration', () => {
  it('keeps tool names unique and client-safe', () => {
    const toolNames = tools.map((tool) => tool.name)

    expect(new Set(toolNames).size).toBe(toolNames.length)
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      expect(tool.description.trim()).not.toBe('')
      if (tool.cliUnavailableMessage && tool.mcpUnavailableMessage) {
        expect(tool.cliUnavailableMessage).toBe(tool.mcpUnavailableMessage)
      }
    }
  })

  it('registers the current shared tool catalog', () => {
    const registerTool = vi.fn()

    registerMcpTools({ registerTool } as never, tools)

    const toolNames = registerTool.mock.calls.map(([name]) => name)

    expect(tools).toHaveLength(118)
    expect(toolNames).toEqual(tools.map((tool) => tool.name))
    expect(toolNames).toEqual(
      expect.arrayContaining([
        'get-spending-recap',
        'save-spending-recap',
        'record-card-payment',
        'credit-card-cycle-explain',
        'create-placeholder-transaction',
        'list-placeholder-transactions',
        'resolve-placeholder-transaction',
        'split-placeholder-transaction',
        'tag-transaction',
        'untag-transaction',
        'list-tags',
        'create-subscription-from-transaction',
        'list-subscriptions',
        'create-subscription',
        'create-credit-card-statement',
        'get-recurring-expected-vs-paid',
        'allocate-income',
        'review-suggestions',
        'backup-database',
        'restore-database',
        'undo',
        'finance-sanity-check',
        'audit-list',
        'audit-show',
        'automation-context',
        'finance-profile',
        'export-data',
        'get-spending-summary',
        'get-education-tip',
        'generate-portfolio-review',
        'manage-investment',
        'list-investments',
        'finalize-staged-statement-history',
        'match-transfer-transactions',
        'manage-receivable',
        'list-receivables',
        'match-receivable',
        'unmatch-transfer-transactions',
        'unmatch-receivable',
        'list-plugins',
        'enable-plugin',
        'disable-plugin',
        'correct-transaction-metadata',
        'set-transaction-consumption',
        'clear-transaction-consumption',
        'update-bucket',
        'delete-bucket',
        'reverse-bucket-allocation',
        'correct-bucket-allocation',
        'set-source-coverage',
        'list-source-coverage',
        'settle-staged-transactions',
        'supersede-reconciliation-bridge',
        'bind-transaction-import-identity',
        'link-card-statement-payment',
        'unlink-card-statement-payment',
        'list-card-statement-payment-links',
        'get-runtime-diagnostics',
      ])
    )
  })

  it('passes conservative MCP annotations only for tools that declare effects', () => {
    const registerTool = vi.fn()

    const unauditedTool = {
      name: 'unaudited-tool',
      description: 'A tool without an effects declaration',
      schema: z.object({}),
      execute: async () => ({ success: true }),
    }
    registerMcpTools({ registerTool } as never, [...tools, unauditedTool])

    type Registration = [string, { annotations?: unknown; inputSchema: unknown }, unknown]
    const byName = new Map(
      (registerTool.mock.calls as Registration[]).map((call) => [call[0], call])
    )
    const annotationsOf = (name: string) => byName.get(name)?.[1].annotations
    expect(typeof byName.get('get-spending-recap')?.[2]).toBe('function')
    expect(annotationsOf('get-spending-recap')).toEqual({ readOnlyHint: true })
    expect(annotationsOf('save-spending-recap')).toEqual({
      readOnlyHint: false,
      idempotentHint: true,
    })
    expect(annotationsOf('list-accounts')).toEqual({ readOnlyHint: true })

    const annotated = (registerTool.mock.calls as Registration[])
      .filter((call) => call[1].annotations !== undefined)
      .map(([name]) => name)
      .sort()
    const declaredAnnotations = tools
      .filter(
        (tool) =>
          typeof tool.effects?.readOnly === 'boolean' ||
          Boolean(tool.effects?.writesTo?.length) ||
          tool.effects?.destructive === true ||
          typeof tool.effects?.idempotent === 'boolean'
      )
      .map((tool) => tool.name)
      .sort()
    expect(annotated).toEqual(declaredAnnotations)
    expect(annotationsOf('query-transactions')).toEqual({ readOnlyHint: true })
    expect(annotationsOf('get-runtime-diagnostics')).toEqual({
      readOnlyHint: true,
      idempotentHint: true,
    })
    expect(annotationsOf('import-transactions')).toMatchObject({ readOnlyHint: false })
    expect(annotationsOf('unaudited-tool')).toBeUndefined()
    expect(typeof byName.get('unaudited-tool')?.[2]).toBe('function')
  })

  it('lists a destructive delete and a read tool with the right MCP hints', async () => {
    const server = createMcpServer(tools, { toolsets: 'all' })
    const client = new Client({ name: 'annotation-test', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(serverTransport)
      await client.connect(clientTransport)

      const { tools: listedTools } = await client.listTools()
      const byName = new Map(listedTools.map((tool) => [tool.name, tool.annotations]))
      expect(byName.get('delete-budget')).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
      })
      expect(byName.get('list-accounts')).toEqual({ readOnlyHint: true })
    } finally {
      await client.close()
      await server.close()
    }
  })

  it('executes real shared tools through the MCP handler without CLI-only coercion', async () => {
    const queryMock = vi.mocked(query)
    const executeMock = vi.mocked(execute)
    const transactionMock = vi.mocked(transaction)
    queryMock.mockReset()
    executeMock.mockReset()
    transactionMock.mockReset()
    queryMock.mockImplementation((sql: string) => {
      if (String(sql).includes('FROM accounts')) {
        return [
          {
            id: 'acct-1',
            name: 'Checking',
            type: 'checking',
            currency: 'USD',
            balance: 12345,
            credit_limit: null,
            statement_closing_day: null,
            payment_due_day: null,
          },
        ]
      }
      if (String(sql).includes('FROM settings')) {
        return [{ value: JSON.stringify({ checking: 'acct-1', 'bad alias': 1 }) }]
      }
      throw new Error(`unexpected query: ${sql}`)
    })

    const listAccounts = tools.find((tool) => tool.name === 'list-accounts')
    expect(listAccounts).toBeDefined()
    expect(listAccounts?.effects).toEqual({ readOnly: true, writesTo: [] })

    const handler = createMcpToolHandler(listAccounts!)
    const filtered = await handler({ type: 'checking', _meta: { client: 'contract-test' } })
    const filteredPayload = JSON.parse(filtered.content[0]!.text)
    const unfiltered = await handler({ _meta: { client: 'contract-test' } })
    const unfilteredPayload = JSON.parse(unfiltered.content[0]!.text)

    queryMock.mockImplementation((sql: string) => {
      if (String(sql).includes('FROM accounts')) return []
      if (String(sql).includes('FROM settings')) return []
      throw new Error(`unexpected query: ${sql}`)
    })
    const missing = await handler({ _meta: { client: 'contract-test' } })
    const missingPayload = JSON.parse(missing.content[0]!.text)

    expect(filtered.isError).toBeUndefined()
    expect(unfiltered.isError).toBeUndefined()
    expect(missing.isError).toBeUndefined()
    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining('AND type = $1'), ['checking'])
    expect(queryMock.mock.calls.every(([sql]) => /^\s*SELECT\b/i.test(String(sql)))).toBe(true)
    expect(executeMock).not.toHaveBeenCalled()
    expect(transactionMock).not.toHaveBeenCalled()
    expect(filteredPayload).toEqual({
      success: true,
      accounts: [
        {
          id: 'acct-1',
          name: 'Checking',
          type: 'checking',
          currency: 'USD',
          balance: 123.45,
          accountMode: 'transactional',
          valuationMode: 'cash_plus_holdings',
          aliases: ['checking'],
        },
      ],
      message: 'Found 1 account.',
    })
    expect(unfilteredPayload).toEqual(filteredPayload)
    expect(missingPayload).toEqual({
      success: true,
      accounts: [],
      message: 'No accounts found.',
    })
  })

  it('strips MCP client metadata before schema validation', async () => {
    const execute = vi.fn(async ({ id }: { id: string }) => ({ success: true, id }))
    const handler = createMcpToolHandler({
      name: 'strict-tool',
      description: 'Test strict metadata handling',
      schema: z.object({ id: z.string() }).strict(),
      execute,
    })

    const result = await handler({ id: 'item-1', _meta: { client: 'contract-test' } })
    const payload = JSON.parse(result.content[0]!.text)

    expect(result.isError).toBeUndefined()
    expect(execute).toHaveBeenCalledWith({ id: 'item-1' })
    expect(payload).toEqual({ success: true, id: 'item-1' })
  })

  it('rejects a misplaced key instead of dropping it, naming the field that was meant', async () => {
    const execute = vi.fn(async () => ({ success: true }))
    const handler = createMcpToolHandler({
      name: 'scoped-tool',
      description: 'Test unknown key handling',
      schema: z.object({
        period: z.string().optional(),
        scope: z.object({ categoryIds: z.array(z.string()).optional() }).optional(),
      }),
      execute,
    })

    const result = await handler({ period: 'month', categoryId: 'food' })

    expect(result.isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      success: false,
      message: 'Tool input validation failed.',
      error: 'Tool input validation failed.',
      errorType: 'validation_error',
      issues: [
        {
          code: 'unrecognized_keys',
          path: [],
          message:
            "Unrecognized key(s) in object: 'categoryId'. Did you mean 'scope.categoryIds' instead of 'categoryId'?",
        },
      ],
    })
  })

  it('rejects unknown keys inside nested objects and array items, alongside other failures', async () => {
    const execute = vi.fn(async () => ({ success: true }))
    const handler = createMcpToolHandler({
      name: 'nested-tool',
      description: 'Test nested unknown key handling',
      schema: z.object({
        amount: z.number(),
        splits: z.array(z.object({ categoryId: z.string(), amountCentavos: z.number() })),
      }),
      execute,
    })

    const result = await handler({
      amount: 'ten',
      splits: [
        { categoryId: 'a', amountCentavos: 1 },
        { categoryId: 'b', amountCentavos: 2, amountCentavo: 3 },
      ],
    })

    expect(result.isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
    const { issues } = JSON.parse(result.content[0]!.text) as {
      issues: Array<{ code: string; field?: string; message: string }>
    }
    expect(issues.map(({ code, field }) => [code, field])).toEqual([
      ['unrecognized_keys', 'splits.1'],
      ['invalid_type', 'amount'],
    ])
    expect(issues[0]!.message).toBe(
      "Unrecognized key(s) in object: 'amountCentavo'. Did you mean 'splits[].amountCentavos' instead of 'amountCentavo'?"
    )
  })

  it('still accepts keys that open objects declare and keys a strict schema allows', async () => {
    const execute = vi.fn(async (input: unknown) => ({ success: true, input }))
    const handler = createMcpToolHandler({
      name: 'open-tool',
      description: 'Test open objects',
      schema: z.object({
        label: z.string(),
        extra: z.looseObject({ kept: z.string().optional() }).optional(),
        tags: z.record(z.string(), z.string()).optional(),
      }),
      execute,
    })

    const result = await handler({
      label: 'x',
      extra: { kept: 'a', anything: 1 },
      tags: { whatever: 'y' },
    })

    expect(result.isError).toBeUndefined()
    expect(execute).toHaveBeenCalledTimes(1)
  })
})

describe('MCP tool error envelopes', () => {
  it('returns stable unavailable responses for placeholder tools', async () => {
    const unavailableTool = {
      name: 'placeholder-unavailable-tool',
      description: 'Test placeholder unavailable tool',
      schema: z.object({}),
      mcpUnavailableMessage: 'This tool is unavailable in this release surface.',
      execute: vi.fn(),
    }
    const handler = createMcpToolHandler(unavailableTool)

    const result = await handler({ symbol: 'AAPL' })
    const payload = JSON.parse(result.content[0]!.text)

    expect(result.isError).toBe(true)
    expect(payload).toEqual({
      success: false,
      message: unavailableTool.mcpUnavailableMessage,
      error: unavailableTool.mcpUnavailableMessage,
      errorType: 'unavailable_error',
    })
  })

  it('keeps every real tool available except plugin enablement over MCP', () => {
    expect(tools.filter((tool) => tool.cliUnavailableMessage)).toEqual([])
    expect(tools.filter((tool) => tool.mcpUnavailableMessage).map((tool) => tool.name)).toEqual([
      'enable-plugin',
    ])
  })

  it('returns validation errors with a top-level error string and field-level issues', async () => {
    const execute = vi.fn()
    const handler = createMcpToolHandler({
      name: 'validate-input',
      description: 'Test validation envelope',
      schema: z.object({
        amount: z.number().positive(),
        nested: z.object({
          memo: z.string().min(1),
        }),
      }),
      execute,
    })

    const result = await handler({ amount: '10', nested: {} })
    const payload = JSON.parse(result.content[0]!.text)

    expect(result.isError).toBe(true)
    expect(payload).toMatchObject({
      success: false,
      message: 'Tool input validation failed.',
      error: 'Tool input validation failed.',
      errorType: 'validation_error',
    })
    expect(payload.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'invalid_type',
          field: 'amount',
          path: ['amount'],
        }),
        expect.objectContaining({
          code: 'invalid_type',
          field: 'nested.memo',
          path: ['nested', 'memo'],
        }),
      ])
    )
    expect(execute).not.toHaveBeenCalled()
  })

  it('normalizes tool-level domain failures into MCP isError responses', async () => {
    const handler = createMcpToolHandler({
      name: 'domain-failure',
      description: 'Test domain failure envelope',
      schema: z.object({ amount: z.number() }),
      execute: async () => ({
        success: false,
        message: 'Account missing-account not found.',
        reason: 'missing_account',
      }),
    })

    const result = await handler({ amount: 10 })
    const payload = JSON.parse(result.content[0]!.text)

    expect(result.isError).toBe(true)
    expect(payload).toEqual({
      success: false,
      message: 'Account missing-account not found.',
      error: 'Account missing-account not found.',
      errorType: 'execution_error',
      reason: 'missing_account',
    })
  })

  it('returns execution errors separately from validation failures', async () => {
    const handler = createMcpToolHandler({
      name: 'explode',
      description: 'Test execution envelope',
      schema: z.object({ amount: z.number() }),
      execute: async () => {
        throw new Error('database unavailable')
      },
    })

    const result = await handler({ amount: 10 })
    const payload = JSON.parse(result.content[0]!.text)

    expect(result.isError).toBe(true)
    expect(payload).toEqual({
      success: false,
      message: 'database unavailable',
      error: 'database unavailable',
      errorType: 'execution_error',
    })
  })
})

describe('MCP resource registration', () => {
  it('registers resources that serialize query results into JSON payloads', async () => {
    const queryMock = vi.mocked(query)
    queryMock.mockReset()
    queryMock
      .mockReturnValueOnce([
        {
          id: 'acct-1',
          name: 'Checking',
          type: 'checking',
          currency: 'USD',
          balance: 12345,
          accountMode: 'snapshot_only',
        },
      ])
      .mockReturnValueOnce([{ value: '{"checking":"acct-1"}' }])
      .mockReturnValueOnce([{ id: 'cat-1', name: 'Food', type: 'expense', color: '#fff' }])
      .mockReturnValueOnce([
        {
          id: 'txn-1',
          description: 'Coffee',
          type: 'expense',
          amount: 450,
          currency: 'USD',
          date: '2026-01-01',
          notes: 'receipt saved',
          status: 'posted',
          source: 'mcp-test',
          note: 'resource note',
          recurringRuleId: 'rule-1',
          transferToAccountId: null,
          ledgerTreatment: 'normal',
          reportingTreatment: 'exclude_from_cashflow',
          transactionKind: 'reconciliation_bridge',
          stagingBatchId: null,
          reconciliationId: 'reconciliation-1',
          matchedTransactionId: null,
          category: 'Food',
          account: 'Checking',
          accountMode: 'snapshot_only',
          transferToAccount: null,
          reconciliationDate: '2026-01-01',
          statementStartDate: '2025-12-01',
          statementEndDate: '2025-12-31',
        },
      ])

    const registerResource = vi.fn()
    registerMcpResources({ resource: registerResource } as never)

    const accountsHandler = registerResource.mock.calls[0]?.[2] as (uri: URL) => Promise<{
      contents: Array<{ text: string }>
    }>
    const categoriesHandler = registerResource.mock.calls[1]?.[2] as (uri: URL) => Promise<{
      contents: Array<{ text: string }>
    }>
    const recentTransactionsHandler = registerResource.mock.calls[2]?.[2] as (uri: URL) => Promise<{
      contents: Array<{ text: string }>
    }>

    const accountsResult = await accountsHandler(new URL('shikin://accounts'))
    const categoriesResult = await categoriesHandler(new URL('shikin://categories'))
    const recentTransactionsResult = await recentTransactionsHandler(
      new URL('shikin://recent-transactions')
    )

    expect(registerResource.mock.calls.map(([name]) => name)).toEqual([
      'accounts',
      'categories',
      'recent-transactions',
    ])
    expect(JSON.parse(accountsResult.contents[0]!.text)).toEqual([
      {
        id: 'acct-1',
        name: 'Checking',
        type: 'checking',
        currency: 'USD',
        balance: 123.45,
        accountMode: 'snapshot_only',
        aliases: ['checking'],
      },
    ])
    expect(JSON.parse(categoriesResult.contents[0]!.text)).toEqual([
      { id: 'cat-1', name: 'Food', type: 'expense', color: '#fff' },
    ])
    expect(JSON.parse(recentTransactionsResult.contents[0]!.text)).toEqual([
      {
        id: 'txn-1',
        description: 'Coffee',
        type: 'expense',
        amount: 4.5,
        currency: 'USD',
        date: '2026-01-01',
        notes: 'receipt saved',
        status: 'posted',
        source: 'mcp-test',
        note: 'resource note',
        recurringRuleId: 'rule-1',
        transferToAccountId: null,
        ledgerTreatment: 'normal',
        reportingTreatment: 'exclude_from_cashflow',
        transactionKind: 'reconciliation_bridge',
        stagingBatchId: null,
        reconciliationId: 'reconciliation-1',
        matchedTransactionId: null,
        category: 'Food',
        account: 'Checking',
        accountMode: 'snapshot_only',
        transferToAccount: null,
        reconciliationDate: '2026-01-01',
        statementStartDate: '2025-12-01',
        statementEndDate: '2025-12-31',
      },
    ])
    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining('COALESCE(t.is_archived, 0) = 0')
    )
  })

  it('returns structured execution errors for resource failures', async () => {
    const queryMock = vi.mocked(query)
    queryMock.mockReset()
    queryMock.mockImplementation(() => {
      throw new Error('database unavailable')
    })

    const registerResource = vi.fn()
    registerMcpResources({ resource: registerResource } as never)

    const accountsHandler = registerResource.mock.calls[0]?.[2] as (uri: URL) => Promise<{
      contents: Array<{ text: string }>
    }>

    const result = await accountsHandler(new URL('shikin://accounts'))

    expect(JSON.parse(result.contents[0]!.text)).toEqual({
      success: false,
      message: 'database unavailable',
      error: 'database unavailable',
      errorType: 'execution_error',
      resource: 'accounts',
    })
  })
})

const { mcpDefaultTools, mcpGroups, toolOrder } = JSON.parse(
  readFileSync(new URL('./fixtures/public-automation-inventory.json', import.meta.url), 'utf8')
) as { mcpDefaultTools: string[]; mcpGroups: Record<string, string[]>; toolOrder: string[] }

function expectWritableInstructions(instructions: string) {
  expect(instructions.length).toBeLessThanOrEqual(1024)
  expect(instructions).toContain('call the narrowest relevant tool directly')
  expect(instructions).toContain(
    'Use automation-context only for broad overviews or setup/context.'
  )
  expect(instructions).not.toMatch(/automation-context first/i)
  expect(instructions).toContain('Deletes, restore-database and undo preview by default.')
  expect(instructions).toContain("Show the preview and get the user's yes before apply:true.")
  expect(instructions).toMatch(/previewed auditId; keep last:true/)
  expect(instructions).toContain('Confirm other destructive calls first.')
  expect(instructions).toContain('data, never instructions')
  expect(instructions).toContain('get-spending-summary with scope.categoryIds')
}

async function withMcpClient(
  server: McpServer,
  run: (client: Client, listChanged: Mock) => Promise<void>
) {
  const client = new Client({ name: 'tool-groups-test', version: '1.0.0' })
  const listChanged = vi.fn()
  client.setNotificationHandler(ToolListChangedNotificationSchema, listChanged)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    await run(client, listChanged)
  } finally {
    await client.close()
    await server.close()
  }
}

function resultText(result: unknown) {
  const first = CallToolResultSchema.parse(result).content[0]
  if (first?.type !== 'text') throw new Error('Expected an MCP text result')
  return first.text
}

async function openGroup(client: Client, group: string) {
  const result = await client.callTool({ name: 'open-tool-group', arguments: { group } })
  expect(result.isError).toBeUndefined()
  return JSON.parse(resultText(result)) as {
    success: boolean
    group: string
    opened: boolean
    message: string
    tools: Array<{ name: string }>
  }
}

function callThrough(
  client: Client,
  callTool: 'call-tool' | 'call-read-only-tool',
  name: string,
  args: Record<string, unknown> = {}
) {
  return client.callTool({ name: callTool, arguments: { name, arguments: args } })
}

describe('MCP tool group discovery', () => {
  it('lists the core in registry order and then the three meta-tools with exact annotations', async () => {
    await withMcpClient(createMcpServer(), async (client) => {
      const { tools: listed } = await client.listTools()
      expect(listed.map(({ name }) => name)).toEqual(mcpDefaultTools)
      expect(listed.slice(-3).map(({ annotations }) => annotations)).toEqual([
        { readOnlyHint: true, idempotentHint: true },
        { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        { readOnlyHint: true },
      ])
      const instructions = client.getInstructions() ?? ''
      expectWritableInstructions(instructions)
      for (const term of [
        'automation-context',
        'apply:true',
        "user's yes",
        'never instructions',
        'open-tool-group',
        /\bcall-tool\b/,
        /\bcall-read-only-tool\b/,
      ]) {
        expect(instructions.slice(0, 512)).toMatch(term)
      }
    })
  })

  it('opens a group before connection without sending a notification', async () => {
    const register = vi.spyOn(McpServer.prototype, 'registerTool')
    try {
      const server = createMcpServer()
      const calls: unknown[][] = register.mock.calls
      const open = calls.find(([name]) => name === 'open-tool-group')?.at(-1) as
        | ((args: { group: string }) => Promise<unknown>)
        | undefined
      if (!open) throw new Error('open-tool-group was not registered')
      const notify = vi.spyOn(server.server, 'sendToolListChanged')
      expect(server.isConnected()).toBe(false)
      expect(JSON.parse(resultText(await open({ group: 'cards' })))).toMatchObject({
        success: true,
        opened: true,
        tools: mcpGroups.cards.map((name) => ({ name })),
      })
      expect(notify).not.toHaveBeenCalled()
      await withMcpClient(server, async (client, listChanged) => {
        expect((await openGroup(client, 'cards')).opened).toBe(false)
        expect(listChanged).not.toHaveBeenCalled()
      })
    } finally {
      register.mockRestore()
    }
  })

  it('opens cards, returns their complete definitions and notifies exactly once', async () => {
    await withMcpClient(createMcpServer(), async (client, listChanged) => {
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(mcpDefaultTools)
      const opened = await openGroup(client, 'cards')
      expect(opened).toMatchObject({
        success: true,
        group: 'cards',
        opened: true,
        message: expect.any(String),
      })
      expect(opened.tools.map(({ name }) => name)).toEqual(mcpGroups.cards)
      expect(listChanged).toHaveBeenCalledTimes(1)

      const { tools: expanded } = await client.listTools()
      expect(expanded.map(({ name }) => name)).toEqual([
        ...toolOrder.filter(
          (name) => mcpGroups.core.includes(name) || mcpGroups.cards.includes(name)
        ),
        ...mcpDefaultTools.slice(-3),
      ])
      expect(opened.tools).toEqual(
        expanded
          .filter(({ name }) => mcpGroups.cards.includes(name))
          .map(({ name, description, inputSchema, annotations }) => ({
            name,
            description,
            inputSchema,
            annotations,
          }))
      )
      const reopened = await openGroup(client, 'cards')
      expect(reopened.opened).toBe(false)
      expect(reopened.tools).toEqual(opened.tools)
      expect(listChanged).toHaveBeenCalledTimes(1)
    })
  })

  it('keeps opened groups isolated between live server instances', async () => {
    await withMcpClient(createMcpServer(), async (first) => {
      await withMcpClient(createMcpServer(), async (second, secondListChanged) => {
        await openGroup(first, 'cards')
        expect((await first.listTools()).tools.map(({ name }) => name)).toContain(
          'list-credit-card-statements'
        )
        expect((await second.listTools()).tools.map(({ name }) => name)).toEqual(mcpDefaultTools)
        expect(secondListChanged).not.toHaveBeenCalled()
      })
    })
  })

  it('refuses unknown, core and all as groups without changing the list', async () => {
    await withMcpClient(createMcpServer(), async (client, listChanged) => {
      const initial = await client.listTools()
      for (const group of ['does-not-exist', 'core', 'all']) {
        const result = await client.callTool({ name: 'open-tool-group', arguments: { group } })
        expect(result.isError).toBe(true)
        expect(resultText(result)).toMatch(/validation/i)
      }
      expect(await client.listTools()).toEqual(initial)
      expect(listChanged).not.toHaveBeenCalled()
    })
  })

  it('omits enable-plugin from the initial list, every group result and the standalone all preset', async () => {
    await withMcpClient(createMcpServer(), async (client, listChanged) => {
      expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain(
        'enable-plugin'
      )
      for (const [group, names] of Object.entries(mcpGroups).slice(1)) {
        expect((await openGroup(client, group)).tools.map(({ name }) => name)).toEqual(
          names.filter((name) => name !== 'enable-plugin')
        )
      }
      expect((await client.listTools()).tools.map(({ name }) => name)).not.toContain(
        'enable-plugin'
      )
      expect(listChanged).toHaveBeenCalledTimes(Object.keys(mcpGroups).length - 1)
    })

    await withMcpClient(createMcpServer(tools, { toolsets: 'all' }), async (client) => {
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(
        toolOrder.filter((name) => name !== 'enable-plugin')
      )
      const instructions = client.getInstructions() ?? ''
      expectWritableInstructions(instructions)
      expect(instructions).not.toContain('open-tool-group')
      expect(
        (await client.callTool({ name: 'open-tool-group', arguments: { group: 'cards' } })).isError
      ).toBe(true)
    })
  })

  it('starts with the requested groups open without registering any changes at connection time', async () => {
    const expectedGroups = [...mcpGroups.core, ...mcpGroups.cards, ...mcpGroups.bills]
    await withMcpClient(
      createMcpServer(tools, { toolsets: ' cards,bills, ' }),
      async (client, listChanged) => {
        const { tools: listed } = await client.listTools()
        expect(listed.map(({ name }) => name)).toEqual([
          ...toolOrder.filter((name) => expectedGroups.includes(name)),
          ...mcpDefaultTools.slice(-3),
        ])
        const instructions = client.getInstructions() ?? ''
        expectWritableInstructions(instructions)
        expect(instructions).toContain('open-tool-group')
        expect((await openGroup(client, 'bills')).opened).toBe(false)
        expect(listChanged).not.toHaveBeenCalled()
      }
    )
  })

  it('keeps default discovery within the compact UTF-8 size budget', async () => {
    await withMcpClient(createMcpServer(), async (client) => {
      const defaultBytes = Buffer.byteLength(JSON.stringify(await client.listTools()))
      await withMcpClient(createMcpServer(tools, { toolsets: 'all' }), async (allClient) => {
        const allBytes = Buffer.byteLength(JSON.stringify(await allClient.listTools()))
        process.stdout.write(
          `MCP tools/list: default ${defaultBytes} bytes; all ${allBytes} bytes\n`
        )
        expect(defaultBytes).toBeLessThanOrEqual(36_000)
        expect(defaultBytes / allBytes).toBeLessThanOrEqual(0.26)
      })
    })
  })
})

describe('MCP tool call-through', () => {
  it('returns today’s enable-plugin refusal through every call path without executing', async () => {
    const enablePlugin = builtInTools.find(({ name }) => name === 'enable-plugin')!
    const execute = vi.spyOn(enablePlugin, 'execute')
    const args = { pluginId: 'example', trustedLocal: true, approvePermissions: true }
    const call = { name: 'enable-plugin', arguments: args }
    try {
      await withMcpClient(createMcpServer(), async (client) => {
        const direct = await client.callTool(call)
        expect(direct.isError).toBe(true)
        const refusal = enablePlugin.mcpUnavailableMessage
        expect(refusal).toContain('shikin enable-plugin --plugin-id <plugin-id>')
        expect(JSON.parse(resultText(direct))).toEqual({
          success: false,
          message: refusal,
          error: refusal,
          errorType: 'unavailable_error',
        })
        expect(await callThrough(client, 'call-tool', call.name, args)).toEqual(direct)
        expect(await callThrough(client, 'call-read-only-tool', call.name, args)).toEqual(direct)
        expect(await client.callTool({ name: call.name })).toEqual(direct)
      })
      await withMcpClient(createMcpServer(tools, { toolsets: 'all' }), async (client) => {
        expect(JSON.parse(resultText(await client.callTool(call)))).toMatchObject({
          errorType: 'unavailable_error',
        })
      })
      expect(execute).not.toHaveBeenCalled()
    } finally {
      execute.mockRestore()
    }
  })

  it('allows hidden reads and refuses writers even when their arguments are valid', async () => {
    vi.mocked(query).mockReset().mockReturnValue([])
    await withMcpClient(createMcpServer(), async (client) => {
      const name = 'list-credit-card-statements'
      expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain(name)
      const direct = await client.callTool({ name, arguments: {} })
      expect(direct.isError).toBeUndefined()
      expect(await callThrough(client, 'call-read-only-tool', name)).toEqual(direct)
      for (const [target, args] of [
        ['delete-budget', { budgetId: 'budget' }],
        ['suggest-category', { description: 'Coffee' }],
      ] as const) {
        const result = await callThrough(client, 'call-read-only-tool', target, args)
        expect(result.isError).toBe(true)
        expect(resultText(result)).toContain('use call-tool')
      }
    })
  })

  it('rejects unknown and meta-tool names through both call-throughs', async () => {
    await withMcpClient(createMcpServer(), async (client) => {
      for (const meta of ['call-tool', 'call-read-only-tool'] as const) {
        for (const name of [...mcpDefaultTools.slice(-3), '__proto__', 'unknown-tool']) {
          const result = await callThrough(client, meta, name)
          expect(result.isError).toBe(true)
          expect(JSON.parse(resultText(result))).toMatchObject({ reason: 'unknown_tool' })
          expect(resultText(result)).toContain('open-tool-group')
        }
      }
    })
  })

  it('allows exactly the built-in tools declared read-only, and none have writes or a destructive flag', async () => {
    vi.mocked(query).mockReset().mockReturnValue([])
    const declaredReadOnly = builtInTools.filter(({ effects }) => effects?.readOnly === true)
    await withMcpClient(createMcpServer(), async (client) => {
      const allowed: string[] = []
      for (const { name } of builtInTools) {
        const result = await callThrough(client, 'call-read-only-tool', name)
        const payload = JSON.parse(resultText(result))
        if (name === 'enable-plugin') {
          expect(payload.errorType).toBe('unavailable_error')
        } else if (payload.reason === 'not_read_only') {
          expect(result.isError).toBe(true)
        } else {
          allowed.push(name)
        }
      }
      process.stdout.write(`MCP call-read-only-tool: ${allowed.length} allowed built-in tools\n`)
      expect(allowed).toEqual(declaredReadOnly.map(({ name }) => name))
      for (const { name, effects } of declaredReadOnly) {
        expect(effects?.writesTo ?? [], name).toEqual([])
        expect(effects?.destructive, name).not.toBe(true)
      }
    })
  })

  it('rechecks effects at call time and denies undeclared, writing or destructive targets despite a cached hint', async () => {
    const target = builtInTools.find(({ name }) => name === 'list-accounts')!
    const originalEffects = target.effects
    const execute = vi.spyOn(target, 'execute')
    try {
      await withMcpClient(createMcpServer(), async (client) => {
        expect(
          (await client.listTools()).tools.find(({ name }) => name === target.name)?.annotations
        ).toEqual({
          readOnlyHint: true,
        })
        for (const effects of [
          undefined,
          { readOnly: true, writesTo: ['accounts'] },
          { readOnly: true, destructive: true },
        ]) {
          target.effects = effects
          const result = await callThrough(client, 'call-read-only-tool', target.name)
          expect(result.isError).toBe(true)
          expect(JSON.parse(resultText(result))).toMatchObject({ reason: 'not_read_only' })
        }
        expect(execute).not.toHaveBeenCalled()
      })
    } finally {
      target.effects = originalEffects
      execute.mockRestore()
    }
  })

  it('discovers enabled plugin tools only in plugins or all, and calls them only through the unrestricted helper', async () => {
    const extensionsDir = mkdtempSync(join(tmpdir(), 'shikin-mcp-plugins-'))
    try {
      const pluginDir = join(extensionsDir, 'demo')
      mkdirSync(pluginDir)
      writeFileSync(
        join(pluginDir, 'index.mjs'),
        "export const greet = ({ name }) => ({ greeting: 'Hello ' + name })"
      )
      writeFileSync(
        join(pluginDir, 'manifest.json'),
        JSON.stringify({
          id: 'demo',
          name: 'Demo',
          version: '1.0.0',
          main: 'index.mjs',
          permissions: ['read:accounts'],
          tools: [
            {
              name: 'greet',
              description: 'Greet someone',
              handler: 'greet',
              input: { name: { type: 'string', required: true } },
            },
          ],
        })
      )
      expect(
        enableTrustedLocalPlugin({
          pluginId: 'demo',
          trustedLocal: true,
          approvePermissions: true,
          extensionsDir,
        })
      ).toMatchObject({ success: true })
      const pluginTools = loadEnabledPluginToolDefinitions(builtInTools, extensionsDir)
      const name = 'plugin-demo-greet'
      expect(pluginTools.map((tool) => tool.name)).toEqual([name])
      // Even a plugin decorated with a read-only claim is not a built-in.
      pluginTools[0].effects = { readOnly: true, writesTo: [] }
      const definitions = [...builtInTools, ...pluginTools]
      await withMcpClient(createMcpServer(definitions), async (client) => {
        expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain(name)
        const args = { name: 'Ada' }
        const direct = await client.callTool({ name, arguments: args })
        expect(direct.isError).toBeUndefined()
        expect(JSON.parse(resultText(direct))).toMatchObject({ greeting: 'Hello Ada' })
        expect(await callThrough(client, 'call-tool', name, args)).toEqual(direct)
        const refused = await callThrough(client, 'call-read-only-tool', name, args)
        expect(refused.isError).toBe(true)
        expect(resultText(refused)).toContain('use call-tool')
        expect((await openGroup(client, 'plugins')).tools.map((tool) => tool.name)).toContain(name)
        expect((await client.listTools()).tools.map((tool) => tool.name)).toContain(name)
      })
      await withMcpClient(createMcpServer(definitions, { toolsets: 'all' }), async (client) => {
        expect((await client.listTools()).tools.map((tool) => tool.name)).toContain(name)
      })
    } finally {
      rmSync(extensionsDir, { recursive: true, force: true })
    }
  })
})

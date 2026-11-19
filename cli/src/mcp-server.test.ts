// @vitest-environment node
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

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
const { tools } = await import('./tools.js')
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

    registerMcpTools({ tool: registerTool } as never, tools)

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
    registerMcpTools({ tool: registerTool } as never, [...tools, unauditedTool])

    const byName = new Map(registerTool.mock.calls.map((call) => [call[0], call]))
    const getRecap = byName.get('get-spending-recap')
    const saveRecap = byName.get('save-spending-recap')
    const listAccounts = byName.get('list-accounts')

    expect(getRecap?.[3]).toEqual({ readOnlyHint: true })
    expect(typeof getRecap?.[4]).toBe('function')
    expect(saveRecap?.[3]).toEqual({ readOnlyHint: false, idempotentHint: true })
    expect(typeof saveRecap?.[4]).toBe('function')
    expect(listAccounts?.[3]).toEqual({ readOnlyHint: true })
    expect(typeof listAccounts?.[4]).toBe('function')

    const annotated = registerTool.mock.calls
      .filter((call) => typeof call[3] !== 'function')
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
    expect(byName.get('query-transactions')?.[3]).toEqual({ readOnlyHint: true })
    expect(byName.get('get-runtime-diagnostics')?.[3]).toEqual({
      readOnlyHint: true,
      idempotentHint: true,
    })
    expect(byName.get('import-transactions')?.[3]).toMatchObject({ readOnlyHint: false })
    expect(typeof byName.get('unaudited-tool')?.[3]).toBe('function')
    expect(byName.get('unaudited-tool')?.[4]).toBeUndefined()
  })

  it('lists a destructive delete and a read tool with the right MCP hints', async () => {
    const server = createMcpServer()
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

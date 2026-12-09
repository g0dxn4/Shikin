// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import dayjs from 'dayjs'
import type * as ToolsModule from './tools.js'
import { CURRENT_SHIKIN_MIGRATIONS } from '@shikin/finance-core'
import { startWebHost } from './web-host.js'

vi.mock('./tools.js', () => ({ tools: [] }))
vi.mock('./database.js', () => ({
  close: vi.fn(),
  query: vi.fn(),
  backupDatabase: vi.fn(),
  restoreDatabase: vi.fn(),
  DATABASE_BACKUP_SETTING_KEY: 'database_backups',
}))

vi.mock('./web-host.js', () => ({
  WEB_DEFAULT_PORT: 8480,
  startWebHost: vi.fn(async () => {}),
}))
const { close, query } = await import('./database.js')
const { tools: actualTools } = await vi.importActual<typeof ToolsModule>('./tools.js')
const {
  CLI_SCHEMA_VERSION,
  COMMAND_CATALOG_VERSION,
  coerceInput,
  createProgram,
  EXPECTED_MIGRATIONS,
  zodToOptions,
} = await import('./cli.js')

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(close).mockReset()
  vi.mocked(query).mockReset()
  vi.mocked(startWebHost).mockReset()
  vi.mocked(startWebHost).mockResolvedValue(undefined)
  process.exitCode = undefined
})

describe('CLI input coercion', () => {
  it('parses structured JSON while preserving free-form string whitespace', () => {
    const schema = z.object({
      content: z.string(),
      splits: z.array(
        z.object({
          amount: z.number(),
          note: z.string(),
        })
      ),
    })

    const input = {
      content: '  keep leading and trailing whitespace  ',
      splits: ' [{"amount":"12.5","note":"  keep nested spacing  "}] ',
    }

    expect(coerceInput(input, schema)).toEqual({
      content: '  keep leading and trailing whitespace  ',
      splits: [{ amount: 12.5, note: '  keep nested spacing  ' }],
    })
  })

  it('throws a clear error for malformed structured JSON input', () => {
    const schema = z.object({
      splits: z.array(z.object({ amount: z.number() })),
    })

    expect(() => coerceInput({ splits: '[{"amount":10,}]' }, schema)).toThrow(
      'Invalid JSON for --splits. Provide valid JSON for structured options.'
    )
  })
})

describe('CLI option registration', () => {
  it('registers defaulted booleans as flags (not value-taking)', () => {
    const schema = z.object({
      dryRun: z.boolean().default(false),
    })

    const options = zodToOptions(schema)
    expect(options[0]).toMatchObject({
      flag: 'dry-run',
      isBoolean: true,
      required: false,
      defaultValue: false,
    })
  })

  it('marks wrapped structured options and includes JSON guidance text', () => {
    const schema = z.object({
      payload: z
        .array(z.object({ id: z.string() }))
        .nullable()
        .optional(),
    })

    const options = zodToOptions(schema)
    expect(options[0]?.isStructured).toBe(true)
    expect(options[0]?.description).toContain('Pass as JSON')
  })

  it('registers default-true booleans as --no-* flags', () => {
    const schema = z.object({
      activeOnly: z.boolean().optional().default(true),
    })

    const options = zodToOptions(schema)
    expect(options[0]).toMatchObject({
      flag: 'active-only',
      isBoolean: true,
      required: false,
      defaultValue: true,
    })
  })
})

describe('built-in Commander boundaries', () => {
  it('keeps all fifteen record flags raw and preserves conflict precedence and close order', async () => {
    const trace: unknown[] = []
    vi.spyOn(console, 'log').mockImplementation((text) => trace.push(['stdout', text]))
    vi.mocked(close).mockImplementation(() => {
      trace.push(['close'])
    })
    const program = createProgram([])
    program.hook('preAction', (_, command) => {
      trace.push(['arguments', command.processedArgs.slice(0, 1), { ...command.opts() }])
    })

    await program.parseAsync([
      'node',
      'shikin',
      'record',
      'paid',
      '4.50',
      'for',
      'Coffee',
      '--apply',
      '--dry-run',
      '--strict',
      '--min-confidence',
      'not-a-number',
      '--require-explicit-type',
      '--require-explicit-account',
      '--require-explicit-amount',
      '--allow-duplicate',
      '--account',
      'checking',
      '--account-id',
      'acct-1',
      '--category',
      'Food',
      '--status',
      'INVALID',
      '--notes',
      'user memo',
      '--source',
      'automation',
      '--note',
      'workflow memo',
      '--json',
      '--pretty',
      '--quiet',
      '--redacted',
    ])

    expect(trace).toEqual([
      [
        'arguments',
        [['paid', '4.50', 'for', 'Coffee']],
        {
          apply: true,
          dryRun: true,
          strict: true,
          minConfidence: 'not-a-number',
          requireExplicitType: true,
          requireExplicitAccount: true,
          requireExplicitAmount: true,
          allowDuplicate: true,
          account: 'checking',
          accountId: 'acct-1',
          category: 'Food',
          status: 'INVALID',
          notes: 'user memo',
          source: 'automation',
          note: 'workflow memo',
          json: true,
          pretty: true,
          quiet: true,
          redacted: true,
        },
      ],
      [
        'stdout',
        '{\n  "success": false,\n  "code": "RECORD_FLAG_CONFLICT",\n  "message": "Use either --apply or --dry-run, not both."\n}',
      ],
      ['close'],
    ])
    expect(process.exitCode).toBe(1)
  })

  it.each(['tools', 'diagnose', 'record'])(
    'leaves absent %s booleans undefined at the action boundary',
    async (name) => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.mocked(query).mockReturnValue([])
      let options: unknown
      const program = createProgram([])
      program.hook('preAction', (_, command) => {
        options = { ...command.opts() }
      })
      await program.parseAsync([
        'node',
        'shikin',
        name,
        ...(name === 'record' ? ['Coffee', '5'] : []),
      ])
      expect(options).toEqual({})
      expect(close).toHaveBeenCalledTimes(1)
    }
  )

  it.each([
    [[], '8480'],
    [['--port', '9001'], '9001'],
    [['--port', '8480x'], '8480x'],
    [['--port', '1023'], '1023'],
  ])('forwards raw web port %j without catalog-driven coercion', async (args, port) => {
    await createProgram([]).parseAsync(['node', 'shikin', 'web', ...args])
    expect(startWebHost).toHaveBeenCalledExactlyOnceWith(port)
    expect(close).not.toHaveBeenCalled()
    expect(process.exitCode).toBeUndefined()
  })

  it('awaits web startup and propagates its rejection without closing the ledger', async () => {
    let rejectStartup!: (error: Error) => void
    // This CLI targets ES2022, before Promise.withResolvers is available.
    const startup = new Promise<void>((_, reject) => {
      rejectStartup = reject
    })
    vi.mocked(startWebHost).mockReturnValue(startup)
    let settled = false
    const parsed = createProgram([]).parseAsync(['node', 'shikin', 'web'])
    void parsed.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      }
    )
    expect(startWebHost).toHaveBeenCalledExactlyOnceWith('8480')
    expect(settled).toBe(false)
    const failure = new Error('startup-failed')
    rejectStartup(failure)
    await expect(parsed).rejects.toBe(failure)
    expect(close).not.toHaveBeenCalled()
  })

  it.each([
    [
      ['--min-confidence', 'invalid'],
      'minConfidence',
      'Minimum confidence must be a number from 0 to 1.',
    ],
    [['--status', 'INVALID'], 'status', 'Status must be pending, posted, or cleared.'],
  ])('retains handler validation for raw record values %j', async (args, path, message) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await createProgram([]).parseAsync([
      'node',
      'shikin',
      'record',
      'paid',
      '5',
      'for',
      'Coffee',
      ...args,
      '--json',
    ])
    expect(log).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Validation error',
        issues: [{ path: [path], message }],
      })
    )
    expect(process.exitCode).toBe(1)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it.each(['diagnose', 'tools', 'validate', 'web', 'record'])(
    'does not add schema validation for built-in %s',
    async (name) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      await createProgram([]).parseAsync(['node', 'shikin', 'validate', name, '--json'])
      expect(log).toHaveBeenCalledExactlyOnceWith(
        JSON.stringify({
          success: false,
          code: 'UNKNOWN_COMMAND',
          message: `Command ${name} was not found.`,
          hint: 'Run shikin tools --pretty to list available commands.',
        })
      )
      expect(process.exitCode).toBe(1)
      expect(close).toHaveBeenCalledTimes(1)
    }
  )

  it('forwards validate unknown options and excess arguments to the existing validator', async () => {
    const tool = {
      name: 'forward-demo',
      description: 'Forwarding fixture',
      schema: z.object({}),
      execute: vi.fn(),
    }
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const [args, message] of [
      [['--unknown', 'value'], 'Unknown option --unknown for forward-demo.'],
      [['extra', 'argument'], 'Unexpected positional argument "extra". Use --option value pairs.'],
    ] as const) {
      await createProgram([tool]).parseAsync([
        'node',
        'shikin',
        'validate',
        'forward-demo',
        ...args,
        '--json',
      ])
      expect(log).toHaveBeenLastCalledWith(
        JSON.stringify({
          success: false,
          code: 'COMMAND_ERROR',
          message,
        })
      )
      expect(process.exitCode).toBe(1)
    }
    expect(tool.execute).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(2)
  })

  it.each([
    [[], false, false],
    [['--json'], true, false],
    [['--json', '--pretty'], false, false],
    [['--quiet'], false, true],
  ])('preserves built-in output formatting for %j', async (flags, compact, quiet) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await createProgram([]).parseAsync(['node', 'shikin', 'tools', ...flags])
    if (quiet) expect(log).not.toHaveBeenCalled()
    else {
      const text = String(log.mock.calls[0]?.[0])
      expect(text).toBe(JSON.stringify(JSON.parse(text), null, compact ? undefined : 2))
    }
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('CLI command execution', () => {
  it('uses shikin as the command name for the unified desktop CLI', () => {
    expect(createProgram([]).name()).toBe('shikin')
  })

  it('uses the shared migration list for diagnose drift prevention', () => {
    expect(EXPECTED_MIGRATIONS).toBe(CURRENT_SHIKIN_MIGRATIONS)
    expect(EXPECTED_MIGRATIONS).toHaveLength(CURRENT_SHIKIN_MIGRATIONS.length)
  })

  it('keeps all tool definitions discoverable as CLI commands', () => {
    const program = createProgram(actualTools)
    const commandNames = program.commands.map((command) => command.name())

    expect(commandNames).toContain('diagnose')
    expect(commandNames).toEqual(expect.arrayContaining(actualTools.map((tool) => tool.name)))
  })

  it('keeps list-transactions as an alias for query-transactions', () => {
    const program = createProgram(actualTools)
    const queryTransactions = program.commands.find(
      (command) => command.name() === 'query-transactions'
    )

    expect(queryTransactions?.aliases()).toContain('list-transactions')
  })

  it('keeps short aliases for database backup and restore commands', () => {
    const program = createProgram(actualTools)
    const backupDatabase = program.commands.find((command) => command.name() === 'backup-database')
    const restoreDatabase = program.commands.find(
      (command) => command.name() === 'restore-database'
    )

    expect(backupDatabase?.aliases()).toContain('backup')
    expect(restoreDatabase?.aliases()).toContain('restore')
  })

  it('routes list-transactions through the query-transactions command', async () => {
    const tool = {
      name: 'query-transactions',
      description: 'Query transactions',
      schema: z.object({ limit: z.number().optional() }),
      execute: vi.fn(async () => ({ success: true, transactions: [] })),
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const program = createProgram([tool])

    await program.parseAsync(['node', 'shikin', 'list-transactions', '--limit', '5'])

    expect(tool.execute).toHaveBeenCalledWith({ limit: 5 })
    expect(logSpy).toHaveBeenCalledWith(
      JSON.stringify({ success: true, transactions: [] }, null, 2)
    )
    expect(errorSpy).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('passes global --redacted through when a tool schema owns redacted', async () => {
    const tool = {
      name: 'export-data',
      description: 'Export data',
      schema: z.object({
        format: z.enum(['json', 'csv']).default('json'),
        redacted: z.boolean().default(false),
      }),
      execute: vi.fn(async (input: Record<string, unknown>) => ({ success: true, input })),
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([tool])

    await program.parseAsync(['node', 'shikin', 'export-data', '--format', 'csv', '--redacted'])

    expect(tool.execute).toHaveBeenCalledWith({ format: 'csv', redacted: true })
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: true,
      input: { format: 'csv', redacted: true },
    })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('returns machine-readable command discovery metadata', async () => {
    const tool = {
      name: 'catalog-demo',
      description: 'Catalog test tool',
      schema: z.object({
        kind: z.enum(['expense', 'income']).describe('Transaction kind'),
        dryRun: z.boolean().default(false).describe('Preview only'),
        activeOnly: z.boolean().optional().default(true).describe('Only active items'),
        redacted: z.boolean().default(false).describe('Redact tool payload'),
        splits: z.array(z.object({ amount: z.number() })).optional(),
      }),
      effects: {
        readOnly: false,
        idempotent: true,
        writesTo: ['notes'],
      },
      execute: vi.fn(async () => ({ success: true })),
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([tool])

    await program.parseAsync(['node', 'shikin', 'tools', '--json'])

    const output = JSON.parse(logSpy.mock.calls[0]?.[0] as string)
    const catalogDemo = output.commands.find(
      (command: { name: string }) => command.name === 'catalog-demo'
    )
    const validateCommand = output.commands.find(
      (command: { name: string }) => command.name === 'validate'
    )
    const webCommand = output.commands.find((command: { name: string }) => command.name === 'web')

    expect(output.success).toBe(true)
    expect(output.catalogVersion).toBe(COMMAND_CATALOG_VERSION)
    expect(output.schemaVersion).toBe(CLI_SCHEMA_VERSION)
    expect(Number.isNaN(Date.parse(output.generatedAt))).toBe(false)
    expect(output.commandCount).toBe(output.commands.length)
    expect(output.toolCount).toBe(1)
    expect(output.compatibility).toMatchObject({
      localFirst: true,
      sharedCatalog: true,
      cli: { availableToolCount: 1, unavailableToolCount: 0, unavailableTools: [] },
      mcp: { availableToolCount: 1, unavailableToolCount: 0, unavailableTools: [] },
      validation: { scope: 'schema' },
      effects: {
        declaredOnly: true,
      },
    })
    expect(catalogDemo.effects).toEqual({
      readOnly: false,
      idempotent: true,
      writesTo: ['notes'],
    })
    expect(webCommand.effects).toBeUndefined()
    expect(output.database).toMatchObject({
      requiredMigrations: [...CURRENT_SHIKIN_MIGRATIONS],
      latestRequiredMigration: CURRENT_SHIKIN_MIGRATIONS.at(-1),
      migrationCount: CURRENT_SHIKIN_MIGRATIONS.length,
      expectsCurrent016FoundationSchema: true,
      foundationMigration: '016_cli_qol_foundation',
    })
    expect(output.outputOptions.map((option: { name: string }) => option.name)).toEqual([
      'json',
      'pretty',
      'quiet',
      'redacted',
    ])
    expect(catalogDemo.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'kind', type: 'enum', enumValues: ['expense', 'income'] }),
        expect.objectContaining({ name: 'dryRun', flag: 'dry-run', type: 'boolean' }),
        expect.objectContaining({ name: 'activeOnly', flag: 'no-active-only', type: 'boolean' }),
        expect.objectContaining({ name: 'redacted', flag: 'redacted', type: 'boolean' }),
        expect.objectContaining({ name: 'splits', type: 'array<object>', isStructured: true }),
      ])
    )
    expect(catalogDemo.validationScope).toBe('schema')
    expect(catalogDemo.outputOptions.map((option: { name: string }) => option.name)).toEqual([
      'json',
      'pretty',
      'quiet',
    ])
    expect(validateCommand.outputOptions.map((option: { name: string }) => option.name)).toEqual([
      'json',
      'pretty',
      'quiet',
    ])
    expect(webCommand).toMatchObject({
      kind: 'builtin',
      validateable: false,
      options: [
        {
          name: 'port',
          flag: 'port',
          type: 'number',
          required: false,
          defaultValue: 8480,
        },
      ],
    })
    expect(logSpy.mock.calls[0]?.[0]).not.toContain('\n')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('uses generic automation provenance wording for record metadata options', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([])

    await program.parseAsync(['node', 'shikin', 'tools', '--json'])

    const output = JSON.parse(logSpy.mock.calls[0]?.[0] as string)
    const recordCommand = output.commands.find(
      (command: { name: string }) => command.name === 'record'
    )
    const sourceOption = recordCommand.options.find(
      (option: { name: string }) => option.name === 'source'
    )
    const noteOption = recordCommand.options.find(
      (option: { name: string }) => option.name === 'note'
    )

    expect(sourceOption.description).toBe(
      'Automation source or origin label for transaction provenance'
    )
    expect(noteOption.description).toBe('Workflow changelog note for transaction provenance')
    expect(`${sourceOption.description} ${noteOption.description}`).not.toMatch(/assistant|luna/i)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('keeps the assistant-safe workflow commands discoverable with stable option contracts', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram(actualTools)

    await program.parseAsync(['node', 'shikin', 'tools', '--json'])

    const output = JSON.parse(logSpy.mock.calls[0]?.[0] as string)
    expect(output.catalogVersion).toBe(COMMAND_CATALOG_VERSION)
    expect(output.toolCount).toBe(118)
    const commandByName = new Map(
      output.commands.map((command: { name: string }) => [command.name, command])
    )
    const requiredWorkflowOptions: Record<string, string[]> = {
      'record-card-payment': [
        'fromAccount',
        'cardAccount',
        'amount',
        'dryRun',
        'allowDuplicate',
        'source',
        'note',
      ],
      'credit-card-cycle-explain': ['accountId', 'account', 'asOf', 'purchaseDate'],
      'create-placeholder-transaction': [
        'account',
        'amount',
        'type',
        'description',
        'dryRun',
        'source',
        'note',
      ],
      'resolve-placeholder-transaction': [
        'transactionId',
        'description',
        'dryRun',
        'source',
        'note',
      ],
      'split-placeholder-transaction': ['transactionId', 'splits', 'dryRun', 'source', 'note'],
      'tag-transaction': ['transactionId', 'tag', 'source', 'note'],
      'create-subscription-from-transaction': ['transactionId', 'dryRun', 'source', 'note'],
      'finalize-staged-statement-history': [
        'accountId',
        'account',
        'stagingBatchId',
        'actualBalance',
        'statementStartDate',
        'statementEndDate',
        'apply',
        'source',
        'note',
      ],
      reconcile: ['accountId', 'account', 'actualBalance', 'basis', 'apply', 'source', 'note'],
      'match-transfer-transactions': [
        'sourceTransactionId',
        'mirrorTransactionId',
        'dateWindowDays',
        'apply',
        'source',
        'note',
      ],
      'unmatch-transfer-transactions': ['sourceTransactionId', 'apply', 'source', 'note'],
      'manage-receivable': ['action', 'receivableId', 'payer', 'amount', 'apply'],
      'list-receivables': ['status', 'overdue', 'accountId', 'account', 'search'],
      'match-receivable': ['receivableId', 'transactionId', 'apply', 'source', 'note'],
      'unmatch-receivable': ['receivableId', 'apply', 'source', 'note'],
      'manage-investment': [
        'action',
        'investmentId',
        'accountId',
        'account',
        'dryRun',
        'source',
        'note',
      ],
      'list-investments': ['type', 'accountId', 'account', 'symbol', 'search', 'redacted'],
      undo: ['apply', 'dryRun', 'source', 'note'],
      'finance-sanity-check': ['redacted', 'limit'],
      'get-spending-recap': ['type', 'period'],
      'save-spending-recap': ['type', 'period'],
      'correct-transaction-metadata': [
        'transactionId',
        'description',
        'reportingTreatment',
        'splits',
        'auditSource',
        'auditNote',
        'dryRun',
      ],
      'set-transaction-consumption': [
        'transactionId',
        'splitId',
        'role',
        'referencedPurchaseId',
        'auditSource',
        'auditNote',
      ],
      'clear-transaction-consumption': ['classificationId', 'auditSource', 'auditNote'],
      'update-bucket': ['bucketId', 'bucketName', 'name', 'targetAmount', 'active', 'dryRun'],
      'delete-bucket': ['bucketId', 'bucketName', 'dryRun'],
      'reverse-bucket-allocation': ['allocationId', 'allocationDate', 'source', 'note', 'dryRun'],
      'correct-bucket-allocation': [
        'allocationId',
        'bucketId',
        'bucketName',
        'amount',
        'currency',
        'transactionId',
        'accountId',
        'account',
        'allocationDate',
        'source',
        'note',
        'dryRun',
      ],
      'set-source-coverage': [
        'accountId',
        'account',
        'coverageId',
        'sourceNamespace',
        'periodStart',
        'periodEnd',
        'status',
        'zeroRows',
        'documentRef',
        'source',
        'note',
        'dryRun',
      ],
      'list-source-coverage': ['accountId', 'account', 'sourceNamespace'],
      'settle-staged-transactions': [
        'accountId',
        'account',
        'transactionIds',
        'status',
        'apply',
        'source',
        'note',
      ],
      'supersede-reconciliation-bridge': [
        'accountId',
        'account',
        'reconciliationId',
        'bridgeId',
        'transactionIds',
        'coverageIds',
        'apply',
        'previewToken',
        'source',
        'note',
      ],
      'bind-transaction-import-identity': [
        'transactionId',
        'sourceNamespace',
        'externalId',
        'apply',
        'previewToken',
        'source',
        'note',
      ],
      'link-card-statement-payment': [
        'statementId',
        'transactionId',
        'amount',
        'mode',
        'confirmRepaymentToCard',
        'auditSource',
        'auditNote',
        'dryRun',
      ],
      'unlink-card-statement-payment': ['linkId', 'auditSource', 'auditNote', 'dryRun'],
      'list-card-statement-payment-links': ['statementId', 'transactionId', 'status', 'limit'],
      'get-runtime-diagnostics': [],
    }

    for (const [name, optionNames] of Object.entries(requiredWorkflowOptions)) {
      const command = commandByName.get(name) as
        | { availableInCli?: boolean; availableInMcp?: boolean; options: Array<{ name: string }> }
        | undefined
      expect(command, `missing ${name}`).toBeDefined()
      expect(command).toMatchObject({ availableInCli: true, availableInMcp: true })
      expect(command!.options.map((option) => option.name)).toEqual(
        expect.arrayContaining(optionNames)
      )
    }

    const recordCommand = commandByName.get('record') as { options: Array<{ name: string }> }
    expect(recordCommand.options.map((option) => option.name)).toEqual(
      expect.arrayContaining(['strict', 'dryRun', 'allowDuplicate', 'source', 'note'])
    )
    expect((commandByName.get('get-spending-recap') as { effects?: unknown }).effects).toEqual({
      readOnly: true,
      writesTo: [],
    })
    expect((commandByName.get('save-spending-recap') as { effects?: unknown }).effects).toEqual({
      readOnly: false,
      idempotent: true,
      writesTo: ['recaps', 'audit_log'],
    })
    expect((commandByName.get('query-transactions') as { effects?: unknown }).effects).toEqual({
      readOnly: true,
      writesTo: [],
    })
    expect((commandByName.get('get-runtime-diagnostics') as { effects?: unknown }).effects).toEqual(
      { readOnly: true, idempotent: true }
    )
    expect((commandByName.get('import-transactions') as { effects?: unknown }).effects).toEqual({
      writesTo: [
        'accounts',
        'transactions',
        'duplicate_review_decisions',
        'audit_log',
        'app_data_state',
      ],
    })
    expect((commandByName.get('list-accounts') as { effects?: unknown }).effects).toEqual({
      readOnly: true,
      writesTo: [],
    })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('validates another command without executing it', async () => {
    const tool = {
      name: 'validate-demo',
      description: 'Validate test tool',
      schema: z.object({
        amount: z.number().positive(),
        type: z.enum(['expense', 'income']),
        dryRun: z.boolean().default(false),
      }),
      execute: vi.fn(async () => ({ success: true })),
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([tool])

    await program.parseAsync([
      'node',
      'shikin',
      'validate',
      'validate-demo',
      '--amount',
      '12.34',
      '--type',
      'expense',
      '--dry-run',
    ])

    expect(tool.execute).not.toHaveBeenCalled()
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: true,
      command: 'validate-demo',
      validationScope: 'schema',
      input: { amount: 12.34, type: 'expense', dryRun: true },
      message:
        'validate-demo input is schema-valid. No domain checks ran and no changes were made.',
    })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('reports unknown keys inside JSON options like a real call would', async () => {
    const tool = {
      name: 'validate-nested-demo',
      description: 'Validate nested keys',
      schema: z.object({ splits: z.array(z.object({ amount: z.number() })) }),
      execute: vi.fn(async () => ({ success: true })),
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    await createProgram([tool]).parseAsync([
      'node',
      'shikin',
      'validate',
      'validate-nested-demo',
      '--splits',
      '[{"amount":1,"bogus":2}]',
    ])

    expect(tool.execute).not.toHaveBeenCalled()
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: false,
      code: 'VALIDATION_ERROR',
      issues: [{ code: 'unrecognized_keys', keys: ['bogus'] }],
    })
  })

  it('validates default-true boolean options using the real --no-* flag shape', async () => {
    const tool = {
      name: 'validate-boolean-demo',
      description: 'Validate boolean flag test tool',
      schema: z.object({
        activeOnly: z.boolean().optional().default(true),
      }),
      execute: vi.fn(async () => ({ success: true })),
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([tool])

    await program.parseAsync([
      'node',
      'shikin',
      'validate',
      'validate-boolean-demo',
      '--no-active-only',
    ])

    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: true,
      command: 'validate-boolean-demo',
      input: { activeOnly: false },
    })

    await program.parseAsync([
      'node',
      'shikin',
      'validate',
      'validate-boolean-demo',
      '--active-only=false',
    ])

    expect(JSON.parse(logSpy.mock.calls[1]?.[0] as string)).toMatchObject({
      success: false,
      code: 'COMMAND_ERROR',
      message: 'Unknown option --active-only for validate-boolean-demo.',
    })
    expect(close).toHaveBeenCalledTimes(2)
  })

  it('parses optional boolean false consistently for CLI execution and validation', async () => {
    const tool = {
      name: 'optional-bool-demo',
      description: 'Optional boolean test tool',
      schema: z.object({ active: z.boolean().optional() }),
      execute: vi.fn(async (input: Record<string, unknown>) => ({ success: true, input })),
    }
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await createProgram([tool]).parseAsync([
      'node',
      'shikin',
      'optional-bool-demo',
      '--active',
      'false',
    ])

    expect(tool.execute).toHaveBeenCalledWith({ active: false })
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: true,
      input: { active: false },
    })

    vi.mocked(close).mockReset()
    await createProgram([tool]).parseAsync([
      'node',
      'shikin',
      'validate',
      'optional-bool-demo',
      '--active',
      'false',
    ])

    expect(JSON.parse(logSpy.mock.calls[1]?.[0] as string)).toMatchObject({
      success: true,
      input: { active: false },
    })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('treats validate target arguments as target options when names collide with output flags', async () => {
    const tool = {
      name: 'export-data',
      description: 'Export data',
      schema: z.object({ redacted: z.boolean().optional().default(false) }),
      execute: vi.fn(async () => ({ success: true })),
    }
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await createProgram([tool]).parseAsync([
      'node',
      'shikin',
      'validate',
      'export-data',
      '--redacted',
    ])

    expect(tool.execute).not.toHaveBeenCalled()
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: true,
      command: 'export-data',
      input: { redacted: true },
    })
  })

  it('previews natural-language records with formatted amounts and local dates', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([])

    await program.parseAsync([
      'node',
      'shikin',
      'record',
      '--source',
      'discord-bot',
      '--note',
      'Discord balance note',
      'Amazon',
      'case',
      '1,234.56',
      'MXN',
      'category',
      'shopping',
      'today',
    ])

    const output = JSON.parse(logSpy.mock.calls[0]?.[0] as string)
    expect(output).toMatchObject({
      success: true,
      requiresConfirmation: true,
      parsed: {
        amount: 1234.56,
        currency: 'MXN',
        type: 'expense',
        description: 'Amazon case',
        category: 'shopping',
        date: dayjs().format('YYYY-MM-DD'),
      },
      metadata: {
        source: 'discord-bot',
        note: 'Discord balance note',
      },
    })
    expect(output.suggestedCommand.args.amount).toBe(1234.56)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('does not treat lowercase prose after an amount as a currency code', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([])

    await program.parseAsync(['node', 'shikin', 'record', 'paid', '10', 'for', 'lunch'])

    const output = JSON.parse(logSpy.mock.calls[0]?.[0] as string)
    expect(output).toMatchObject({
      success: true,
      parsed: {
        amount: 10,
        currency: null,
        description: 'paid for lunch',
      },
    })
  })

  it('parses Spanish income phrases, account phrases, and date ranges with warnings', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([])

    await program.parseAsync([
      'node',
      'shikin',
      'record',
      'pago',
      'de',
      'anticipo',
      '100',
      '11',
      'al',
      '15',
      'de',
      'mayo',
      'account',
      'checking',
    ])

    const output = JSON.parse(logSpy.mock.calls[0]?.[0] as string)
    expect(output).toMatchObject({
      success: true,
      parsed: {
        amount: 100,
        type: 'income',
        description: 'pago de anticipo',
        account: 'checking',
        date: `${dayjs().year()}-05-11`,
      },
      parseWarnings: expect.arrayContaining([
        expect.objectContaining({ type: 'date_range_ambiguous' }),
      ]),
      candidates: {
        dates: [
          expect.objectContaining({
            kind: 'date_range',
            date: `${dayjs().year()}-05-11`,
            rangeEndDate: `${dayjs().year()}-05-15`,
          }),
        ],
      },
      suggestedCommand: {
        args: expect.objectContaining({ account: 'checking', type: 'income' }),
      },
    })
    expect(output.parseConfidence).toEqual(expect.any(Number))
  })

  it('recognizes Spanish income phrase variants', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const phrases = ['deposité 500', 'me pagaron 500', 'ingreso 500']

    for (const phrase of phrases) {
      logSpy.mockClear()
      await createProgram([]).parseAsync(['node', 'shikin', 'record', ...phrase.split(' ')])
      const output = JSON.parse(logSpy.mock.calls[0]?.[0] as string)
      expect(output).toMatchObject({
        success: true,
        parsed: {
          amount: 500,
          type: 'income',
        },
      })
    }
  })

  it('ignores URL path numbers when parsing record amounts', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([])

    await program.parseAsync([
      'node',
      'shikin',
      'record',
      'Lunch',
      '10',
      'https://example.com/order/123',
    ])

    const output = JSON.parse(logSpy.mock.calls[0]?.[0] as string)
    expect(output).toMatchObject({
      success: true,
      parsed: {
        amount: 10,
        description: 'Lunch https://example.com/order/123',
      },
      candidates: {
        amounts: [expect.objectContaining({ amount: 10 })],
      },
    })
    expect(output.candidates.amounts).toHaveLength(1)
  })

  it('fails strict record parsing with stable ambiguity details', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([])

    await program.parseAsync([
      'node',
      'shikin',
      'record',
      '--strict',
      'Coffee',
      '5',
      '6',
      'May',
      '11-15',
    ])

    const output = JSON.parse(logSpy.mock.calls[0]?.[0] as string)
    expect(output).toMatchObject({
      success: false,
      code: 'AMBIGUOUS_RECORD_PARSE',
      ambiguityReasons: expect.arrayContaining([
        'multiple_amounts',
        'date_range_ambiguous',
        'confidence_below_minimum',
      ]),
      parseWarnings: expect.arrayContaining([
        expect.objectContaining({ type: 'multiple_amounts' }),
        expect.objectContaining({ type: 'date_range_ambiguous' }),
      ]),
      candidates: {
        amounts: [expect.objectContaining({ amount: 5 }), expect.objectContaining({ amount: 6 })],
        dates: [expect.objectContaining({ kind: 'date_range' })],
      },
    })
    expect(process.exitCode).toBe(1)
  })

  it('enforces explicit record account and type requirements', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([])

    await program.parseAsync([
      'node',
      'shikin',
      'record',
      '--require-explicit-account',
      '--require-explicit-type',
      'Coffee',
      '4.50',
    ])

    const output = JSON.parse(logSpy.mock.calls[0]?.[0] as string)
    expect(output).toMatchObject({
      success: false,
      code: 'AMBIGUOUS_RECORD_PARSE',
      ambiguityReasons: expect.arrayContaining(['account_required', 'type_required']),
    })
    expect(process.exitCode).toBe(1)
  })

  it('enforces record confidence thresholds and explicit amount requirements', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await createProgram([]).parseAsync([
      'node',
      'shikin',
      'record',
      '--min-confidence',
      '0.9',
      'Coffee',
      '4.50',
    ])

    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: false,
      code: 'AMBIGUOUS_RECORD_PARSE',
      ambiguityReasons: expect.arrayContaining(['confidence_below_minimum']),
      minConfidence: 0.9,
      strict: false,
    })
    expect(process.exitCode).toBe(1)

    process.exitCode = undefined
    vi.mocked(close).mockReset()
    logSpy.mockClear()

    await createProgram([]).parseAsync([
      'node',
      'shikin',
      'record',
      '--require-explicit-amount',
      'Coffee',
    ])

    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: false,
      code: 'AMBIGUOUS_RECORD_PARSE',
      ambiguityReasons: expect.arrayContaining(['amount_required']),
      requirements: expect.objectContaining({ explicitAmount: true }),
    })
    expect(process.exitCode).toBe(1)
  })

  it('passes parsed account aliases and duplicate warnings through record previews', async () => {
    const addTransaction = {
      name: 'add-transaction',
      description: 'Add transaction',
      schema: z.object({
        amount: z.number().positive(),
        type: z.enum(['expense', 'income', 'transfer']),
        description: z.string(),
        date: z.string(),
        account: z.string().optional(),
        dryRun: z.boolean().default(false),
      }),
      execute: vi.fn(async (input: Record<string, unknown>) => ({
        success: true,
        dryRun: true,
        wouldCreate: { ...input, accountId: 'acct-1', currency: 'USD' },
        duplicateWarnings: [
          {
            type: 'exact_duplicate',
            reason: 'duplicate_transaction',
            existingTransactionId: 'tx-existing',
          },
        ],
      })),
    }
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await createProgram([addTransaction]).parseAsync([
      'node',
      'shikin',
      'record',
      'paid',
      '4.50',
      'for',
      'coffee',
      'account',
      'checking',
    ])

    expect(addTransaction.execute).toHaveBeenCalledWith(
      expect.objectContaining({ account: 'checking', dryRun: true })
    )
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: true,
      duplicateWarnings: [
        expect.objectContaining({ type: 'exact_duplicate', existingTransactionId: 'tx-existing' }),
      ],
      parsed: expect.objectContaining({ account: 'checking', type: 'expense' }),
      parseConfidence: expect.any(Number),
    })
  })

  it('routes record preview and apply through the add-transaction tool', async () => {
    const addTransaction = {
      name: 'add-transaction',
      description: 'Add transaction',
      schema: z.object({
        amount: z.number().positive(),
        type: z.enum(['expense', 'income', 'transfer']),
        description: z.string(),
        category: z.string().optional(),
        date: z.string(),
        account: z.string().optional(),
        accountId: z.string().optional(),
        notes: z.string().optional(),
        source: z.string().optional(),
        note: z.string().optional(),
        status: z.enum(['pending', 'posted', 'cleared']).optional().default('posted'),
        dryRun: z.boolean().default(false),
      }),
      execute: vi.fn(async (input: Record<string, unknown>) =>
        input.dryRun
          ? { success: true, dryRun: true, wouldCreate: input }
          : { success: true, transaction: { id: 'tx-applied', ...input } }
      ),
    }
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await createProgram([addTransaction]).parseAsync([
      'node',
      'shikin',
      'record',
      '--account',
      'checking',
      '--category',
      'Food',
      '--status',
      'pending',
      '--source',
      'discord-bot',
      '--note',
      'metadata memo',
      'Coffee',
      '4.50',
    ])

    expect(addTransaction.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 4.5,
        type: 'expense',
        description: 'Coffee',
        account: 'checking',
        category: 'Food',
        status: 'pending',
        source: 'discord-bot',
        note: 'metadata memo',
        dryRun: true,
      })
    )
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: true,
      dryRun: true,
      requiresConfirmation: true,
      wouldCreate: {
        account: 'checking',
        status: 'pending',
      },
      suggestedCommand: {
        command: 'add-transaction',
        args: expect.not.objectContaining({ dryRun: expect.anything() }),
      },
    })

    vi.mocked(close).mockReset()
    logSpy.mockClear()
    await createProgram([addTransaction]).parseAsync([
      'node',
      'shikin',
      'record',
      '--apply',
      '--account-id',
      'acct-1',
      '--status',
      'posted',
      '--source',
      'opaque-automation-source',
      '--note',
      'apply provenance note',
      'Coffee',
      '4.50',
    ])

    expect(addTransaction.execute).toHaveBeenLastCalledWith(
      expect.objectContaining({
        accountId: 'acct-1',
        status: 'posted',
        source: 'opaque-automation-source',
        note: 'apply provenance note',
        dryRun: false,
      })
    )
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: true,
      applied: true,
      transaction: {
        id: 'tx-applied',
        accountId: 'acct-1',
        source: 'opaque-automation-source',
        note: 'apply provenance note',
        dryRun: false,
      },
    })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('blocks exact duplicate natural-language records before apply', async () => {
    const addTransaction = {
      name: 'add-transaction',
      description: 'Add transaction',
      schema: z.object({
        amount: z.number().positive(),
        type: z.enum(['expense', 'income', 'transfer']),
        description: z.string(),
        date: z.string(),
        dryRun: z.boolean().default(false),
      }),
      execute: vi.fn(async (input: Record<string, unknown>) =>
        input.dryRun
          ? {
              success: true,
              dryRun: true,
              wouldCreate: { ...input, accountId: 'acct-1', currency: 'USD' },
            }
          : { success: true, transaction: { id: 'tx-applied', ...input } }
      ),
    }
    vi.mocked(query).mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM transactions') && params?.[0] === 'acct-1') {
        return [
          {
            id: 'tx-existing',
            account_id: 'acct-1',
            date: params[1],
            amount: 450,
            type: 'expense',
            description: 'coffee',
          },
        ]
      }
      return []
    })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await createProgram([addTransaction]).parseAsync([
      'node',
      'shikin',
      'record',
      '--apply',
      'Coffee',
      '4.50',
    ])

    expect(addTransaction.execute).toHaveBeenCalledTimes(1)
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: false,
      code: 'DUPLICATE_TRANSACTION',
      reason: 'duplicate_transaction',
      duplicate: {
        kind: 'exact_duplicate',
        existingTransactionId: 'tx-existing',
      },
    })
    expect(process.exitCode).toBe(1)
  })

  it('blocks potential duplicate natural-language records before apply', async () => {
    const addTransaction = {
      name: 'add-transaction',
      description: 'Add transaction',
      schema: z.object({
        amount: z.number().positive(),
        type: z.enum(['expense', 'income', 'transfer']),
        description: z.string(),
        date: z.string(),
        status: z.enum(['pending', 'posted', 'cleared']).default('posted'),
        dryRun: z.boolean().default(false),
      }),
      execute: vi.fn(async (input: Record<string, unknown>) =>
        input.dryRun
          ? {
              success: true,
              dryRun: true,
              wouldCreate: { ...input, accountId: 'acct-1', currency: 'USD' },
            }
          : { success: true, transaction: { id: 'tx-applied', ...input } }
      ),
    }
    vi.mocked(query).mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM transactions') && params?.length === 7) return []
      if (sql.includes('FROM transactions') && params?.length === 9) {
        return [
          {
            id: 'tx-nearby',
            account_id: 'acct-1',
            transfer_to_account_id: null,
            date: '2026-05-03',
            amount: 450,
            type: 'expense',
            status: 'posted',
            description: 'coffee',
          },
        ]
      }
      return []
    })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await createProgram([addTransaction]).parseAsync([
      'node',
      'shikin',
      'record',
      '--apply',
      'Coffee',
      '4.50',
      '2026-05-01',
    ])

    expect(addTransaction.execute).toHaveBeenCalledTimes(1)
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: false,
      code: 'POTENTIAL_DUPLICATE_TRANSACTION',
      reason: 'potential_duplicate_transaction',
      duplicate: {
        kind: 'potential_duplicate',
        existingTransactionId: 'tx-nearby',
        daysApart: 2,
      },
      suggestedCommand: {
        args: expect.objectContaining({ allowDuplicate: true }),
      },
    })
    expect(process.exitCode).toBe(1)
  })

  it('checks record duplicates against the requested transaction status', async () => {
    const addTransaction = {
      name: 'add-transaction',
      description: 'Add transaction',
      schema: z.object({
        amount: z.number().positive(),
        type: z.enum(['expense', 'income', 'transfer']),
        description: z.string(),
        date: z.string(),
        status: z.enum(['pending', 'posted', 'cleared']).default('posted'),
        dryRun: z.boolean().default(false),
      }),
      execute: vi.fn(async (input: Record<string, unknown>) =>
        input.dryRun
          ? {
              success: true,
              dryRun: true,
              wouldCreate: { ...input, accountId: 'acct-1', currency: 'USD' },
            }
          : { success: true, transaction: { id: 'tx-applied', ...input } }
      ),
    }
    vi.mocked(query).mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM transactions') && params?.[4] === 'posted') {
        return [
          {
            id: 'tx-posted',
            account_id: 'acct-1',
            date: params[1],
            amount: 450,
            type: 'expense',
            status: 'posted',
            description: 'coffee',
          },
        ]
      }
      return []
    })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await createProgram([addTransaction]).parseAsync([
      'node',
      'shikin',
      'record',
      '--apply',
      '--status',
      'pending',
      'Coffee',
      '4.50',
    ])

    expect(addTransaction.execute).toHaveBeenCalledTimes(2)
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: true,
      applied: true,
      transaction: { id: 'tx-applied', status: 'pending' },
    })
  })

  it('applies natural-language record duplicates when allowDuplicate is explicit', async () => {
    const addTransaction = {
      name: 'add-transaction',
      description: 'Add transaction',
      schema: z.object({
        amount: z.number().positive(),
        type: z.enum(['expense', 'income', 'transfer']),
        description: z.string(),
        date: z.string(),
        dryRun: z.boolean().default(false),
      }),
      execute: vi.fn(async (input: Record<string, unknown>) =>
        input.dryRun
          ? {
              success: true,
              dryRun: true,
              wouldCreate: { ...input, accountId: 'acct-1', currency: 'USD' },
            }
          : { success: true, transaction: { id: 'tx-applied', ...input } }
      ),
    }
    vi.mocked(query).mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes('FROM transactions') && params?.[0] === 'acct-1') {
        return [
          {
            id: 'tx-existing',
            account_id: 'acct-1',
            date: params[1],
            amount: 450,
            type: 'expense',
            description: 'coffee',
          },
        ]
      }
      return []
    })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await createProgram([addTransaction]).parseAsync([
      'node',
      'shikin',
      'record',
      '--apply',
      '--allow-duplicate',
      'Coffee',
      '4.50',
    ])

    expect(addTransaction.execute).toHaveBeenCalledTimes(2)
    expect(addTransaction.execute).toHaveBeenLastCalledWith(
      expect.objectContaining({ dryRun: false, allowDuplicate: true })
    )
    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: true,
      applied: true,
      duplicateOverride: {
        allowed: true,
        duplicate: {
          kind: 'exact_duplicate',
          existingTransactionId: 'tx-existing',
        },
      },
      transaction: { id: 'tx-applied', allowDuplicate: true },
    })
  })

  it('rejects record entries with explicit currency when the resolved account currency is unknown', async () => {
    const addTransaction = {
      name: 'add-transaction',
      description: 'Add transaction',
      schema: z.object({
        amount: z.number().positive(),
        type: z.enum(['expense', 'income', 'transfer']),
        description: z.string(),
        category: z.string().optional(),
        date: z.string(),
        dryRun: z.boolean().default(false),
      }),
      execute: vi.fn(async () => ({
        success: true,
        dryRun: true,
        wouldCreate: { currency: '' },
      })),
    }
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await createProgram([addTransaction]).parseAsync([
      'node',
      'shikin',
      'record',
      'Coffee',
      '4.50',
      'USD',
    ])

    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toMatchObject({
      success: false,
      code: 'RECORD_CURRENCY_UNKNOWN',
      message: 'Record parsed currency USD, but the resolved account currency is unknown.',
    })
    expect(addTransaction.execute).toHaveBeenCalledTimes(1)
  })

  it('honors quiet and redacted output flags', async () => {
    const tool = {
      name: 'secret-demo',
      description: 'Secret output test tool',
      schema: z.object({}),
      execute: vi.fn(async () => ({ success: true, token: 'secret-value' })),
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([tool])

    await program.parseAsync(['node', 'shikin', 'secret-demo', '--quiet'])

    expect(logSpy).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)

    vi.mocked(close).mockReset()
    await createProgram([tool]).parseAsync(['node', 'shikin', 'secret-demo', '--redacted'])

    expect(JSON.parse(logSpy.mock.calls[0]?.[0] as string)).toEqual({
      success: true,
      token: '[REDACTED]',
    })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('returns a nonzero exit code for tool-level failures while preserving JSON output', async () => {
    const tool = {
      name: 'domain-failure',
      description: 'Test tool-level failure output',
      schema: z.object({}),
      execute: vi.fn(async () => ({
        success: false,
        message: 'Account missing-account not found.',
        reason: 'missing_account',
      })),
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const program = createProgram([tool])

    await program.parseAsync(['node', 'shikin', 'domain-failure'])

    expect(process.exitCode).toBe(1)
    expect(logSpy).toHaveBeenCalledWith(
      JSON.stringify(
        {
          success: false,
          message: 'Account missing-account not found.',
          reason: 'missing_account',
          code: 'MISSING_ACCOUNT',
          hint: 'Run shikin list-accounts to find a valid account, or set an alias with shikin set-account-alias.',
        },
        null,
        2
      )
    )
    expect(errorSpy).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('short-circuits CLI-unavailable tools without executing implementation code', async () => {
    const tool = {
      name: 'feed-placeholder',
      description: 'Test unavailable CLI tool output',
      schema: z.object({}),
      cliUnavailableMessage: 'This feed is not configured yet.',
      execute: vi.fn(async () => ({ success: true })),
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const program = createProgram([tool])

    await program.parseAsync(['node', 'shikin', 'feed-placeholder'])

    expect(process.exitCode).toBe(1)
    expect(tool.execute).not.toHaveBeenCalled()
    expect(logSpy).toHaveBeenCalledWith(
      JSON.stringify(
        {
          success: false,
          code: 'UNAVAILABLE_ERROR',
          message: 'This feed is not configured yet.',
          error: 'This feed is not configured yet.',
          errorType: 'unavailable_error',
        },
        null,
        2
      )
    )
    expect(errorSpy).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('prints database health details for diagnose', async () => {
    vi.mocked(query)
      .mockReturnValueOnce([
        { name: '001_core_tables' },
        { name: '014_recurring_rules_currency_backfill' },
      ])
      .mockReturnValueOnce([{ count: 2 }])
      .mockReturnValueOnce([{ count: 14 }])
      .mockReturnValueOnce([{ count: 42 }])

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const program = createProgram([])

    await program.parseAsync(['node', 'shikin', 'diagnose'])

    expect(logSpy).toHaveBeenCalledWith(
      JSON.stringify(
        {
          success: true,
          toolCount: 0,
          toolAvailability: {
            cliAvailable: 0,
            cliUnavailable: 0,
            cliUnavailableTools: [],
            mcpAvailable: 0,
            mcpUnavailable: 0,
            mcpUnavailableTools: [],
          },
          database: {
            ready: true,
            migrationCount: 2,
            latestMigration: '014_recurring_rules_currency_backfill',
            accountCount: 2,
            categoryCount: 14,
            transactionCount: 42,
          },
        },
        null,
        2
      )
    )
    expect(errorSpy).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('includes deep integrity details for diagnose --deep', async () => {
    vi.mocked(query)
      .mockReturnValueOnce(CURRENT_SHIKIN_MIGRATIONS.map((name) => ({ name })))
      .mockReturnValueOnce([{ count: 2 }])
      .mockReturnValueOnce([{ count: 14 }])
      .mockReturnValueOnce([{ count: 42 }])
      .mockReturnValueOnce([{ integrity_check: 'ok' }])
      .mockReturnValueOnce([])
      .mockReturnValueOnce([
        {
          accountId: 'acct-1',
          accountName: 'Checking',
          storedBalance: 5000,
          computedBalance: 4800,
        },
        {
          accountId: 'acct-2',
          accountName: 'Savings',
          storedBalance: 12000,
          computedBalance: 12000,
        },
      ])
      .mockReturnValueOnce([{ name: 'id' }, { name: 'description' }, { name: 'currency' }])
      .mockReturnValueOnce([
        {
          ruleId: 'rule-legacy',
          description: 'Legacy Missing Currency',
          accountId: 'acct-1',
          accountName: 'Checking',
          ruleCurrency: null,
          accountCurrency: 'USD',
        },
        {
          ruleId: 'rule-mismatch',
          description: 'Mismatch Rule',
          accountId: 'acct-2',
          accountName: 'Savings',
          ruleCurrency: 'EUR',
          accountCurrency: 'USD',
        },
      ])

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const program = createProgram([])

    await program.parseAsync(['node', 'shikin', 'diagnose', '--deep'])

    expect(logSpy).toHaveBeenCalledWith(
      JSON.stringify(
        {
          success: true,
          toolCount: 0,
          toolAvailability: {
            cliAvailable: 0,
            cliUnavailable: 0,
            cliUnavailableTools: [],
            mcpAvailable: 0,
            mcpUnavailable: 0,
            mcpUnavailableTools: [],
          },
          database: {
            ready: true,
            migrationCount: CURRENT_SHIKIN_MIGRATIONS.length,
            latestMigration: CURRENT_SHIKIN_MIGRATIONS.at(-1),
            accountCount: 2,
            categoryCount: 14,
            transactionCount: 42,
            integrity: {
              integrityCheck: {
                ok: true,
                result: 'ok',
              },
              foreignKeyCheck: {
                ok: true,
                violations: [],
              },
              migrations: {
                expected: CURRENT_SHIKIN_MIGRATIONS.length,
                applied: CURRENT_SHIKIN_MIGRATIONS.length,
                missing: [],
                unexpected: [],
              },
              balances: {
                ok: false,
                mismatches: [
                  {
                    accountId: 'acct-1',
                    accountName: 'Checking',
                    storedBalance: 5000,
                    computedBalance: 4800,
                    difference: 200,
                  },
                ],
              },
              recurringRuleCurrency: {
                checked: true,
                ok: false,
                missingCurrency: [
                  {
                    ruleId: 'rule-legacy',
                    description: 'Legacy Missing Currency',
                    accountId: 'acct-1',
                    accountName: 'Checking',
                  },
                ],
                accountCurrencyMismatch: [
                  {
                    ruleId: 'rule-mismatch',
                    description: 'Mismatch Rule',
                    accountId: 'acct-2',
                    accountName: 'Savings',
                    ruleCurrency: 'EUR',
                    accountCurrency: 'USD',
                  },
                ],
              },
            },
          },
        },
        null,
        2
      )
    )
    expect(errorSpy).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('reports missing and unexpected migrations for diagnose --deep', async () => {
    vi.mocked(query)
      .mockReturnValueOnce([
        { name: '001_core_tables' },
        { name: '003_credit_cards' },
        { name: '999_legacy_ai_memory' },
      ])
      .mockReturnValueOnce([{ count: 2 }])
      .mockReturnValueOnce([{ count: 14 }])
      .mockReturnValueOnce([{ count: 42 }])
      .mockReturnValueOnce([{ integrity_check: 'ok' }])
      .mockReturnValueOnce([])
      .mockReturnValueOnce([])
      .mockReturnValueOnce([])

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const program = createProgram([])

    await program.parseAsync(['node', 'shikin', 'diagnose', '--deep'])

    const output = JSON.parse(logSpy.mock.calls[0]?.[0] as string)
    expect(output.database.integrity.migrations).toEqual({
      expected: CURRENT_SHIKIN_MIGRATIONS.length,
      applied: 3,
      missing: CURRENT_SHIKIN_MIGRATIONS.filter(
        (migration) => migration !== '001_core_tables' && migration !== '003_credit_cards'
      ),
      unexpected: ['999_legacy_ai_memory'],
    })
    expect(errorSpy).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('reports CLI and MCP availability for the real tool catalog', async () => {
    vi.mocked(query)
      .mockReturnValueOnce([{ name: '001_core_tables' }])
      .mockReturnValueOnce([{ count: 1 }])
      .mockReturnValueOnce([{ count: 2 }])
      .mockReturnValueOnce([{ count: 3 }])

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram(actualTools)

    await program.parseAsync(['node', 'shikin', 'diagnose'])

    const cliUnavailableTools = actualTools
      .filter((tool) => tool.cliUnavailableMessage)
      .map((tool) => tool.name)
      .sort()
    const mcpUnavailableTools = actualTools
      .filter((tool) => tool.mcpUnavailableMessage)
      .map((tool) => tool.name)
      .sort()

    expect(logSpy).toHaveBeenCalledWith(
      JSON.stringify(
        {
          success: true,
          toolCount: actualTools.length,
          toolAvailability: {
            cliAvailable: actualTools.length - cliUnavailableTools.length,
            cliUnavailable: cliUnavailableTools.length,
            cliUnavailableTools,
            mcpAvailable: actualTools.length - mcpUnavailableTools.length,
            mcpUnavailable: mcpUnavailableTools.length,
            mcpUnavailableTools,
          },
          database: {
            ready: true,
            migrationCount: 1,
            latestMigration: '001_core_tables',
            accountCount: 1,
            categoryCount: 2,
            transactionCount: 3,
          },
        },
        null,
        2
      )
    )
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('supports disabling default-true boolean options with --no-* flags', async () => {
    const tool = {
      name: 'list-demo',
      description: 'Test default-true booleans',
      schema: z.object({
        activeOnly: z.boolean().optional().default(true),
      }),
      execute: vi.fn(async ({ activeOnly }) => ({ success: true, activeOnly })),
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const program = createProgram([tool])

    await program.parseAsync(['node', 'shikin', 'list-demo', '--no-active-only'])

    expect(tool.execute).toHaveBeenCalledWith({ activeOnly: false })
    expect(logSpy).toHaveBeenCalledWith(
      JSON.stringify(
        {
          success: true,
          activeOnly: false,
        },
        null,
        2
      )
    )
    expect(errorSpy).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('parses structured JSON through a real CLI command path', async () => {
    const tool = {
      name: 'split-demo',
      description: 'Test structured CLI parsing',
      schema: z.object({
        splits: z.array(
          z.object({
            categoryId: z.string(),
            amount: z.number(),
          })
        ),
      }),
      execute: vi.fn(async ({ splits }) => ({
        success: true,
        splits,
      })),
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const program = createProgram([tool])

    await program.parseAsync([
      'node',
      'shikin',
      'split-demo',
      '--splits',
      '[{"categoryId":"cat-1","amount":"4.5"},{"categoryId":"cat-2","amount":"5.5"}]',
    ])

    expect(tool.execute).toHaveBeenCalledWith({
      splits: [
        { categoryId: 'cat-1', amount: 4.5 },
        { categoryId: 'cat-2', amount: 5.5 },
      ],
    })
    expect(logSpy).toHaveBeenCalledWith(
      JSON.stringify(
        {
          success: true,
          splits: [
            { categoryId: 'cat-1', amount: 4.5 },
            { categoryId: 'cat-2', amount: 5.5 },
          ],
        },
        null,
        2
      )
    )
    expect(errorSpy).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('scoped budget CLI structured arguments', () => {
  it('passes JSON scope arrays through the actual shared tool schema', async () => {
    const tool = actualTools.find((item) => item.name === 'create-budget')!
    const execute = vi.fn(async (input: unknown) => ({ success: true, input }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram([{ ...tool, execute }])
    await program.parseAsync([
      'node',
      'shikin',
      'create-budget',
      '--budget-id',
      'stable',
      '--amount',
      '1000',
      '--currency',
      'MXN',
      '--scope',
      '{"accountIds":["bank"],"categoryIds":["food","pets"],"tags":["business"],"excludeTags":["personal"]}',
      '--json',
    ])
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 1000,
        currency: 'MXN',
        scope: {
          accountIds: ['bank'],
          categoryIds: ['food', 'pets'],
          tags: ['business'],
          excludeTags: ['personal'],
        },
      })
    )
    expect(log).toHaveBeenCalled()
  })
})

describe('CLI argument parsing characterization', () => {
  // Pins the current behavior of the validate argument parser, Commander tool
  // invocation and the natural-language record parser so refactors stay pure moves.
  const FIXED_NOW = new Date(2026, 2, 10, 12, 0, 0)

  function createParseDemoTool() {
    return {
      name: 'parse-demo',
      description: 'Parser characterization tool',
      schema: z.object({
        amount: z.number().optional(),
        note: z.string().optional(),
        type: z.string().optional(),
        active: z.boolean().optional(),
        dryRun: z.boolean().default(false),
        splits: z.array(z.object({ amount: z.number(), note: z.string() })).optional(),
      }),
      execute: vi.fn(async (input: Record<string, unknown>) => ({ success: true, input })),
    }
  }

  async function runCli(
    tools: Array<ReturnType<typeof createParseDemoTool>>,
    argv: string[],
    options: { captureCommanderErrors?: boolean } = {}
  ) {
    const stdout: unknown[] = []
    const stderr: string[] = []
    vi.spyOn(console, 'log').mockImplementation((text) => {
      stdout.push(JSON.parse(String(text)))
    })
    const program = createProgram(tools)
    if (options.captureCommanderErrors) {
      for (const command of [program, ...program.commands]) {
        command.exitOverride().configureOutput({
          writeErr: (text) => stderr.push(text),
          writeOut: (text) => stderr.push(`OUT:${text}`),
        })
      }
    }

    let thrown: { code: string; exitCode: number; message: string } | null = null
    try {
      await program.parseAsync(['node', 'shikin', ...argv])
    } catch (error) {
      const failure = error as { code: string; exitCode: number; message: string }
      thrown = { code: failure.code, exitCode: failure.exitCode, message: failure.message }
    }

    return { stdout, stderr, thrown, exitCode: process.exitCode }
  }

  describe('validate argument parser', () => {
    const cases: Array<{
      label: string
      args: string[]
      outcome: 'quiet' | { input: Record<string, unknown> } | { failure: Record<string, unknown> }
    }> = [
      {
        label: 'inline decimal amount',
        args: ['--amount=12.5'],
        outcome: { input: { amount: 12.5, dryRun: false } },
      },
      {
        label: 'inline value keeps later equals signs',
        args: ['--note=a=b'],
        outcome: { input: { note: 'a=b', dryRun: false } },
      },
      {
        label: 'negative amount as next token',
        args: ['--amount', '-5'],
        outcome: { input: { amount: -5, dryRun: false } },
      },
      {
        label: 'padded numeric string',
        args: ['--amount', ' 12 '],
        outcome: { input: { amount: 12, dryRun: false } },
      },
      {
        label: 'quoted value with spaces and padding',
        args: ['--note', '  two words  '],
        outcome: { input: { note: '  two words  ', dryRun: false } },
      },
      {
        label: 'repeated option keeps the last value',
        args: ['--type', 'first', '--type', 'second'],
        outcome: { input: { type: 'second', dryRun: false } },
      },
      {
        label: 'boolean false token',
        args: ['--active', 'false'],
        outcome: { input: { active: false, dryRun: false } },
      },
      {
        label: 'boolean FALSE token',
        args: ['--active', 'FALSE'],
        outcome: { input: { active: false, dryRun: false } },
      },
      {
        label: 'boolean inline false',
        args: ['--active=false'],
        outcome: { input: { active: false, dryRun: false } },
      },
      {
        label: 'boolean followed by an option',
        args: ['--active', '--type', 'x'],
        outcome: { input: { type: 'x', active: true, dryRun: false } },
      },
      {
        label: 'boolean with a non-boolean next token',
        args: ['--active', 'maybe'],
        outcome: {
          failure: {
            code: 'COMMAND_ERROR',
            message: 'Unexpected positional argument "maybe". Use --option value pairs.',
          },
        },
      },
      {
        label: 'negation of a non-boolean',
        args: ['--no-amount'],
        outcome: {
          failure: { code: 'COMMAND_ERROR', message: 'Unknown option --no-amount for parse-demo.' },
        },
      },
      {
        label: 'missing value at the end',
        args: ['--amount'],
        outcome: { failure: { code: 'COMMAND_ERROR', message: 'Missing value for --amount.' } },
      },
      {
        label: 'missing value before another option',
        args: ['--amount', '--type', 'x'],
        outcome: { failure: { code: 'COMMAND_ERROR', message: 'Missing value for --amount.' } },
      },
      {
        label: 'unknown inline option',
        args: ['--bogus=1'],
        outcome: {
          failure: { code: 'COMMAND_ERROR', message: 'Unknown option --bogus for parse-demo.' },
        },
      },
      {
        label: 'positional argument',
        args: ['stray'],
        outcome: {
          failure: {
            code: 'COMMAND_ERROR',
            message: 'Unexpected positional argument "stray". Use --option value pairs.',
          },
        },
      },
      {
        label: 'double dash before options',
        args: ['--', '--amount', '5'],
        outcome: { input: { amount: 5, dryRun: false } },
      },
      {
        label: 'double dash after options',
        args: ['--amount', '5', '--'],
        outcome: {
          failure: { code: 'COMMAND_ERROR', message: 'Unknown option -- for parse-demo.' },
        },
      },
      {
        label: 'valid splits JSON',
        args: ['--splits', '[{"amount":"12.5","note":"x"}]'],
        outcome: { input: { dryRun: false, splits: [{ amount: 12.5, note: 'x' }] } },
      },
      {
        label: 'malformed splits JSON',
        args: ['--splits', '[{"amount":10,}]'],
        outcome: {
          failure: {
            code: 'COMMAND_ERROR',
            message: 'Invalid JSON for --splits. Provide valid JSON for structured options.',
          },
        },
      },
      {
        label: 'non-JSON splits',
        args: ['--splits', 'not json'],
        outcome: {
          failure: {
            code: 'VALIDATION_ERROR',
            message: 'Validation error',
            issues: [
              {
                code: 'invalid_type',
                expected: 'array',
                received: 'string',
                path: ['splits'],
                message: 'Expected array, received string',
              },
            ],
          },
        },
      },
      {
        label: 'output flags mixed with target options',
        args: ['--amount', '5', '--json', '--quiet'],
        outcome: 'quiet',
      },
      {
        label: 'pretty flag mixed with target options',
        args: ['--pretty', '--amount', '5'],
        outcome: { input: { amount: 5, dryRun: false } },
      },
      {
        label: 'redacted flag mixed with target options',
        args: ['--amount', '5', '--redacted'],
        outcome: { input: { amount: 5, dryRun: false } },
      },
      {
        label: 'defaulted boolean flag',
        args: ['--dry-run'],
        outcome: { input: { dryRun: true } },
      },
      {
        label: 'defaulted boolean inline value',
        args: ['--dry-run=false'],
        outcome: { input: { dryRun: false } },
      },
    ]

    it.each(cases)('$label', async ({ args, outcome }) => {
      const tool = createParseDemoTool()

      const result = await runCli([tool], ['validate', 'parse-demo', ...args])

      expect(tool.execute).not.toHaveBeenCalled()
      if (outcome === 'quiet') {
        expect(result.stdout).toEqual([])
        expect(result.exitCode).toBeUndefined()
      } else if ('input' in outcome) {
        expect(result.stdout).toEqual([
          {
            success: true,
            command: 'parse-demo',
            validationScope: 'schema',
            input: outcome.input,
            message:
              'parse-demo input is schema-valid. No domain checks ran and no changes were made.',
          },
        ])
        expect(result.exitCode).toBeUndefined()
      } else {
        expect(result.stdout).toEqual([{ success: false, ...outcome.failure }])
        expect(result.exitCode).toBe(1)
      }
      expect(close).toHaveBeenCalledTimes(1)
    })

    it('resolves the list-transactions alias to query-transactions', async () => {
      const tool = {
        name: 'query-transactions',
        description: 'Query transactions',
        schema: z.object({ limit: z.number().optional() }),
        execute: vi.fn(async () => ({ success: true })),
      }

      const result = await runCli(
        [tool as unknown as ReturnType<typeof createParseDemoTool>],
        ['validate', 'list-transactions', '--limit', '5']
      )

      expect(tool.execute).not.toHaveBeenCalled()
      expect(result.stdout).toEqual([
        {
          success: true,
          command: 'query-transactions',
          validationScope: 'schema',
          input: { limit: 5 },
          message:
            'query-transactions input is schema-valid. No domain checks ran and no changes were made.',
        },
      ])
      expect(result.exitCode).toBe(undefined)
    })

    it('reports unknown target commands with a discovery hint', async () => {
      const result = await runCli([createParseDemoTool()], ['validate', 'nope'])

      expect(result.stdout).toEqual([
        {
          success: false,
          code: 'UNKNOWN_COMMAND',
          message: 'Command nope was not found.',
          hint: 'Run shikin tools --pretty to list available commands.',
        },
      ])
      expect(result.exitCode).toBe(1)
    })

    it('prints compact JSON when --json is mixed in with the target options', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

      await createProgram([createParseDemoTool()]).parseAsync([
        'node',
        'shikin',
        'validate',
        'parse-demo',
        '--amount',
        '5',
        '--json',
      ])

      expect(logSpy.mock.calls.map((call) => call[0])).toEqual([
        JSON.stringify({
          success: true,
          command: 'parse-demo',
          validationScope: 'schema',
          input: { amount: 5, dryRun: false },
          message:
            'parse-demo input is schema-valid. No domain checks ran and no changes were made.',
        }),
      ])
    })
  })

  describe('Commander tool invocation', () => {
    const cases: Array<{
      label: string
      args: string[]
      executed: unknown[]
      stdout: unknown[]
      stderr: string[]
      thrown: { code: string; exitCode: number; message: string } | null
      exitCode: number | undefined
    }> = [
      {
        label: 'padded amount',
        args: ['--amount', ' 12 '],
        executed: [{ amount: 12, dryRun: false }],
        stdout: [{ success: true, input: { amount: 12, dryRun: false } }],
        stderr: [],
        thrown: null,
        exitCode: undefined,
      },
      {
        label: 'empty amount',
        args: ['--amount', ''],
        executed: [],
        stdout: [
          {
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Validation error',
            issues: [
              {
                code: 'invalid_type',
                expected: 'number',
                received: 'string',
                path: ['amount'],
                message: 'Expected number, received string',
              },
            ],
          },
        ],
        stderr: [],
        thrown: null,
        exitCode: 1,
      },
      {
        label: 'non-numeric amount',
        args: ['--amount', 'abc'],
        executed: [],
        stdout: [
          {
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Validation error',
            issues: [
              {
                code: 'invalid_type',
                expected: 'number',
                received: 'nan',
                path: ['amount'],
                message: 'Expected number, received nan',
              },
            ],
          },
        ],
        stderr: [],
        thrown: null,
        exitCode: 1,
      },
      {
        label: 'negative amount',
        args: ['--amount', '-5'],
        executed: [{ amount: -5, dryRun: false }],
        stdout: [{ success: true, input: { amount: -5, dryRun: false } }],
        stderr: [],
        thrown: null,
        exitCode: undefined,
      },
      {
        label: 'equals-prefixed amount',
        args: ['--amount', '=7'],
        executed: [],
        stdout: [
          {
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Validation error',
            issues: [
              {
                code: 'invalid_type',
                expected: 'number',
                received: 'nan',
                path: ['amount'],
                message: 'Expected number, received nan',
              },
            ],
          },
        ],
        stderr: [],
        thrown: null,
        exitCode: 1,
      },
      {
        label: 'inline amount',
        args: ['--amount=7.5'],
        executed: [{ amount: 7.5, dryRun: false }],
        stdout: [{ success: true, input: { amount: 7.5, dryRun: false } }],
        stderr: [],
        thrown: null,
        exitCode: undefined,
      },
      {
        label: 'repeated flag keeps the last value',
        args: ['--amount', '1', '--amount', '2'],
        executed: [{ amount: 2, dryRun: false }],
        stdout: [{ success: true, input: { amount: 2, dryRun: false } }],
        stderr: [],
        thrown: null,
        exitCode: undefined,
      },
      {
        label: 'unknown flag',
        args: ['--bogus', '1'],
        executed: [],
        stdout: [],
        stderr: ["error: unknown option '--bogus'\n"],
        thrown: {
          code: 'commander.unknownOption',
          exitCode: 1,
          message: "error: unknown option '--bogus'",
        },
        exitCode: undefined,
      },
      {
        label: 'double dash then flag',
        args: ['--', '--amount', '5'],
        executed: [],
        stdout: [],
        stderr: ["error: too many arguments for 'parse-demo'. Expected 0 arguments but got 2.\n"],
        thrown: {
          code: 'commander.excessArguments',
          exitCode: 1,
          message: "error: too many arguments for 'parse-demo'. Expected 0 arguments but got 2.",
        },
        exitCode: undefined,
      },
      {
        label: 'flag then double dash',
        args: ['--amount', '5', '--'],
        executed: [{ amount: 5, dryRun: false }],
        stdout: [{ success: true, input: { amount: 5, dryRun: false } }],
        stderr: [],
        thrown: null,
        exitCode: undefined,
      },
      {
        label: 'boolean flag then value',
        args: ['--active', 'false'],
        executed: [{ active: false, dryRun: false }],
        stdout: [{ success: true, input: { active: false, dryRun: false } }],
        stderr: [],
        thrown: null,
        exitCode: undefined,
      },
      {
        label: 'defaulted boolean',
        args: ['--dry-run'],
        executed: [{ dryRun: true }],
        stdout: [{ success: true, input: { dryRun: true } }],
        stderr: [],
        thrown: null,
        exitCode: undefined,
      },
      {
        label: 'padded structured value',
        args: ['--splits', ' [{"amount":"1","note":"x"}] '],
        executed: [{ dryRun: false, splits: [{ amount: 1, note: 'x' }] }],
        stdout: [{ success: true, input: { dryRun: false, splits: [{ amount: 1, note: 'x' }] } }],
        stderr: [],
        thrown: null,
        exitCode: undefined,
      },
    ]

    it.each(cases)('$label', async ({ args, executed, stdout, stderr, thrown, exitCode }) => {
      const tool = createParseDemoTool()

      const result = await runCli([tool], ['parse-demo', ...args], {
        captureCommanderErrors: true,
      })

      expect(tool.execute.mock.calls.map((call) => call[0])).toEqual(executed)
      expect(result.stdout).toEqual(stdout)
      expect(result.stderr).toEqual(stderr)
      expect(result.thrown).toEqual(thrown)
      expect(result.exitCode).toBe(exitCode)
    })
  })

  describe('natural-language record parser', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    const cases: Array<{
      label: string
      args: string[]
      stdout: unknown[]
      exitCode: number | undefined
    }> = [
      {
        label: 'negative decimal amount',
        args: ['spent -12.50 on coffee'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'spent -12.50 on coffee',
              amount: -12.5,
              currency: null,
              type: 'expense',
              description: 'spent on coffee',
              category: null,
              account: null,
              date: '2026-03-10',
              confidence: 0.75,
              confidenceLabel: 'medium',
              parseWarnings: [
                {
                  type: 'date_defaulted_to_today',
                  message: 'No explicit date was found; today was selected by default.',
                },
              ],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  {
                    start: 6,
                    end: 13,
                    amount: -12.5,
                    currency: null,
                    token: '-12.50',
                    selected: true,
                  },
                ],
                types: [{ type: 'expense', term: 'spent', selected: true }],
                dates: [
                  {
                    start: 0,
                    end: 0,
                    date: '2026-03-10',
                    source: 'default',
                    kind: 'default_today',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: false, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: -12.5,
                type: 'expense',
                description: 'spent on coffee',
                date: '2026-03-10',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'european thousands and decimals',
        args: ['spent 1.234,56 EUR on rent'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'spent 1.234,56 EUR on rent',
              amount: 1234.56,
              currency: 'EUR',
              type: 'expense',
              description: 'spent on rent',
              category: null,
              account: null,
              date: '2026-03-10',
              confidence: 0.8,
              confidenceLabel: 'high',
              parseWarnings: [
                {
                  type: 'date_defaulted_to_today',
                  message: 'No explicit date was found; today was selected by default.',
                },
              ],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  {
                    start: 6,
                    end: 18,
                    amount: 1234.56,
                    currency: 'EUR',
                    token: '1.234,56',
                    selected: true,
                  },
                ],
                types: [{ type: 'expense', term: 'spent', selected: true }],
                dates: [
                  {
                    start: 0,
                    end: 0,
                    date: '2026-03-10',
                    source: 'default',
                    kind: 'default_today',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: false, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 1234.56,
                type: 'expense',
                description: 'spent on rent',
                date: '2026-03-10',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'comma thousands',
        args: ['paid 1,234 for rent'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'paid 1,234 for rent',
              amount: 1234,
              currency: null,
              type: 'expense',
              description: 'paid for rent',
              category: null,
              account: null,
              date: '2026-03-10',
              confidence: 0.75,
              confidenceLabel: 'medium',
              parseWarnings: [
                {
                  type: 'date_defaulted_to_today',
                  message: 'No explicit date was found; today was selected by default.',
                },
              ],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  {
                    start: 5,
                    end: 11,
                    amount: 1234,
                    currency: null,
                    token: '1,234',
                    selected: true,
                  },
                ],
                types: [{ type: 'expense', term: 'paid', selected: true }],
                dates: [
                  {
                    start: 0,
                    end: 0,
                    date: '2026-03-10',
                    source: 'default',
                    kind: 'default_today',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: false, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 1234,
                type: 'expense',
                description: 'paid for rent',
                date: '2026-03-10',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'comma decimals',
        args: ['paid 1,23 for gum'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'paid 1,23 for gum',
              amount: 1.23,
              currency: null,
              type: 'expense',
              description: 'paid for gum',
              category: null,
              account: null,
              date: '2026-03-10',
              confidence: 0.75,
              confidenceLabel: 'medium',
              parseWarnings: [
                {
                  type: 'date_defaulted_to_today',
                  message: 'No explicit date was found; today was selected by default.',
                },
              ],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  {
                    start: 5,
                    end: 10,
                    amount: 1.23,
                    currency: null,
                    token: '1,23',
                    selected: true,
                  },
                ],
                types: [{ type: 'expense', term: 'paid', selected: true }],
                dates: [
                  {
                    start: 0,
                    end: 0,
                    date: '2026-03-10',
                    source: 'default',
                    kind: 'default_today',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: false, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 1.23,
                type: 'expense',
                description: 'paid for gum',
                date: '2026-03-10',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'ISO date',
        args: ['paid 10 for lunch 2026-02-03'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'paid 10 for lunch 2026-02-03',
              amount: 10,
              currency: null,
              type: 'expense',
              description: 'paid for lunch',
              category: null,
              account: null,
              date: '2026-02-03',
              confidence: 0.8,
              confidenceLabel: 'high',
              parseWarnings: [],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  { start: 5, end: 8, amount: 10, currency: null, token: '10', selected: true },
                ],
                types: [{ type: 'expense', term: 'paid', selected: true }],
                dates: [
                  {
                    start: 18,
                    end: 28,
                    date: '2026-02-03',
                    source: '2026-02-03',
                    kind: 'iso',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: true, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 10,
                type: 'expense',
                description: 'paid for lunch',
                date: '2026-02-03',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'yesterday',
        args: ['paid 10 for lunch yesterday'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'paid 10 for lunch yesterday',
              amount: 10,
              currency: null,
              type: 'expense',
              description: 'paid for lunch',
              category: null,
              account: null,
              date: '2026-03-09',
              confidence: 0.8,
              confidenceLabel: 'high',
              parseWarnings: [],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  { start: 5, end: 8, amount: 10, currency: null, token: '10', selected: true },
                ],
                types: [{ type: 'expense', term: 'paid', selected: true }],
                dates: [
                  {
                    start: 18,
                    end: 27,
                    date: '2026-03-09',
                    source: 'yesterday',
                    kind: 'relative',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: true, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 10,
                type: 'expense',
                description: 'paid for lunch',
                date: '2026-03-09',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'ayer',
        args: ['pagué 10 por almuerzo ayer'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'pagué 10 por almuerzo ayer',
              amount: 10,
              currency: null,
              type: 'expense',
              description: 'pagué por almuerzo',
              category: null,
              account: null,
              date: '2026-03-09',
              confidence: 0.8,
              confidenceLabel: 'high',
              parseWarnings: [],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  { start: 6, end: 9, amount: 10, currency: null, token: '10', selected: true },
                ],
                types: [{ type: 'expense', term: 'pague', selected: true }],
                dates: [
                  {
                    start: 22,
                    end: 26,
                    date: '2026-03-09',
                    source: 'ayer',
                    kind: 'relative',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: true, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 10,
                type: 'expense',
                description: 'pagué por almuerzo',
                date: '2026-03-09',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'mañana',
        args: ['pagué 10 por almuerzo mañana'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'pagué 10 por almuerzo mañana',
              amount: 10,
              currency: null,
              type: 'expense',
              description: 'pagué por almuerzo mañana',
              category: null,
              account: null,
              date: '2026-03-10',
              confidence: 0.75,
              confidenceLabel: 'medium',
              parseWarnings: [
                {
                  type: 'date_defaulted_to_today',
                  message: 'No explicit date was found; today was selected by default.',
                },
              ],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  { start: 6, end: 9, amount: 10, currency: null, token: '10', selected: true },
                ],
                types: [{ type: 'expense', term: 'pague', selected: true }],
                dates: [
                  {
                    start: 0,
                    end: 0,
                    date: '2026-03-10',
                    source: 'default',
                    kind: 'default_today',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: false, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 10,
                type: 'expense',
                description: 'pagué por almuerzo mañana',
                date: '2026-03-10',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'March 5',
        args: ['paid 10 for lunch March 5'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'paid 10 for lunch March 5',
              amount: 10,
              currency: null,
              type: 'expense',
              description: 'paid for lunch',
              category: null,
              account: null,
              date: '2026-03-05',
              confidence: 0.8,
              confidenceLabel: 'high',
              parseWarnings: [],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  { start: 5, end: 8, amount: 10, currency: null, token: '10', selected: true },
                ],
                types: [{ type: 'expense', term: 'paid', selected: true }],
                dates: [
                  {
                    start: 18,
                    end: 25,
                    date: '2026-03-05',
                    source: 'March 5',
                    kind: 'month_day',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: true, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 10,
                type: 'expense',
                description: 'paid for lunch',
                date: '2026-03-05',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: '5 de marzo',
        args: ['pagué 10 por almuerzo 5 de marzo'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'pagué 10 por almuerzo 5 de marzo',
              amount: 10,
              currency: null,
              type: 'expense',
              description: 'pagué por almuerzo',
              category: null,
              account: null,
              date: '2026-03-05',
              confidence: 0.8,
              confidenceLabel: 'high',
              parseWarnings: [],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  { start: 6, end: 9, amount: 10, currency: null, token: '10', selected: true },
                ],
                types: [{ type: 'expense', term: 'pague', selected: true }],
                dates: [
                  {
                    start: 22,
                    end: 32,
                    date: '2026-03-05',
                    source: '5 de marzo',
                    kind: 'month_day',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: true, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 10,
                type: 'expense',
                description: 'pagué por almuerzo',
                date: '2026-03-05',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'Feb 30',
        args: ['paid 10 for lunch Feb 30'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'paid 10 for lunch Feb 30',
              amount: 10,
              currency: null,
              type: 'expense',
              description: 'paid for lunch Feb 30',
              category: null,
              account: null,
              date: '2026-03-10',
              confidence: 0.6,
              confidenceLabel: 'medium',
              parseWarnings: [
                {
                  type: 'multiple_amounts',
                  message: 'Multiple possible amounts were found; the first amount was selected.',
                },
                {
                  type: 'date_defaulted_to_today',
                  message: 'No explicit date was found; today was selected by default.',
                },
              ],
              ambiguityReasons: ['multiple_amounts'],
              candidates: {
                amounts: [
                  { start: 5, end: 8, amount: 10, currency: null, token: '10', selected: true },
                  { start: 22, end: 24, amount: 30, currency: null, token: '30', selected: false },
                ],
                types: [{ type: 'expense', term: 'paid', selected: true }],
                dates: [
                  {
                    start: 0,
                    end: 0,
                    date: '2026-03-10',
                    source: 'default',
                    kind: 'default_today',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: false, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 10,
                type: 'expense',
                description: 'paid for lunch Feb 30',
                date: '2026-03-10',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'several amounts',
        args: ['paid 10 and 20 for lunch'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'paid 10 and 20 for lunch',
              amount: 10,
              currency: null,
              type: 'expense',
              description: 'paid and 20 for lunch',
              category: null,
              account: null,
              date: '2026-03-10',
              confidence: 0.6,
              confidenceLabel: 'medium',
              parseWarnings: [
                {
                  type: 'multiple_amounts',
                  message: 'Multiple possible amounts were found; the first amount was selected.',
                },
                {
                  type: 'date_defaulted_to_today',
                  message: 'No explicit date was found; today was selected by default.',
                },
              ],
              ambiguityReasons: ['multiple_amounts'],
              candidates: {
                amounts: [
                  { start: 5, end: 8, amount: 10, currency: null, token: '10', selected: true },
                  { start: 12, end: 15, amount: 20, currency: null, token: '20', selected: false },
                ],
                types: [{ type: 'expense', term: 'paid', selected: true }],
                dates: [
                  {
                    start: 0,
                    end: 0,
                    date: '2026-03-10',
                    source: 'default',
                    kind: 'default_today',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: false, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 10,
                type: 'expense',
                description: 'paid and 20 for lunch',
                date: '2026-03-10',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'no amount',
        args: ['bought lunch today'],
        stdout: [
          {
            success: false,
            code: 'RECORD_PARSE_FAILED',
            message: 'Could not confidently parse a transaction amount and description.',
            parsed: {
              raw: 'bought lunch today',
              amount: null,
              currency: null,
              type: 'expense',
              description: 'bought lunch',
              category: null,
              account: null,
              date: '2026-03-10',
              confidence: 0.1,
              confidenceLabel: 'low',
              parseWarnings: [
                { type: 'amount_missing', message: 'No explicit transaction amount was found.' },
              ],
              ambiguityReasons: ['amount_missing'],
              candidates: {
                amounts: [],
                types: [{ type: 'expense', term: 'bought', selected: true }],
                dates: [
                  {
                    start: 13,
                    end: 18,
                    date: '2026-03-10',
                    source: 'today',
                    kind: 'relative',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: false, type: true, date: true, category: false, account: false },
            },
            parseConfidence: 0.1,
            parseWarnings: [
              { type: 'amount_missing', message: 'No explicit transaction amount was found.' },
            ],
            candidates: {
              amounts: [],
              types: [{ type: 'expense', term: 'bought', selected: true }],
              dates: [
                {
                  start: 13,
                  end: 18,
                  date: '2026-03-10',
                  source: 'today',
                  kind: 'relative',
                  selected: true,
                },
              ],
              categories: [],
              accounts: [],
            },
            ambiguityReasons: ['amount_missing'],
            hint: 'Try shikin add-transaction with explicit --amount, --type, --description, and --account or --account-id.',
          },
        ],
        exitCode: 1,
      },
      {
        label: 'split words',
        args: ['paid', '12.5', 'for', 'lunch'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'paid 12.5 for lunch',
              amount: 12.5,
              currency: null,
              type: 'expense',
              description: 'paid for lunch',
              category: null,
              account: null,
              date: '2026-03-10',
              confidence: 0.75,
              confidenceLabel: 'medium',
              parseWarnings: [
                {
                  type: 'date_defaulted_to_today',
                  message: 'No explicit date was found; today was selected by default.',
                },
              ],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  {
                    start: 5,
                    end: 10,
                    amount: 12.5,
                    currency: null,
                    token: '12.5',
                    selected: true,
                  },
                ],
                types: [{ type: 'expense', term: 'paid', selected: true }],
                dates: [
                  {
                    start: 0,
                    end: 0,
                    date: '2026-03-10',
                    source: 'default',
                    kind: 'default_today',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: false, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 12.5,
                type: 'expense',
                description: 'paid for lunch',
                date: '2026-03-10',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'single argument',
        args: ['paid 12.5 for lunch'],
        stdout: [
          {
            success: true,
            parsed: {
              raw: 'paid 12.5 for lunch',
              amount: 12.5,
              currency: null,
              type: 'expense',
              description: 'paid for lunch',
              category: null,
              account: null,
              date: '2026-03-10',
              confidence: 0.75,
              confidenceLabel: 'medium',
              parseWarnings: [
                {
                  type: 'date_defaulted_to_today',
                  message: 'No explicit date was found; today was selected by default.',
                },
              ],
              ambiguityReasons: [],
              candidates: {
                amounts: [
                  {
                    start: 5,
                    end: 10,
                    amount: 12.5,
                    currency: null,
                    token: '12.5',
                    selected: true,
                  },
                ],
                types: [{ type: 'expense', term: 'paid', selected: true }],
                dates: [
                  {
                    start: 0,
                    end: 0,
                    date: '2026-03-10',
                    source: 'default',
                    kind: 'default_today',
                    selected: true,
                  },
                ],
                categories: [],
                accounts: [],
              },
              explicit: { amount: true, type: true, date: false, category: false, account: false },
            },
            suggestedCommand: {
              command: 'add-transaction',
              args: {
                amount: 12.5,
                type: 'expense',
                description: 'paid for lunch',
                date: '2026-03-10',
              },
            },
          },
        ],
        exitCode: undefined,
      },
      {
        label: 'min-confidence above one',
        args: ['--min-confidence', '1.5', 'paid 12.5 for lunch'],
        stdout: [
          {
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Validation error',
            issues: [
              {
                path: ['minConfidence'],
                message: 'Minimum confidence must be a number from 0 to 1.',
              },
            ],
          },
        ],
        exitCode: 1,
      },
      {
        label: 'status Posted',
        args: ['--status', 'Posted', 'paid 12.5 for lunch'],
        stdout: [
          {
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Validation error',
            issues: [{ path: ['status'], message: 'Status must be pending, posted, or cleared.' }],
          },
        ],
        exitCode: 1,
      },
    ]

    it.each(cases)('$label', async ({ args, stdout, exitCode }) => {
      vi.setSystemTime(FIXED_NOW)

      const result = await runCli([], ['record', ...args])

      expect(
        result.stdout.map((output) => {
          const entry = output as Record<string, unknown>
          return entry.success === true
            ? {
                success: entry.success,
                parsed: entry.parsed,
                suggestedCommand: entry.suggestedCommand,
              }
            : entry
        })
      ).toEqual(stdout)
      expect(result.exitCode).toBe(exitCode)
    })
  })
})

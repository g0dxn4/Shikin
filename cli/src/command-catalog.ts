/* eslint-disable @typescript-eslint/no-explicit-any */
import { CURRENT_SHIKIN_MIGRATIONS } from '@shikin/finance-core'
import type { z } from 'zod'
import { describeToolOptions } from './cli-options.js'
import {
  describeCommandOption,
  describeOutputOptions,
  type CommandOptionDescriptor,
} from './cli-output.js'
import { COMMAND_CATALOG_VERSION } from './contracts.js'
import { getMcpToolGroup } from './mcp-toolsets.js'
import type { ToolDefinition } from './tools.js'
import { WEB_DEFAULT_PORT } from './web-host.js'

export const CLI_SCHEMA_VERSION = 'cli-tools-json.v1'
export const CLI_FOUNDATION_MIGRATION = '016_cli_qol_foundation'

type BuiltInCommandDescriptor = {
  name: 'diagnose' | 'tools' | 'validate' | 'web' | 'record'
  kind: 'builtin'
  validateable: false
  description: string
  aliases: string[]
  arguments: {
    name: string
    required: boolean
    variadic?: boolean
    helpDescription: string
  }[]
  options: CommandOptionDescriptor[]
  outputOptions: 'default' | 'validate' | 'none'
}

function describeToolOutputOptions(schema: z.ZodObject<any>) {
  const ownsRedacted = Object.prototype.hasOwnProperty.call(schema.shape, 'redacted')
  return describeOutputOptions({ includeRedacted: !ownsRedacted })
}

export function getToolAliases(tool: ToolDefinition): string[] {
  if (tool.name === 'backup-database') return ['backup']
  if (tool.name === 'restore-database') return ['restore']
  return tool.name === 'query-transactions' ? ['list-transactions'] : []
}

function describeToolEffects(effects: ToolDefinition['effects']) {
  if (!effects) return undefined

  const described: {
    readOnly?: boolean
    idempotent?: boolean
    writesTo?: string[]
    destructive?: boolean
  } = {}
  if (typeof effects.readOnly === 'boolean') described.readOnly = effects.readOnly
  if (typeof effects.idempotent === 'boolean') described.idempotent = effects.idempotent
  if (Array.isArray(effects.writesTo)) described.writesTo = [...effects.writesTo]
  if (typeof effects.destructive === 'boolean') described.destructive = effects.destructive

  return Object.keys(described).length > 0 ? described : undefined
}

export const BUILT_IN_COMMANDS: BuiltInCommandDescriptor[] = [
  {
    name: 'diagnose',
    kind: 'builtin',
    validateable: false,
    description: 'Validate shared database connectivity and print CLI/MCP health details',
    aliases: [],
    arguments: [],
    options: [
      {
        name: 'deep',
        flag: 'deep',
        type: 'boolean',
        required: false,
        description: 'Run read-only integrity, foreign-key, migration, and balance checks',
      },
    ],
    outputOptions: 'default',
  },
  {
    name: 'tools',
    kind: 'builtin',
    validateable: false,
    description: 'Return machine-readable command discovery metadata',
    aliases: [],
    arguments: [],
    options: [],
    outputOptions: 'default',
  },
  {
    name: 'validate',
    kind: 'builtin',
    validateable: false,
    description: 'Validate another command without executing it',
    aliases: [],
    arguments: [
      { name: 'commandName', required: true, helpDescription: 'Command to validate' },
      {
        name: 'args',
        required: false,
        variadic: true,
        helpDescription: 'Command options to validate',
      },
    ],
    options: [],
    outputOptions: 'validate',
  },
  {
    name: 'web',
    kind: 'builtin',
    validateable: false,
    description: 'Serve the packaged Shikin web app and data API on loopback for Tailscale Serve',
    aliases: [],
    arguments: [],
    options: [
      {
        name: 'port',
        flag: 'port',
        type: 'number',
        required: false,
        defaultValue: WEB_DEFAULT_PORT,
        description: 'Loopback port to serve (1024-65535)',
        valueName: 'port',
        commanderDefault: String(WEB_DEFAULT_PORT),
      },
    ],
    outputOptions: 'none',
  },
  {
    name: 'record',
    kind: 'builtin',
    validateable: false,
    description: 'Parse a natural-language transaction entry and return a confirmation preview',
    aliases: [],
    arguments: [
      {
        name: 'entry',
        required: true,
        variadic: true,
        helpDescription: 'Natural-language transaction entry',
      },
    ],
    options: [
      {
        name: 'apply',
        flag: 'apply',
        type: 'boolean',
        required: false,
        description: 'Apply the parsed transaction noninteractively',
      },
      {
        name: 'dryRun',
        flag: 'dry-run',
        type: 'boolean',
        required: false,
        description: 'Validate and preview without writing (default)',
        helpDescription: 'Validate and preview the parsed transaction without writing it',
      },
      {
        name: 'strict',
        flag: 'strict',
        type: 'boolean',
        required: false,
        description: 'Fail when natural-language parsing is ambiguous or low-confidence',
      },
      {
        name: 'minConfidence',
        flag: 'min-confidence',
        type: 'number',
        required: false,
        description: 'Minimum parse confidence from 0 to 1 before recording',
        valueName: 'value',
      },
      {
        name: 'requireExplicitType',
        flag: 'require-explicit-type',
        type: 'boolean',
        required: false,
        description: 'Require income or expense intent to be explicit in the entry',
        helpDescription: 'Require income or expense intent to be explicit',
      },
      {
        name: 'requireExplicitAccount',
        flag: 'require-explicit-account',
        type: 'boolean',
        required: false,
        description:
          'Require an account via --account, --account-id, or an account phrase in the entry',
        helpDescription: 'Require account via flag or account phrase',
      },
      {
        name: 'requireExplicitAmount',
        flag: 'require-explicit-amount',
        type: 'boolean',
        required: false,
        description: 'Require an explicit amount in the entry',
      },
      {
        name: 'allowDuplicate',
        flag: 'allow-duplicate',
        type: 'boolean',
        required: false,
        description: 'Apply even when an exact or likely duplicate transaction is detected',
        helpDescription: 'Apply even when an exact or likely duplicate is detected',
      },
      {
        name: 'account',
        flag: 'account',
        type: 'string',
        required: false,
        description: 'Account alias, exact account ID, or exact account name',
        valueName: 'value',
      },
      {
        name: 'accountId',
        flag: 'account-id',
        type: 'string',
        required: false,
        description: 'Canonical account ID',
        valueName: 'value',
      },
      {
        name: 'category',
        flag: 'category',
        type: 'string',
        required: false,
        description: 'Category name override',
        valueName: 'value',
      },
      {
        name: 'status',
        flag: 'status',
        type: 'enum',
        required: false,
        enumValues: ['pending', 'posted', 'cleared'],
        description: 'Transaction status',
        valueName: 'status',
        helpDescription: 'Transaction status: pending, posted, or cleared',
      },
      {
        name: 'notes',
        flag: 'notes',
        type: 'string',
        required: false,
        description: 'User transaction notes',
        valueName: 'value',
      },
      {
        name: 'source',
        flag: 'source',
        type: 'string',
        required: false,
        description: 'Automation source or origin label for transaction provenance',
        valueName: 'value',
        helpDescription: 'Automation source or origin label for transaction provenance',
      },
      {
        name: 'note',
        flag: 'note',
        type: 'string',
        required: false,
        description: 'Workflow changelog note for transaction provenance',
        valueName: 'value',
      },
    ],
    outputOptions: 'default',
  },
]

export function getCommandCatalog(toolDefinitions: ToolDefinition[]) {
  const defaultOutputOptions = describeOutputOptions()
  const cliUnavailableTools = toolDefinitions
    .filter((tool) => tool.cliUnavailableMessage)
    .map((tool) => tool.name)
    .sort()
  const mcpUnavailableTools = toolDefinitions
    .filter((tool) => tool.mcpUnavailableMessage)
    .map((tool) => tool.name)
    .sort()
  const latestRequiredMigration = CURRENT_SHIKIN_MIGRATIONS.at(-1) ?? null
  const builtInCommands = BUILT_IN_COMMANDS.map((command) => ({
    name: command.name,
    kind: command.kind,
    validateable: command.validateable,
    description: command.description,
    aliases: command.aliases,
    arguments: command.arguments.map(
      ({ helpDescription: _helpDescription, ...argument }) => argument
    ),
    options: command.options.map(describeCommandOption),
    outputOptions:
      command.outputOptions === 'none'
        ? []
        : describeOutputOptions({ includeRedacted: command.outputOptions !== 'validate' }),
  }))

  const toolCommands = toolDefinitions.map((tool) => {
    const effects = describeToolEffects(tool.effects)
    return {
      name: tool.name,
      kind: 'tool',
      validateable: true,
      validationScope: 'schema',
      description: tool.description,
      aliases: getToolAliases(tool),
      availableInCli: !tool.cliUnavailableMessage,
      availableInMcp: !tool.mcpUnavailableMessage,
      mcpGroup: getMcpToolGroup(tool.name),
      cliUnavailableMessage: tool.cliUnavailableMessage,
      mcpUnavailableMessage: tool.mcpUnavailableMessage,
      options: describeToolOptions(tool.schema),
      outputOptions: describeToolOutputOptions(tool.schema),
      ...(effects ? { effects } : {}),
    }
  })

  const commands = [...builtInCommands, ...toolCommands]

  return {
    success: true,
    catalogVersion: COMMAND_CATALOG_VERSION,
    schemaVersion: CLI_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    compatibility: {
      localFirst: true,
      sharedCatalog: true,
      notes: [
        'Commands execute against the local Shikin SQLite database; no remote service is required.',
        'CLI and MCP surfaces are generated from the same shared tool definition catalog.',
        'Effects metadata is optional and declared only for annotated tools; unannotated tools have not been audited.',
      ],
      effects: {
        declaredOnly: true,
        note: 'Unannotated tools have not been audited. Missing effects is not a read-only or no-write claim.',
      },
      cli: {
        availableToolCount: toolDefinitions.length - cliUnavailableTools.length,
        unavailableToolCount: cliUnavailableTools.length,
        unavailableTools: cliUnavailableTools,
      },
      mcp: {
        availableToolCount: toolDefinitions.length - mcpUnavailableTools.length,
        unavailableToolCount: mcpUnavailableTools.length,
        unavailableTools: mcpUnavailableTools,
      },
      validation: {
        scope: 'schema',
        note: 'The validate command parses arguments against the command schema only; it does not run domain checks or write data.',
      },
    },
    database: {
      requiredMigrations: [...CURRENT_SHIKIN_MIGRATIONS],
      latestRequiredMigration,
      migrationCount: CURRENT_SHIKIN_MIGRATIONS.length,
      expectsCurrent016FoundationSchema:
        CURRENT_SHIKIN_MIGRATIONS.includes(CLI_FOUNDATION_MIGRATION),
      foundationMigration: CLI_FOUNDATION_MIGRATION,
      readinessContract: {
        migrationsAreRequired: true,
        structuralChecksRunAtDatabaseOpen: true,
        optionalSupportSurfacesDegradeWhenTablesOrColumnsAreMissing: true,
      },
      supportSchema: {
        goals: {
          table: 'goals',
          columns: [
            'id',
            'name',
            'target_amount',
            'current_amount',
            'deadline',
            'account_id',
            'icon',
            'color',
            'notes',
            'created_at',
            'updated_at',
          ],
          requiredForCatalog: false,
        },
        investments: {
          table: 'investments',
          columns: [
            'id',
            'account_id',
            'symbol',
            'name',
            'type',
            'shares',
            'avg_cost_basis',
            'currency',
            'notes',
            'created_at',
            'updated_at',
          ],
          requiredForCatalog: false,
        },
        stockPrices: {
          table: 'stock_prices',
          columns: ['id', 'symbol', 'price', 'currency', 'date', 'created_at'],
          requiredForCatalog: false,
        },
      },
    },
    commandCount: commands.length,
    toolCount: toolDefinitions.length,
    outputOptions: defaultOutputOptions,
    commands,
  }
}

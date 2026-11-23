// @vitest-environment node
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  APPLY_GATED_TOOLS,
  annotationsFromEffects,
  assertAutomationCatalog,
} from './assert-automation-catalog.mjs'

const inventory = JSON.parse(
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../cli/src/fixtures/public-automation-inventory.json'
    ),
    'utf8'
  )
)

const REQUIRED_SCHEMAS = {
  'correct-transaction-metadata': ['transactionId', 'dryRun'],
  'set-transaction-consumption': ['transactionId', 'role'],
  'clear-transaction-consumption': ['classificationId'],
  'update-bucket': ['bucketId', 'bucketName', 'dryRun'],
  'delete-bucket': ['bucketId', 'bucketName', 'apply', 'dryRun'],
  'reverse-bucket-allocation': ['allocationId', 'dryRun'],
  'correct-bucket-allocation': ['allocationId', 'amount', 'dryRun'],
  'set-source-coverage': ['sourceNamespace', 'periodStart', 'periodEnd', 'status'],
  'list-source-coverage': ['sourceNamespace'],
  'settle-staged-transactions': ['transactionIds', 'status', 'apply'],
  'supersede-reconciliation-bridge': ['transactionIds', 'coverageIds', 'previewToken'],
  'bind-transaction-import-identity': ['transactionId', 'sourceNamespace', 'externalId'],
  'link-card-statement-payment': ['statementId', 'transactionId', 'amount', 'mode'],
  'unlink-card-statement-payment': ['linkId', 'apply', 'dryRun'],
  'list-card-statement-payment-links': ['statementId', 'transactionId', 'status'],
  'get-runtime-diagnostics': [],
}

const EXPECTED_EFFECTS = {
  'get-spending-recap': { readOnly: true, writesTo: [] },
  'save-spending-recap': { readOnly: false, idempotent: true, writesTo: ['recaps', 'audit_log'] },
  'query-transactions': { readOnly: true, writesTo: [] },
  'get-runtime-diagnostics': { readOnly: true, idempotent: true },
  'bind-transaction-import-identity': {
    writesTo: ['transactions', 'audit_log', 'app_data_state'],
  },
  'import-transactions': {
    writesTo: [
      'accounts',
      'transactions',
      'duplicate_review_decisions',
      'audit_log',
      'app_data_state',
    ],
  },
  'link-card-statement-payment': {
    writesTo: [
      'card_statement_payment_links',
      'credit_card_statements',
      'audit_log',
      'app_data_state',
    ],
  },
  'list-card-statement-payment-links': { readOnly: true, writesTo: [] },
  'add-transaction': {
    writesTo: [
      'transactions',
      'accounts',
      'transaction_fx_evidence',
      'audit_log',
      'app_data_state',
    ],
  },
  'list-accounts': { readOnly: true, writesTo: [] },
}

/** Placeholder effects so every fixture tool passes the completeness check. */
function fixtureEffects(name) {
  if (EXPECTED_EFFECTS[name]) return EXPECTED_EFFECTS[name]
  if (APPLY_GATED_TOOLS.includes(name)) return { destructive: true, writesTo: ['fixture_table'] }
  return { writesTo: ['fixture_table'] }
}

function fixtureOptions(name) {
  const options = REQUIRED_SCHEMAS[name] ?? []
  return APPLY_GATED_TOOLS.includes(name) && !options.includes('apply')
    ? [...options, 'apply']
    : options
}

function createMatchingSurfaces() {
  const commands = inventory.commands.map((name) => {
    const isTool = inventory.tools.includes(name)
    return {
      name,
      kind: isTool ? 'tool' : 'command',
      options: fixtureOptions(name).map((option) => ({ name: option })),
      ...(isTool ? { effects: fixtureEffects(name) } : {}),
    }
  })
  const mcpTools = inventory.tools.map((name) => ({
    name,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(
        fixtureOptions(name).map((option) => [option, { type: 'string' }])
      ),
    },
    annotations: annotationsFromEffects(fixtureEffects(name)),
  }))

  return {
    cliCatalog: {
      toolCount: inventory.tools.length,
      commandCount: inventory.commands.length,
      compatibility: { effects: { declaredOnly: true } },
      commands,
    },
    mcpTools,
  }
}

function commandIndex(cliCatalog, name) {
  return cliCatalog.commands.findIndex((command) => command.name === name)
}

function toolIndex(mcpTools, name) {
  return mcpTools.findIndex((tool) => tool.name === name)
}

describe('assertAutomationCatalog', () => {
  it('accepts a catalog that matches the versioned inventory names, counts, schemas, and effects', () => {
    const { cliCatalog, mcpTools } = createMatchingSurfaces()
    expect(() => assertAutomationCatalog(cliCatalog, mcpTools, inventory)).not.toThrow()
  })

  it('accepts a CLI-only tool without requiring an MCP entry or annotations', () => {
    const { cliCatalog, mcpTools } = createMatchingSurfaces()
    cliCatalog.commands[commandIndex(cliCatalog, 'enable-plugin')].availableInMcp = false
    const listedTools = mcpTools.filter((tool) => tool.name !== 'enable-plugin')

    expect(() => assertAutomationCatalog(cliCatalog, listedTools, inventory)).not.toThrow()
  })

  it('rejects a CLI-only tool listed by MCP', () => {
    const { cliCatalog, mcpTools } = createMatchingSurfaces()
    cliCatalog.commands[commandIndex(cliCatalog, 'enable-plugin')].availableInMcp = false

    expect(() => assertAutomationCatalog(cliCatalog, mcpTools, inventory)).toThrow(
      `MCP tool count was ${inventory.tools.length}; expected ${inventory.tools.length - 1} from versioned inventory`
    )
  })

  it('still requires declared CLI effects for a CLI-only tool', () => {
    const { cliCatalog, mcpTools } = createMatchingSurfaces()
    const enablePlugin = cliCatalog.commands[commandIndex(cliCatalog, 'enable-plugin')]
    enablePlugin.availableInMcp = false
    delete enablePlugin.effects
    const listedTools = mcpTools.filter((tool) => tool.name !== 'enable-plugin')

    expect(() => assertAutomationCatalog(cliCatalog, listedTools, inventory)).toThrow(
      'CLI enable-plugin did not declare its effects.'
    )
  })

  it('rejects a missing CLI command or MCP tool name', () => {
    const missingCommand = createMatchingSurfaces()
    missingCommand.cliCatalog.commands = missingCommand.cliCatalog.commands.filter(
      (command) => command.name !== 'allocate-income'
    )
    missingCommand.cliCatalog.commandCount = missingCommand.cliCatalog.commands.length
    missingCommand.cliCatalog.toolCount = missingCommand.cliCatalog.commands.filter(
      (command) => command.kind === 'tool'
    ).length
    missingCommand.mcpTools = missingCommand.mcpTools.filter(
      (tool) => tool.name !== 'allocate-income'
    )

    const missingMcp = createMatchingSurfaces()
    missingMcp.mcpTools = missingMcp.mcpTools.filter((tool) => tool.name !== 'allocate-income')

    expect(() =>
      assertAutomationCatalog(missingCommand.cliCatalog, missingCommand.mcpTools, inventory)
    ).toThrow(
      `CLI command count was ${inventory.commands.length - 1}; expected ${inventory.commands.length} from versioned inventory`
    )
    expect(() =>
      assertAutomationCatalog(missingMcp.cliCatalog, missingMcp.mcpTools, inventory)
    ).toThrow(
      `MCP tool count was ${inventory.tools.length - 1}; expected ${inventory.tools.length} from versioned inventory`
    )
  })

  it('rejects an extra CLI command or MCP tool name', () => {
    const extraCommand = createMatchingSurfaces()
    extraCommand.cliCatalog.commands.push({
      name: 'fixture-extra-command',
      kind: 'command',
      options: [],
    })
    extraCommand.cliCatalog.commandCount += 1

    const extraTool = createMatchingSurfaces()
    extraTool.mcpTools.push({
      name: 'fixture-extra-tool',
      inputSchema: { type: 'object', properties: {} },
      annotations: {},
    })

    expect(() =>
      assertAutomationCatalog(extraCommand.cliCatalog, extraCommand.mcpTools, inventory)
    ).toThrow(
      `CLI command count was ${inventory.commands.length + 1}; expected ${inventory.commands.length} from versioned inventory`
    )
    expect(() =>
      assertAutomationCatalog(extraTool.cliCatalog, extraTool.mcpTools, inventory)
    ).toThrow(
      `MCP tool count was ${inventory.tools.length + 1}; expected ${inventory.tools.length} from versioned inventory`
    )
  })

  it('rejects duplicate CLI command and MCP tool names', () => {
    const duplicateCommand = createMatchingSurfaces()
    const command =
      duplicateCommand.cliCatalog.commands[commandIndex(duplicateCommand.cliCatalog, 'web')]
    duplicateCommand.cliCatalog.commands.push({ ...command })
    duplicateCommand.cliCatalog.commandCount += 1

    const duplicateTool = createMatchingSurfaces()
    const tool = duplicateTool.mcpTools[toolIndex(duplicateTool.mcpTools, 'allocate-income')]
    duplicateTool.mcpTools.push({ ...tool })

    expect(() =>
      assertAutomationCatalog(duplicateCommand.cliCatalog, duplicateCommand.mcpTools, inventory)
    ).toThrow(/CLI command names were not unique/)
    expect(() =>
      assertAutomationCatalog(duplicateTool.cliCatalog, duplicateTool.mcpTools, inventory)
    ).toThrow(/MCP tool names were not unique/)
  })

  it('rejects catalog counts that do not match the versioned inventory', () => {
    const wrongToolCount = createMatchingSurfaces()
    wrongToolCount.cliCatalog.toolCount = inventory.tools.length - 1
    const wrongCommandCount = createMatchingSurfaces()
    wrongCommandCount.cliCatalog.commandCount = inventory.commands.length - 1

    expect(() =>
      assertAutomationCatalog(wrongToolCount.cliCatalog, wrongToolCount.mcpTools, inventory)
    ).toThrow(
      `Deployed catalog toolCount was ${inventory.tools.length - 1}; expected ${inventory.tools.length} from versioned inventory`
    )
    expect(() =>
      assertAutomationCatalog(wrongCommandCount.cliCatalog, wrongCommandCount.mcpTools, inventory)
    ).toThrow(
      `Deployed catalog commandCount was ${inventory.commands.length - 1}; expected ${inventory.commands.length} from versioned inventory`
    )
  })

  it('rejects a same-count catalog that swaps a real name', () => {
    const swappedCommand = createMatchingSurfaces()
    swappedCommand.cliCatalog.commands[commandIndex(swappedCommand.cliCatalog, 'diagnose')].name =
      'diagnoses'

    const swappedTool = createMatchingSurfaces()
    swappedTool.mcpTools[toolIndex(swappedTool.mcpTools, 'allocate-income')].name =
      'allocate-incomes'

    expect(() =>
      assertAutomationCatalog(swappedCommand.cliCatalog, swappedCommand.mcpTools, inventory)
    ).toThrow(/CLI command names did not match the versioned inventory/)
    expect(() =>
      assertAutomationCatalog(swappedTool.cliCatalog, swappedTool.mcpTools, inventory)
    ).toThrow(/MCP tool names did not match the versioned inventory/)
  })

  it('rejects add-transaction effect regressions', () => {
    const missingEffects = createMatchingSurfaces()
    delete missingEffects.cliCatalog.commands[
      commandIndex(missingEffects.cliCatalog, 'add-transaction')
    ].effects

    const wrongEffects = createMatchingSurfaces()
    wrongEffects.cliCatalog.commands[
      commandIndex(wrongEffects.cliCatalog, 'add-transaction')
    ].effects = {
      writesTo: ['transactions'],
    }

    expect(() =>
      assertAutomationCatalog(missingEffects.cliCatalog, missingEffects.mcpTools, inventory)
    ).toThrow(/CLI add-transaction effects were invalid/)
    expect(() =>
      assertAutomationCatalog(wrongEffects.cliCatalog, wrongEffects.mcpTools, inventory)
    ).toThrow(/CLI add-transaction effects were invalid/)
  })

  it('rejects list-accounts effect regressions', () => {
    const missingEffects = createMatchingSurfaces()
    delete missingEffects.cliCatalog.commands[
      commandIndex(missingEffects.cliCatalog, 'list-accounts')
    ].effects
    missingEffects.mcpTools[toolIndex(missingEffects.mcpTools, 'list-accounts')].annotations = {}

    const wrongEffects = createMatchingSurfaces()
    wrongEffects.cliCatalog.commands[
      commandIndex(wrongEffects.cliCatalog, 'list-accounts')
    ].effects = {
      readOnly: false,
      writesTo: ['accounts'],
    }
    wrongEffects.mcpTools[toolIndex(wrongEffects.mcpTools, 'list-accounts')].annotations = {
      readOnlyHint: false,
    }

    const missingReadOnly = createMatchingSurfaces()
    missingReadOnly.cliCatalog.commands[
      commandIndex(missingReadOnly.cliCatalog, 'list-accounts')
    ].effects = {
      writesTo: [],
    }
    missingReadOnly.mcpTools[toolIndex(missingReadOnly.mcpTools, 'list-accounts')].annotations = {}

    expect(() =>
      assertAutomationCatalog(missingEffects.cliCatalog, missingEffects.mcpTools, inventory)
    ).toThrow(/CLI list-accounts effects were invalid/)
    expect(() =>
      assertAutomationCatalog(wrongEffects.cliCatalog, wrongEffects.mcpTools, inventory)
    ).toThrow(/CLI list-accounts effects were invalid/)
    expect(() =>
      assertAutomationCatalog(missingReadOnly.cliCatalog, missingReadOnly.mcpTools, inventory)
    ).toThrow(/CLI list-accounts effects were invalid/)
  })

  it('rejects list-accounts MCP readOnlyHint regressions', () => {
    const missingHint = createMatchingSurfaces()
    missingHint.mcpTools[toolIndex(missingHint.mcpTools, 'list-accounts')].annotations = {}

    const wrongHint = createMatchingSurfaces()
    wrongHint.mcpTools[toolIndex(wrongHint.mcpTools, 'list-accounts')].annotations = {
      readOnlyHint: false,
    }

    expect(() =>
      assertAutomationCatalog(missingHint.cliCatalog, missingHint.mcpTools, inventory)
    ).toThrow(/MCP list-accounts annotations did not match declared effects/)
    expect(() =>
      assertAutomationCatalog(wrongHint.cliCatalog, wrongHint.mcpTools, inventory)
    ).toThrow(/MCP list-accounts annotations did not match declared effects/)
  })

  it('rejects a tool without declared effects', () => {
    const missingEffects = createMatchingSurfaces()
    delete missingEffects.cliCatalog.commands[
      commandIndex(missingEffects.cliCatalog, 'create-account')
    ].effects
    missingEffects.mcpTools[toolIndex(missingEffects.mcpTools, 'create-account')].annotations = {}

    const emptyEffects = createMatchingSurfaces()
    emptyEffects.cliCatalog.commands[
      commandIndex(emptyEffects.cliCatalog, 'create-account')
    ].effects = { writesTo: [] }
    emptyEffects.mcpTools[toolIndex(emptyEffects.mcpTools, 'create-account')].annotations = {}

    expect(() =>
      assertAutomationCatalog(missingEffects.cliCatalog, missingEffects.mcpTools, inventory)
    ).toThrow('CLI create-account did not declare its effects.')
    expect(() =>
      assertAutomationCatalog(emptyEffects.cliCatalog, emptyEffects.mcpTools, inventory)
    ).toThrow('CLI create-account did not declare its effects.')
  })

  it.each([{ readOnly: false }, { readOnly: false, writesTo: [] }])(
    'rejects writer effects without a write target: %j',
    (effects) => {
      const { cliCatalog, mcpTools } = createMatchingSurfaces()
      cliCatalog.commands[commandIndex(cliCatalog, 'create-account')].effects = effects
      mcpTools[toolIndex(mcpTools, 'create-account')].annotations = { readOnlyHint: false }

      expect(() => assertAutomationCatalog(cliCatalog, mcpTools, inventory)).toThrow(
        'CLI create-account must declare a non-empty writesTo list.'
      )
    }
  )

  it('requires every apply-gated tool to expose apply and declare destructive effects', () => {
    expect(APPLY_GATED_TOOLS).toEqual(
      expect.arrayContaining([
        'delete-budget',
        'delete-bucket',
        'delete-credit-card-statement',
        'unlink-card-statement-payment',
        'restore-database',
      ])
    )

    const missingCliApply = createMatchingSurfaces()
    const cliBudget =
      missingCliApply.cliCatalog.commands[commandIndex(missingCliApply.cliCatalog, 'delete-budget')]
    cliBudget.options = cliBudget.options.filter((option) => option.name !== 'apply')

    const missingMcpApply = createMatchingSurfaces()
    delete missingMcpApply.mcpTools[toolIndex(missingMcpApply.mcpTools, 'delete-budget')]
      .inputSchema.properties.apply

    const notDestructive = createMatchingSurfaces()
    notDestructive.cliCatalog.commands[
      commandIndex(notDestructive.cliCatalog, 'delete-budget')
    ].effects = { writesTo: ['budgets'] }
    notDestructive.mcpTools[toolIndex(notDestructive.mcpTools, 'delete-budget')].annotations = {
      readOnlyHint: false,
    }

    expect(() =>
      assertAutomationCatalog(missingCliApply.cliCatalog, missingCliApply.mcpTools, inventory)
    ).toThrow('delete-budget discovery omitted the apply option.')
    expect(() =>
      assertAutomationCatalog(missingMcpApply.cliCatalog, missingMcpApply.mcpTools, inventory)
    ).toThrow('delete-budget discovery omitted the apply option.')
    expect(() =>
      assertAutomationCatalog(notDestructive.cliCatalog, notDestructive.mcpTools, inventory)
    ).toThrow('CLI delete-budget effects were not marked destructive.')
  })

  it('rejects a missing MCP destructiveHint on a destructive tool', () => {
    const missingHint = createMatchingSurfaces()
    missingHint.mcpTools[toolIndex(missingHint.mcpTools, 'delete-bucket')].annotations = {
      readOnlyHint: false,
    }

    expect(() =>
      assertAutomationCatalog(missingHint.cliCatalog, missingHint.mcpTools, inventory)
    ).toThrow(/MCP delete-bucket annotations did not match declared effects/)
  })

  it('maps declared effects to MCP annotations like the MCP server', () => {
    expect(annotationsFromEffects(undefined)).toEqual({})
    expect(annotationsFromEffects({ readOnly: true, writesTo: [] })).toEqual({
      readOnlyHint: true,
    })
    expect(annotationsFromEffects({ writesTo: ['budgets'] })).toEqual({ readOnlyHint: false })
    expect(annotationsFromEffects({ destructive: true, writesTo: ['budgets'] })).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
    })
    expect(annotationsFromEffects({ readOnly: true, writesTo: ['budgets'] })).toEqual({
      readOnlyHint: false,
    })
    expect(annotationsFromEffects({ readOnly: false, idempotent: true })).toEqual({
      readOnlyHint: false,
      idempotentHint: true,
    })
  })
})

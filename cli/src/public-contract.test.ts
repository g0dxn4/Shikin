// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { ToolDefinition } from './tools.js'

vi.mock('./database.js', () => ({
  query: vi.fn(() => []),
  execute: vi.fn(),
  transaction: vi.fn((callback: () => unknown) => callback()),
  close: vi.fn(),
  backupDatabase: vi.fn(),
  restoreDatabase: vi.fn(),
  DATABASE_BACKUP_SETTING_KEY: 'database_backups',
}))

const { APPLICATION_VERSION } = await import('./version.js')
const { COMMAND_CATALOG_VERSION } = await import('./contracts.js')
const { builtInTools } = await import('./tools.js')
const { createProgram, COMMAND_CATALOG_VERSION: EXPOSED_CATALOG_VERSION } = await import('./cli.js')
const { createMcpServer, createMcpToolHandler, registerMcpResources, registerMcpTools } =
  await import('./mcp-server.js')

const inventory = JSON.parse(
  readFileSync(resolve(process.cwd(), 'cli/src/fixtures/public-automation-inventory.json'), 'utf8')
) as {
  catalogVersion: string
  tools: string[]
  commands: string[]
  toolOrder: string[]
  commandOrder: string[]
  builtinCatalog: unknown[]
  mcpGroups: Record<string, string[]>
  commandHelp: Record<string, string>
}
const { version: cliPackageVersion } = JSON.parse(
  readFileSync(resolve(process.cwd(), 'cli/package.json'), 'utf8')
) as { version: string }
function mcpToolsList(preset: string): string {
  return readFileSync(new URL(`./fixtures/mcp-tools-list.${preset}.json`, import.meta.url), 'utf8')
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('public automation contract', () => {
  it('pins every built-in tool and command plus independently versioned contracts', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-08T12:00:00.000Z'))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = createProgram(builtInTools)

    await program.parseAsync(['node', 'shikin', 'tools', '--json'])
    const catalog = JSON.parse(String(log.mock.calls[0]?.[0])) as Record<string, unknown>

    expect(builtInTools).toHaveLength(118)
    expect(program.commands).toHaveLength(123)
    expect(builtInTools.map((tool) => tool.name).sort()).toEqual(inventory.tools)
    expect(program.commands.map((command) => command.name()).sort()).toEqual(inventory.commands)
    expect(builtInTools.map((tool) => tool.name)).toEqual(inventory.toolOrder)
    expect(program.commands.map((command) => command.name())).toEqual(inventory.commandOrder)
    const mcpTool = vi.fn()
    registerMcpTools({ registerTool: mcpTool } as never, builtInTools)
    expect(mcpTool.mock.calls.map(([name]) => name)).toEqual(inventory.toolOrder)
    expect(program.version()).toBe(cliPackageVersion)
    expect(APPLICATION_VERSION).toBe(cliPackageVersion)
    expect(COMMAND_CATALOG_VERSION).toBe('2026-11-22.tool-groups')
    expect(COMMAND_CATALOG_VERSION).toBe(inventory.catalogVersion)
    expect(EXPOSED_CATALOG_VERSION).toBe(COMMAND_CATALOG_VERSION)
    expect(COMMAND_CATALOG_VERSION).not.toBe(APPLICATION_VERSION)
    expect(catalog).toMatchObject({
      success: true,
      catalogVersion: COMMAND_CATALOG_VERSION,
      schemaVersion: 'cli-tools-json.v1',
      generatedAt: '2026-11-08T12:00:00.000Z',
      commandCount: 123,
      toolCount: 118,
      compatibility: {
        effects: {
          declaredOnly: true,
        },
      },
    })

    const commands = catalog.commands as Array<{
      name: string
      effects?: unknown
      mcpGroup?: string
    }>
    expect(commands.map((command) => command.name)).toEqual(inventory.commandOrder)
    expect(commands.slice(0, 5)).toEqual(inventory.builtinCatalog)
    expect(commands.slice(5).map(({ name, mcpGroup }) => [name, mcpGroup])).toEqual(
      inventory.toolOrder.map((name) => [
        name,
        Object.keys(inventory.mcpGroups).find((group) => inventory.mcpGroups[group].includes(name)),
      ])
    )
    expect(commands.find((command) => command.name === 'get-spending-recap')?.effects).toEqual({
      readOnly: true,
      writesTo: [],
    })
    expect(commands.find((command) => command.name === 'save-spending-recap')?.effects).toEqual({
      readOnly: false,
      idempotent: true,
      writesTo: ['recaps', 'audit_log'],
    })
    expect(commands.find((command) => command.name === 'query-transactions')?.effects).toEqual({
      readOnly: true,
      writesTo: [],
    })
    expect(commands.find((command) => command.name === 'get-runtime-diagnostics')?.effects).toEqual(
      {
        readOnly: true,
        idempotent: true,
      }
    )
    expect(commands.find((command) => command.name === 'get-currency-settings')?.effects).toEqual({
      readOnly: true,
      writesTo: [],
    })
    expect(commands.find((command) => command.name === 'set-main-currency')?.effects).toEqual({
      writesTo: ['settings', 'audit_log', 'app_data_state'],
    })
    expect(commands.find((command) => command.name === 'set-exchange-rate')?.effects).toEqual({
      writesTo: ['manual_exchange_rates', 'audit_log', 'app_data_state'],
    })
    expect(commands.find((command) => command.name === 'import-transactions')?.effects).toEqual({
      writesTo: [
        'accounts',
        'transactions',
        'duplicate_review_decisions',
        'audit_log',
        'app_data_state',
      ],
    })
    expect(
      commands.find((command) => command.name === 'bind-transaction-import-identity')?.effects
    ).toEqual({ writesTo: ['transactions', 'audit_log', 'app_data_state'] })
    expect(commands.find((command) => command.name === 'list-accounts')?.effects).toEqual({
      readOnly: true,
      writesTo: [],
    })
    expect(commands.find((command) => command.name === 'balance-snapshot')?.effects).toEqual({
      writesTo: ['account_balance_history', 'audit_log', 'app_data_state'],
    })
    expect(commands.find((command) => command.name === 'add-transaction')?.effects).toEqual({
      writesTo: [
        'transactions',
        'accounts',
        'transaction_fx_evidence',
        'audit_log',
        'app_data_state',
      ],
    })
  })

  it.each(['shikin', 'diagnose', 'tools', 'validate', 'web', 'record'])(
    'preserves the complete %s help bytes from the unchanged built CLI',
    async (name) => {
      let stdout = ''
      let stderr = ''
      const program = createProgram(builtInTools)
        .exitOverride()
        .configureOutput({
          writeOut: (text) => {
            stdout += text
          },
          writeErr: (text) => {
            stderr += text
          },
        })
      for (const command of program.commands) command.exitOverride()

      await expect(
        program.parseAsync(['node', 'shikin', ...(name === 'shikin' ? [] : [name]), '--help'])
      ).rejects.toMatchObject({ code: 'commander.helpDisplayed', exitCode: 0 })
      expect(stdout).toBe(inventory.commandHelp[name])
      expect(stderr).toBe('')
    }
  )

  it('keeps plugin-like tools additive without changing the built-in fixture', () => {
    const pluginLikeTool: ToolDefinition = {
      name: 'fixture-plugin-tool',
      description: 'Plugin-like additive fixture',
      schema: z.object({}),
      execute: async () => ({ ok: true }),
    }
    const builtInNamesBefore = builtInTools.map((tool) => tool.name).sort()
    const program = createProgram([...builtInTools, pluginLikeTool])

    expect(program.commands.map((command) => command.name()).sort()).toEqual(
      [...inventory.commands, pluginLikeTool.name].sort()
    )
    expect(builtInTools.map((tool) => tool.name).sort()).toEqual(builtInNamesBefore)
    expect(builtInNamesBefore).toEqual(inventory.tools)
    expect(program.commands.map((command) => command.name())).toEqual([
      ...inventory.commandOrder,
      pluginLikeTool.name,
    ])
  })

  it('uses application semver in MCP metadata rather than the catalog contract version', () => {
    const server = createMcpServer([]) as unknown as {
      server: { _serverInfo: { name: string; version: string } }
    }

    expect(server.server._serverInfo).toEqual({ name: 'shikin', version: APPLICATION_VERSION })
    expect(server.server._serverInfo.version).not.toBe(COMMAND_CATALOG_VERSION)
  })

  it.each(['all', 'default'])(
    'serves the %s MCP tools/list response byte for byte',
    async (preset) => {
      const server = createMcpServer(builtInTools, {
        toolsets: preset === 'all' ? 'all' : undefined,
      })
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      // The CLI targets ES2022, before Promise.withResolvers is available.
      const response = new Promise<JSONRPCMessage>((resolveResponse) => {
        clientTransport.onmessage = resolveResponse
      })
      await server.connect(serverTransport)
      try {
        await clientTransport.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
        const message = await response
        expect(message).toMatchObject({ jsonrpc: '2.0', id: 1 })
        expect(`${JSON.stringify('result' in message ? message.result : message, null, 2)}\n`).toBe(
          mcpToolsList(preset)
        )
      } finally {
        await server.close()
      }
    }
  )

  it('keeps MCP success and failure response envelopes stable', async () => {
    const successHandler = createMcpToolHandler({
      name: 'contract-success',
      description: 'Contract success fixture',
      schema: z.object({ value: z.number() }),
      execute: async ({ value }: { value: number }) => value * 2,
    })
    const failureHandler = createMcpToolHandler({
      name: 'contract-failure',
      description: 'Contract failure fixture',
      schema: z.object({ value: z.number() }),
      execute: async () => ({ success: false, reason: 'not_allowed', message: 'Not allowed.' }),
    })

    const success = await successHandler({ value: 2 })
    const failure = await failureHandler({ value: 2 })

    expect(success).toEqual({
      content: [{ type: 'text', text: JSON.stringify({ success: true, result: 4 }) }],
    })
    expect(failure.isError).toBe(true)
    expect(JSON.parse(failure.content[0]!.text)).toEqual({
      success: false,
      reason: 'not_allowed',
      message: 'Not allowed.',
      error: 'Not allowed.',
      errorType: 'execution_error',
    })
  })

  it('keeps MCP resource names, URIs, and serialized response fields stable', async () => {
    const resource = vi.fn()
    registerMcpResources({ resource } as never)

    expect(resource.mock.calls.map(([name, uri]) => [name, uri])).toEqual([
      ['accounts', 'shikin://accounts'],
      ['categories', 'shikin://categories'],
      ['recent-transactions', 'shikin://recent-transactions'],
    ])

    const handler = resource.mock.calls[1]?.[2] as (uri: URL) => Promise<unknown>
    await expect(handler(new URL('shikin://categories'))).resolves.toEqual({
      contents: [
        {
          uri: 'shikin://categories',
          mimeType: 'application/json',
          text: '[]',
        },
      ],
    })
  })
})

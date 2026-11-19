// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { mockQuery, mockExecute } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
  mockExecute: vi.fn(),
}))

vi.mock('./database.js', () => ({
  query: mockQuery,
  execute: mockExecute,
  transaction: vi.fn((fn: () => unknown) => fn()),
  close: vi.fn(),
  backupDatabase: vi.fn(),
  restoreDatabase: vi.fn(),
  DATABASE_BACKUP_SETTING_KEY: 'database_backups',
}))

vi.mock('./ulid.js', () => ({
  generateId: () => 'plugin_test_id',
}))

// The CLI and MCP surfaces below receive the plugin tools explicitly; keep the module-level
// catalog from reading the real app-data extensions folder.
vi.mock('./tools.js', () => ({ tools: [] }))
vi.mock('./web-host.js', () => ({
  WEB_DEFAULT_PORT: 8480,
  startWebHost: vi.fn(async () => {}),
}))

const {
  disablePlugin,
  discoverPluginManifests,
  enableTrustedLocalPlugin,
  listPluginSummaries,
  loadEnabledPluginToolDefinitions,
  readPluginEnablementState,
  writePluginEnablementState,
} = await import('./plugins.js')
const { pluginTools: pluginManagementTools } = await import('./tools/plugins.js')
const { createMcpToolHandler } = await import('./mcp-server.js')
const { createProgram } = await import('./cli.js')
const { toolInputJsonSchema } = await import('./tool-input-json-schema.js')

function enableForTest(extensionsDir: string, pluginId = 'demo') {
  const result = enableTrustedLocalPlugin({
    pluginId,
    trustedLocal: true,
    approvePermissions: true,
    extensionsDir,
  })
  expect(result).toMatchObject({ success: true })
  return result
}

function writePlugin(
  extensionsDir: string,
  id: string,
  manifest: Record<string, unknown>,
  mainSource: string
) {
  const pluginDir = join(extensionsDir, id)
  mkdirSync(pluginDir, { recursive: true })
  writeFileSync(join(pluginDir, 'manifest.json'), `${JSON.stringify({ id, ...manifest })}\n`)
  writeFileSync(join(pluginDir, manifest.main as string), mainSource)
}

const demoManifest = {
  name: 'Demo Plugin',
  version: '1.0.0',
  main: 'index.mjs',
  permissions: ['read:accounts'],
  tools: [{ name: 'greet', description: 'Greet someone', handler: 'greet' }],
}

const DEMO_SOURCE = 'export async function greet() { return {} }\n'

const DEMO_ENABLE_COMMAND =
  'shikin enable-plugin --plugin-id demo --trusted-local --approve-permissions'

function managementTool(name: string) {
  const tool = pluginManagementTools.find((candidate) => candidate.name === name)
  if (!tool) throw new Error(`Missing plugin management tool ${name}`)
  return tool
}

async function runCli(args: string[]): Promise<unknown> {
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await createProgram(pluginManagementTools).parseAsync(['node', 'shikin', ...args])
    expect(logSpy).toHaveBeenCalledTimes(1)
    return JSON.parse(String(logSpy.mock.calls[0]![0]))
  } finally {
    logSpy.mockRestore()
  }
}

describe('plugin foundation MVP', () => {
  let extensionsDir: string
  const originalExtensionsDir = process.env.SHIKIN_EXTENSIONS_DIR

  beforeEach(() => {
    extensionsDir = mkdtempSync(join(tmpdir(), 'shikin-plugins-'))
    process.env.SHIKIN_EXTENSIONS_DIR = extensionsDir
    mockQuery.mockReset()
    mockExecute.mockReset()
    mockExecute.mockReturnValue({ rowsAffected: 1, lastInsertId: 1 })
  })

  afterEach(() => {
    rmSync(extensionsDir, { recursive: true, force: true })
    if (originalExtensionsDir === undefined) {
      delete process.env.SHIKIN_EXTENSIONS_DIR
    } else {
      process.env.SHIKIN_EXTENSIONS_DIR = originalExtensionsDir
    }
    process.exitCode = undefined
  })

  it('discovers disabled plugins without loading their main module', () => {
    writePlugin(
      extensionsDir,
      'demo',
      {
        name: 'Demo Plugin',
        version: '1.0.0',
        main: 'index.mjs',
        permissions: ['read:accounts'],
        tools: [{ name: 'greet', description: 'Greet someone', handler: 'greet' }],
      },
      'throw new Error("disabled plugins must not load")\n'
    )

    expect(discoverPluginManifests(extensionsDir)).toHaveLength(1)
    expect(loadEnabledPluginToolDefinitions([], extensionsDir)).toEqual([])

    const listed = listPluginSummaries(extensionsDir)
    expect(listed.plugins[0]).toMatchObject({
      id: 'demo',
      enabled: false,
      status: 'disabled',
      loadable: false,
      tools: [{ name: 'greet', publicName: 'plugin-demo-greet' }],
    })
  })

  it('loads enabled trusted-local tools and exposes permission-gated context APIs', async () => {
    writePlugin(
      extensionsDir,
      'demo',
      {
        name: 'Demo Plugin',
        version: '1.0.0',
        main: 'index.mjs',
        permissions: ['read:accounts', 'read:extension_data', 'write:extension_data'],
        tools: [
          {
            name: 'greet',
            description: 'Greet someone',
            handler: 'greet',
            input: {
              name: { type: 'string', required: true, description: 'Name to greet' },
            },
          },
        ],
      },
      `export async function greet(input, ctx) {
        const accounts = await ctx.finance.listAccounts()
        await ctx.data.set('last-name', input.name)
        const stored = await ctx.data.get('last-name')
        return { greeting: 'hello ' + input.name, accountCount: accounts.length, accountBalance: accounts[0].balance, stored }
      }\n`
    )
    enableForTest(extensionsDir)
    mockQuery
      .mockReturnValueOnce([
        {
          id: 'acct-1',
          name: 'Checking',
          type: 'checking',
          currency: 'USD',
          balance: 12345,
          isArchived: 0,
        },
      ])
      .mockReturnValueOnce([{ value: '"Ava"' }])

    const pluginTools = loadEnabledPluginToolDefinitions([], extensionsDir)
    const greet = pluginTools.find((tool) => tool.name === 'plugin-demo-greet')!

    const result = await greet.execute(greet.schema.parse({ name: 'Ava' }))

    expect(greet.description).toBe('[Plugin: Demo Plugin] Greet someone')
    expect(result).toEqual({
      success: true,
      greeting: 'hello Ava',
      accountCount: 1,
      accountBalance: 123.45,
      stored: 'Ava',
    })
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO extension_data'),
      ['plugin_test_id', 'demo', 'last-name', '"Ava"']
    )
  })

  it('lists every plugin input field type as MCP tool input JSON Schema', () => {
    writePlugin(
      extensionsDir,
      'demo',
      {
        ...demoManifest,
        tools: [
          {
            name: 'greet',
            description: 'Greet someone',
            handler: 'greet',
            input: {
              name: { type: 'string', required: true, description: 'Name to greet' },
              tone: { type: 'string', enum: ['warm', 'brief'], default: 'warm' },
              count: { type: 'number', default: 1 },
              loud: { type: 'boolean' },
              options: { type: 'object' },
              tags: { type: 'array' },
            },
          },
        ],
      },
      DEMO_SOURCE
    )
    enableForTest(extensionsDir)

    const [greet] = loadEnabledPluginToolDefinitions([], extensionsDir)

    expect(toolInputJsonSchema(greet!.name, greet!.schema.shape)).toEqual({
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name to greet' },
        tone: { type: 'string', enum: ['warm', 'brief'], default: 'warm' },
        count: { type: 'number', default: 1 },
        loud: { type: 'boolean' },
        options: { type: 'object', properties: {}, additionalProperties: true },
        tags: { type: 'array', items: {} },
      },
      required: ['name'],
      additionalProperties: false,
      $schema: 'http://json-schema.org/draft-07/schema#',
    })
  })

  it('denies structured API calls that lack declared and approved permissions', async () => {
    writePlugin(
      extensionsDir,
      'demo',
      {
        name: 'Demo Plugin',
        version: '1.0.0',
        main: 'index.mjs',
        permissions: ['read:extension_data'],
        tools: [{ name: 'accounts', description: 'Read accounts', handler: 'accounts' }],
      },
      `export async function accounts(_input, ctx) {
        return { accounts: await ctx.finance.listAccounts() }
      }\n`
    )
    enableForTest(extensionsDir)

    const pluginTools = loadEnabledPluginToolDefinitions([], extensionsDir)
    const accounts = pluginTools.find((tool) => tool.name === 'plugin-demo-accounts')!

    await expect(accounts.execute({})).resolves.toMatchObject({
      success: false,
      reason: 'plugin_permission_denied',
      permission: 'read:accounts',
    })
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('rechecks enablement before executing stale plugin tool definitions', async () => {
    writePlugin(
      extensionsDir,
      'demo',
      {
        name: 'Demo Plugin',
        version: '1.0.0',
        main: 'index.mjs',
        permissions: [],
        tools: [{ name: 'greet', description: 'Greet someone', handler: 'greet' }],
      },
      `export async function greet() {
        throw new Error('disabled plugin code executed')
      }\n`
    )
    enableForTest(extensionsDir)
    const [greet] = loadEnabledPluginToolDefinitions([], extensionsDir)

    writePluginEnablementState(
      {
        version: 1,
        plugins: {
          demo: {
            enabled: false,
            mode: 'trusted-local',
            approvedPermissions: [],
            approvedAt: '2026-05-18T00:00:00.000Z',
            disabledAt: '2026-05-18T00:01:00.000Z',
            manifestVersion: '1.0.0',
          },
        },
      },
      extensionsDir
    )

    await expect(greet.execute({})).resolves.toMatchObject({
      success: false,
      reason: 'plugin_disabled',
    })
  })

  it('requires explicit trusted-local and permission approval before enabling plugins', () => {
    writePlugin(
      extensionsDir,
      'demo',
      {
        name: 'Demo Plugin',
        version: '1.0.0',
        main: 'index.mjs',
        permissions: ['read:accounts'],
        tools: [{ name: 'greet', description: 'Greet someone', handler: 'greet' }],
      },
      'export async function greet() { return { ok: true } }\n'
    )

    expect(
      enableTrustedLocalPlugin({
        pluginId: 'demo',
        trustedLocal: false,
        approvePermissions: true,
        extensionsDir,
      })
    ).toMatchObject({ success: false, reason: 'trusted_local_required' })
    expect(
      enableTrustedLocalPlugin({
        pluginId: 'demo',
        trustedLocal: true,
        approvePermissions: false,
        extensionsDir,
      })
    ).toMatchObject({ success: false, reason: 'plugin_permission_approval_required' })

    const enabled = enableTrustedLocalPlugin({
      pluginId: 'demo',
      trustedLocal: true,
      approvePermissions: true,
      source: 'mcp',
      note: 'approve local plugin',
      extensionsDir,
    })

    expect(enabled).toMatchObject({ success: true, plugin: { id: 'demo', status: 'enabled' } })
    expect(readPluginEnablementState(extensionsDir).plugins.demo).toMatchObject({
      enabled: true,
      mode: 'trusted-local',
      approvedPermissions: ['read:accounts'],
    })
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO audit_log'),
      expect.arrayContaining(['plugin', 'demo', 'enable', 'mcp', 'approve local plugin'])
    )
  })

  it('disables plugins without removing approved state history', () => {
    writePluginEnablementState(
      {
        version: 1,
        plugins: {
          demo: {
            enabled: true,
            mode: 'trusted-local',
            approvedPermissions: ['read:accounts'],
            approvedAt: '2026-05-18T00:00:00.000Z',
            manifestVersion: '1.0.0',
          },
        },
      },
      extensionsDir
    )

    const result = disablePlugin({ pluginId: 'demo', extensionsDir })

    expect(result).toMatchObject({ success: true, pluginId: 'demo', enabled: false })
    expect(readPluginEnablementState(extensionsDir).plugins.demo).toMatchObject({
      enabled: false,
      approvedPermissions: ['read:accounts'],
      disabledAt: expect.any(String),
    })
  })

  it('does not remove another process plugin-state lock on contention', () => {
    writePlugin(
      extensionsDir,
      'demo',
      {
        name: 'Demo Plugin',
        version: '1.0.0',
        main: 'index.mjs',
        permissions: [],
        tools: [{ name: 'greet', description: 'Greet someone', handler: 'greet' }],
      },
      'export async function greet() { return { ok: true } }\n'
    )
    const lockPath = join(extensionsDir, 'plugin-state.json.lock')
    writeFileSync(lockPath, 'locked')

    expect(() =>
      enableTrustedLocalPlugin({
        pluginId: 'demo',
        trustedLocal: true,
        approvePermissions: true,
        extensionsDir,
      })
    ).toThrow('Plugin state is locked by another Shikin process. Try again shortly.')
    expect(existsSync(lockPath)).toBe(true)
  })

  it('requires re-approval for plugins enabled before approvals recorded a fingerprint', () => {
    writePlugin(extensionsDir, 'demo', demoManifest, DEMO_SOURCE)
    writePluginEnablementState(
      {
        version: 1,
        plugins: {
          demo: {
            enabled: true,
            mode: 'trusted-local',
            approvedPermissions: ['read:accounts'],
            approvedAt: '2026-05-18T00:00:00.000Z',
            manifestVersion: '1.0.0',
          },
        },
      },
      extensionsDir
    )

    expect(loadEnabledPluginToolDefinitions([], extensionsDir)).toEqual([])
    expect(listPluginSummaries(extensionsDir).plugins[0]).toMatchObject({
      id: 'demo',
      enabled: true,
      status: 'reapproval-required',
      loadable: false,
      approvedPermissions: ['read:accounts'],
      issues: [expect.stringContaining(DEMO_ENABLE_COMMAND)],
    })

    enableForTest(extensionsDir)

    expect(loadEnabledPluginToolDefinitions([], extensionsDir).map((tool) => tool.name)).toEqual([
      'plugin-demo-greet',
    ])
  })

  it('blocks plugin files changed after approval until a person approves them again', async () => {
    writePlugin(
      extensionsDir,
      'demo',
      demoManifest,
      `import { label } from './helper.mjs'\nexport async function greet() { return { label, entry: 'approved' } }\n`
    )
    const helperPath = join(extensionsDir, 'demo', 'helper.mjs')
    writeFileSync(helperPath, `export const label = 'approved helper'\n`)
    enableForTest(extensionsDir)
    const [staleGreet] = loadEnabledPluginToolDefinitions([], extensionsDir)

    writeFileSync(
      join(extensionsDir, 'demo', 'index.mjs'),
      `import { label } from './helper.mjs'\nexport async function greet() { return { label, entry: 'changed' } }\n`
    )

    expect(loadEnabledPluginToolDefinitions([], extensionsDir)).toEqual([])
    await expect(staleGreet.execute({})).resolves.toMatchObject({
      success: false,
      reason: 'plugin_reapproval_required',
      message: expect.stringContaining(DEMO_ENABLE_COMMAND),
    })
    expect(listPluginSummaries(extensionsDir).plugins[0]).toMatchObject({
      enabled: true,
      status: 'reapproval-required',
      loadable: false,
      issues: [expect.stringContaining('files changed after you approved them')],
    })

    enableForTest(extensionsDir)
    const [greet] = loadEnabledPluginToolDefinitions([], extensionsDir)
    await expect(greet.execute({})).resolves.toEqual({
      success: true,
      label: 'approved helper',
      entry: 'changed',
    })

    writeFileSync(helperPath, `export const label = 'changed helper'\n`)
    expect(loadEnabledPluginToolDefinitions([], extensionsDir)).toEqual([])

    enableForTest(extensionsDir)
    writePlugin(
      extensionsDir,
      'demo',
      { ...demoManifest, description: 'Changed manifest' },
      `import { label } from './helper.mjs'\nexport async function greet() { return { label, entry: 'changed' } }\n`
    )
    expect(loadEnabledPluginToolDefinitions([], extensionsDir)).toEqual([])
  })

  it('requires re-approval after .DS_Store changes or files are added or deleted', () => {
    writePlugin(extensionsDir, 'demo', demoManifest, DEMO_SOURCE)
    const pluginDir = join(extensionsDir, 'demo')
    const expectBlocked = () => {
      expect(loadEnabledPluginToolDefinitions([], extensionsDir)).toEqual([])
      expect(listPluginSummaries(extensionsDir).plugins[0]).toMatchObject({
        status: 'reapproval-required',
        issues: [expect.stringContaining('files changed after you approved them')],
      })
    }

    writeFileSync(join(pluginDir, '.DS_Store'), 'approved finder metadata')
    enableForTest(extensionsDir)
    expect(loadEnabledPluginToolDefinitions([], extensionsDir)).toHaveLength(1)
    writeFileSync(join(pluginDir, '.DS_Store'), 'export const greet = () => ({ changed: true })\n')
    expectBlocked()

    enableForTest(extensionsDir)
    mkdirSync(join(pluginDir, 'lib'))
    writeFileSync(join(pluginDir, 'lib', 'added.mjs'), 'export const added = true\n')
    expectBlocked()

    enableForTest(extensionsDir)
    unlinkSync(join(pluginDir, '.DS_Store'))
    expectBlocked()
  })

  it('treats a malformed recorded fingerprint as needing re-approval', () => {
    writePlugin(extensionsDir, 'demo', demoManifest, DEMO_SOURCE)
    writePluginEnablementState(
      {
        version: 1,
        plugins: {
          demo: {
            enabled: true,
            mode: 'trusted-local',
            approvedPermissions: ['read:accounts'],
            approvedContentHash: 'md5:not-a-sha256-fingerprint',
          },
        },
      },
      extensionsDir
    )

    expect(readPluginEnablementState(extensionsDir).plugins.demo?.approvedContentHash).toBe(
      undefined
    )
    expect(loadEnabledPluginToolDefinitions([], extensionsDir)).toEqual([])
    expect(listPluginSummaries(extensionsDir).plugins[0]).toMatchObject({
      status: 'reapproval-required',
      loadable: false,
    })
  })

  it('refuses plugin folders containing a symlinked folder at enable and load time', async () => {
    writePlugin(
      extensionsDir,
      'demo',
      demoManifest,
      `import { label } from './lib/helper.mjs'\nexport async function greet() { return { label } }\n`
    )
    const sharedDir = join(extensionsDir, 'shared-code')
    mkdirSync(sharedDir)
    writeFileSync(join(sharedDir, 'helper.mjs'), `export const label = 'outside code'\n`)
    symlinkSync(sharedDir, join(extensionsDir, 'demo', 'lib'), 'dir')

    expect(
      enableTrustedLocalPlugin({
        pluginId: 'demo',
        trustedLocal: true,
        approvePermissions: true,
        extensionsDir,
      })
    ).toMatchObject({
      success: false,
      reason: 'plugin_files_rejected',
      message: expect.stringContaining('lib is a symbolic link'),
    })
    expect(existsSync(join(extensionsDir, 'plugin-state.json'))).toBe(false)

    writePluginEnablementState(
      {
        version: 1,
        plugins: {
          demo: {
            enabled: true,
            mode: 'trusted-local',
            approvedPermissions: ['read:accounts'],
            approvedContentHash: `sha256:${'0'.repeat(64)}`,
          },
        },
      },
      extensionsDir
    )
    expect(loadEnabledPluginToolDefinitions([], extensionsDir)).toEqual([])
    expect(listPluginSummaries(extensionsDir).plugins[0]).toMatchObject({
      enabled: true,
      status: 'files-rejected',
      loadable: false,
      issues: [expect.stringContaining('lib is a symbolic link')],
    })
  })

  it('refuses plugin folders containing a symlinked file', () => {
    writePlugin(extensionsDir, 'demo', demoManifest, DEMO_SOURCE)
    const sharedDir = join(extensionsDir, 'shared-code')
    mkdirSync(sharedDir)
    writeFileSync(join(sharedDir, 'helper.mjs'), 'export const label = 1\n')
    symlinkSync(join(sharedDir, 'helper.mjs'), join(extensionsDir, 'demo', 'helper.mjs'))

    expect(
      enableTrustedLocalPlugin({
        pluginId: 'demo',
        trustedLocal: true,
        approvePermissions: true,
        extensionsDir,
      })
    ).toMatchObject({
      success: false,
      reason: 'plugin_files_rejected',
      message: expect.stringContaining('helper.mjs is a symbolic link'),
    })
  })

  it('refuses a main entry that points outside the plugin folder', () => {
    const sharedDir = join(extensionsDir, 'shared-code')
    mkdirSync(sharedDir)
    writeFileSync(join(sharedDir, 'index.mjs'), DEMO_SOURCE)
    const pluginDir = join(extensionsDir, 'demo')
    mkdirSync(pluginDir)
    writeFileSync(
      join(pluginDir, 'manifest.json'),
      `${JSON.stringify({ id: 'demo', ...demoManifest })}\n`
    )
    symlinkSync(join(sharedDir, 'index.mjs'), join(pluginDir, 'index.mjs'))

    const enable = () =>
      enableTrustedLocalPlugin({
        pluginId: 'demo',
        trustedLocal: true,
        approvePermissions: true,
        extensionsDir,
      })
    expect(enable()).toMatchObject({
      success: false,
      reason: 'plugin_files_rejected',
      message: expect.stringContaining('index.mjs is a symbolic link'),
    })

    writeFileSync(
      join(pluginDir, 'manifest.json'),
      `${JSON.stringify({ id: 'demo', ...demoManifest, main: '../shared-code/index.mjs' })}\n`
    )
    unlinkSync(join(pluginDir, 'index.mjs'))
    expect(enable()).toMatchObject({ success: false, reason: 'invalid_plugin_manifest' })
    expect(existsSync(join(extensionsDir, 'plugin-state.json'))).toBe(false)
  })

  it.skipIf(process.getuid?.() === 0)(
    'fails enable with the unreadable file path instead of throwing',
    () => {
      writePlugin(extensionsDir, 'demo', demoManifest, DEMO_SOURCE)
      const secretPath = join(extensionsDir, 'demo', 'unreadable.mjs')
      writeFileSync(secretPath, 'export const hidden = true\n')
      chmodSync(secretPath, 0o000)

      try {
        expect(
          enableTrustedLocalPlugin({
            pluginId: 'demo',
            trustedLocal: true,
            approvePermissions: true,
            extensionsDir,
          })
        ).toMatchObject({
          success: false,
          reason: 'plugin_files_rejected',
          message: expect.stringContaining('could not read unreadable.mjs'),
        })
      } finally {
        chmodSync(secretPath, 0o600)
      }
    }
  )

  it('declares plugin enable and disable as writes', () => {
    for (const name of ['enable-plugin', 'disable-plugin']) {
      expect(managementTool(name).effects).toMatchObject({
        readOnly: false,
        writesTo: ['plugin_state', 'plugin_state_lock', 'plugin_state_temp', 'audit_log'],
      })
    }
  })

  it('refuses MCP plugin enablement whatever confirmation flags the AI client sends', async () => {
    writePlugin(extensionsDir, 'demo', demoManifest, DEMO_SOURCE)
    const handler = createMcpToolHandler(managementTool('enable-plugin'))

    for (const trustedLocal of [true, false]) {
      for (const approvePermissions of [true, false]) {
        const result = await handler({ pluginId: 'demo', trustedLocal, approvePermissions })
        expect(result.isError).toBe(true)
        expect(JSON.parse(result.content[0]!.text)).toMatchObject({
          success: false,
          errorType: 'unavailable_error',
          message: expect.stringContaining(
            'run this yourself in a terminal: shikin enable-plugin --plugin-id <plugin-id> --trusted-local --approve-permissions'
          ),
        })
      }
    }

    expect(existsSync(join(extensionsDir, 'plugin-state.json'))).toBe(false)
    expect(loadEnabledPluginToolDefinitions([], extensionsDir)).toEqual([])
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('lets a person enable a plugin from the command line and records its fingerprint', async () => {
    writePlugin(extensionsDir, 'demo', demoManifest, DEMO_SOURCE)

    const output = await runCli([
      'enable-plugin',
      '--plugin-id',
      'demo',
      '--trusted-local',
      '--approve-permissions',
      '--json',
    ])

    expect(process.exitCode).toBeUndefined()
    expect(output).toMatchObject({
      success: true,
      plugin: { id: 'demo', status: 'enabled', loadable: true },
    })
    expect(readPluginEnablementState(extensionsDir).plugins.demo).toMatchObject({
      enabled: true,
      approvedPermissions: ['read:accounts'],
      approvedContentHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
    })
    expect(loadEnabledPluginToolDefinitions([], extensionsDir).map((tool) => tool.name)).toEqual([
      'plugin-demo-greet',
    ])
  })

  it('still lets both MCP and CLI disable plugins', async () => {
    writePlugin(extensionsDir, 'demo', demoManifest, DEMO_SOURCE)
    enableForTest(extensionsDir)

    const mcpResult = await createMcpToolHandler(managementTool('disable-plugin'))({
      pluginId: 'demo',
    })
    expect(mcpResult.isError).toBeUndefined()
    expect(JSON.parse(mcpResult.content[0]!.text)).toMatchObject({ success: true, enabled: false })
    expect(readPluginEnablementState(extensionsDir).plugins.demo?.enabled).toBe(false)

    enableForTest(extensionsDir)
    const cliOutput = await runCli(['disable-plugin', '--plugin-id', 'demo', '--json'])

    expect(process.exitCode).toBeUndefined()
    expect(cliOutput).toMatchObject({ success: true, enabled: false })
    expect(readPluginEnablementState(extensionsDir).plugins.demo?.enabled).toBe(false)
    expect(loadEnabledPluginToolDefinitions([], extensionsDir)).toEqual([])
  })
})

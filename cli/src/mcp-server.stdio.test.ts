// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import {
  CallToolResultSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const inventory = JSON.parse(
  readFileSync(new URL('./fixtures/public-automation-inventory.json', import.meta.url), 'utf8')
) as { mcpDefaultTools: string[]; mcpGroups: Record<string, string[]> }
const args = ['--import', 'tsx', 'cli/src/mcp-server.ts']
let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'shikin-mcp-stdio-'))
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

it('initializes a default session and opens a tool group over real stdio', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args,
    env: { HOME: home, SHIKIN_EXTENSIONS_DIR: join(home, 'extensions') },
  })
  const client = new Client({ name: 'tool-groups-stdio-test', version: '1.0.0' })
  const listChanged = vi.fn()
  client.setNotificationHandler(ToolListChangedNotificationSchema, listChanged)

  try {
    await client.connect(transport)
    expect(client.getInstructions()).toContain('call the narrowest relevant tool directly')
    expect(client.getInstructions()).not.toMatch(/automation-context first/i)
    expect(client.getInstructions()).toContain(
      'call-tool (call-read-only-tool for reads) runs unlisted tools.'
    )
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(
      inventory.mcpDefaultTools
    )

    const open = await client.callTool({ name: 'open-tool-group', arguments: { group: 'plugins' } })
    expect(open.isError).toBeUndefined()
    expect(listChanged).toHaveBeenCalledTimes(1)
    const expected = [...inventory.mcpDefaultTools]
    expected.splice(-3, 0, 'list-plugins', 'disable-plugin')
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(expected)

    const direct = await client.callTool({ name: 'list-plugins' })
    expect(direct.isError).toBeUndefined()
    expect(
      await client.callTool({
        name: 'call-tool',
        arguments: { name: 'list-plugins', arguments: {} },
      })
    ).toEqual(direct)
    const refuse = await client.callTool({
      name: 'call-tool',
      arguments: { name: 'enable-plugin', arguments: { pluginId: 'demo', trustedLocal: true } },
    })
    expect(refuse.isError).toBe(true)
    expect(CallToolResultSchema.parse(refuse).content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('shikin enable-plugin --plugin-id <plugin-id>'),
    })
  } finally {
    await client.close()
  }
})

it('exits with code 1 and lists valid names when the startup preset is invalid', () => {
  const result = spawnSync(process.execPath, args, {
    env: { HOME: home, SHIKIN_MCP_TOOLSETS: 'bad-fixture-group' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(1)
  expect(result.stdout).toBe('')
  expect(result.stderr).toContain('bad-fixture-group')
  for (const name of ['all', ...Object.keys(inventory.mcpGroups).slice(1)]) {
    expect(result.stderr).toContain(name)
  }
})

it.each([
  ['--read-only', ['--read-only'], {}],
  ['SHIKIN_MCP_READ_ONLY=1', [], { SHIKIN_MCP_READ_ONLY: '1' }],
])('serves a questions-only connection from %s', async (_label, extraArgs, extraEnv) => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [...args, ...extraArgs],
    env: { HOME: home, SHIKIN_EXTENSIONS_DIR: join(home, 'extensions'), ...extraEnv },
  })
  const client = new Client({ name: 'questions-only-stdio-test', version: '1.0.0' })

  try {
    await client.connect(transport)
    expect(client.getInstructions()).toContain('for questions only')
    expect(client.getInstructions()).not.toContain('call-tool')
    const listed = (await client.listTools()).tools
    const names = listed.map(({ name }) => name)
    expect(names).toEqual(expect.arrayContaining(['automation-context', 'call-read-only-tool']))
    for (const absent of ['call-tool', 'add-transaction', 'delete-transaction', 'enable-plugin']) {
      expect(names).not.toContain(absent)
    }
    expect(listed.every(({ annotations }) => annotations?.readOnlyHint === true)).toBe(true)
  } finally {
    await client.close()
  }
})

it.each([
  ['an unknown option', ['--read-onyl'], {}, '--read-onyl'],
  [
    'an invalid SHIKIN_MCP_READ_ONLY',
    [],
    { SHIKIN_MCP_READ_ONLY: 'maybe' },
    'SHIKIN_MCP_READ_ONLY',
  ],
])(
  'exits with code 1 for %s instead of serving a writable ledger',
  (_label, extraArgs, extraEnv, message) => {
    const result = spawnSync(process.execPath, [...args, ...extraArgs], {
      env: { HOME: home, ...extraEnv },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain(message)
  }
)

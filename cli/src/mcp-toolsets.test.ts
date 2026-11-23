// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { getMcpToolGroup, MCP_TOOL_GROUPS, parseMcpToolsets } from './mcp-toolsets.js'
import { builtInTools } from './tools.js'

const { mcpGroups } = JSON.parse(
  readFileSync(new URL('./fixtures/public-automation-inventory.json', import.meta.url), 'utf8')
) as { mcpGroups: Record<string, string[]> }

describe('MCP tool groups', () => {
  it('assigns every built-in tool to exactly one explicit group', () => {
    const builtInNames = builtInTools.map(({ name }) => name)
    const groupedNames = Object.values(MCP_TOOL_GROUPS).flatMap(({ tools }) => tools)
    expect(groupedNames.sort()).toEqual([...builtInNames].sort())
    expect(Object.keys(MCP_TOOL_GROUPS)).toEqual(Object.keys(mcpGroups))
    for (const [group, names] of Object.entries(mcpGroups)) {
      expect(builtInNames.filter((name) => getMcpToolGroup(name) === group)).toEqual(names)
    }
  })

  it('uses unique kebab-case group names and keeps plugins additive', () => {
    const groups = Object.keys(MCP_TOOL_GROUPS)
    expect(new Set(groups).size).toBe(groups.length)
    for (const name of groups) expect(name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    expect(getMcpToolGroup('plugin-sample-tool')).toBe('plugins')
    expect(getMcpToolGroup('new-tool')).toBe('plugins')
    expect(getMcpToolGroup('get-net-worth')).toBe('reports')
  })

  it('parses the default, named groups and the standalone all preset', () => {
    expect(parseMcpToolsets()).toEqual(new Set(['core']))
    expect(parseMcpToolsets('')).toEqual(new Set(['core']))
    expect(parseMcpToolsets('cards,bills')).toEqual(new Set(['core', 'cards', 'bills']))
    expect(parseMcpToolsets('all')).toBe('all')
  })

  it('ignores whitespace and empty preset items and treats core as a no-op', () => {
    expect(parseMcpToolsets(' cards, ')).toEqual(new Set(['core', 'cards']))
    expect(parseMcpToolsets(' , , ')).toEqual(new Set(['core']))
    expect(parseMcpToolsets(' core, , bills,, ')).toEqual(new Set(['core', 'bills']))
    expect(parseMcpToolsets('all, ')).toBe('all')
    expect(() => parseMcpToolsets('all,core')).toThrow(/all.*alone/)
  })

  it('rejects all mixed with groups and unknown names, listing valid names', () => {
    expect(() => parseMcpToolsets('all,cards')).toThrow(/all.*alone/)
    expect(() => parseMcpToolsets('unknown-group')).toThrow(/unknown-group/)
    try {
      parseMcpToolsets('unknown-group')
    } catch (error) {
      const message = String(error)
      for (const name of ['all', ...Object.keys(mcpGroups)]) {
        expect(message).toContain(name)
      }
    }
  })
})

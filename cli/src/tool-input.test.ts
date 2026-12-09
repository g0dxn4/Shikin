// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

vi.mock('./database.js', () => ({
  query: vi.fn(() => []),
  execute: vi.fn(),
  transaction: vi.fn((callback: () => unknown) => callback()),
  close: vi.fn(),
  backupDatabase: vi.fn(),
  restoreDatabase: vi.fn(),
  DATABASE_BACKUP_SETTING_KEY: 'database_backups',
}))

// Loaded after the database mock, following the module-mock pattern of the other CLI tests.
const { builtInTools } = await import('./tools.js')
const { createProgram } = await import('./cli.js')
const { parseStrictToolInput, safeParseToolInput } = await import('./tool-input.js')
const { toolInputJsonSchema } = await import('./tool-input-json-schema.js')

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

function parseBuiltIn(toolName: string, input: unknown) {
  const tool = builtInTools.find((candidate) => candidate.name === toolName)
  if (!tool) throw new Error(`Missing built-in tool ${toolName}`)
  return safeParseToolInput(tool.schema, input)
}

type WireIssue = Record<string, unknown>

const MAX_SAFE = Number.MAX_SAFE_INTEGER

describe('tool input issues keep the published Zod 3 wire format', () => {
  it.each<[rule: string, tool: string, input: unknown, issues: WireIssue[]]>([
    [
      'a missing field is Required',
      'correct-transaction-metadata',
      {},
      [
        {
          code: 'invalid_type',
          expected: 'string',
          received: 'undefined',
          path: ['transactionId'],
          message: 'Required',
        },
      ],
    ],
    [
      'invalid_type names the expected and received types',
      'correct-transaction-metadata',
      { transactionId: 5 },
      [
        {
          code: 'invalid_type',
          expected: 'string',
          received: 'number',
          path: ['transactionId'],
          message: 'Expected string, received number',
        },
      ],
    ],
    [
      'a non-integer reads as expected integer, received float',
      'correct-transaction-metadata',
      {
        transactionId: 't',
        splits: [
          { categoryId: 'c', amountCentavos: 1.5 },
          { categoryId: 'c', amountCentavos: 2 },
        ],
      },
      [
        {
          code: 'invalid_type',
          expected: 'integer',
          received: 'float',
          message: 'Expected integer, received float',
          path: ['splits', 0, 'amountCentavos'],
        },
      ],
    ],
    [
      'number checks after a failed integer check still report',
      'query-transactions',
      { limit: 0.5 },
      [
        {
          code: 'invalid_type',
          expected: 'integer',
          received: 'float',
          message: 'Expected integer, received float',
          path: ['limit'],
        },
        {
          code: 'too_small',
          minimum: 1,
          type: 'number',
          inclusive: true,
          exact: false,
          message: 'Number must be greater than or equal to 1',
          path: ['limit'],
        },
      ],
    ],
    [
      'a non-finite number is not_finite and the remaining number checks still report',
      'add-transaction',
      { amount: Infinity, type: 'expense', description: 'Coffee' },
      [
        { code: 'not_finite', message: 'Number must be finite', path: ['amount'] },
        {
          code: 'too_big',
          maximum: 1_000_000_000,
          type: 'number',
          inclusive: true,
          exact: false,
          message: 'Number must be less than or equal to 1000000000',
          path: ['amount'],
        },
      ],
    ],
    [
      'a wrong literal is invalid_literal',
      'reconcile',
      { actualBalance: 1, basis: 'x' },
      [
        {
          received: 'x',
          code: 'invalid_literal',
          expected: 'effective_ledger',
          path: ['basis'],
          message: 'Invalid literal value, expected "effective_ledger"',
        },
      ],
    ],
    [
      'an unknown enum string is invalid_enum_value with received and options',
      'correct-transaction-metadata',
      { transactionId: 't', reportingTreatment: 'x' },
      [
        {
          received: 'x',
          code: 'invalid_enum_value',
          options: ['normal', 'exclude_from_cashflow'],
          path: ['reportingTreatment'],
          message: "Invalid enum value. Expected 'normal' | 'exclude_from_cashflow', received 'x'",
        },
      ],
    ],
    [
      'a non-string enum value is invalid_type with the joined options',
      'correct-transaction-metadata',
      { transactionId: 't', reportingTreatment: 5 },
      [
        {
          expected: "'normal' | 'exclude_from_cashflow'",
          received: 'number',
          code: 'invalid_type',
          path: ['reportingTreatment'],
          message: "Expected 'normal' | 'exclude_from_cashflow', received number",
        },
      ],
    ],
    [
      'a regex failure is invalid_string with the field message, followed by its refinement',
      'reconcile',
      { actualBalance: 1, date: '15/01/2026' },
      [
        {
          validation: 'regex',
          code: 'invalid_string',
          message: 'Date must be in YYYY-MM-DD format',
          path: ['date'],
        },
        { code: 'custom', message: 'Date must be a real calendar date', path: ['date'] },
      ],
    ],
    [
      'a bad timestamp is invalid_string datetime',
      'audit-list',
      { since: '2026-01-15' },
      [
        {
          code: 'invalid_string',
          validation: 'datetime',
          message: 'Invalid datetime',
          path: ['since'],
        },
      ],
    ],
    [
      'an extra key on a strict object is unrecognized_keys',
      'correct-transaction-metadata',
      { transactionId: 't', bogus: 1 },
      [
        {
          code: 'unrecognized_keys',
          keys: ['bogus'],
          path: [],
          message: "Unrecognized key(s) in object: 'bogus'",
        },
      ],
    ],
    [
      'a type failure is not followed by a length issue on the same field',
      'correct-transaction-metadata',
      { transactionId: 't', description: [] },
      [
        {
          code: 'invalid_type',
          expected: 'string',
          received: 'array',
          path: ['description'],
          message: 'Expected string, received array',
        },
      ],
    ],
    [
      'an unsafe integer reports only the field limit when the field has one',
      'query-transactions',
      { limit: 1e20 },
      [
        {
          code: 'too_big',
          maximum: 100,
          type: 'number',
          inclusive: true,
          exact: false,
          message: 'Number must be less than or equal to 100',
          path: ['limit'],
        },
      ],
    ],
    [
      'an unsafe integer on an unbounded integer field reports the safe-integer limit',
      'create-bucket',
      { name: 'Bills', sortOrder: 2 ** 53 },
      [
        {
          code: 'too_big',
          maximum: MAX_SAFE,
          type: 'number',
          inclusive: true,
          exact: false,
          message: `Number must be less than or equal to ${MAX_SAFE}`,
          path: ['sortOrder'],
        },
      ],
    ],
    [
      'an array length issue precedes its element issues',
      'correct-transaction-metadata',
      { transactionId: 't', splits: [null] },
      [
        {
          code: 'too_small',
          minimum: 2,
          type: 'array',
          inclusive: true,
          exact: false,
          message: 'Array must contain at least 2 element(s)',
          path: ['splits'],
        },
        {
          code: 'invalid_type',
          expected: 'object',
          received: 'null',
          path: ['splits', 0],
          message: 'Expected object, received null',
        },
      ],
    ],
  ])('%s (%s)', (_rule, tool, input, issues) => {
    const result = parseBuiltIn(tool, input)

    expect(result.success).toBe(false)
    const actual = result.error?.issues ?? []
    expect(actual).toEqual(issues)
    // The wire JSON lists issue fields in insertion order, so the order is part of the contract.
    expect(actual.map((issue) => Object.keys(issue))).toEqual(
      issues.map((issue) => Object.keys(issue))
    )
  })

  it('keeps an explicit safe-integer limit in shikin validate issues', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await createProgram(builtInTools).parseAsync([
      'node',
      'shikin',
      'validate',
      'correct-transaction-metadata',
      '--transaction-id',
      't',
      '--splits',
      '[{"categoryId":"c","amountCentavos":1e21},{"categoryId":"c","amountCentavos":1}]',
      '--json',
    ])

    expect(process.exitCode).toBe(1)
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0]?.[0]).toBe(
      JSON.stringify({
        success: false,
        code: 'VALIDATION_ERROR',
        message: 'Validation error',
        issues: [
          {
            code: 'too_big',
            maximum: MAX_SAFE,
            type: 'number',
            inclusive: true,
            exact: false,
            message: `Number must be less than or equal to ${MAX_SAFE}`,
            path: ['splits', 0, 'amountCentavos'],
          },
        ],
      })
    )
  })

  it.each([
    ['2026-01-15T10:00Z', '2026-01-15T10:00:00.000Z'],
    ['2026-01-15T10:00:00+0530', '2026-01-15T04:30:00.000Z'],
    [' 2026-01-15T10:00:00.123-05:00 ', '2026-01-15T15:00:00.123Z'],
    ['2024-02-29T00:00:00Z', '2024-02-29T00:00:00.000Z'],
  ])('accepts the since timestamp %j as %s', (since, normalized) => {
    expect(parseBuiltIn('audit-list', { since })).toMatchObject({
      success: true,
      data: { since: normalized },
    })
  })

  it.each([
    '2026-01-15',
    '2026-01-15T10:00:00',
    '2026-02-30T10:00:00Z',
    '2023-02-29T00:00:00Z',
    '2026-01-15T24:00:00Z',
  ])('rejects the since timestamp %j', (since) => {
    expect(parseBuiltIn('audit-list', { since }).error?.issues).toEqual([
      {
        code: 'invalid_string',
        validation: 'datetime',
        message: 'Invalid datetime',
        path: ['since'],
      },
    ])
  })
})

describe('strict tool input rejects keys the schema does not declare', () => {
  const strictIssues = (
    toolName: string,
    input: unknown,
    options?: { unknownKeyHint?: string }
  ) => {
    const tool = builtInTools.find((candidate) => candidate.name === toolName)
    if (!tool) throw new Error(`Missing built-in tool ${toolName}`)
    try {
      parseStrictToolInput(tool.schema, input, options)
    } catch (error) {
      if (error instanceof z.ZodError) return error.issues
      throw error
    }
    return undefined
  }

  it('returns the parsed input, with defaults, when every key is declared', () => {
    const tool = builtInTools.find((candidate) => candidate.name === 'get-spending-summary')!
    expect(
      parseStrictToolInput(tool.schema, { scope: { categoryIds: ['food'] }, period: 'month' })
    ).toMatchObject({ basis: 'gross_cashflow', period: 'month', scope: { categoryIds: ['food'] } })
  })

  it('names the scope field when a category filter is misplaced at the top level', () => {
    expect(strictIssues('get-spending-summary', { period: 'month', categoryId: 'food' })).toEqual([
      {
        code: 'unrecognized_keys',
        keys: ['categoryId'],
        path: [],
        message:
          "Unrecognized key(s) in object: 'categoryId'. Did you mean 'scope.categoryIds' instead of 'categoryId'?",
      },
    ])
  })

  it('reports a strict object once, with the sibling it resembles', () => {
    expect(strictIssues('get-spending-summary', { scope: { categoryId: ['food'] } })).toEqual([
      {
        code: 'unrecognized_keys',
        keys: ['categoryId'],
        path: ['scope'],
        message:
          "Unrecognized key(s) in object: 'categoryId'. Did you mean 'scope.categoryIds' instead of 'categoryId'?",
      },
    ])
  })

  it('keeps the plain message when nothing resembles the key, and adds a caller hint at the top', () => {
    expect(strictIssues('correct-transaction-metadata', { transactionId: 't', bogus: 1 })).toEqual([
      {
        code: 'unrecognized_keys',
        keys: ['bogus'],
        path: [],
        message: "Unrecognized key(s) in object: 'bogus'",
      },
    ])
    expect(
      strictIssues(
        'correct-transaction-metadata',
        { transactionId: 't', bogus: 1 },
        { unknownKeyHint: 'Check the field name.' }
      )?.[0]?.message
    ).toBe("Unrecognized key(s) in object: 'bogus'. Check the field name.")
  })

  it('lists the unknown keys together with the input errors', () => {
    expect(
      strictIssues('get-spending-summary', { period: 'decade', categoryId: 'food' })?.map(
        ({ code }) => code
      )
    ).toEqual(['unrecognized_keys', 'invalid_enum_value'])
  })
})

describe('tool input JSON Schema', () => {
  it('names the tool and field when a schema kind cannot be listed', () => {
    expect(() =>
      toolInputJsonSchema('demo-tool', {
        splits: z.array(z.object({ amount: z.number().multipleOf(5) })),
      })
    ).toThrow(
      'Tool demo-tool field splits[].amount uses unsupported number check multiple_of; MCP tools/list cannot describe it'
    )
    expect(() =>
      toolInputJsonSchema('demo-tool', { tags: z.record(z.string(), z.string()).optional() })
    ).toThrow(
      'Tool demo-tool field tags uses unsupported schema type record; MCP tools/list cannot describe it'
    )
  })
})

// @vitest-environment node
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createProgram } from './cli.js'
import { close, execute, getDatabasePath, query } from './database.js'
import { seedMcpFixtureLedger } from './mcp-ledger.sqlite-test-helper.js'
import { builtInTools } from './tools.js'

beforeAll(() => {
  expect(getDatabasePath()).toBe(seedMcpFixtureLedger())
})

beforeEach(() => {
  vi.setSystemTime(new Date(2026, 4, 15, 12))
})

afterEach(() => {
  close()
  vi.useRealTimers()
  process.exitCode = undefined
})

async function record(entry: string, ...flags: string[]) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await createProgram().parseAsync(['node', 'shikin', 'record', '--json', ...flags, entry])
    const output = log.mock.calls[0]?.[0] as string
    return { output, result: JSON.parse(output) }
  } finally {
    log.mockRestore()
  }
}

function ledgerCounts() {
  return query(`SELECT (SELECT COUNT(*) FROM transactions) AS transactions,
                       (SELECT COUNT(*) FROM audit_log) AS audits,
                       (SELECT balance FROM accounts WHERE id = 'bank') AS balance`)
}

it.each([
  ['paid on 2026-02-30 for lunch', null],
  ['paid on 2026-2-30 for lunch', null],
  ['spent 8 USD for lunch on February 30', 8],
  ['spent 8 USD for lunch on February 28-30', 8],
] as const)('rejects invalid dates as dates without writing: %s', async (entry, amount) => {
  const before = ledgerCounts()
  const { result } = await record(entry, '--strict', '--apply', '--account-id', 'bank')
  expect(ledgerCounts()).toEqual(before)
  expect(result).toMatchObject({
    success: false,
    code: 'VALIDATION_ERROR',
    issues: [expect.objectContaining({ path: ['date'] })],
    parsed: { amount, date: null },
  })
})

it.each(['spent 8 eur on lunch today', 'spent EUR 8 on lunch today'])(
  'does not book explicit euros on a dollar account: %s',
  async (entry) => {
    const before = ledgerCounts()
    const { result } = await record(entry, '--strict', '--apply', '--account-id', 'bank')
    expect(ledgerCounts()).toEqual(before)
    expect(result).toMatchObject({
      success: false,
      code: 'RECORD_CURRENCY_MISMATCH',
      parsed: { amount: 8, currency: 'EUR', description: 'spent on lunch' },
      resolvedCurrency: 'USD',
    })
  }
)

it('refuses conflicting currencies on either side of the same amount', async () => {
  const before = ledgerCounts()
  const { result } = await record(
    'spent EUR 8 usd on lunch today',
    '--strict',
    '--apply',
    '--account-id',
    'bank'
  )
  expect(ledgerCounts()).toEqual(before)
  expect(result).toMatchObject({
    success: false,
    code: 'VALIDATION_ERROR',
    issues: [expect.objectContaining({ path: ['currency'] })],
  })
})

it('books a matching mixed-case currency without absorbing adjacent prose', async () => {
  const { result } = await record(
    'paid uSd 17 for toast today',
    '--strict',
    '--apply',
    '--account-id',
    'bank'
  )
  expect(result).toMatchObject({
    success: true,
    parsed: { currency: 'USD' },
    transaction: {
      amountCentavos: 1700,
      currency: 'USD',
      description: 'paid for toast',
      date: '2026-05-15',
    },
  })
})

it('refuses to reinterpret the denomination when the account changes after preview', async () => {
  execute(
    "INSERT INTO accounts (id, name, type, currency) VALUES ('currency-race', 'Race Account', 'checking', 'USD')"
  )
  const tool = builtInTools.find(({ name }) => name === 'add-transaction')!
  const run = tool.execute.bind(tool)
  const spy = vi.spyOn(tool, 'execute').mockImplementation(async (input) => {
    const result = await run(input)
    if (input.dryRun) execute("UPDATE accounts SET currency = 'EUR' WHERE id = 'currency-race'")
    return result
  })
  const before = ledgerCounts()
  try {
    const { result } = await record(
      'paid 27 USD for a ticket today',
      '--strict',
      '--apply',
      '--account-id',
      'currency-race'
    )
    expect(result.success).toBe(false)
    expect(query("SELECT currency FROM accounts WHERE id = 'currency-race'")).toEqual([
      { currency: 'EUR' },
    ])
    expect(ledgerCounts()).toEqual(before)
  } finally {
    spy.mockRestore()
  }
})

it.each([
  ['mañana', 'categoría'],
  ['manana', 'categoria'],
  ['man\u0303ana', 'categori\u0301a'],
])(
  'records tomorrow and preserves accented category and description text: %s / %s',
  async (tomorrow, category) => {
    const entry = `pagué 19 USD por café ${tomorrow} ${category} Fixture Food`
    const { result } = await record(
      entry,
      '--strict',
      '--apply',
      '--account-id',
      'bank',
      '--allow-duplicate'
    )
    const date = '2026-05-16'
    expect(result).toMatchObject({
      success: true,
      parsed: { date, category: 'Fixture Food' },
      transaction: { date, category: 'Fixture Food', description: 'pagué por café' },
    })
    const [candidate] = result.candidates.dates
    expect(entry.slice(candidate.start, candidate.end)).toBe(tomorrow)
  }
)

it.each(['preview', 'apply', 'failure'] as const)(
  'omits private input everywhere in redacted %s output',
  async (mode) => {
    const marker = 'PrivateClinicQ7'
    const extraFlags = mode === 'apply' ? ['--apply'] : []
    const account = mode === 'failure' ? ['--account', marker] : ['--account-id', 'bank']
    const entry = `spent 12 USD at ${marker} today cuenta ${marker}`
    const { output, result } = await record(
      entry,
      '--redacted',
      ...account,
      '--note',
      marker,
      ...extraFlags
    )
    expect(result.success).toBe(mode !== 'failure')
    expect(result.parsed).toMatchObject({ amount: 12, currency: 'USD' })
    expect(result.parsed).not.toHaveProperty('raw')
    expect(output).not.toContain(marker)
  }
)

it('records distinct provenance and still refuses a real duplicate', async () => {
  const entry = 'paid 34 USD for train on 2026-06-01'
  const apply = (note: string, ...flags: string[]) =>
    record(
      entry,
      '--strict',
      '--apply',
      '--account-id',
      'bank',
      '--source',
      'bank',
      '--note',
      note,
      ...flags
    )

  const first = (await apply('externalId=a')).result
  expect(first).toMatchObject({ success: true, transaction: { note: 'externalId=a' } })
  const second = (await apply('externalId=b')).result
  expect(second).toMatchObject({ success: true, transaction: { note: 'externalId=b' } })
  const beforeDuplicate = ledgerCounts()
  const duplicate = (await apply('externalId=a')).result
  expect(ledgerCounts()).toEqual(beforeDuplicate)
  expect(duplicate).toMatchObject({
    success: false,
    code: 'DUPLICATE_TRANSACTION',
    duplicate: { kind: 'exact_duplicate', existingTransactionId: first.transaction.id },
  })

  const override = (await apply('externalId=a', '--allow-duplicate')).result
  expect(override).toMatchObject({
    success: true,
    duplicateOverride: {
      allowed: true,
      duplicate: { kind: 'exact_duplicate', existingTransactionId: first.transaction.id },
    },
  })
})

it('shows the canonical potential duplicate in previews and blocks apply', async () => {
  const applyFlags = ['--strict', '--apply', '--account-id', 'bank']
  const initial = (await record('paid 4.50 USD for coffee on 2026-07-01', ...applyFlags)).result
  expect(initial.success).toBe(true)
  const entry = 'paid 4.50 USD for coffee on 2026-07-03'
  const match = {
    kind: 'potential_duplicate',
    existingTransactionId: initial.transaction.id,
    daysApart: 2,
  }
  const before = ledgerCounts()
  const preview = (await record(entry, '--account-id', 'bank')).result
  expect(preview).toMatchObject({ success: true, dryRun: true, duplicateCheck: { match } })
  const blocked = (await record(entry, ...applyFlags)).result
  expect(blocked).toMatchObject({
    success: false,
    code: 'POTENTIAL_DUPLICATE_TRANSACTION',
    duplicate: match,
    suggestedCommand: { args: { allowDuplicate: true } },
  })
  expect(ledgerCounts()).toEqual(before)
})

it('allows matching record entries with different statuses', async () => {
  const entry = 'paid 4.50 USD for the bus on 2026-08-01'
  const flags = ['--strict', '--apply', '--account-id', 'bank']
  const posted = (await record(entry, ...flags)).result
  expect(posted).toMatchObject({ success: true, transaction: { status: 'posted' } })
  const pending = (await record(entry, ...flags, '--status', 'pending')).result
  expect(pending).toMatchObject({ success: true, transaction: { status: 'pending' } })
})

it.each([
  'paid 12.1234 USD for coffee today',
  'paid 1,23.45 USD for coffee today',
  'paid 12..34 USD for coffee today',
  'paid 1e3 USD for coffee today',
  'paid 12.1234 USD for parking space 7 today',
])('rejects an entire malformed money token without writing: %s', async (entry) => {
  const before = ledgerCounts()
  const { result } = await record(entry, '--strict', '--apply', '--account-id', 'bank')
  expect(ledgerCounts()).toEqual(before)
  expect(result).toMatchObject({
    success: false,
    code: 'VALIDATION_ERROR',
    issues: [expect.objectContaining({ path: ['amount'] })],
  })
})

it.each([
  ['paid 1,234.56USD for rent today', 123456],
  ['paid USD 9.876,54 for books today', 987654],
  ['paid USD .07 for gum today', 7],
] as const)(
  'posts complete decimal and grouping syntax in exact cents: %s',
  async (entry, amountCentavos) => {
    const { result } = await record(entry, '--strict', '--apply', '--account-id', 'bank')
    expect(result).toMatchObject({
      success: true,
      transaction: { amountCentavos, currency: 'USD' },
    })
  }
)

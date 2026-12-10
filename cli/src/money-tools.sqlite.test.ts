// @vitest-environment node
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { close, execute, query } from './database.js'
import { seedMcpFixtureLedger } from './mcp-ledger.sqlite-test-helper.js'
import { parseToolInput } from './tool-input.js'
import { builtInTools } from './tools/index.js'

async function run(name: string, input: Record<string, unknown> = {}) {
  const tool = builtInTools.find((tool) => tool.name === name)!
  return tool.execute(parseToolInput(tool.schema, input))
}

beforeAll(() => {
  seedMcpFixtureLedger()
})
afterAll(() => close())
afterEach(() => {
  vi.useRealTimers()
})

it('rejects negative and unsafe extra debt payments', async () => {
  for (const extraPayment of [-25, Number.MAX_SAFE_INTEGER]) {
    await expect(run('get-debt-payoff-plan', { extraPayment })).rejects.toMatchObject({
      issues: [expect.objectContaining({ path: ['extraPayment'] })],
    })
  }
  expect(await run('get-debt-payoff-plan', { extraPayment: 0 })).toMatchObject({
    totalDebt: 40,
    monthsToPayoff: 2,
  })
})

it('does not learn a category rule with a subcategory from another parent', async () => {
  execute("INSERT INTO categories (id, name, type) VALUES ('books', 'Fixture Books', 'expense')")
  execute("INSERT INTO subcategories (id, category_id, name) VALUES ('novels', 'books', 'Novels')")
  const input = { action: 'create', pattern: 'Fixture Bookseller', subcategoryId: 'novels' }
  expect(await run('manage-category-rules', { ...input, categoryId: 'books' })).toMatchObject({
    success: true,
  })
  expect(
    await run('manage-category-rules', { ...input, categoryId: 'fixture-food' })
  ).toMatchObject({
    success: false,
    reason: 'subcategory_category_mismatch',
  })
  expect(query('SELECT category_id, subcategory_id FROM category_rules')).toEqual([
    { category_id: 'books', subcategory_id: 'novels' },
  ])
})

it('refuses cross-currency bucket allocation and correction in previews and writes', async () => {
  execute(
    "INSERT INTO accounts (id, name, type, currency) VALUES ('eur', 'Euro Bank', 'checking', 'EUR')"
  )
  const { bucket } = await run('create-bucket', { name: 'Fixture Bucket', currency: 'USD' })
  const { allocation } = await run('allocate-income', { bucketId: bucket.id, amount: 5 })

  for (const dryRun of [true, false]) {
    const source = { amount: 10, currency: 'USD', accountId: 'eur', dryRun }
    expect(await run('allocate-income', { ...source, bucketId: bucket.id })).toMatchObject({
      success: false,
      reason: 'source_account_currency_changed',
    })
    expect(
      await run('correct-bucket-allocation', { ...source, allocationId: allocation.id })
    ).toMatchObject({
      success: false,
      reason: 'source_account_currency_changed',
    })
  }
  expect(query('SELECT id, amount FROM cashflow_bucket_allocations')).toEqual([
    { id: allocation.id, amount: 500 },
  ])
  expect(query('SELECT balance FROM cashflow_buckets WHERE id = $1', [bucket.id])).toEqual([
    { balance: 500 },
  ])
})

it('keeps each savings shortfall even when another goal exceeds its target', async () => {
  execute(`INSERT INTO goals (id, name, target_amount, current_amount, currency) VALUES
    ('usd-surplus', 'Overfunded', 10000, 30000, 'USD'),
    ('mxn-surplus', 'Overfunded MXN', 1000, 2000, 'MXN'),
    ('mxn-shortfall', 'Underfunded MXN', 105, 100, 'MXN')`)

  expect(await run('get-goal-status')).toMatchObject({
    summary: { totalRemaining: null },
    totalsByCurrency: [
      { currency: 'MXN', totalRemaining: 0.05 },
      { currency: 'USD', totalRemaining: 150 },
    ],
  })
  expect(await run('get-goal-status', { goalId: 'usd-surplus' })).toMatchObject({
    summary: { totalRemaining: 0 },
  })
})

it('rejects an impossible savings deadline without creating a goal', async () => {
  const name = 'Impossible Deadline'
  await expect(
    run('create-goal', { name, targetAmount: 100, deadline: '2026-02-29' })
  ).rejects.toMatchObject({
    issues: [
      expect.objectContaining({ path: ['deadline'], message: 'Date must be a real calendar date' }),
    ],
  })
  expect(query('SELECT id FROM goals WHERE name = $1', [name])).toEqual([])
})

it('reports tomorrow as one calendar day away even late in the day', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 10, 23, 30))
  const { goal } = await run('create-goal', {
    name: 'Tomorrow',
    targetAmount: 20,
    currentAmount: 20,
    deadline: '2026-12-11',
  })
  expect(await run('get-goal-status', { goalId: goal.id })).toMatchObject({
    goals: [{ deadline: '2026-12-11', daysRemaining: 1 }],
  })
})

it('exports stored currency and recurrence evidence in JSON, CSV, and Markdown', async () => {
  execute(`INSERT INTO net_worth_snapshots (id, date, net_worth, currency)
    VALUES ('snapshot', '2026-05-14', 123456, 'MXN')`)
  execute(`INSERT INTO stock_prices (id, symbol, price, currency, date, quote_currency)
    VALUES ('price', 'SAMPLE', 1234, 'USD', '2026-05-14', 'EUR')`)
  execute(`INSERT INTO recurring_rules
    (id, description, amount, currency, type, frequency, next_date, account_id, anchor_kind, anchor_day)
    VALUES ('fixed', 'Fixed', 1000, 'USD', 'expense', 'monthly', '2026-02-28', 'bank', 'fixed_day', 31),
           ('month-end', 'Month end', 1000, 'USD', 'expense', 'monthly', '2026-02-28', 'bank', 'end_of_month', NULL)`)

  const json = await run('export-data', { format: 'json' })
  for (const { name, columns } of json.tables) {
    expect(columns.toSorted(), name).toEqual(
      query<{ name: string }>(`PRAGMA table_info(${name})`)
        .map((column) => column.name)
        .sort()
    )
  }
  const evidence = {
    net_worth_snapshots: [{ id: 'snapshot', currency: 'MXN' }],
    stock_prices: [{ id: 'price', currency: 'USD', quote_currency: 'EUR' }],
    recurring_rules: [
      { id: 'fixed', anchor_kind: 'fixed_day', anchor_day: 31 },
      { id: 'month-end', anchor_kind: 'end_of_month', anchor_day: null },
    ],
  }
  const csv = await run('export-data', { format: 'csv' })
  const markdown = await run('export-data', { format: 'markdown' })
  for (const [table, rows] of Object.entries(evidence)) {
    expect(json.data[table]).toMatchObject(rows)
    const [csvHeader, ...csvRows] = csv.files[table].split('\n') as string[]
    const [, mdHeader, , ...mdRows] = markdown.content
      .split(`## ${table}\n`)[1]
      .split('\n\n## ')[0]
      .split('\n') as string[]
    const splitMarkdown = (line: string) =>
      line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim())
    const csvColumns = csvHeader.split(',')
    const mdColumns = splitMarkdown(mdHeader)
    for (const [index, row] of rows.entries()) {
      const csvCells = csvRows[index].split(',')
      const mdCells = splitMarkdown(mdRows[index])
      for (const [column, value] of Object.entries(row)) {
        expect(csvCells[csvColumns.indexOf(column)], `${table}.${column} CSV`).toBe(
          String(value ?? '')
        )
        expect(mdCells[mdColumns.indexOf(column)], `${table}.${column} Markdown`).toBe(
          String(value ?? '')
        )
      }
    }
  }
})

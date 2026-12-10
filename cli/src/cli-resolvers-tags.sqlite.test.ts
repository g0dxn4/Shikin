// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import { close, execute, query } from './database.js'
import { seedMcpFixtureLedger } from './mcp-ledger.sqlite-test-helper.js'
import { parseStrictToolInput } from './tool-input.js'
import { builtInTools } from './tools/index.js'

async function run(name: string, input: Record<string, unknown> = {}) {
  const tool = builtInTools.find((tool) => tool.name === name)!
  return tool.execute(parseStrictToolInput(tool.schema, input))
}

beforeAll(() => {
  seedMcpFixtureLedger()
  execute(`INSERT INTO categories (id, name, type) VALUES
    ('income-food-slug', 'fixture-food', 'income'),
    ('shared-expense', 'Shared name', 'expense'),
    ('shared-income', 'Shared Name', 'income')`)
})
afterAll(() => close())

const expense = {
  type: 'expense',
  amount: 3,
  date: '2026-05-15',
  description: 'Coffee',
}
const projectTag = { key: 'client-34', label: 'Research trip' }

it('refuses ambiguous active account names even with a preceding archived match', async () => {
  execute(`INSERT INTO accounts (id, name, type, currency, is_archived) VALUES
    ('a-old', 'Everyday', 'checking', 'USD', 1),
    ('b-live', 'Everyday', 'checking', 'USD', 0),
    ('c-live', 'Everyday', 'checking', 'USD', 0),
    ('retired', 'Retired', 'checking', 'USD', 1),
    ('id-shadow', 'bank', 'checking', 'USD', 0)`)

  expect(await run('add-transaction', { ...expense, account: 'Everyday' })).toMatchObject({
    success: false,
    message: expect.stringContaining('matches multiple accounts'),
  })
  expect(query("SELECT balance FROM accounts WHERE name = 'Everyday'")).toEqual([
    { balance: 0 },
    { balance: 0 },
    { balance: 0 },
  ])
  execute("UPDATE accounts SET is_archived = 1 WHERE id = 'c-live'")
  expect(await run('add-transaction', { ...expense, account: 'Everyday' })).toMatchObject({
    success: true,
    transaction: { accountId: 'b-live' },
  })
  expect(await run('add-transaction', { ...expense, account: 'Retired' })).toMatchObject({
    success: false,
    message: expect.stringContaining('archived'),
  })
  expect(await run('add-transaction', { ...expense, account: 'bank' })).toMatchObject({
    success: true,
    transaction: { accountId: 'bank' },
  })
})

it.each(['add-transaction', 'create-placeholder-transaction'])(
  '%s refuses an expense category on income without writing',
  async (tool) => {
    const input = {
      ...expense,
      accountId: 'bank',
      type: 'income',
      category: 'Fixture Food',
      description: `Bad category for ${tool}`,
    }
    const before = query("SELECT id, balance FROM accounts WHERE id = 'bank'")
    for (const dryRun of [true, false]) {
      expect(await run(tool, { ...input, dryRun })).toMatchObject({
        success: false,
        message: expect.stringContaining('Category direction'),
      })
    }
    expect(
      query('SELECT id FROM transactions WHERE description = $1', [input.description])
    ).toEqual([])
    expect(query("SELECT id, balance FROM accounts WHERE id = 'bank'")).toEqual(before)
  }
)

it('resolves exact category IDs before names and rejects direction mismatches on them', async () => {
  const { transaction } = await run('create-placeholder-transaction', {
    accountId: 'bank',
    amount: 7,
    category: 'fixture-food',
  })
  expect(transaction).toMatchObject({ categoryId: 'fixture-food' })
  expect(
    await run('create-placeholder-transaction', {
      accountId: 'bank',
      amount: 7,
      type: 'income',
      category: 'fixture-food',
    })
  ).toMatchObject({ success: false, message: expect.stringContaining('Category direction') })
  expect(
    await run('add-transaction', {
      ...expense,
      accountId: 'bank',
      type: 'income',
      category: 'Shared name',
      description: 'Directional category name',
    })
  ).toMatchObject({ success: true })
  expect(
    query("SELECT category_id FROM transactions WHERE description = 'Directional category name'")
  ).toEqual([{ category_id: 'shared-income' }])
})

it('validates final placeholder directions on resolution and split', async () => {
  const { transaction } = await run('create-placeholder-transaction', {
    accountId: 'bank',
    amount: 8,
    category: 'Fixture Food',
  })
  const transactionId = transaction?.id
  expect(
    await run('resolve-placeholder-transaction', { transactionId, type: 'income' })
  ).toMatchObject({
    success: false,
    message: expect.stringContaining('Category direction'),
  })
  expect(
    await run('split-placeholder-transaction', {
      transactionId,
      splits: [{ amount: 4, category: 'shared-income' }, { amount: 4 }],
    })
  ).toMatchObject({ success: false, message: expect.stringContaining('Category direction') })
  expect(
    query('SELECT placeholder_status FROM transactions WHERE id = $1', [transactionId])
  ).toEqual([{ placeholder_status: 'unresolved' }])
})

it('uses the final recurring direction for both category lookup and retained categories', async () => {
  const input = {
    action: 'create',
    amount: 5,
    description: 'Standing order',
    accountId: 'bank',
    frequency: 'monthly',
    nextDate: '2026-08-15',
  }
  expect(
    await run('manage-recurring-transaction', {
      ...input,
      type: 'expense',
      category: 'shared-income',
    })
  ).toMatchObject({ success: false, message: expect.stringContaining('Category direction') })
  const created = await run('manage-recurring-transaction', {
    ...input,
    type: 'expense',
    category: 'Shared name',
  })
  expect(created).toMatchObject({ success: true })
  const ruleId = created.rule.id
  expect(query('SELECT category_id FROM recurring_rules WHERE id = $1', [ruleId])).toEqual([
    { category_id: 'shared-expense' },
  ])
  expect(
    await run('manage-recurring-transaction', { action: 'update', ruleId, type: 'income' })
  ).toMatchObject({ success: false, message: expect.stringContaining('Category direction') })
  expect(
    await run('manage-recurring-transaction', {
      action: 'update',
      ruleId,
      type: 'income',
      category: 'Shared name',
    })
  ).toMatchObject({ success: true })
  expect(query('SELECT type, category_id FROM recurring_rules WHERE id = $1', [ruleId])).toEqual([
    { type: 'income', category_id: 'shared-income' },
  ])
})

it('accepts exact cleanup category IDs but refuses income categories for a cleanup expense', async () => {
  const input = {
    fromAccount: 'bank',
    cardAccount: 'card',
    amount: 9,
    mode: 'cleanup-expense',
    dryRun: true,
  }
  expect(await run('record-card-payment', { ...input, category: 'fixture-food' })).toMatchObject({
    success: true,
    dryRun: true,
  })
  expect(await run('record-card-payment', { ...input, category: 'shared-income' })).toMatchObject({
    success: false,
    message: expect.stringContaining('Category direction'),
  })
})

it('finds Unicode tags by normalized key or label across cursor pages', async () => {
  execute(
    `INSERT INTO transactions (id, account_id, type, amount, currency, description, date, tags) VALUES
    ('unicode-old', 'bank', 'expense', 100, 'USD', 'Old', '2026-05-20', $1),
    ('unicode-other', 'bank', 'expense', 100, 'USD', 'Other', '2026-05-21', $2),
    ('unicode-new', 'bank', 'expense', 100, 'USD', 'New', '2026-05-22', $3)`,
    ['["École   d’été"]', '["campus"]', '[{"key":"École d’été","label":"Summer campus"}]']
  )

  expect(await run('list-tags')).toMatchObject({
    tags: expect.arrayContaining([
      { key: 'école d’été', label: 'Summer campus', count: 2, lastUsedDate: '2026-05-22' },
    ]),
  })
  const first = await run('query-transactions', { tag: 'ÉCOLE  D’ÉTÉ', limit: 1 })
  expect(first).toMatchObject({
    success: true,
    totalMatched: 2,
    hasMore: true,
    transactions: [{ id: 'unicode-new' }],
  })
  expect(
    await run('query-transactions', { tag: 'école d’été', limit: 1, cursor: first.nextCursor })
  ).toMatchObject({
    success: true,
    totalMatched: 2,
    hasMore: false,
    transactions: [{ id: 'unicode-old' }],
  })
  expect(await run('query-transactions', { tag: 'Summer  campus' })).toMatchObject({
    totalMatched: 1,
    transactions: [{ id: 'unicode-new' }],
  })
})

it('keeps historical tag keys through unrelated tag edits', async () => {
  execute("UPDATE transactions SET tags = $1 WHERE id = 'purchase'", [JSON.stringify([projectTag])])
  expect(await run('tag-transaction', { transactionId: 'purchase', tag: 'work' })).toMatchObject({
    success: true,
    transaction: { tagDetails: [projectTag, { key: 'work', label: 'work' }] },
  })
  expect(await run('untag-transaction', { transactionId: 'purchase', tag: 'work' })).toMatchObject({
    success: true,
    transaction: { tagDetails: [projectTag] },
  })
  expect(await run('query-transactions', { tag: 'client-34' })).toMatchObject({
    totalMatched: 1,
    transactions: [{ id: 'purchase', tagDetails: [projectTag] }],
  })
})

it('restores the original tag key when undoing deletion', async () => {
  const originalTag = { key: 'old-key', label: 'Old label' }
  execute(
    `INSERT INTO transactions (id, account_id, type, amount, currency, description, date, tags)
    VALUES ('tagged-deletion', 'bank', 'expense', 100, 'USD', 'To restore', '2026-05-22', $1)`,
    [JSON.stringify([originalTag])]
  )
  const transactionId = 'tagged-deletion'
  expect(await run('delete-transaction', { transactionId, apply: true })).toMatchObject({
    success: true,
  })
  expect(await run('undo', { transactionId, apply: true })).toMatchObject({ success: true })
  expect(await run('query-transactions', { tag: 'old-key' })).toMatchObject({
    totalMatched: 1,
    transactions: [{ id: transactionId, tagDetails: [originalTag] }],
  })
})

it('preserves tag edits on both matched rows when unmatching, but still refuses changed provenance', async () => {
  const { transaction: debit } = await run('add-transaction', {
    ...expense,
    accountId: 'bank',
    description: 'Move debit',
  })
  const { transaction: credit } = await run('add-transaction', {
    ...expense,
    type: 'income',
    accountId: 'card',
    description: 'Move credit',
  })
  const sourceTransactionId = debit.id
  const mirrorTransactionId = credit.id
  await run('tag-transaction', { transactionId: mirrorTransactionId, tag: 'Keep until matched' })
  expect(
    await run('match-transfer-transactions', {
      sourceTransactionId,
      mirrorTransactionId,
      apply: true,
    })
  ).toMatchObject({ success: true })
  expect(
    await run('tag-transaction', { transactionId: sourceTransactionId, tag: 'Receipt' })
  ).toMatchObject({ success: true, changed: true })
  expect(
    await run('untag-transaction', {
      transactionId: mirrorTransactionId,
      tag: 'Keep until matched',
    })
  ).toMatchObject({ success: true, changed: true })

  execute('UPDATE transactions SET date = $1 WHERE id = $2', ['2026-05-16', sourceTransactionId])
  expect(
    await run('unmatch-transfer-transactions', { sourceTransactionId, apply: true })
  ).toMatchObject({ success: false, reason: 'changed_match_provenance' })
  execute('UPDATE transactions SET date = $1 WHERE id = $2', [expense.date, sourceTransactionId])

  const expected = {
    source: { id: sourceTransactionId, type: 'expense', tags: ['Receipt'] },
    mirror: { id: mirrorTransactionId, type: 'income', tags: [] },
  }
  expect(await run('unmatch-transfer-transactions', { sourceTransactionId })).toMatchObject({
    success: true,
    dryRun: true,
    wouldUnmatch: expected,
  })
  expect(
    await run('unmatch-transfer-transactions', { sourceTransactionId, apply: true })
  ).toMatchObject({
    success: true,
    unmatched: expected,
  })
  expect(await run('query-transactions', { tag: 'receipt' })).toMatchObject({
    totalMatched: 1,
    transactions: [{ id: sourceTransactionId, type: 'expense' }],
  })
})

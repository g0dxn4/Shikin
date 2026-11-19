// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'
import { parseToolInput } from './tool-input.js'
import type { ToolDefinition } from './tools/shared.js'
import { addTransaction, deleteTransaction, updateTransaction } from './tools/transactions.js'
// @ts-expect-error CLI tsconfig has no '@' alias; Vitest resolves it.
import { useTransactionStore } from '@/stores/transaction-store'

const { cliDb, appDb } = vi.hoisted(() => ({
  cliDb: { query: vi.fn(), execute: vi.fn(), transaction: vi.fn() },
  appDb: { query: vi.fn(), execute: vi.fn(), withTransaction: vi.fn() },
}))
vi.mock('./database.js', () => cliDb)
vi.mock('@/lib/database', () => appDb)
vi.mock('@/stores/account-store', () => ({
  useAccountStore: { getState: () => ({ fetch: async () => {} }) },
}))
vi.mock('@/lib/auto-categorize', () => ({ learnFromTransaction: async () => {} }))

let db: Database.Database
let ledgerTemplate: Buffer

beforeAll(() => {
  const ledger = new Database(':memory:')
  try {
    runHostedTestMigrations(ledger)
    ledger.exec(`
      INSERT INTO accounts (id, name, type, currency, balance, is_archived) VALUES
        ('source', 'Source', 'checking', 'USD', 10000, 0),
        ('destination', 'Destination', 'checking', 'USD', 2500, 0),
        ('other-source', 'Other source', 'checking', 'USD', 4000, 0),
        ('other-destination', 'Other destination', 'checking', 'USD', 7000, 0),
        ('euros', 'Euros', 'checking', 'EUR', 300, 0),
        ('archived', 'Archived', 'checking', 'USD', 400, 1)
    `)
    ledgerTemplate = ledger.serialize()
  } finally {
    ledger.close()
  }
})

function query(sql: string, params: unknown[] = []) {
  return db.prepare(sql).all(...params)
}

function execute(sql: string, params: unknown[] = []) {
  return { rowsAffected: db.prepare(sql).run(...params).changes }
}

beforeEach(() => {
  db = new Database(ledgerTemplate)
  cliDb.query
    .mockReset()
    .mockImplementation((sql, params) => query(sql.replace(/\$\d+/g, '?'), params))
  cliDb.execute
    .mockReset()
    .mockImplementation((sql, params) => execute(sql.replace(/\$\d+/g, '?'), params))
  cliDb.transaction
    .mockReset()
    .mockImplementation((fn: () => unknown) => db.transaction(fn).immediate())
  appDb.query.mockReset().mockImplementation(async (sql, params) => query(sql, params))
  appDb.execute.mockReset().mockImplementation(async (sql, params) => execute(sql, params))
  appDb.withTransaction
    .mockReset()
    .mockImplementation(async (fn: (tx: typeof appDb) => Promise<unknown>) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = await fn(appDb)
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
})
afterEach(() => {
  if (db?.open) db.close()
})

type Client = 'cli' | 'app'
type Transfer = {
  accountId: string
  transferToAccountId: string | null
  amountCentavos: number
  date: string
  status: 'pending' | 'posted'
}
type CliWrite = { success: boolean; message: string }

const original: Transfer = {
  accountId: 'source',
  transferToAccountId: 'destination',
  amountCentavos: 1375,
  date: '2026-02-01',
  status: 'posted',
}
const dateEdit = { date: '2026-02-05' }
const openingBalances = {
  source: 10000,
  destination: 2500,
  'other-source': 4000,
  'other-destination': 7000,
  euros: 300,
  archived: 400,
}
const postedBalances = { ...openingBalances, source: 8625, destination: 3875 }

async function runCli(tool: ToolDefinition, input: Record<string, unknown>): Promise<CliWrite> {
  return tool.execute(parseToolInput(tool.schema, input))
}

const appFields = { currency: 'USD' as const, categoryId: null, notes: null }

function transferInput({ amountCentavos, ...fields }: Transfer) {
  return {
    ...fields,
    type: 'transfer' as const,
    amount: amountCentavos / 100,
    description: 'Savings transfer',
  }
}

function createTransfer(client: Client, transfer: Transfer) {
  const input = transferInput(transfer)
  if (client === 'cli') {
    return runCli(addTransaction, {
      ...input,
      transferToAccountId: input.transferToAccountId ?? undefined,
    })
  }
  return useTransactionStore.getState().add({ ...input, ...appFields }, { skipRefresh: true })
}

function editTransfer(
  client: Client,
  transactionId: string,
  current: Transfer,
  patch: Partial<Transfer>
) {
  if (client === 'cli') {
    const { amountCentavos, ...fields } = patch
    return runCli(updateTransaction, {
      ...fields,
      transactionId,
      amount: amountCentavos === undefined ? undefined : amountCentavos / 100,
    })
  }
  return useTransactionStore
    .getState()
    .update(transactionId, { ...transferInput({ ...current, ...patch }), ...appFields })
}

function removeTransfer(client: Client, transactionId: string) {
  return client === 'cli'
    ? runCli(deleteTransaction, { transactionId, apply: true })
    : useTransactionStore.getState().remove(transactionId)
}

async function expectApplied(client: Client, operation: Promise<CliWrite | void>) {
  const result = await operation
  if (client === 'cli') expect(result).toMatchObject({ success: true })
}

async function expectRefusedWithoutWrites(
  client: Client,
  operation: () => Promise<CliWrite | void>,
  message: RegExp
) {
  const before = db.serialize()
  if (client === 'cli') {
    expect(await operation()).toMatchObject({
      success: false,
      message: expect.stringMatching(message),
    })
  } else {
    await expect(operation()).rejects.toThrow(message)
  }
  expect(db.serialize().equals(before)).toBe(true)
}

function onlyTransferId() {
  const ids = db.prepare<[], string>('SELECT id FROM transactions').pluck().all()
  expect(ids).toHaveLength(1)
  return ids[0]
}

function state() {
  return {
    balances: Object.fromEntries(
      db
        .prepare<[], { id: string; balance: number }>('SELECT id, balance FROM accounts')
        .all()
        .map(({ id, balance }) => [id, balance])
    ),
    rows: db
      .prepare(
        `SELECT type, amount, account_id, transfer_to_account_id, date, status, currency
         FROM transactions
         ORDER BY date, account_id, transfer_to_account_id, amount, status, currency, type`
      )
      .all(),
  }
}

function transferRow(transfer: Transfer, currency = 'USD') {
  return {
    type: 'transfer',
    amount: transfer.amountCentavos,
    account_id: transfer.accountId,
    transfer_to_account_id: transfer.transferToAccountId,
    date: transfer.date,
    status: transfer.status,
    currency,
  }
}

function expectTransfer(transfer: Transfer, balances: typeof openingBalances, currency = 'USD') {
  expect(state()).toEqual({ balances, rows: [transferRow(transfer, currency)] })
}

async function postOriginal(client: Client) {
  await expectApplied(client, createTransfer(client, original))
  return onlyTransferId()
}

describe.each(['cli', 'app'] as const)('%s plain transfers', (client) => {
  it('debits the source, credits the destination, and persists one transfer row', async () => {
    await postOriginal(client)
    expectTransfer(original, postedBalances)
  })

  it.each([
    {
      field: 'amount',
      patch: { amountCentavos: 2099 },
      balances: { ...openingBalances, source: 7901, destination: 4599 },
    },
    {
      field: 'source',
      patch: { accountId: 'other-source' },
      balances: { ...openingBalances, 'other-source': 2625, destination: 3875 },
    },
    {
      field: 'destination',
      patch: { transferToAccountId: 'other-destination' },
      balances: { ...openingBalances, source: 8625, 'other-destination': 8375 },
    },
    {
      field: 'date only',
      patch: dateEdit,
      balances: postedBalances,
    },
  ])('edits $field and keeps both account balances correct', async ({ patch, balances }) => {
    const id = await postOriginal(client)
    expect(state().balances).toEqual(postedBalances)
    await expectApplied(client, editTransfer(client, id, original, patch))
    expectTransfer({ ...original, ...patch }, balances)
    expect(onlyTransferId()).toBe(id)
  })

  it('restores both opening balances when deleting a posted transfer', async () => {
    const id = await postOriginal(client)
    expect(state().balances).toEqual(postedBalances)
    await expectApplied(client, removeTransfer(client, id))
    expect(state()).toEqual({ balances: openingBalances, rows: [] })
  })

  it('stores pending transfers without posting either leg until the status becomes posted', async () => {
    const pending = { ...original, status: 'pending' } satisfies Transfer
    await expectApplied(client, createTransfer(client, pending))
    const id = onlyTransferId()
    expectTransfer(pending, openingBalances)
    await expectApplied(client, editTransfer(client, id, pending, { status: 'posted' }))
    expectTransfer(original, postedBalances)
    await expectApplied(client, editTransfer(client, id, original, { status: 'pending' }))
    expectTransfer(pending, openingBalances)
    await expectApplied(client, removeTransfer(client, id))
    expect(state()).toEqual({ balances: openingBalances, rows: [] })
  })

  it.each([
    {
      name: 'the same account',
      patch: { transferToAccountId: 'source' },
      message: /different from the source account/,
    },
    {
      name: 'different currencies',
      patch: { transferToAccountId: 'euros' },
      message: /cross-currency transfers are not supported/i,
    },
    {
      name: 'an archived source',
      patch: { accountId: 'archived' },
      message: /account .* is archived/i,
    },
    {
      name: 'an archived destination',
      patch: { transferToAccountId: 'archived' },
      message: /transfer destination account .* is archived/i,
    },
    {
      name: 'a missing destination account',
      patch: { transferToAccountId: 'missing' },
      message: /transfer destination account missing not found/i,
    },
  ])(
    'refuses $name on create and edit without changing any SQLite bytes',
    async ({ patch, message }) => {
      await expectRefusedWithoutWrites(
        client,
        () => createTransfer(client, { ...original, ...patch }),
        message
      )
      const id = await postOriginal(client)
      await expectRefusedWithoutWrites(client, () => editTransfer(client, id, original, patch), message)
    }
  )

  it('refuses a transfer with no destination specified without changing any SQLite bytes', async () => {
    await expectRefusedWithoutWrites(
      client,
      () => createTransfer(client, { ...original, transferToAccountId: null }),
      /(?:transfer destination account|transferToAccountId) is required/i
    )
  })

  it('treats a destination currency of usd as equivalent to a source currency of USD', async () => {
    db.exec("UPDATE accounts SET currency = 'usd' WHERE id = 'destination'")
    await postOriginal(client)
    expectTransfer(original, postedBalances)
  })

  it('differs today: CLI preserves a lowercase source currency and the app stores USD', async () => {
    db.exec("UPDATE accounts SET currency = 'usd' WHERE id = 'source'")
    const id = await postOriginal(client)
    const currency = client === 'cli' ? 'usd' : 'USD'
    expectTransfer(original, postedBalances, currency)

    db.prepare("UPDATE transactions SET currency = 'usd' WHERE id = ?").run(id)
    await expectApplied(client, editTransfer(client, id, original, dateEdit))
    expectTransfer({ ...original, ...dateEdit }, postedBalances, currency)
  })

  it('differs today: CLI refuses exact duplicates and the app records both transfers', async () => {
    await postOriginal(client)
    if (client === 'cli') {
      await expectRefusedWithoutWrites(
        client,
        () => createTransfer(client, original),
        /exact duplicate transaction/i
      )
    } else {
      await createTransfer(client, original)
      expect(state()).toEqual({
        balances: { ...openingBalances, source: 7250, destination: 5250 },
        rows: [transferRow(original), transferRow(original)],
      })
    }
  })

  it('differs today: only CLI allows a date edit after the original source is archived', async () => {
    const id = await postOriginal(client)
    db.exec("UPDATE accounts SET is_archived = 1 WHERE id = 'source'")
    if (client === 'cli') {
      await expectApplied(client, editTransfer(client, id, original, dateEdit))
      expectTransfer({ ...original, ...dateEdit }, postedBalances)
    } else {
      await expectRefusedWithoutWrites(
        client,
        () => editTransfer(client, id, original, dateEdit),
        /is archived/
      )
    }
  })

  it('differs today: only the app reverses an archived original leg on a source move', async () => {
    const id = await postOriginal(client)
    db.exec("UPDATE accounts SET is_archived = 1 WHERE id = 'source'")
    const patch = { accountId: 'other-source' }
    if (client === 'cli') {
      await expectRefusedWithoutWrites(
        client,
        () => editTransfer(client, id, original, patch),
        /cannot mutate balances for archived account/i
      )
    } else {
      await editTransfer(client, id, original, patch)
      expectTransfer(
        { ...original, ...patch },
        { ...openingBalances, 'other-source': 2625, destination: 3875 }
      )
    }
  })

  it('differs today: only the app deletes a posted transfer with an archived leg', async () => {
    const id = await postOriginal(client)
    db.exec("UPDATE accounts SET is_archived = 1 WHERE id = 'destination'")
    if (client === 'cli') {
      await expectRefusedWithoutWrites(
        client,
        () => removeTransfer(client, id),
        /cannot mutate balances for archived account/i
      )
    } else {
      await removeTransfer(client, id)
      expect(state()).toEqual({ balances: openingBalances, rows: [] })
    }
  })

  it('differs today: only CLI revalidates a legacy recurring link on an amount edit', async () => {
    const id = await postOriginal(client)
    db.exec(`
      INSERT INTO recurring_rules (id, description, amount, type, frequency, next_date, account_id, currency)
      VALUES ('legacy-rule', 'Old rule', 1375, 'expense', 'monthly', '2026-03-01', 'other-source', 'USD')
    `)
    db.prepare("UPDATE transactions SET recurring_rule_id = 'legacy-rule' WHERE id = ?").run(id)
    const patch = { amountCentavos: 2099 }
    if (client === 'cli') {
      await expectRefusedWithoutWrites(
        client,
        () => editTransfer(client, id, original, patch),
        /belongs to account other-source, not source/
      )
    } else {
      await editTransfer(client, id, original, patch)
      expectTransfer(
        { ...original, ...patch },
        { ...openingBalances, source: 7901, destination: 4599 }
      )
      expect(
        db.prepare('SELECT recurring_rule_id FROM transactions WHERE id = ?').pluck().get(id)
      ).toBe('legacy-rule')
    }
  })

  it('differs today: CLI validates calendar dates and the app store accepts an impossible date', async () => {
    const id = await postOriginal(client)
    const patch = { date: '2026-02-30' }
    if (client === 'cli') {
      const before = db.serialize()
      await expect(editTransfer(client, id, original, patch)).rejects.toThrow(/real calendar date/)
      expect(db.serialize().equals(before)).toBe(true)
    } else {
      await editTransfer(client, id, original, patch)
      expectTransfer({ ...original, ...patch }, postedBalances)
    }
  })

  it('differs today: CLI caps amounts at one billion major units and the app store does not', async () => {
    const id = await postOriginal(client)
    const patch = { amountCentavos: 100_000_000_001 }
    if (client === 'cli') {
      const before = db.serialize()
      await expect(editTransfer(client, id, original, patch)).rejects.toThrow(/less than or equal to 1000000000/)
      expect(db.serialize().equals(before)).toBe(true)
    } else {
      await editTransfer(client, id, original, patch)
      expectTransfer(
        { ...original, ...patch },
        { ...openingBalances, source: -99_999_990_001, destination: 100_000_002_501 }
      )
    }
  })

  it('differs today: date-only edits touch account timestamps in the app but not the CLI', async () => {
    const id = await postOriginal(client)
    const old = '2000-01-01T00:00:00.000Z'
    db.prepare('UPDATE accounts SET updated_at = ?').run(old)
    await expectApplied(client, editTransfer(client, id, original, dateEdit))
    expect(state().balances).toEqual(postedBalances)
    const touched = db
      .prepare('SELECT id FROM accounts WHERE updated_at <> ? ORDER BY id')
      .pluck()
      .all(old)
    expect(touched).toEqual(client === 'cli' ? [] : ['destination', 'source'])
  })

  it('differs today: only CLI audits creates and deletes of plain transfers', async () => {
    const id = await postOriginal(client)
    await expectApplied(client, editTransfer(client, id, original, dateEdit))
    await expectApplied(client, removeTransfer(client, id))
    const actions = db
      .prepare(
        "SELECT action FROM audit_log WHERE entity = 'transaction' AND entity_id = ? ORDER BY action"
      )
      .pluck()
      .all(id)
    expect(actions).toEqual(client === 'cli' ? ['create', 'delete', 'update'] : ['update'])
  })
})

async function runTransferScript(client: Client) {
  const id = await postOriginal(client)
  const checkpoints = [state()]
  let current = original
  for (const patch of [
    { amountCentavos: 2099 },
    { accountId: 'other-source' },
    { transferToAccountId: 'other-destination' },
    dateEdit,
  ]) {
    await expectApplied(client, editTransfer(client, id, current, patch))
    current = { ...current, ...patch }
    checkpoints.push(state())
  }
  await expectApplied(
    client,
    createTransfer(client, { ...original, status: 'pending', date: '2026-02-12' })
  )
  checkpoints.push(state())
  await expectApplied(client, removeTransfer(client, id))
  checkpoints.push(state())
  return checkpoints
}

it('keeps CLI and app transfer rows and account balances identical at every scripted step', async () => {
  const cli = await runTransferScript('cli')
  db.close()
  db = new Database(ledgerTemplate)
  expect(await runTransferScript('app')).toEqual(cli)
})

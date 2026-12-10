// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createCashflowBucketsTestHarness,
  insertAccount,
  insertTransaction,
  readAllocations,
  readAudit,
  readBuckets,
  readLedger,
  type CashflowBucketsTestHarness,
} from './cashflow-buckets.sqlite-test-helper.js'
import { cashflowBucketTools } from './cashflow-buckets.js'

const current = vi.hoisted(() => ({ harness: null as CashflowBucketsTestHarness | null, id: 0 }))
vi.mock('../database.js', () => ({
  query: (sql: string, params?: unknown[]) => current.harness!.query(sql, params),
  execute: (sql: string, params?: unknown[]) => current.harness!.execute(sql, params),
  transaction: <T>(fn: () => T) => current.harness!.transaction(fn),
}))
vi.mock('../ulid.js', () => ({ generateId: () => `generated-${++current.id}` }))

const allocate = cashflowBucketTools.find((tool) => tool.name === 'allocate-income')!
const db = () => current.harness!.db
const revision = () => db().prepare('SELECT data_revision FROM app_data_state').pluck().get()
const request = (input: Record<string, unknown> = {}) =>
  allocate.execute(
    allocate.schema.parse({
      bucketId: 'rent',
      transactionId: 'paycheck',
      allocationDate: '2026-05-03',
      amount: 50,
      ...input,
    })
  )

const refusal = {
  success: false,
  reason: 'source_transaction_overallocated',
  message: 'Source transaction paycheck has 50.00 USD remaining to allocate.',
  remainingAmount: 50,
}

beforeEach(() => {
  current.id = 0
  current.harness = createCashflowBucketsTestHarness()
  insertAccount(db(), { id: 'checking', name: 'Checking', balance: 50000 })
  insertTransaction(db(), {
    id: 'paycheck',
    accountId: 'checking',
    amount: 20000,
    description: 'Paycheck',
  })
  db().exec(`
    INSERT INTO cashflow_buckets (id, name, balance, created_at, updated_at)
      VALUES ('rent', 'Rent', 15000, '2026-05-01T12:00:00.000Z', '2026-05-02T12:00:00.000Z');
    INSERT INTO cashflow_bucket_allocations
      (id, bucket_id, transaction_id, amount, allocation_date, created_at)
      VALUES ('prior', 'rent', 'paycheck', 15000, '2026-05-02', '2026-05-02T12:00:00.000Z');
  `)
})

afterEach(() => {
  current.harness?.close()
  current.harness = null
})

describe('allocate-income source funding', () => {
  it('previews and saves the exact remainder without changing the ledger', async () => {
    const before = {
      id: 'rent',
      name: 'Rent',
      description: null,
      targetAmount: null,
      targetAmountCentavos: null,
      balance: 150,
      balanceCentavos: 15000,
      currency: 'USD',
      sortOrder: 0,
      isActive: true,
      createdAt: '2026-05-01T12:00:00.000Z',
      updatedAt: '2026-05-02T12:00:00.000Z',
    }
    const after = { ...before, balance: 200, balanceCentavos: 20000 }
    const allocation = {
      id: 'generated-1',
      bucketId: 'rent',
      transactionId: 'paycheck',
      amount: 50,
      amountCentavos: 5000,
      currency: 'USD',
      allocationDate: '2026-05-03',
      source: 'income-transaction',
      note: 'May rent',
      reversesAllocationId: null,
      replacesAllocationId: null,
      createdAt: null,
    }
    const originalRevision = revision()
    const originalLedger = readLedger(db())
    const originalAllocations = readAllocations(db())
    const originalBuckets = readBuckets(db())
    expect(await request({ dryRun: true, note: 'May rent' })).toEqual({
      success: true,
      action: 'allocated',
      dryRun: true,
      matchedBy: 'bucketId',
      wouldAllocate: {
        allocation,
        bucketBefore: before,
        bucketAfter: after,
        sourceTransaction: {
          id: 'paycheck',
          description: 'Paycheck',
          amount: 200,
          currency: 'USD',
        },
        sourceAccount: null,
      },
      message: 'Dry run: 50.00 USD would be allocated to "Rent".',
    })
    expect(await request({ amount: 50.01 })).toEqual(refusal)
    expect(readAllocations(db())).toEqual(originalAllocations)
    expect(readBuckets(db())).toEqual(originalBuckets)
    expect(readAudit(db())).toEqual([])
    expect(revision()).toBe(originalRevision)

    const saved = { ...allocation, id: 'generated-2' }
    expect(await request({ note: 'May rent' })).toEqual({
      success: true,
      action: 'allocated',
      matchedBy: 'bucketId',
      allocation: saved,
      bucket: after,
      sourceAccount: null,
      message: 'Allocated 50.00 USD to "Rent".',
    })
    expect(readAllocations(db())).toEqual([
      ...originalAllocations,
      {
        id: 'generated-2',
        bucket_id: 'rent',
        transaction_id: 'paycheck',
        amount: 5000,
        currency: 'USD',
        allocation_date: '2026-05-03',
        source: 'income-transaction',
        note: 'May rent',
        reverses_allocation_id: null,
        replaces_allocation_id: null,
      },
    ])
    expect(readBuckets(db())).toEqual([{ ...(originalBuckets[0] as object), balance: 20000 }])
    expect(readAudit(db())).toEqual([
      {
        entity: 'cashflow_bucket_allocation',
        entity_id: 'generated-2',
        action: 'allocate',
        before_json: JSON.stringify({ bucket: before }),
        after_json: JSON.stringify({ bucket: after, allocation: saved }),
        source: 'income-transaction',
        note: 'May rent',
      },
    ])
    expect(readLedger(db())).toEqual(originalLedger)
    expect(revision()).toBe(Number(originalRevision) + 2)
  })

  it('preserves precedence when currency, funding and bucket balance can all fail', async () => {
    db().exec('UPDATE cashflow_buckets SET balance = 9007199254740991')
    const originalRevision = revision()
    expect(await request({ amount: 50.01, currency: 'EUR', dryRun: true })).toEqual({
      success: false,
      reason: 'bucket_currency_mismatch',
      message: 'Allocation currency EUR does not match bucket currency USD.',
    })
    expect(await request({ amount: 50.01, dryRun: true })).toEqual(refusal)
    expect(await request({ dryRun: true })).toEqual({
      success: false,
      reason: 'unsafe_amount',
      message: 'Cashflow bucket "Rent" balance exceeds the safe integer range.',
    })
    db().exec('UPDATE cashflow_bucket_allocations SET amount = 9007199254740991')
    expect(await request({ dryRun: true })).toEqual({
      success: false,
      reason: 'unsafe_amount',
      message: 'Source transaction paycheck allocated total exceeds the safe integer range.',
    })
    expect(readAudit(db())).toEqual([])
    expect(revision()).toBe(Number(originalRevision) + 1)
  })

  it('refuses a funding change during apply without any allocation or audit writes', async () => {
    const originalAllocations = readAllocations(db())
    const originalBuckets = readBuckets(db())
    let revisionAfterChange: unknown
    current.harness!.onTransactionStart = () => {
      db().exec("UPDATE transactions SET amount = 16000 WHERE id = 'paycheck'")
      revisionAfterChange = revision()
    }
    expect(await request()).toEqual({
      success: false,
      reason: 'source_transaction_overallocated',
      message: 'Source transaction paycheck has 10.00 USD remaining to allocate.',
      remainingAmount: 10,
    })
    expect(readAllocations(db())).toEqual(originalAllocations)
    expect(readBuckets(db())).toEqual(originalBuckets)
    expect(readAudit(db())).toEqual([])
    expect(revision()).toBe(revisionAfterChange)
  })
})

import { expect, it } from 'vitest'
import { calculateSignedLedgerDeltas } from './ledger.js'
import { projectDatedLedger, type DatedLedgerRow } from './reconciliation.js'

const accounts = ['checking', 'cash', 'savings']
const cutoff = '2028-02-29'

// Each seed replays one history independently of the others.
function generator(seed: number) {
  let state = seed
  return (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * limit)
  }
}

function replacement(id: string, random: ReturnType<typeof generator>): DatedLedgerRow {
  const source = random(accounts.length)
  const type = (['income', 'expense', 'transfer'] as const)[random(3)]!
  const destination =
    type === 'transfer'
      ? accounts[(source + 1 + random(accounts.length - 1)) % accounts.length]!
      : null
  return {
    id,
    date: ['2028-02-28', cutoff, '2028-03-01'][random(3)]!,
    type,
    amount: [1, 99, 100_000_000_000, 1 + random(500_000)][random(4)]!,
    currency: 'MXN',
    account_id: accounts[source]!,
    transfer_to_account_id: destination,
    matched_transaction_id: null,
    status: ['posted', 'cleared', 'pending'][random(4)] ?? null,
    ledger_treatment: random(5) === 0 ? 'staged_no_balance_impact' : 'normal',
    transaction_kind: 'standard',
    reporting_treatment: random(4) === 0 ? 'exclude_from_cashflow' : 'normal',
    is_archived: random(8) === 0 ? 1 : 0,
    source_account_id: accounts[source]!,
    source_account_mode: 'transactional',
    source_currency: 'MXN',
    destination_account_id: destination,
    destination_account_mode: destination ? 'transactional' : null,
    destination_currency: destination ? 'MXN' : null,
  }
}

// Recount inflows and outflows from the surviving rows. No delta, reversal or status helpers.
function recount(rows: DatedLedgerRow[], through?: string) {
  return accounts.map((account) => {
    let receipts = 0
    let payments = 0
    for (const row of rows) {
      if (through && row.date > through) continue
      if (row.is_archived || row.status === 'pending' || row.ledger_treatment !== 'normal') continue
      if (row.transfer_to_account_id === account) receipts += row.amount
      if (row.account_id !== account) continue
      if (row.type === 'income') receipts += row.amount
      else payments += row.amount
    }
    return receipts - payments
  })
}

function apply(balances: Map<string, number>, row: DatedLedgerRow, sign: 1 | -1) {
  const account = (accountId: string) => ({
    accountId,
    currency: row.currency,
    accountMode: 'transactional' as const,
  })
  const result = calculateSignedLedgerDeltas({
    account: account(row.account_id),
    transferToAccount: row.transfer_to_account_id ? account(row.transfer_to_account_id) : null,
    currency: row.currency,
    amountCentavos: row.amount,
    type: row.type,
    status: row.status,
    ledgerTreatment: row.ledger_treatment ?? null,
    isArchived: row.is_archived,
  })
  for (const { accountId, deltaCentavos } of result.deltas) {
    balances.set(accountId, balances.get(accountId)! + sign * deltaCentavos)
  }
}

it('matches surviving ledger rows after every create, edit and delete in 2,000 histories', () => {
  for (let seed = 1; seed <= 2_000; seed++) {
    const random = generator(seed)
    const current = new Map<string, DatedLedgerRow>()
    const balances = new Map(accounts.map((id) => [id, 0]))
    const actual: number[][] = []
    const expected: number[][] = []

    function change(id: string, next: DatedLedgerRow | null) {
      const previous = current.get(id)
      if (previous) apply(balances, previous, -1)
      if (next) {
        apply(balances, next, 1)
        current.set(id, next)
      } else current.delete(id)
      actual.push([...balances.values()])
      expected.push(recount([...current.values()]))
    }

    for (const id of ['a', 'b', 'c']) change(id, replacement(id, random))
    for (let step = 0; step < 8; step++) {
      const id = ['a', 'b', 'c'][random(3)]!
      const remove = step > 0 && current.has(id) && random(4) === 0
      change(id, remove ? null : replacement(id, random))
    }
    const rows = [...current.values()]
    expect(
      accounts.map((id) => projectDatedLedger(rows, id, cutoff)),
      `dated balances at seed ${seed}`
    ).toEqual(recount(rows, cutoff))

    for (const id of [...current.keys()]) change(id, null)
    expect(actual, `account balances by step at seed ${seed}`).toEqual(expected)
  }
})

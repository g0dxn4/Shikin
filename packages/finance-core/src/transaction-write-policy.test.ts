import { describe, expect, it } from 'vitest'
import {
  MAX_TRANSACTION_AMOUNT,
  TransactionWriteRefusalError,
  archivedBalanceMutationRefusal,
  checkTransactionWrite,
  isRealCalendarDate,
  splitPartsRefusal,
  type TransactionWriteFacts,
  type TransactionWriteRow,
} from './transaction-write-policy.js'

const row: TransactionWriteRow = {
  type: 'expense',
  amount: 1250,
  date: '2026-02-01',
  currency: 'USD',
  account_id: 'checking',
  transfer_to_account_id: null,
  status: 'posted',
  ledger_treatment: 'normal',
  category_id: 'food',
  subcategory_id: null,
  recurring_rule_id: null,
}

const openAccounts = new Map([
  ['checking', { name: 'Checking', isArchived: false }],
  ['savings', { name: 'Savings', isArchived: false }],
])

function facts(patch: Partial<TransactionWriteFacts> = {}): TransactionWriteFacts {
  return {
    before: row,
    after: row,
    hasSplits: false,
    recurringRule: null,
    balanceDeltas: new Map(),
    accounts: openAccounts,
    ...patch,
  }
}

const edit = (patch: Partial<TransactionWriteRow>, extra: Partial<TransactionWriteFacts> = {}) =>
  checkTransactionWrite(facts({ after: { ...row, ...patch }, ...extra }))

// The CLI's previous `isStrictIsoDate`, kept here as the oracle for the accepted set.
const ISO_DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/
function previousCliDateCheck(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

describe('isRealCalendarDate', () => {
  it.each(['2024-02-29', '2000-02-29', '2026-02-28', '2026-12-31', '2026-01-01', '0000-02-29'])(
    'accepts %s',
    (value) => expect(isRealCalendarDate(value)).toBe(true)
  )

  it.each([
    '2026-02-30',
    '2026-02-29',
    '1900-02-29',
    '2100-02-29',
    '2026-04-31',
    '2026-13-01',
    '2026-00-10',
    '2026-01-00',
    '2026-01-32',
    '2026-1-01',
    '2026-01-1',
    '26-01-01',
    '02026-01-01',
    '20260101',
    '2026/01/01',
    '2026-01-01T00:00:00Z',
    ' 2026-01-01',
    '2026-01-01 ',
    '',
    'not-a-date',
  ])('refuses %j', (value) => expect(isRealCalendarDate(value)).toBe(false))

  it('accepts exactly what the CLI accepted before', () => {
    const pad = (value: number, width: number) => String(value).padStart(width, '0')
    for (const year of [0, 4, 100, 400, 1900, 1999, 2000, 2023, 2024, 2100, 9999])
      for (let month = 0; month <= 13; month += 1)
        for (let day = 0; day <= 32; day += 1) {
          const value = `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`
          expect(isRealCalendarDate(value), value).toBe(previousCliDateCheck(value))
        }
  })
})

describe('checkTransactionWrite dates', () => {
  it('passes a leap day and refuses an impossible new date', () => {
    expect(edit({ date: '2024-02-29' })).toBeNull()
    expect(edit({ date: '2026-02-30' })).toEqual({
      success: false,
      reason: 'invalid_date',
      message: 'Date must be a real calendar date',
    })
    expect(
      checkTransactionWrite(facts({ before: null, after: { ...row, date: '2026-13-01' } }))
    ).toMatchObject({ reason: 'invalid_date' })
  })

  it('does not re-check an unchanged stored bad date and lets the row be deleted', () => {
    const stored = { ...row, date: '2026-02-30' }
    expect(
      checkTransactionWrite(facts({ before: stored, after: { ...stored, amount: 900 } }))
    ).toBeNull()
    expect(checkTransactionWrite(facts({ before: stored, after: null }))).toBeNull()
    expect(
      checkTransactionWrite(facts({ before: stored, after: { ...stored, date: '2026-02-28' } }))
    ).toBeNull()
  })
})

describe('checkTransactionWrite amounts', () => {
  it('accepts the inclusive bound', () => {
    expect(MAX_TRANSACTION_AMOUNT).toBe(1_000_000_000)
    expect(checkTransactionWrite(facts({ enteredAmount: 1_000_000_000 }))).toBeNull()
    expect(checkTransactionWrite(facts({ enteredAmount: 0.01 }))).toBeNull()
  })

  it.each([1_000_000_000.01, 1_000_000_000.004, 0, -0, -1, Number.NaN, Infinity, -Infinity])(
    'refuses %s',
    (enteredAmount) =>
      expect(checkTransactionWrite(facts({ enteredAmount }))).toEqual({
        success: false,
        reason: 'amount_out_of_range',
        message: 'Amount must be greater than 0 and less than or equal to 1000000000',
      })
  )

  it('does not re-check a stored over-limit amount the edit leaves alone', () => {
    const stored = { ...row, amount: 200_000_000_000 }
    expect(checkTransactionWrite(facts({ before: stored, after: { ...stored } }))).toBeNull()
    expect(
      checkTransactionWrite(facts({ before: stored, after: { ...stored, date: '2026-03-01' } }))
    ).toBeNull()
    expect(checkTransactionWrite(facts({ before: stored, after: null }))).toBeNull()
    expect(
      checkTransactionWrite(
        facts({ before: stored, after: { ...stored, amount: 100 }, enteredAmount: 1 })
      )
    ).toBeNull()
  })
})

describe('checkTransactionWrite split parents', () => {
  const split = (patch: Partial<TransactionWriteRow>) => edit(patch, { hasSplits: true })

  it('allows a date-only edit and a currency case-only difference', () => {
    expect(split({ date: '2026-03-15' })).toBeNull()
    expect(
      checkTransactionWrite(
        facts({
          hasSplits: true,
          before: { ...row, currency: 'usd' },
          after: { ...row, currency: ' USD ' },
        })
      )
    ).toBeNull()
  })

  it('treats a missing status or ledger treatment as the stored default', () => {
    expect(
      checkTransactionWrite(
        facts({
          hasSplits: true,
          before: { ...row, status: null, ledger_treatment: null },
          after: { ...row, status: 'posted', ledger_treatment: 'normal' },
        })
      )
    ).toBeNull()
  })

  it.each([
    { type: 'income' as const },
    { amount: 1251 },
    { currency: 'EUR' },
    { account_id: 'savings' },
    { transfer_to_account_id: 'savings' },
    { status: 'pending' },
    { ledger_treatment: 'staged_no_balance_impact' },
    { category_id: 'travel' },
    { category_id: null },
    { subcategory_id: 'groceries' },
  ])('refuses a change to %j', (patch) => {
    expect(split(patch)).toEqual({
      success: false,
      reason: 'split_financial_edit',
      message: 'Split transactions require their dedicated split workflow.',
    })
    expect(edit(patch)).toBeNull()
  })

  it('does not apply to creates or deletes', () => {
    expect(checkTransactionWrite(facts({ hasSplits: true, after: null }))).toBeNull()
    expect(checkTransactionWrite(facts({ hasSplits: true, before: null }))).toBeNull()
  })
})

describe('checkTransactionWrite recurring links', () => {
  const rule = { id: 'rule', account_id: 'checking', type: 'expense', currency: 'usd' }
  const linked = { ...row, recurring_rule_id: 'rule' }
  const check = (after: TransactionWriteRow, recurringRule: typeof rule | null = rule) =>
    checkTransactionWrite(facts({ before: linked, after, recurringRule }))

  it('passes a matching rule, comparing currencies case-insensitively', () => {
    expect(check(linked)).toBeNull()
  })

  it.each([
    [linked, null, 'Recurring rule rule not found.'],
    [
      linked,
      { ...rule, account_id: 'savings' },
      'Recurring rule rule belongs to account savings, not checking.',
    ],
    [
      { ...linked, type: 'income' },
      rule,
      'Recurring rule rule is for expense transactions, not income.',
    ],
    [
      linked,
      { ...rule, currency: ' ' },
      'Recurring rule rule has no stored currency. Repair or recreate it before linking transactions.',
    ],
    [
      { ...linked, currency: null },
      rule,
      'Transaction currency is unknown; cannot link recurring rule rule.',
    ],
    [{ ...linked, currency: 'EUR' }, rule, 'Recurring rule rule uses USD, not EUR.'],
  ] as const)('refuses %#', (after, recurringRule, message) => {
    expect(check(after, recurringRule)).toEqual({
      success: false,
      reason: 'recurring_rule_mismatch',
      message,
    })
  })

  it('checks a link even when the edit only changes the date, and ignores deletes', () => {
    const foreign = { ...rule, account_id: 'savings' }
    expect(check({ ...linked, date: '2026-03-01' }, foreign)).toMatchObject({
      reason: 'recurring_rule_mismatch',
    })
    expect(
      checkTransactionWrite(facts({ before: linked, after: null, recurringRule: null }))
    ).toBeNull()
  })
})

describe('checkTransactionWrite archived accounts', () => {
  const accounts = new Map([
    ['checking', { name: 'Checking', isArchived: true }],
    ['b-old', { name: 'Old B', isArchived: true }],
    ['savings', { name: 'Savings', isArchived: false }],
  ])

  it('passes a zero delta on an archived account', () => {
    expect(
      checkTransactionWrite(facts({ accounts, balanceDeltas: new Map([['checking', 0]]) }))
    ).toBeNull()
    expect(
      checkTransactionWrite(facts({ accounts, balanceDeltas: new Map([['savings', 50]]) }))
    ).toBeNull()
  })

  it('names one archived account', () => {
    expect(
      checkTransactionWrite(
        facts({ accounts, after: null, balanceDeltas: new Map([['checking', 1250]]) })
      )
    ).toEqual({
      success: false,
      reason: 'archived_account_balance_mutation',
      accountIds: ['checking'],
      message:
        'Cannot mutate balances for archived account Checking (checking). Unarchive affected accounts before editing or deleting balance-affecting transactions.',
    })
  })

  it('names several archived accounts sorted by id', () => {
    expect(
      archivedBalanceMutationRefusal(
        new Map([
          ['savings', 5],
          ['checking', -5],
          ['b-old', 5],
        ]),
        accounts
      )
    ).toEqual({
      success: false,
      reason: 'archived_account_balance_mutation',
      accountIds: ['b-old', 'checking'],
      message:
        'Cannot mutate balances for archived accounts Old B (b-old), Checking (checking). Unarchive affected accounts before editing or deleting balance-affecting transactions.',
    })
    expect(archivedBalanceMutationRefusal(new Map(), accounts)).toBeNull()
  })
})

describe('checkTransactionWrite order', () => {
  it('returns the first failing check', () => {
    const before = { ...row, recurring_rule_id: 'rule' }
    const all: TransactionWriteFacts = {
      before,
      after: { ...before, date: '2026-02-30', amount: 1 },
      enteredAmount: 0,
      hasSplits: true,
      recurringRule: null,
      balanceDeltas: new Map([['checking', 5]]),
      accounts: new Map([['checking', { name: 'Checking', isArchived: true }]]),
    }
    const reasons: string[] = []
    let current = all
    for (const fix of [
      (f: TransactionWriteFacts) => ({ ...f, after: { ...f.after!, date: '2026-02-28' } }),
      (f: TransactionWriteFacts) => ({ ...f, enteredAmount: 0.01 }),
      (f: TransactionWriteFacts) => ({ ...f, hasSplits: false }),
      (f: TransactionWriteFacts) => ({
        ...f,
        recurringRule: { id: 'rule', account_id: 'checking', type: 'expense', currency: 'USD' },
      }),
      (f: TransactionWriteFacts) => ({ ...f, balanceDeltas: new Map() }),
    ]) {
      reasons.push(checkTransactionWrite(current)?.reason ?? 'none')
      current = fix(current)
    }
    reasons.push(checkTransactionWrite(current)?.reason ?? 'none')
    expect(reasons).toEqual([
      'invalid_date',
      'amount_out_of_range',
      'split_financial_edit',
      'recurring_rule_mismatch',
      'archived_account_balance_mutation',
      'none',
    ])
  })
})

describe('split parts and refusal errors', () => {
  it('requires at least two split parts', () => {
    expect(splitPartsRefusal(2)).toBeNull()
    expect(splitPartsRefusal(1)).toEqual({
      success: false,
      reason: 'split_parts_minimum',
      message: 'A split needs at least two parts.',
    })
    expect(splitPartsRefusal(0)).toMatchObject({ reason: 'split_parts_minimum' })
  })

  it('carries the refusal reason, message and accounts on the thrown error', () => {
    const refusal = checkTransactionWrite(
      facts({
        after: null,
        balanceDeltas: new Map([['checking', 1]]),
        accounts: new Map([['checking', { name: 'Checking', isArchived: true }]]),
      })
    )!
    const error = new TransactionWriteRefusalError(refusal)
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('TransactionWriteRefusalError')
    expect(error.message).toBe(refusal.message)
    expect(error.reason).toBe('archived_account_balance_mutation')
    expect(error.accountIds).toEqual(['checking'])
    expect(new TransactionWriteRefusalError(splitPartsRefusal(1)!).accountIds).toEqual([])
  })
})

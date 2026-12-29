/**
 * The one write policy for ordinary transaction create, edit and delete, shared by the app and
 * the CLI. Pure: each adapter loads the facts inside its own write transaction and calls
 * `checkTransactionWrite` before its first write.
 *
 * Only new or changed values are checked, so rows already stored with an impossible date or an
 * over-limit amount stay correctable and deletable.
 */

/** Largest amount a person may enter, in major units, inclusive. */
export const MAX_TRANSACTION_AMOUNT = 1_000_000_000

const ISO_DATE_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

/** `YYYY-MM-DD` naming a day that exists in the proleptic Gregorian calendar. */
export function isRealCalendarDate(value: string): boolean {
  const match = ISO_DATE_PATTERN.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const lastDay = month === 2 && leap ? 29 : DAYS_IN_MONTH[month - 1]!
  return day >= 1 && day <= lastDay
}

type TransactionWriteRefusalReason =
  | 'invalid_date'
  | 'amount_out_of_range'
  | 'split_financial_edit'
  | 'split_parts_minimum'
  | 'recurring_rule_mismatch'
  | 'archived_account_balance_mutation'

export interface TransactionWriteRefusal {
  success: false
  reason: TransactionWriteRefusalReason
  message: string
  accountIds?: string[]
}

/** The app's thrown form of a refusal; the CLI returns the refusal object instead. */
export class TransactionWriteRefusalError extends Error {
  readonly reason: TransactionWriteRefusalReason
  readonly accountIds: string[]

  constructor(refusal: TransactionWriteRefusal) {
    super(refusal.message)
    this.name = 'TransactionWriteRefusalError'
    this.reason = refusal.reason
    this.accountIds = refusal.accountIds ?? []
  }
}

/** Stored transaction columns the policy reads; `amount` is in centavos. */
export interface TransactionWriteRow {
  type: string
  amount: number
  date: string
  currency: string | null
  account_id: string
  transfer_to_account_id: string | null
  status?: string | null | undefined
  ledger_treatment?: string | null | undefined
  category_id: string | null
  subcategory_id?: string | null | undefined
  recurring_rule_id?: string | null | undefined
}

export interface TransactionWriteFacts {
  /** Stored row; null for a create. */
  before: TransactionWriteRow | null
  /** Row as it will be stored; null for a delete. */
  after: TransactionWriteRow | null
  /** Amount as typed, in major units. Pass only on create or when the amount is re-entered. */
  enteredAmount?: number | undefined
  hasSplits: boolean
  /** Row for `after.recurring_rule_id`; null when it does not exist. */
  recurringRule: { id: string; account_id: string; type: string; currency: string | null } | null
  /** The adapter's own ledger math, in centavos per account. */
  balanceDeltas: ReadonlyMap<string, number>
  /** Must cover every account with a non-zero delta. */
  accounts: ReadonlyMap<string, { name: string | null; isArchived: boolean }>
}

function refusal(reason: TransactionWriteRefusalReason, message: string): TransactionWriteRefusal {
  return { success: false, reason, message }
}

function currencyKey(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

function splitFinancialFieldChanged(before: TransactionWriteRow, after: TransactionWriteRow) {
  return (
    before.type !== after.type ||
    before.amount !== after.amount ||
    currencyKey(before.currency) !== currencyKey(after.currency) ||
    before.account_id !== after.account_id ||
    (before.transfer_to_account_id ?? null) !== (after.transfer_to_account_id ?? null) ||
    (before.status ?? 'posted') !== (after.status ?? 'posted') ||
    (before.ledger_treatment ?? 'normal') !== (after.ledger_treatment ?? 'normal') ||
    (before.category_id ?? null) !== (after.category_id ?? null) ||
    (before.subcategory_id ?? null) !== (after.subcategory_id ?? null)
  )
}

export function recurringRuleRefusal(
  after: Pick<TransactionWriteRow, 'account_id' | 'type' | 'currency'>,
  ruleId: string,
  rule: TransactionWriteFacts['recurringRule']
): TransactionWriteRefusal | null {
  if (!rule) return refusal('recurring_rule_mismatch', `Recurring rule ${ruleId} not found.`)
  if (rule.account_id !== after.account_id)
    return refusal(
      'recurring_rule_mismatch',
      `Recurring rule ${ruleId} belongs to account ${rule.account_id}, not ${after.account_id}.`
    )
  if (rule.type !== after.type)
    return refusal(
      'recurring_rule_mismatch',
      `Recurring rule ${ruleId} is for ${rule.type} transactions, not ${after.type}.`
    )
  const ruleCurrency = currencyKey(rule.currency)
  const transactionCurrency = currencyKey(after.currency)
  if (!ruleCurrency)
    return refusal(
      'recurring_rule_mismatch',
      `Recurring rule ${ruleId} has no stored currency. Repair or recreate it before linking transactions.`
    )
  if (!transactionCurrency)
    return refusal(
      'recurring_rule_mismatch',
      `Transaction currency is unknown; cannot link recurring rule ${ruleId}.`
    )
  if (ruleCurrency !== transactionCurrency)
    return refusal(
      'recurring_rule_mismatch',
      `Recurring rule ${ruleId} uses ${ruleCurrency}, not ${transactionCurrency}.`
    )
  return null
}

/** Refuses any non-zero balance change on an archived account; ids are sorted. */
export function archivedBalanceMutationRefusal(
  balanceDeltas: ReadonlyMap<string, number>,
  accounts: TransactionWriteFacts['accounts']
): TransactionWriteRefusal | null {
  const archivedIds = [...balanceDeltas]
    .filter(([accountId, delta]) => delta !== 0 && accounts.get(accountId)?.isArchived === true)
    .map(([accountId]) => accountId)
    .sort()
  if (archivedIds.length === 0) return null
  const labels = archivedIds.map((id) => `${accounts.get(id)?.name ?? id} (${id})`)
  return {
    success: false,
    reason: 'archived_account_balance_mutation',
    accountIds: archivedIds,
    message: `Cannot mutate balances for archived account${archivedIds.length === 1 ? '' : 's'} ${labels.join(', ')}. Unarchive affected accounts before editing or deleting balance-affecting transactions.`,
  }
}

/**
 * Checks, in order: new or changed date, entered amount, split parent financial edit, recurring
 * link, archived balance change. Returns the first refusal or null.
 */
export function checkTransactionWrite(
  facts: TransactionWriteFacts
): TransactionWriteRefusal | null {
  const { before, after } = facts
  if (after && after.date !== before?.date && !isRealCalendarDate(after.date))
    return refusal('invalid_date', 'Date must be a real calendar date')
  const entered = facts.enteredAmount
  if (
    entered !== undefined &&
    !(Number.isFinite(entered) && entered > 0 && entered <= MAX_TRANSACTION_AMOUNT)
  )
    return refusal(
      'amount_out_of_range',
      `Amount must be greater than 0 and less than or equal to ${MAX_TRANSACTION_AMOUNT}`
    )
  if (before && after && facts.hasSplits && splitFinancialFieldChanged(before, after))
    return refusal(
      'split_financial_edit',
      'Split transactions require their dedicated split workflow.'
    )
  if (after?.recurring_rule_id) {
    const recurring = recurringRuleRefusal(after, after.recurring_rule_id, facts.recurringRule)
    if (recurring) return recurring
  }
  return archivedBalanceMutationRefusal(facts.balanceDeltas, facts.accounts)
}

/** A split must allocate the transaction across at least two parts. */
export function splitPartsRefusal(partCount: number): TransactionWriteRefusal | null {
  return partCount >= 2 ? null : refusal('split_parts_minimum', 'A split needs at least two parts.')
}

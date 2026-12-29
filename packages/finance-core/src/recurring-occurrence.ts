import { advanceAnchoredRecurrence, advanceLegacyRecurrence } from './recurrence.js'
import { calculateSignedLedgerDeltas, normalizePostingStatus, type LedgerEntry } from './ledger.js'
import { isRealCalendarDate } from './transaction-write-policy.js'

export const UNSUPPORTED_RECURRING_TRANSFER =
  'Recurring transfers are not supported yet. Create separate recurring income/expense rules until destination-account support is fully implemented.'

export function validateRecurringRuleWrite({
  type,
  previousType,
  amountCentavos,
  nextDate,
  endDate,
  account,
  categoryType,
}: {
  type: string
  previousType?: string
  amountCentavos?: number
  nextDate: string
  endDate: string | null
  account: { id: string; isArchived: number | null; mode: string | null }
  categoryType?: string
}): { reason: string; message: string } | null {
  if (type === 'transfer' || previousType === 'transfer') {
    return { reason: 'unsupported_recurring_transfer', message: UNSUPPORTED_RECURRING_TRANSFER }
  }
  if (account.isArchived !== 0) {
    return {
      reason: 'account_archived',
      message: `Account ${account.id} is archived. Unarchive it before using it for new writes.`,
    }
  }
  if ((account.mode ?? 'transactional') !== 'transactional') {
    return {
      reason: 'snapshot_only_account',
      message: `Account ${account.id} cannot accept recurring ledger writes. Choose an active transactional account instead of a snapshot-only account.`,
    }
  }
  if (
    amountCentavos !== undefined &&
    (!Number.isSafeInteger(amountCentavos) || amountCentavos < 0)
  ) {
    return {
      reason: 'unsafe_amount',
      message: 'The recurring amount is outside the safe centavo range.',
    }
  }
  const dateProblem = recurringRuleDateProblem(nextDate, endDate)
  if (dateProblem) return { reason: 'invalid_ledger_evidence', message: `${dateProblem}.` }
  if (categoryType !== undefined && categoryType !== type) {
    return {
      reason: 'category_direction_mismatch',
      message: 'Category direction must match the recurring rule type.',
    }
  }
  return null
}

function recurringRuleDateProblem(nextDate: string, endDate: string | null): string | null {
  if (!isRealCalendarDate(nextDate)) {
    return `next date ${nextDate} must be a real calendar date in YYYY-MM-DD format`
  }
  if (endDate !== null && !isRealCalendarDate(endDate)) {
    return `end date ${endDate} must be a real calendar date in YYYY-MM-DD format`
  }
  return null
}

/** Stored rule and joined account evidence; adapters retain SQL, IDs, and transaction ownership. */
export interface RecurringOccurrenceRule {
  id: string
  description: string
  amount: number
  type: string
  currency: string | null
  frequency: string
  next_date: string
  end_date: string | null
  anchor_kind?: string | null
  anchor_day?: number | null
  account_id: string
  account_currency?: string | null
  account_is_archived?: number | null
  account_mode?: string | null
  category_id: string | null
  subcategory_id?: string | null
  tags?: string | null
  to_account_id?: string | null
  notes: string | null
}

export interface RecurringOccurrenceFailure {
  reason:
    | 'unsupported_recurring_transfer'
    | 'account_archived'
    | 'snapshot_only_account'
    | 'unknown_rule_currency'
    | 'rule_account_currency_mismatch'
    | 'invalid_ledger_evidence'
  rule: RecurringOccurrenceRule
  detail?: string
}

/** Scan the whole due set in the established first-error order, before any claims or writes. */
export function validateRecurringOccurrences(
  rules: readonly RecurringOccurrenceRule[]
): RecurringOccurrenceFailure | null {
  const transfer = rules.find((rule) => rule.type === 'transfer')
  if (transfer) return { reason: 'unsupported_recurring_transfer', rule: transfer }
  const archived = rules.find((rule) => rule.account_is_archived !== 0)
  if (archived) return { reason: 'account_archived', rule: archived }
  const snapshot = rules.find((rule) => (rule.account_mode ?? 'transactional') === 'snapshot_only')
  if (snapshot) return { reason: 'snapshot_only_account', rule: snapshot }
  const unknownCurrency = rules.find((rule) => normalizeCurrency(rule.currency) === '')
  if (unknownCurrency) return { reason: 'unknown_rule_currency', rule: unknownCurrency }
  const mismatch = rules.find(
    (rule) => normalizeCurrency(rule.currency) !== normalizeCurrency(rule.account_currency)
  )
  if (mismatch) return { reason: 'rule_account_currency_mismatch', rule: mismatch }
  for (const rule of rules) {
    try {
      recurringLedgerDelta(rule)
    } catch (error) {
      return {
        reason: 'invalid_ledger_evidence',
        rule,
        detail: error instanceof Error ? error.message : String(error),
      }
    }
    const dateProblem = recurringRuleDateProblem(rule.next_date, rule.end_date)
    if (dateProblem) return { reason: 'invalid_ledger_evidence', rule, detail: dateProblem }
  }
  return null
}

export function recurringOccurrenceFailureMessage({
  reason,
  rule,
  detail,
}: RecurringOccurrenceFailure): string {
  switch (reason) {
    case 'unsupported_recurring_transfer':
      return `${UNSUPPORTED_RECURRING_TRANSFER} Pause the existing transfer rule to unblock materialization.`
    case 'account_archived':
      return `Recurring rule "${rule.description}" points at archived account ${rule.account_id}. Unarchive the account or pause the rule before materializing it.`
    case 'snapshot_only_account':
      return `Recurring rule "${rule.description}" points at snapshot-only account ${rule.account_id}. Move it to a transactional account or pause the rule before materializing it.`
    case 'unknown_rule_currency':
      return `${rule.description ? `Recurring rule "${rule.description}"` : `Recurring rule ${rule.id}`} has no stored currency. Repair or recreate the rule before moving or materializing it.`
    case 'rule_account_currency_mismatch':
      return `Recurring rule "${rule.description ?? 'Unknown rule'}" has stored currency ${rule.currency ?? 'unknown'} but the linked account is now ${rule.account_currency ?? 'unknown'}. Repair or recreate the rule before materializing it.`
    case 'invalid_ledger_evidence':
      return `Recurring rule "${rule.description}" has invalid ledger evidence: ${detail}. Correct the rule and account evidence before materializing it.`
  }
}

export class RecurringAnchorRequiredError extends Error {
  readonly date: string

  constructor(date: string) {
    super(
      `Recurring date ${date} needs an explicit fixed-day or end-of-month anchor. Edit and save the rule before materializing it.`
    )
    this.date = date
  }
}

// Read only exact, ordinary ledger links inside the same transaction as the schedule claim.
// Report exclusions do not make an otherwise posted entry balance-neutral.
export const RECORDED_RECURRING_OCCURRENCES_SQL = `SELECT status FROM transactions
  WHERE recurring_rule_id = $1 AND date = $2
    AND COALESCE(ledger_treatment, 'normal') = 'normal'
    AND COALESCE(transaction_kind, 'standard') = 'standard'
    AND COALESCE(is_archived, 0) = 0`

// Materialization can apply several occurrences to one account in a single transaction.
// Check its current SQL value on every leg, then abort the whole batch if any leg failed.
export const APPLY_RECURRING_BALANCE_SQL = `UPDATE accounts SET balance = balance + $1,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE id = $2 AND COALESCE(account_mode, 'transactional') = 'transactional'
    AND typeof(balance) = 'integer'
    AND balance BETWEEN ${Number.MIN_SAFE_INTEGER} AND ${Number.MAX_SAFE_INTEGER}
    AND balance + $3 BETWEEN ${Number.MIN_SAFE_INTEGER} AND ${Number.MAX_SAFE_INTEGER}`

export function assertRecurringBalanceApplied(changes: number) {
  if (changes !== 1)
    throw new RangeError('Could not apply the recurring balance in safe integer centavos.')
}

export type RecordedRecurringOccurrence = { status: string | null }

// PD-1 option A: leave a pending entry untouched and let it consume its scheduled date.
const pendingRecurringOccurrenceAdvancesSchedule = true

type RecurringOccurrenceAdvance = { date: string; nextDate: string; active: 0 | 1 }

export type RecurringOccurrencePlan =
  | { kind: 'deactivate'; date: string }
  | ({ kind: 'advance' } & RecurringOccurrenceAdvance)
  | ({
      kind: 'occurrence'
      transaction: {
        account_id: string
        category_id: string | null
        subcategory_id: string | null
        type: string
        amount: number
        currency: string
        description: string
        notes: string | null
        date: string
        tags: string
        transfer_to_account_id: string | null
        recurring_rule_id: string
      }
      balanceDelta: number
    } & RecurringOccurrenceAdvance)

/** Plan one guarded step. Short-frequency dates are advanced by the adapter's local calendar. */
export function planRecurringOccurrence(
  rule: RecurringOccurrenceRule,
  date: string,
  today: string,
  advancedDate?: string,
  recordedOccurrences: readonly RecordedRecurringOccurrence[] = []
): RecurringOccurrencePlan | null {
  const dateProblem = recurringRuleDateProblem(date, rule.end_date)
  if (dateProblem) throw new RangeError(`${dateProblem}. Edit and save the rule.`)
  if (date > today) return null
  if (rule.end_date && date > rule.end_date) return { kind: 'deactivate', date }

  let nextDate: string
  switch (rule.frequency) {
    case 'daily':
    case 'weekly':
    case 'biweekly': {
      if (advancedDate === undefined) {
        throw new TypeError('Short recurring frequencies require an adapter-advanced date.')
      }
      nextDate = advancedDate
      break
    }
    case 'monthly':
    case 'quarterly':
    case 'yearly': {
      if (rule.anchor_kind === 'end_of_month') {
        nextDate = advanceAnchoredRecurrence(date, rule.frequency, { kind: 'end_of_month' }).date
      } else if (rule.anchor_kind === 'fixed_day') {
        if (rule.anchor_day === null || rule.anchor_day === undefined) {
          throw new RangeError(
            'day-of-month recurrence anchor must be an integer from 1 through 31'
          )
        }
        nextDate = advanceAnchoredRecurrence(date, rule.frequency, {
          kind: 'day_of_month',
          day: rule.anchor_day,
        }).date
      } else if (rule.anchor_kind === null || rule.anchor_kind === undefined) {
        const legacy = advanceLegacyRecurrence(date, rule.frequency)
        if (legacy.status === 'unresolved') throw new RecurringAnchorRequiredError(date)
        nextDate = legacy.date
      } else {
        throw new TypeError(`Unsupported recurrence anchor kind: ${rule.anchor_kind}`)
      }
      break
    }
    default:
      throw new Error(`Unsupported recurring frequency: ${rule.frequency}`)
  }
  if (!isRealCalendarDate(nextDate) || nextDate <= date) {
    throw new RangeError(
      `Recurring rule "${rule.description}" did not advance to a valid later calendar date from ${date}. Edit or pause the rule before materializing it.`
    )
  }

  const schedule: RecurringOccurrenceAdvance = {
    date,
    nextDate,
    active: rule.end_date && nextDate > rule.end_date ? 0 : 1,
  }
  let pending = false
  let ambiguous = false
  for (const { status } of recordedOccurrences) {
    const normalized = normalizePostingStatus(status)
    if (normalized === 'posted' || normalized === 'cleared') {
      return { kind: 'advance', ...schedule }
    }
    if (normalized === 'pending') pending = true
    else ambiguous = true
  }
  if (ambiguous) {
    throw new Error(
      `Recurring rule "${rule.description}" has a linked entry with an unknown status on ${date}. Correct the linked entry or pause the rule before materializing it.`
    )
  }
  if (pending)
    return pendingRecurringOccurrenceAdvancesSchedule ? { kind: 'advance', ...schedule } : null

  return {
    kind: 'occurrence',
    ...schedule,
    transaction: {
      account_id: rule.account_id,
      category_id: rule.category_id,
      subcategory_id: rule.subcategory_id ?? null,
      type: rule.type,
      amount: rule.amount,
      currency: normalizeCurrency(rule.currency),
      description: rule.description,
      notes: rule.notes,
      date,
      tags: rule.tags || '[]',
      transfer_to_account_id: rule.to_account_id ?? null,
      recurring_rule_id: rule.id,
    },
    balanceDelta: recurringLedgerDelta(rule),
  }
}

function recurringLedgerDelta(rule: RecurringOccurrenceRule): number {
  const result = calculateSignedLedgerDeltas({
    type: rule.type as LedgerEntry['type'],
    amountCentavos: rule.amount,
    currency: rule.currency as string,
    account: {
      accountId: rule.account_id,
      currency: rule.account_currency as string,
      accountMode: (rule.account_mode ?? 'transactional') as LedgerEntry['account']['accountMode'],
    },
    status: 'posted',
  })
  if (result.status !== 'applied') {
    throw new Error(result.status === 'excluded' ? result.effectiveStatus.reason : result.reason)
  }
  return result.deltas[0]!.deltaCentavos
}

function normalizeCurrency(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

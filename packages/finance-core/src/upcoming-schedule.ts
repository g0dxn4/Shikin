import { normalizePostingStatus } from './ledger.js'
import {
  advanceAnchoredRecurrence,
  advanceLegacyRecurrence,
  type AnchoredRecurrenceFrequency,
} from './recurrence.js'
import { isCashFlowEligible, SQL_WHITESPACE, type CashFlowCandidate } from './reporting.js'
import { recurringEquivalentCentavos, type RecurringEstimateFrequency } from './scoped-estimates.js'
import { isRealCalendarDate } from './transaction-write-policy.js'

export interface UpcomingItem {
  id: string
  ruleId: string | null
  accountId: string
  description: string
  date: string
  kind: 'expense' | 'income' | 'statement'
  source: 'projection' | 'transaction' | 'statement'
  settled: boolean
  amountCentavos: number | null
  currency: string | null
}

export interface UpcomingSchedule {
  items: UpcomingItem[]
  /** Some occurrence dates could not be projected; the schedule is incomplete. */
  unresolved: boolean
}

/** Stored rule plus the joined account evidence; adapters own the SQL that reads it. */
export interface UpcomingRule {
  id: string
  description: string
  amount: number
  currency: string | null
  type: string
  frequency: RecurringEstimateFrequency
  next_date: string
  end_date: string | null
  account_id: string
  active: number
  anchor_kind?: string | null
  anchor_day?: number | null
  /** 0 active, 1 archived, null/undefined when the rule's account no longer exists. */
  account_is_archived?: number | null
}

/** A recorded transaction that belongs to a recurring rule (`UPCOMING_LINKED_TRANSACTIONS_SQL`). */
export interface UpcomingLinkedTransactionRow {
  id: string
  recurring_rule_id: string
  account_id: string
  date: string
  description: string
  amount: number
  currency: string | null
  type: string
  status: string | null
  ledger_treatment?: CashFlowCandidate['ledgerTreatment']
  reporting_treatment?: CashFlowCandidate['reportingTreatment']
  transaction_kind?: CashFlowCandidate['transactionKind']
  is_archived?: number | null
}

/** An unpaid card statement due on or before the window end (`UPCOMING_UNPAID_STATEMENTS_SQL`). */
export interface UpcomingStatementRow {
  id: string
  account_id: string
  account_name: string | null
  due_date: string
  statement_balance: number
  paid_amount: number
  unattributed_paid_amount: number
  currency: string | null
  active_linked_amount: number
  invalid_link_count: number
}

/** `$1`–`$2`, plus older pending occurrences and their peers (a settled peer wins). */
export const UPCOMING_LINKED_TRANSACTIONS_SQL = `SELECT t.id, t.recurring_rule_id, t.account_id, t.date, t.description, t.amount,
                    t.currency, t.type, t.status, t.ledger_treatment, t.reporting_treatment,
                    t.transaction_kind, t.is_archived
               FROM transactions t
               JOIN recurring_rules r ON r.id = t.recurring_rule_id AND r.active = 1
               LEFT JOIN (
                 SELECT DISTINCT recurring_rule_id, date FROM transactions
                  WHERE recurring_rule_id IS NOT NULL
                    AND LOWER(TRIM(status, ${SQL_WHITESPACE})) = 'pending'
               ) pending ON pending.recurring_rule_id = t.recurring_rule_id AND pending.date = t.date
              WHERE (t.date >= $1 OR pending.recurring_rule_id IS NOT NULL) AND t.date <= $2
              ORDER BY t.date ASC, t.id ASC`

/** Unpaid statements of active credit cards due through the window end; bind `[to, to]`. */
export const UPCOMING_UNPAID_STATEMENTS_SQL = `SELECT s.id, s.account_id, a.name AS account_name, s.due_date, s.statement_balance,
              s.paid_amount, s.unattributed_paid_amount, s.currency,
              COALESCE(links.active_linked_amount, 0) AS active_linked_amount,
              COALESCE(links.invalid_link_count, 0) AS invalid_link_count
         FROM credit_card_statements s
         JOIN accounts a ON a.id = s.account_id
         LEFT JOIN (
           SELECT st.id AS statement_id,
                  TOTAL(l.amount) AS active_linked_amount,
                  SUM(CASE WHEN typeof(l.amount) = 'integer' AND l.amount >= 0 THEN 0 ELSE 1 END)
                    AS invalid_link_count
             FROM credit_card_statements st
             JOIN card_statement_payment_links l
               ON (l.statement_id = st.id OR l.original_statement_id = st.id)
              AND l.voided_at IS NULL
            WHERE st.due_date <= $1 AND st.status <> 'paid'
            GROUP BY st.id
         ) links ON links.statement_id = s.id
        WHERE s.due_date <= $2 AND s.status <> 'paid'
          AND a.type = 'credit_card' AND COALESCE(a.is_archived, 0) = 0
        ORDER BY s.due_date ASC, s.id ASC`

type RuleKind = 'expense' | 'income'

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
// Bounds stale daily rules without changing their stored anchor or next date.
const MAX_OCCURRENCES_PER_RULE = 40000
const DAY_MS = 86_400_000

/** The rule's own stored denomination, normalized; never the account's. */
export function storedCurrency(stored: string | null | undefined): string | null {
  const code = stored?.trim().toUpperCase()
  return code && /^[A-Z0-9]{2,10}$/.test(code) ? code : null
}

function exactCentavos(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? Math.abs(value) // -0 is stored zero
    : null
}

function ruleKind(rule: UpcomingRule): RuleKind | null {
  return rule.type === 'expense' || rule.type === 'income' ? rule.type : null
}

/** Active income/expense rules on an existing, unarchived account. */
function isSchedulableRule(rule: UpcomingRule): boolean {
  return (
    rule.active === 1 &&
    ruleKind(rule) !== null &&
    rule.account_is_archived !== null &&
    rule.account_is_archived !== undefined &&
    rule.account_is_archived !== 1
  )
}

type RuleSchedule = Pick<
  UpcomingRule,
  'next_date' | 'end_date' | 'frequency' | 'anchor_kind' | 'anchor_day'
>

/** Skip whole periods before the window in UTC, so DST never shifts the cadence. */
function projectIntervalDates(next: string, from: string, through: string, days: number) {
  const interval = days * DAY_MS
  const first = Date.parse(`${next}T00:00:00Z`)
  const start = Date.parse(`${from}T00:00:00Z`)
  const end = Date.parse(`${through}T00:00:00Z`)
  const skipped = Math.max(0, Math.ceil((start - first) / interval))
  let cursor = first + skipped * interval
  const dates: string[] = []
  while (cursor <= end && dates.length < MAX_OCCURRENCES_PER_RULE) {
    dates.push(new Date(cursor).toISOString().slice(0, 10))
    cursor += interval
  }
  return { dates, unresolved: cursor <= end }
}

function advanceCalendarDate(
  rule: RuleSchedule,
  date: string,
  frequency: AnchoredRecurrenceFrequency
) {
  if (rule.anchor_kind === 'end_of_month')
    return advanceAnchoredRecurrence(date, frequency, { kind: 'end_of_month' })
  if (rule.anchor_kind === 'fixed_day' && rule.anchor_day)
    return advanceAnchoredRecurrence(date, frequency, {
      kind: 'day_of_month',
      day: rule.anchor_day,
    })
  return advanceLegacyRecurrence(date, frequency)
}

/** Inclusive window. Omit `from` to retain overdue dates from the stored cursor. */
export function projectRuleDates(
  rule: RuleSchedule,
  to: string,
  from = rule.next_date
): { dates: string[]; unresolved: boolean } {
  const dates: string[] = []
  if (
    !isRealCalendarDate(from) ||
    !isRealCalendarDate(to) ||
    !isRealCalendarDate(rule.next_date) ||
    (rule.end_date !== null && !isRealCalendarDate(rule.end_date))
  )
    return { dates, unresolved: true }
  const through = rule.end_date && rule.end_date < to ? rule.end_date : to
  if (from > through) return { dates, unresolved: false }
  const { frequency } = rule
  if (frequency === 'daily' || frequency === 'weekly' || frequency === 'biweekly') {
    const days = frequency === 'daily' ? 1 : frequency === 'weekly' ? 7 : 14
    return projectIntervalDates(rule.next_date, from, through, days)
  }

  let date = rule.next_date
  try {
    for (let count = 0; date <= through && count < MAX_OCCURRENCES_PER_RULE; count++) {
      if (date >= from) dates.push(date)
      if (date === through) return { dates, unresolved: false }
      const result = advanceCalendarDate(rule, date, frequency)
      if (result.status !== 'resolved') {
        // Ambiguous legacy day 28–31: the next date is either the clamped day or month end.
        // The window is incomplete only when the earlier candidate could still fall inside it.
        const earliest = advanceAnchoredRecurrence(result.currentDate, result.frequency, {
          kind: 'day_of_month',
          day: Number(date.slice(8)),
        })
        return { dates, unresolved: earliest.date <= through }
      }
      if (result.date <= date) return { dates, unresolved: true }
      date = result.date
    }
  } catch {
    return { dates, unresolved: true }
  }
  return { dates, unresolved: date <= through }
}

function linkedOccurrence(row: UpcomingLinkedTransactionRow): 'settled' | 'pending' | null {
  const status = normalizePostingStatus(row.status)
  if (status === 'invalid') return null
  // Pending stays due; staged, excluded, archived and ineligible rows never settle anything.
  const eligible = isCashFlowEligible({
    type: row.type,
    status: status === 'pending' ? 'posted' : row.status,
    ledgerTreatment: row.ledger_treatment ?? null,
    reportingTreatment: row.reporting_treatment ?? null,
    transactionKind: row.transaction_kind ?? null,
    isArchived: row.is_archived ?? null,
  })
  if (!eligible || (row.type !== 'expense' && row.type !== 'income')) return null
  return status === 'pending' ? 'pending' : 'settled'
}

function statementRemaining(row: UpcomingStatementRow): number | null {
  const balance = exactCentavos(row.statement_balance)
  const paid = exactCentavos(row.paid_amount)
  const baseline = exactCentavos(row.unattributed_paid_amount)
  const linked = exactCentavos(row.active_linked_amount)
  if (balance === null || paid === null || baseline === null || linked === null) return null
  if (row.invalid_link_count !== 0) return null
  const applied = baseline + linked
  // Same payment equation the card-payment service enforces before publishing a statement.
  if (!Number.isSafeInteger(applied) || applied !== paid) return null
  return balance - applied
}

/** Projected rule occurrences, before they are reconciled with recorded transactions. */
export interface UpcomingRuleProjection {
  /** Earliest projected date or `from`; older recorded dates matter only if still pending. */
  lower: string
  /** Ids of the rules that were projected; recorded rows of other rules are ignored. */
  ruleKinds: ReadonlyMap<string, RuleKind>
  entries: ReadonlyMap<string, UpcomingItem>
  unresolved: boolean
}

/** Project active income/expense rules from their stored next date through `to`, inclusive. */
export function projectUpcomingRules(
  rules: readonly UpcomingRule[],
  from: string,
  to: string
): UpcomingRuleProjection {
  let unresolved = false
  const ruleKinds = new Map<string, RuleKind>()
  const entries = new Map<string, UpcomingItem>()
  let lower = from
  for (const rule of rules) {
    const kind = ruleKind(rule)
    if (rule.active !== 1 || kind === null || rule.account_is_archived === 1) continue
    if (rule.account_is_archived === null || rule.account_is_archived === undefined) {
      // An active rule whose account no longer exists cannot be placed on the schedule.
      unresolved = true
      continue
    }
    ruleKinds.set(rule.id, kind)
    const projection = projectRuleDates(rule, to)
    unresolved ||= projection.unresolved
    const currency = storedCurrency(rule.currency)
    for (const date of projection.dates) {
      if (date < lower) lower = date
      entries.set(`${rule.id}:${date}`, {
        id: `${rule.id}:${date}`,
        ruleId: rule.id,
        accountId: rule.account_id,
        description: rule.description,
        date,
        kind,
        source: 'projection',
        settled: false,
        amountCentavos: exactCentavos(rule.amount),
        currency,
      })
    }
  }
  return { lower, ruleKinds, entries, unresolved }
}

/**
 * Schedule for the inclusive window `from`–`to`, plus anything still overdue before it.
 * Projected occurrences are reconciled with recorded ones by (rule, date); a settled record
 * is only a posted or cleared eligible entry. Unpaid statements come from the set-based read.
 */
export function reconcileUpcomingSchedule(
  projection: UpcomingRuleProjection,
  linked: readonly UpcomingLinkedTransactionRow[],
  statements: readonly UpcomingStatementRow[],
  from: string
): UpcomingSchedule {
  const entries = new Map(projection.entries)
  for (const row of linked) {
    const kind = projection.ruleKinds.get(row.recurring_rule_id)
    if (!kind) continue
    const occurrence = linkedOccurrence(row)
    if (!occurrence) continue
    const key = `${row.recurring_rule_id}:${row.date}`
    const existing = entries.get(key)
    // A settled record wins over a pending one for the same occurrence.
    if (existing?.source === 'transaction' && existing.settled && occurrence === 'pending') continue
    entries.set(key, {
      id: row.id,
      ruleId: row.recurring_rule_id,
      accountId: row.account_id,
      description: row.description,
      date: row.date,
      kind,
      source: 'transaction',
      settled: occurrence === 'settled',
      amountCentavos: exactCentavos(row.amount),
      currency: storedCurrency(row.currency),
    })
  }

  // Settled history before the window is not part of the schedule.
  const items = [...entries.values()].filter((item) => !(item.settled && item.date < from))
  for (const row of statements) {
    if (!ISO_DATE.test(row.due_date)) continue
    const remaining = statementRemaining(row)
    if (remaining !== null && remaining <= 0) continue
    items.push({
      id: row.id,
      ruleId: null,
      accountId: row.account_id,
      description: row.account_name ?? '',
      date: row.due_date,
      kind: 'statement',
      source: 'statement',
      settled: false,
      amountCentavos: remaining,
      currency: storedCurrency(row.currency),
    })
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
  return { items, unresolved: projection.unresolved }
}

/** A native total; `null` when an item's amount is unknown or the sum is unsafe. */
export interface UpcomingCurrencyTotal {
  currency: string
  centavos: number | null
}

export interface UpcomingTotals {
  /** Expenses and card statements due, per native currency. */
  due: UpcomingCurrencyTotal[]
  /** Income expected, per native currency. */
  expected: UpcomingCurrencyTotal[]
  /** Items with no recorded currency; they cannot be attributed to any total. */
  unknownCurrency: number
}

/** Native per-currency sums of schedule items; never converted, never combined across currencies. */
export function sumUpcomingByCurrency(items: readonly UpcomingItem[]): UpcomingTotals {
  const due = new Map<string, number | null>()
  const expected = new Map<string, number | null>()
  let unknownCurrency = 0
  for (const item of items) {
    if (item.currency === null) {
      unknownCurrency += 1
      continue
    }
    const totals = item.kind === 'income' ? expected : due
    const previous = totals.has(item.currency) ? totals.get(item.currency) : 0
    const sum =
      previous === null || previous === undefined || item.amountCentavos === null
        ? null
        : previous + item.amountCentavos
    totals.set(item.currency, sum !== null && Number.isSafeInteger(sum) ? sum : null)
  }
  const list = (totals: Map<string, number | null>) =>
    [...totals]
      .map(([currency, centavos]) => ({ currency, centavos }))
      .sort((a, b) => a.currency.localeCompare(b.currency))
  return { due: list(due), expected: list(expected), unknownCurrency }
}

export interface MonthlyCostEstimate {
  /** Exact monthly equivalents per stored currency; never converted or combined. */
  totals: { currency: string; centavos: number }[]
  /** Currencies whose total is withheld because a rule's figure is invalid or unsafe. */
  withheldCurrencies: string[]
  /** Rules whose amount or frequency cannot produce a monthly figure. */
  invalidRules: string[]
  /** Rules with no recorded currency; their cost cannot be attributed. */
  unknownCurrencyRules: string[]
  ruleCount: number
}

/** Planning estimate for active repeating expenses. It is not spending and not a balance. */
export function estimateMonthlyCost(rules: readonly UpcomingRule[]): MonthlyCostEstimate {
  const totals = new Map<string, number>()
  const withheld = new Set<string>()
  const invalidRules: string[] = []
  const unknownCurrencyRules: string[] = []
  let ruleCount = 0
  for (const rule of rules) {
    if (!isSchedulableRule(rule) || rule.type !== 'expense') continue
    if (rule.end_date && rule.next_date > rule.end_date) continue
    ruleCount += 1
    const currency = storedCurrency(rule.currency)
    let monthly: number | null = null
    try {
      monthly = recurringEquivalentCentavos(
        rule.amount,
        rule.frequency,
        'recurring_rule'
      ).monthlyCentavos
    } catch {
      invalidRules.push(rule.description)
    }
    if (currency === null) {
      unknownCurrencyRules.push(rule.description)
      continue
    }
    const sum = monthly === null ? null : (totals.get(currency) ?? 0) + monthly
    if (sum === null || !Number.isSafeInteger(sum)) withheld.add(currency)
    else totals.set(currency, sum)
  }
  return {
    totals: [...totals]
      .filter(([currency]) => !withheld.has(currency))
      .map(([currency, centavos]) => ({ currency, centavos }))
      .sort((a, b) => a.currency.localeCompare(b.currency)),
    withheldCurrencies: [...withheld].sort(),
    invalidRules,
    unknownCurrencyRules,
    ruleCount,
  }
}

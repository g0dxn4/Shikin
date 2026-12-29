import { getCurrencySettings } from '../fx-service.js'
import { readCurrentAmountsWithUnknown } from '../dated-read.js'
import { z, query, fromCentavos, dayjs, nextDateForDay, type ToolDefinition } from './shared.js'
import {
  projectUpcomingRules,
  reconcileUpcomingSchedule,
  sumUpcomingByCurrency,
  UPCOMING_LINKED_TRANSACTIONS_SQL,
  UPCOMING_UNPAID_STATEMENTS_SQL,
  type UpcomingItem,
  type UpcomingLinkedTransactionRow,
  type UpcomingRule,
  type UpcomingStatementRow,
} from '@shikin/finance-core'

type CardRow = {
  id: string
  name: string
  currency: string | null
  balance: number
  payment_due_day: number | null
}

const ISO = 'YYYY-MM-DD'
const DAY_MS = 86_400_000

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)
}

function bill(item: UpcomingItem, today: string, conversionId = item.id) {
  const isStatement = item.source === 'statement'
  return {
    id: item.id,
    ...(conversionId === item.id ? {} : { conversionId }),
    name: isStatement ? `${item.description} payment` : item.description,
    source: isStatement ? ('card_statement' as const) : ('saved_schedule' as const),
    // pending: recorded but not posted yet, so it is still owed.
    status: item.settled
      ? ('paid' as const)
      : item.source === 'transaction'
        ? ('pending' as const)
        : item.date < today
          ? ('overdue' as const)
          : isStatement
            ? ('unpaid' as const)
            : ('scheduled' as const),
    dueDate: item.date,
    daysUntilDue: daysBetween(today, item.date),
    amount: item.amountCentavos === null ? null : fromCentavos(item.amountCentavos),
    amountCentavos: item.amountCentavos,
    currency: item.currency,
    accountId: item.accountId,
    ruleId: item.ruleId,
    statementId: isStatement ? item.id : null,
  }
}

// SQLite IDs are unique within a table. FX needs one key per amount across
// statements, projections and transactions. Never shadow another stored ID.
function owedBills(owed: UpcomingItem[], today: string) {
  const reserved = new Set(owed.map((item) => item.id))
  const used = new Set<string>()
  return owed.map((item) => {
    let key = item.id
    if (!key || used.has(key)) {
      key = `${item.source}:${item.id}`
      while (reserved.has(key) || used.has(key)) key = `:${key}`
    }
    used.add(key)
    return bill(item, today, key)
  })
}

// ---------------------------------------------------------------------------
// 22. get-upcoming-bills
// ---------------------------------------------------------------------------
export const getUpcomingBills: ToolDefinition = {
  name: 'get-upcoming-bills',
  effects: { readOnly: true, writesTo: [] },
  description:
    'Get what is owed in the next days from the same saved schedule the app shows: saved recurring expenses and unpaid card statements, settled only by a recorded posted or cleared entry. Totals are per currency and incomplete when an amount or currency is unknown. Balance-based card guesses are listed separately as estimated and never added to totals.',
  schema: z.object({
    daysAhead: z
      .number()
      .int()
      .min(1)
      .max(90)
      .optional()
      .default(30)
      .describe('Number of days to look ahead (default: 30)'),
  }),
  execute: async ({ daysAhead }) => {
    const now = dayjs()
    const today = now.format(ISO)
    const to = now.add(daysAhead, 'day').format(ISO)

    const rules = query<UpcomingRule>(
      `SELECT r.*,
              CASE WHEN a.id IS NULL THEN NULL ELSE COALESCE(a.is_archived, 0) END AS account_is_archived
         FROM recurring_rules r
         LEFT JOIN accounts a ON r.account_id = a.id`
    )
    const projection = projectUpcomingRules(rules, today, to)
    const linked =
      projection.ruleKinds.size === 0
        ? []
        : query<UpcomingLinkedTransactionRow>(UPCOMING_LINKED_TRANSACTIONS_SQL, [
            projection.lower,
            to,
          ])
    const statements = query<UpcomingStatementRow>(UPCOMING_UNPAID_STATEMENTS_SQL, [to, to])
    const schedule = reconcileUpcomingSchedule(projection, linked, statements, today)

    // Income is not a bill; paid occurrences are history inside the window, not owed.
    const expenses = schedule.items.filter((item) => item.kind !== 'income')
    const owed = expenses.filter((item) => !item.settled)
    const bills = owedBills(owed, today)
    const paid = expenses.filter((item) => item.settled).map((item) => bill(item, today))

    const sums = sumUpcomingByCurrency(owed)
    const totalsByCurrency = sums.due.map(({ currency, centavos }) => ({
      currency,
      totalAmount: centavos === null ? null : fromCentavos(centavos),
      totalCentavos: centavos,
      complete: centavos !== null,
    }))
    const unknownAmountBills = owed.filter((item) => item.amountCentavos === null).length
    const incompleteReasons: string[] = []
    // Machine-readable first cause, reused as the converted total's reason.
    const incompleteCodes: string[] = []
    const markIncomplete = (code: string, reason: string) => {
      incompleteCodes.push(code)
      incompleteReasons.push(reason)
    }
    if (schedule.unresolved)
      markIncomplete(
        'recurring_dates_unresolved',
        'some recurring dates could not be projected; bills may be missing'
      )
    if (sums.unknownCurrency > 0)
      markIncomplete(
        'unknown_currency',
        `${sums.unknownCurrency} bill(s) have no recorded currency`
      )
    if (unknownAmountBills > 0)
      markIncomplete('unknown_amount', `${unknownAmountBills} bill(s) have an unknown amount`)
    for (const total of totalsByCurrency)
      if (!total.complete) markIncomplete('unknown_total', `${total.currency} total is unknown`)

    // Owed cards without any unpaid statement. With a due day the balance is a guess for that
    // day, kept out of the totals; without one the due date is unknown and the answer incomplete.
    const owedCards = query<CardRow>(
      `SELECT a.id, a.name, a.currency, a.balance, a.payment_due_day
         FROM accounts a
        WHERE a.type = 'credit_card' AND COALESCE(a.is_archived, 0) = 0
          AND a.balance < 0
          AND NOT EXISTS (
            SELECT 1 FROM credit_card_statements s
             WHERE s.account_id = a.id AND s.status <> 'paid'
          )
        ORDER BY a.id`
    )
    const estimated = owedCards.flatMap((card) => {
      if (card.payment_due_day === null) return []
      const dueDate = nextDateForDay(card.payment_due_day).format(ISO)
      if (dueDate < today || dueDate > to) return []
      return [
        {
          name: `${card.name} payment`,
          basis: 'card_balance' as const,
          dueDate,
          daysUntilDue: daysBetween(today, dueDate),
          amount: fromCentavos(Math.abs(card.balance)),
          amountCentavos: Math.abs(card.balance),
          currency: card.currency,
          accountId: card.id,
        },
      ]
    })
    const dueDateUnknown = owedCards
      .filter((card) => card.payment_due_day === null)
      .map((card) => ({
        name: `${card.name} payment`,
        basis: 'card_balance' as const,
        reason: 'payment_due_day_missing' as const,
        dueDate: null,
        amount: fromCentavos(Math.abs(card.balance)),
        amountCentavos: Math.abs(card.balance),
        currency: card.currency,
        accountId: card.id,
      }))
    if (dueDateUnknown.length > 0)
      markIncomplete(
        'card_due_date_unknown',
        `${dueDateUnknown.length} owed card(s) have no statement and no payment due day; due date unknown`
      )
    const complete = incompleteReasons.length === 0

    const known = bills.filter(
      (entry): entry is typeof entry & { amountCentavos: number } => entry.amountCentavos !== null
    )
    const targetCurrency = getCurrencySettings().mainCurrency
    let conversion
    try {
      conversion = readCurrentAmountsWithUnknown(
        known.map(({ id, conversionId, amountCentavos, currency }) => ({
          id: conversionId ?? id,
          amountCentavos,
          currency,
        })),
        targetCurrency
      )
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
      // A native subtotal, one conversion or their sum may exceed the centavo limit.
      // The underlying schedule and each independently verified subtotal remain useful.
      conversion = {
        complete: false,
        reason: 'unsafe_amount',
        asOfDate: today,
        toCurrency: targetCurrency,
        totalCentavos: null,
        knownTotalCentavos: null,
        nativeTotals: sums.due.flatMap(({ currency, centavos }) =>
          centavos === null ? [] : [{ currency, amountCentavos: centavos }]
        ),
        converted: [],
        unresolvedIds: known.map((entry) => entry.conversionId ?? entry.id).sort(),
      }
    }

    const summaryText = totalsByCurrency
      .map((total) =>
        total.totalAmount === null
          ? `${total.currency} unknown`
          : `${total.currency} ${total.totalAmount.toFixed(2)}`
      )
      .join(', ')
    return {
      success: true,
      window: { from: today, to, daysAhead },
      bills,
      paid,
      estimated,
      dueDateUnknown,
      mainConversion: {
        ...conversion,
        // A converted total is only as complete as the bills behind it.
        complete: conversion.complete && complete,
        totalCentavos: complete ? conversion.totalCentavos : null,
        reason: conversion.reason ?? incompleteCodes[0] ?? null,
        policy: 'planning_estimate_today',
      },
      summary: {
        count: bills.length,
        daysAhead,
        complete,
        incompleteReasons,
        totalsByCurrency,
        unknownCurrencyCount: sums.unknownCurrency,
        unknownAmountCount: unknownAmountBills,
        bySource: {
          cardStatement: bills.filter((entry) => entry.source === 'card_statement').length,
          savedSchedule: bills.filter((entry) => entry.source === 'saved_schedule').length,
        },
        estimatedCount: estimated.length,
        dueDateUnknownCount: dueDateUnknown.length,
      },
      message:
        bills.length === 0
          ? `No upcoming bills in the next ${daysAhead} days${complete ? '' : ` (incomplete: ${incompleteReasons.join('; ')})`}.${estimated.length > 0 ? ` ${estimated.length} estimated card payment(s) are listed separately and not counted.` : ''}`
          : `${bills.length} bill(s) owed in the next ${daysAhead} days${summaryText ? `: ${summaryText}` : ''}${totalsByCurrency.length > 1 ? '; no FX conversion was applied' : ''}.${complete ? '' : ` Incomplete: ${incompleteReasons.join('; ')}.`}${estimated.length > 0 ? ` ${estimated.length} estimated card payment(s) are listed separately and not counted.` : ''}`,
    }
  },
}

import { deriveStatementDisplayStatus } from '@shikin/finance-core/payments'
import dayjs from 'dayjs'
import { fromCentavos } from './money.js'
import { query } from './database.js'
import { normalizeCurrencyCode } from './tools/shared.js'

export type StatementStatus = 'open' | 'partial' | 'paid' | 'overdue'

export type CreditCardStatementRow = {
  id: string
  account_id: string
  statement_start_date: string | null
  statement_end_date: string
  due_date: string
  statement_balance: number
  minimum_payment: number
  paid_amount: number
  unattributed_paid_amount: number
  currency: string
  status: StatementStatus
  source: string | null
  note: string | null
  created_at?: string | null
  updated_at?: string | null
  account_name?: string | null
  account_currency?: string | null
  account_type?: string | null
  account_is_archived?: number | null
}

type StatementDisplayAmounts = {
  statement_balance: number
  minimum_payment: number
  paid_amount: number
}

type StatementDisplayRow = Pick<StatementDisplayAmounts, 'statement_balance' | 'paid_amount'> & {
  due_date: string
  status: StatementStatus
}

export const LATEST_STATEMENT_ORDER_SQL = 's.statement_end_date DESC, s.created_at DESC, s.id DESC'

export function readLatestStatementForAccount(
  accountId: string,
  asOf: string | null
): CreditCardStatementRow | null {
  return (
    query<CreditCardStatementRow>(
      `SELECT s.* FROM credit_card_statements s
       WHERE s.account_id = $1${asOf === null ? '' : ' AND s.statement_end_date <= $2'}
       ORDER BY ${LATEST_STATEMENT_ORDER_SQL}
       LIMIT 1`,
      asOf === null ? [accountId] : [accountId, asOf]
    )[0] ?? null
  )
}

export function previousDateForDay(day: number, asOf = dayjs()): dayjs.Dayjs {
  const thisMonth = asOf.date(Math.min(day, asOf.daysInMonth()))
  if (!thisMonth.isAfter(asOf, 'day')) return thisMonth
  const previousMonth = asOf.subtract(1, 'month')
  return previousMonth.date(Math.min(day, previousMonth.daysInMonth()))
}

export type UnknownDueReason =
  | 'statement_missing'
  | 'statement_currency_missing'
  | 'statement_outdated'

export const UNKNOWN_DUE_NOTE: Record<UnknownDueReason, string> = {
  statement_missing: 'Statement missing; amount due unknown.',
  statement_currency_missing: 'Statement has no stored currency; amount due unknown.',
  statement_outdated:
    'Latest statement is older than the last closing date (or is paid and past due while the card still owes); amount due unknown.',
}

/** What the due check needs from the newest statement of a card. */
export type DueCheckStatement = {
  currency: string | null
  statementEndDate: string
  dueDate: string
  amountToPayCentavos: number
}

/** An amount due is known only from the newest statement while it can still describe the card;
 * it is never inferred from the card balance and never defaults to 0. A statement is outdated when
 * its period ended before the card's last closing date; without a closing day, when it is past due
 * and paid while the card still owes. Shared by card status and the assistant context. */
export function unknownDueReason(
  card: { balance: number; statement_closing_day: number | null },
  statement: DueCheckStatement | null
): UnknownDueReason | null {
  if (!statement) return 'statement_missing'
  if (!normalizeCurrencyCode(statement.currency)) return 'statement_currency_missing'
  if (card.statement_closing_day) {
    const lastClosing = previousDateForDay(card.statement_closing_day).format('YYYY-MM-DD')
    return statement.statementEndDate < lastClosing ? 'statement_outdated' : null
  }
  const paidAndPastDue =
    statement.dueDate < dayjs().format('YYYY-MM-DD') && statement.amountToPayCentavos === 0
  return paidAndPastDue && card.balance < 0 ? 'statement_outdated' : null
}

export function statementAmountDueCentavos(
  statement: Pick<StatementDisplayAmounts, 'statement_balance' | 'paid_amount'>
): number {
  return Math.max(statement.statement_balance - statement.paid_amount, 0)
}

export function paymentAmounts(statement: StatementDisplayAmounts) {
  const amountToPayCentavos = statementAmountDueCentavos(statement)
  const minimumPaymentDueCentavos = Math.max(
    Math.min(statement.minimum_payment, statement.statement_balance) - statement.paid_amount,
    0
  )

  return {
    amountToPayCentavos,
    amountToPay: fromCentavos(amountToPayCentavos),
    minimumPaymentDueCentavos,
    minimumPaymentDue: fromCentavos(minimumPaymentDueCentavos),
  }
}

// Display precedence intentionally differs from core payment-write status. Without an explicit
// as-of date, evaluate today at each comparison, not once for an entire read or at module load.
export function effectiveStatementStatus(
  statement: StatementDisplayRow,
  asOf?: dayjs.Dayjs
): StatementStatus {
  return deriveStatementDisplayStatus(
    {
      statementBalance: statement.statement_balance,
      paidAmount: statement.paid_amount,
      dueDate: statement.due_date,
      status: statement.status,
    },
    (asOf ?? dayjs()).format('YYYY-MM-DD')
  )
}

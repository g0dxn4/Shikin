import { deriveStatementDisplayStatus } from '@shikin/finance-core/payments'
import dayjs from 'dayjs'
import { fromCentavos } from './money.js'
import { query } from './database.js'
import type { CreditCardStatementRow } from './statement-audit.js'

export type StatementStatus = 'open' | 'partial' | 'paid' | 'overdue'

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

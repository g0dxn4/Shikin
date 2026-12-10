import { deriveStatementDisplayStatus } from '@shikin/finance-core/payments'
import dayjs from 'dayjs'
import { fromCentavos } from './money.js'

export type StatementStatus = 'open' | 'partial' | 'paid' | 'overdue'

type StatementDisplayAmounts = {
  statement_balance: number
  minimum_payment: number
  paid_amount: number
}

type StatementDisplayRow = StatementDisplayAmounts & {
  due_date: string
  status: StatementStatus
}

export function paymentAmounts(statement: StatementDisplayAmounts) {
  const amountToPayCentavos = Math.max(statement.statement_balance - statement.paid_amount, 0)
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

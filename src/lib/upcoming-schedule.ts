import {
  projectUpcomingRules,
  reconcileUpcomingSchedule,
  UPCOMING_LINKED_TRANSACTIONS_SQL,
  UPCOMING_UNPAID_STATEMENTS_SQL,
  type UpcomingLinkedTransactionRow,
  type UpcomingSchedule,
  type UpcomingStatementRow,
} from '@shikin/finance-core'
import { withTransaction } from '@/lib/database'
import { RECURRING_RULES_SQL, type RecurringRuleWithDetails } from '@/stores/recurring-store'

/**
 * Read-only schedule for the inclusive local window `from`–`to`, plus anything still overdue
 * before it. One read: the rules, their recorded occurrences and unpaid card statements come from
 * the same transaction, so nothing waits on a separate rule read. Repeating income and expenses
 * are reconciled with their occurrences by (rule, date). Never writes.
 */
export async function readUpcomingSchedule(from: string, to: string): Promise<UpcomingSchedule> {
  const { projection, linked, statements } = await withTransaction(async (tx) => {
    const rules = await tx.query<RecurringRuleWithDetails>(RECURRING_RULES_SQL)
    const projection = projectUpcomingRules(rules, from, to)
    return {
      projection,
      linked:
        projection.ruleKinds.size === 0
          ? []
          : await tx.query<UpcomingLinkedTransactionRow>(UPCOMING_LINKED_TRANSACTIONS_SQL, [
              projection.lower,
              to,
            ]),
      statements: await tx.query<UpcomingStatementRow>(UPCOMING_UNPAID_STATEMENTS_SQL, [to, to]),
    }
  })
  return reconcileUpcomingSchedule(projection, linked, statements, from)
}

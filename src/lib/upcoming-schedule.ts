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
import type { RecurringRuleWithDetails } from '@/stores/recurring-store'

/**
 * Read-only schedule for the inclusive local window `from`–`to`, plus anything still overdue
 * before it. Repeating income and expenses are reconciled with their recorded occurrences by
 * (rule, date); unpaid card statements come from one set-based due-date read. Never writes.
 */
export async function readUpcomingSchedule(
  rules: readonly RecurringRuleWithDetails[],
  from: string,
  to: string
): Promise<UpcomingSchedule> {
  const projection = projectUpcomingRules(rules, from, to)
  const { linked, statements } = await withTransaction(async (tx) => ({
    linked:
      projection.ruleKinds.size === 0
        ? []
        : await tx.query<UpcomingLinkedTransactionRow>(UPCOMING_LINKED_TRANSACTIONS_SQL, [
            projection.lower,
            to,
          ]),
    statements: await tx.query<UpcomingStatementRow>(UPCOMING_UNPAID_STATEMENTS_SQL, [to, to]),
  }))
  return reconcileUpcomingSchedule(projection, linked, statements, from)
}

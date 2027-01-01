import {
  CASH_FLOW_SQL,
  aggregateCentavosByCurrency,
  calculateSignedLedgerDeltas,
  type CurrencyAmount,
} from '@shikin/finance-core'
import { owedBalanceCentavos } from '@shikin/finance-core/valuation'
import {
  z,
  query,
  execute,
  transaction,
  generateId,
  toCentavos,
  fromCentavos,
  dayjs,
  nextDateForDay,
  boundedIdentifier,
  boundedText,
  positiveMoneyAmount,
  nonNegativeMoneyAmount,
  isoDate,
  currencyCode,
  isAccountWriteEligible,
  normalizeCurrencyCode,
  resolveAccountId,
  getAccountAliases,
  normalizeAccountAlias,
  resolveCategoryId,
  assertSingleRowUpdated,
  writeAuditLog,
  applyGateFields,
  applyGatePreview,
  resolveApplyGate,
  DELETE_APPLY_GATE,
  type ToolDefinition,
} from './shared.js'
import { reportingReadFailure } from '../reporting-read.js'
import { belowOneCentavoFailure } from '../money.js'
import { getCurrencySettings } from '../fx-service.js'
import { readCurrentAmountsWithUnknown } from '../dated-read.js'
import {
  findTransactionDuplicate,
  transactionDuplicateReason,
  type TransactionDuplicateCheck,
} from '../duplicate-detection.js'
import {
  StatementDenominationError,
  assertStatementPaymentEquation,
  planStatementBaselinePayment,
  planStatementPaymentLink,
  planStatementTotalsEdit,
} from '@shikin/finance-core/payments'
import { applyExistingPaymentLink, paymentLinkTools } from '../payment-links.js'
import {
  paymentAmounts,
  effectiveStatementStatus,
  previousDateForDay,
  readLatestStatementForAccount,
  UNKNOWN_DUE_NOTE,
  unknownDueReason,
  type CreditCardStatementRow,
  type UnknownDueReason,
  type StatementStatus,
} from '../statement-read.js'
import {
  statementSnapshot,
  statementAuditSnapshot,
  paymentLinkStatementAuditSnapshot,
} from '../statement-audit.js'

type CreditCardAccountRow = {
  id: string
  name: string
  type: string
  currency: string
  balance: number
  credit_limit: number | null
  statement_closing_day: number | null
  payment_due_day: number | null
  is_archived: number
  account_mode?: 'transactional' | 'snapshot_only' | null
}

type StatementAccountFilterRow = {
  id: string
  type: string
  is_archived: number
  account_mode?: 'transactional' | 'snapshot_only' | null
}

type PaymentSourceAccountRow = {
  id: string
  name: string
  type: string
  currency: string | null
  balance: number
  is_archived: number
  account_mode?: 'transactional' | 'snapshot_only' | null
}

type CardPaymentMode = 'transfer' | 'cleanup-expense' | 'statement-payment-only'

type CardPaymentTransactionPreview = {
  id: string
  accountId: string
  accountName: string
  transferToAccountId: string | null
  transferToAccountName: string | null
  categoryId: string | null
  type: 'expense' | 'transfer'
  amount: number
  amountCentavos: number
  currency: string
  description: string
  notes: string | null
  source: string | null
  note: string | null
  status: 'posted'
  date: string
}

type CardPaymentLinkEvidencePreview = {
  id: string
  statementId: string
  transactionId: string
  originalStatementId: string
  originalTransactionId: string
  requestedTransactionId: string
  amount: number
  amountCentavos: number
  mode: 'apply_to_unpaid'
  source: string | null
  note: string | null
  createdAt: string | null
  voidedAt: string | null
}

type CardPaymentBalanceChange = {
  accountId: string
  accountName: string
  previousBalance: number
  newBalance: number
  delta: number
  previousBalanceCentavos: number
  newBalanceCentavos: number
  deltaCentavos: number
}

const statementStatusSchema = z.enum(['open', 'partial', 'paid', 'overdue'])

const cardPaymentModeSchema = z.enum(['transfer', 'cleanup-expense', 'statement-payment-only'])

function deriveStatementStatus(input: {
  statementBalance: number
  paidAmount: number
  dueDate: string
  explicitStatus?: StatementStatus
}): StatementStatus {
  if (input.explicitStatus) return input.explicitStatus
  if (input.statementBalance <= 0 || input.paidAmount >= input.statementBalance) return 'paid'
  if (input.paidAmount > 0) return 'partial'
  return dayjs(input.dueDate).isBefore(dayjs(), 'day') ? 'overdue' : 'open'
}

function validateStatementStatusConsistency(input: {
  status: StatementStatus
  statementBalance: number
  paidAmount: number
  currency: string
}) {
  const payment = paymentAmounts({
    statement_balance: input.statementBalance,
    minimum_payment: 0,
    paid_amount: input.paidAmount,
  })

  if (input.status === 'paid' && payment.amountToPayCentavos > 0) {
    return {
      success: false as const,
      reason: 'statement_status_inconsistent',
      message: `Statement status cannot be paid while ${payment.amountToPay.toFixed(2)} ${input.currency} remains unpaid.`,
    }
  }

  return { success: true as const }
}

function readPaymentSourceAccount(accountId: string) {
  const account = query<PaymentSourceAccountRow>('SELECT * FROM accounts WHERE id = $1 LIMIT 1', [
    accountId,
  ])[0]

  if (!account) {
    return {
      success: false as const,
      reason: 'account_not_found',
      message: `Account ${accountId} not found.`,
    }
  }
  if (!isAccountWriteEligible(account)) {
    return {
      success: false as const,
      reason: 'account_archived',
      message: `Account ${accountId} is archived. Unarchive it before using it for new writes.`,
    }
  }
  if ((account.account_mode ?? 'transactional') === 'snapshot_only') {
    return {
      success: false as const,
      reason: 'snapshot_only_account',
      message: `Account ${accountId} is snapshot-only and cannot be used for transaction ledger writes.`,
    }
  }
  if (account.type === 'credit_card') {
    return {
      success: false as const,
      reason: 'source_account_cannot_be_credit_card',
      message:
        'fromAccount must resolve to a checking, cash, savings, or other non-credit-card account.',
    }
  }
  if (!normalizeCurrencyCode(account.currency ?? undefined)) {
    return {
      success: false as const,
      reason: 'source_account_currency_missing',
      message: `Account ${accountId} is missing a currency. Repair it before recording card payments.`,
    }
  }

  return { success: true as const, account }
}

function resolvePaymentSourceAccount(fromAccount: string) {
  const resolved = resolveAccountId(undefined, fromAccount)
  if (!resolved.success) return resolved
  return readPaymentSourceAccount(resolved.id)
}

function formatCardPaymentBalanceImpact(changes: CardPaymentBalanceChange[]) {
  return {
    affectsBalances: changes.length > 0,
    accounts: changes,
    deltas: changes,
  }
}

function buildCardPaymentBalanceImpact(input: {
  mode: CardPaymentMode
  amountCentavos: number
  fromAccount: PaymentSourceAccountRow | null
  cardAccount: CreditCardAccountRow
}) {
  const changes: CardPaymentBalanceChange[] = []
  const addChange = (
    account: { id: string; name: string; balance: number },
    deltaCentavos: number
  ) => {
    changes.push({
      accountId: account.id,
      accountName: account.name,
      previousBalance: fromCentavos(account.balance),
      newBalance: fromCentavos(account.balance + deltaCentavos),
      delta: fromCentavos(deltaCentavos),
      previousBalanceCentavos: account.balance,
      newBalanceCentavos: account.balance + deltaCentavos,
      deltaCentavos,
    })
  }

  if (input.mode === 'transfer' && input.fromAccount) {
    addChange(input.fromAccount, -input.amountCentavos)
    addChange(input.cardAccount, input.amountCentavos)
  }
  if (input.mode === 'cleanup-expense' && input.fromAccount) {
    addChange(input.fromAccount, -input.amountCentavos)
  }

  return formatCardPaymentBalanceImpact(changes)
}

function assertCardPaymentLedger(
  transaction: CardPaymentTransactionPreview,
  source: PaymentSourceAccountRow,
  card: CreditCardAccountRow
) {
  const result = calculateSignedLedgerDeltas({
    type: transaction.type,
    amountCentavos: transaction.amountCentavos,
    currency: transaction.currency as string,
    account: {
      accountId: source.id,
      currency: source.currency as string,
      accountMode: source.account_mode ?? 'transactional',
    },
    transferToAccount:
      transaction.type === 'transfer'
        ? {
            accountId: card.id,
            currency: card.currency,
            accountMode: card.account_mode ?? 'transactional',
          }
        : null,
    status: transaction.status,
    ledgerTreatment: 'normal',
    transactionKind: 'standard',
    isArchived: 0,
  })
  if (result.status === 'rejected' || result.status === 'unresolved') throw new Error(result.reason)
}

function cardPaymentTransactionSnapshot(transaction: CardPaymentTransactionPreview) {
  return transaction
}

function cardPaymentDuplicateWarnings(duplicateCheck: TransactionDuplicateCheck) {
  const match = duplicateCheck.match
  if (!match) return []
  return [
    {
      type: match.kind,
      reason: transactionDuplicateReason(match.kind),
      existingTransactionId: match.existingTransactionId,
      accountId: match.accountId,
      date: match.date,
      amount: fromCentavos(match.amountCentavos),
      amountCentavos: match.amountCentavos,
      daysApart: match.daysApart,
      descriptionSimilarity: match.descriptionSimilarity,
      message:
        match.kind === 'exact_duplicate'
          ? `Exact duplicate transaction ${match.existingTransactionId} already exists.`
          : `Potential duplicate transaction ${match.existingTransactionId} is within ${match.windowDays} days with similar description.`,
    },
  ]
}

function coreStatementPaymentState(statement: CreditCardStatementRow) {
  return {
    statementBalance: statement.statement_balance,
    paidAmount: statement.paid_amount,
    unattributedPaidAmount: statement.unattributed_paid_amount ?? statement.paid_amount,
    dueDate: statement.due_date,
    status: statement.status,
  }
}

function buildStatementPaymentImpact(input: {
  statement: CreditCardStatementRow
  cardCurrency: string
  activeLinkedAmount: number
  amountCentavos: number
  attribution: 'baseline' | 'link'
  source?: string
  note?: string
}) {
  const previousPaidAmountCentavos = input.statement.paid_amount
  const paymentInput = {
    statement: coreStatementPaymentState(input.statement),
    statementCurrency: input.statement.currency,
    cardCurrency: input.cardCurrency,
    activeLinkedAmount: input.activeLinkedAmount,
    amount: input.amountCentavos,
    today: dayjs().format('YYYY-MM-DD'),
  }
  const transition =
    input.attribution === 'baseline'
      ? planStatementBaselinePayment(paymentInput)
      : planStatementPaymentLink({ ...paymentInput, mode: 'apply_to_unpaid' })
  const newPaidAmountCentavos = transition.after.paidAmount
  const updatedStatement: CreditCardStatementRow = {
    ...input.statement,
    paid_amount: transition.after.paidAmount,
    unattributed_paid_amount: transition.after.unattributedPaidAmount,
    status: transition.after.status,
    source:
      input.attribution === 'baseline' && input.source !== undefined
        ? input.source
        : input.statement.source,
    note:
      input.attribution === 'baseline' && input.note !== undefined
        ? input.note
        : input.statement.note,
  }
  const payment = paymentAmounts(updatedStatement)

  return {
    statement: updatedStatement,
    preview: {
      statementId: input.statement.id,
      accountId: input.statement.account_id,
      previousPaidAmount: fromCentavos(previousPaidAmountCentavos),
      previousPaidAmountCentavos,
      newPaidAmount: fromCentavos(newPaidAmountCentavos),
      newPaidAmountCentavos,
      paidDelta: fromCentavos(input.amountCentavos),
      paidDeltaCentavos: input.amountCentavos,
      statementBalance: fromCentavos(input.statement.statement_balance),
      statementBalanceCentavos: input.statement.statement_balance,
      amountToPay: payment.amountToPay,
      amountToPayCentavos: payment.amountToPayCentavos,
      minimumPaymentDue: payment.minimumPaymentDue,
      minimumPaymentDueCentavos: payment.minimumPaymentDueCentavos,
      previousPaymentStatus: effectiveStatementStatus(input.statement),
      paymentStatus: effectiveStatementStatus(updatedStatement),
      dueDate: input.statement.due_date,
    },
  }
}

function resolveClosingDate(input: {
  statementEndDate?: string
  closingDate?: string
}): { success: true; date: string } | { success: false; reason: string; message: string } {
  if (input.statementEndDate && input.closingDate && input.statementEndDate !== input.closingDate) {
    return {
      success: false,
      reason: 'statement_date_conflict',
      message: 'Use either statementEndDate or closingDate, or pass the same date for both.',
    }
  }

  const date = input.statementEndDate ?? input.closingDate
  if (!date) {
    return {
      success: false,
      reason: 'statement_closing_date_required',
      message: 'statementEndDate or closingDate is required.',
    }
  }

  return { success: true, date }
}

function validateStatementDates(input: {
  statementStartDate?: string | null
  statementEndDate: string
  dueDate: string
}) {
  if (
    input.statementStartDate &&
    dayjs(input.statementStartDate).isAfter(dayjs(input.statementEndDate), 'day')
  ) {
    return {
      success: false as const,
      reason: 'invalid_statement_dates',
      message: 'statementStartDate must be on or before statementEndDate.',
    }
  }

  if (dayjs(input.dueDate).isBefore(dayjs(input.statementEndDate), 'day')) {
    return {
      success: false as const,
      reason: 'invalid_statement_dates',
      message: 'dueDate must be on or after the statement closing date.',
    }
  }

  return { success: true as const }
}

function getCreditCardAccountById(accountId: string) {
  const account = query<CreditCardAccountRow>('SELECT * FROM accounts WHERE id = $1 LIMIT 1', [
    accountId,
  ])[0]

  if (!account) {
    return {
      success: false as const,
      reason: 'account_not_found',
      message: `Account ${accountId} not found.`,
    }
  }
  if (!isAccountWriteEligible(account)) {
    return {
      success: false as const,
      reason: 'account_archived',
      message: `Account ${accountId} is archived. Unarchive it before using it for new writes.`,
    }
  }
  if ((account.account_mode ?? 'transactional') === 'snapshot_only') {
    return {
      success: false as const,
      reason: 'snapshot_only_account',
      message: `Account ${accountId} is snapshot-only and cannot be used for transaction ledger writes.`,
    }
  }
  if (account.type !== 'credit_card') {
    return {
      success: false as const,
      reason: 'not_credit_card',
      message: `Account ${accountId} is not a credit card account.`,
    }
  }

  return { success: true as const, account }
}

function resolveCreditCardAccount(accountId?: string, account?: string) {
  if (accountId && account) {
    return {
      success: false as const,
      reason: 'account_reference_conflict',
      message: 'Use either accountId or account, not both.',
    }
  }

  if (accountId) return getCreditCardAccountById(accountId)

  if (account) {
    const resolved = resolveAccountId(undefined, account)
    if (!resolved.success) return resolved
    return getCreditCardAccountById(resolved.id)
  }

  const cards = query<CreditCardAccountRow>(
    "SELECT * FROM accounts WHERE type = 'credit_card' AND is_archived = 0 ORDER BY name ASC, id ASC LIMIT 2"
  )
  if (cards.length === 0) {
    return {
      success: false as const,
      reason: 'credit_card_not_found',
      message: 'No active credit card accounts found. Provide accountId after creating one.',
    }
  }
  if (cards.length > 1) {
    return {
      success: false as const,
      reason: 'account_required',
      message: 'Multiple credit cards found. Provide accountId or account explicitly.',
    }
  }

  return { success: true as const, account: cards[0] }
}

function readStatementAccountById(accountId: string) {
  return query<StatementAccountFilterRow>(
    'SELECT id, type, is_archived FROM accounts WHERE id = $1 LIMIT 1',
    [accountId]
  )[0]
}

function checkStatementAccount(
  accountId: string,
  account: StatementAccountFilterRow | undefined,
  includeArchivedAccounts: boolean
) {
  if (!account) {
    return {
      success: false as const,
      reason: 'account_not_found',
      message: `Account ${accountId} not found.`,
    }
  }
  if (account.type !== 'credit_card') {
    return {
      success: false as const,
      reason: 'not_credit_card',
      message: `Account ${accountId} is not a credit card account.`,
    }
  }
  if (!isAccountWriteEligible(account) && !includeArchivedAccounts) {
    return {
      success: false as const,
      reason: 'account_archived',
      message: `Account ${accountId} is archived. Pass includeArchivedAccounts to list its statements.`,
    }
  }
  return { success: true as const, accountId: account.id }
}

function resolveStatementAccountFilter(
  accountId?: string,
  account?: string,
  includeArchivedAccounts = false
) {
  if (accountId && account) {
    return {
      success: false as const,
      reason: 'account_reference_conflict',
      message: 'Use either accountId or account, not both.',
    }
  }
  if (accountId) {
    return checkStatementAccount(
      accountId,
      readStatementAccountById(accountId),
      includeArchivedAccounts
    )
  }
  if (!account) return { success: true as const, accountId: null }

  const aliasAccountId = getAccountAliases()[normalizeAccountAlias(account)]
  if (aliasAccountId)
    return checkStatementAccount(
      aliasAccountId,
      readStatementAccountById(aliasAccountId),
      includeArchivedAccounts
    )

  const exact = readStatementAccountById(account)
  if (exact) return checkStatementAccount(account, exact, includeArchivedAccounts)

  const visible = query<{ id: string }>(
    `SELECT id FROM accounts
     WHERE type = 'credit_card' AND LOWER(name) = LOWER($1)
       ${includeArchivedAccounts ? '' : 'AND is_archived = 0'}
     ORDER BY id ASC
     LIMIT 2`,
    [account]
  )
  if (visible.length === 1) return { success: true as const, accountId: visible[0].id }
  if (visible.length > 1) {
    return {
      success: false as const,
      reason: 'account_match_ambiguous',
      message: `Account reference "${account}" matches multiple credit card accounts. Use accountId.`,
    }
  }
  if (
    !includeArchivedAccounts &&
    query<{ id: string }>(
      `SELECT id FROM accounts
       WHERE type = 'credit_card' AND LOWER(name) = LOWER($1) AND is_archived <> 0
       LIMIT 1`,
      [account]
    ).length > 0
  ) {
    return {
      success: false as const,
      reason: 'account_archived',
      message: `Account reference "${account}" only matches archived credit card accounts. Pass includeArchivedAccounts to list their statements.`,
    }
  }
  return {
    success: false as const,
    reason: 'credit_card_not_found',
    message: `Credit card account "${account}" not found.`,
  }
}

function resolveStatementCurrency(accountCurrency: string, currency?: string) {
  const normalizedAccountCurrency = normalizeCurrencyCode(accountCurrency)
  const normalizedCurrency = normalizeCurrencyCode(currency ?? accountCurrency)
  if (!normalizedAccountCurrency || !normalizedCurrency) {
    return {
      success: false as const,
      reason: 'statement_currency_invalid',
      message: 'Credit card statements require a valid account currency.',
    }
  }

  if (normalizedCurrency !== normalizedAccountCurrency) {
    return {
      success: false as const,
      reason: 'statement_currency_mismatch',
      message: `Statement currency ${normalizedCurrency} does not match credit card account currency ${normalizedAccountCurrency}.`,
    }
  }

  return { success: true as const, currency: normalizedCurrency }
}

function activeStatementPaymentAmount(statementId: string): number {
  const rows =
    query<{ amount: number }>(
      'SELECT amount FROM card_statement_payment_links WHERE statement_id = $1 AND voided_at IS NULL',
      [statementId]
    ) ?? []
  let total = 0
  for (const row of rows) {
    total += row.amount
    if (!Number.isSafeInteger(total)) throw new Error('Active payment allocation total is unsafe.')
  }
  return total
}

function assertStatementPaymentInvariant(statement: CreditCardStatementRow): number {
  const active = activeStatementPaymentAmount(statement.id)
  try {
    assertStatementPaymentEquation(coreStatementPaymentState(statement), active)
  } catch (error) {
    throw new Error(
      `Statement ${statement.id} payment evidence is inconsistent; repair it before changing the statement.`,
      { cause: error }
    )
  }
  return active
}

function getStatement(statementId: string): CreditCardStatementRow | null {
  return (
    (query<CreditCardStatementRow>(
      `SELECT s.*, a.name as account_name, a.currency as account_currency, a.type as account_type,
              a.is_archived as account_is_archived
       FROM credit_card_statements s
       LEFT JOIN accounts a ON s.account_id = a.id
       WHERE s.id = $1
       LIMIT 1`,
      [statementId]
    ) ?? [])[0] ?? null
  )
}

function ensureStatementWritable(statement: CreditCardStatementRow) {
  if (statement.account_is_archived !== 0) {
    return {
      success: false as const,
      reason: 'account_archived',
      message: `Account ${statement.account_id} is archived. Unarchive it before changing linked statements.`,
    }
  }
  if (statement.account_type && statement.account_type !== 'credit_card') {
    return {
      success: false as const,
      reason: 'not_credit_card',
      message: `Account ${statement.account_id} is not a credit card account.`,
    }
  }
  return { success: true as const }
}

function statementConflictExists(
  accountId: string,
  statementEndDate: string,
  excludingId?: string
) {
  const params: unknown[] = [accountId, statementEndDate]
  const idFilter = excludingId ? ' AND id <> $3' : ''
  if (excludingId) params.push(excludingId)
  const existing = (query<{ id: string }>(
    `SELECT id FROM credit_card_statements WHERE account_id = $1 AND statement_end_date = $2${idFilter} LIMIT 1`,
    params
  ) ?? [])[0]
  return existing ?? null
}

function dateForDayInMonth(month: dayjs.Dayjs, day: number): dayjs.Dayjs {
  return month.date(Math.min(day, month.daysInMonth()))
}

function nextDateForDayAfter(day: number, afterDate: dayjs.Dayjs): dayjs.Dayjs {
  const sameMonth = dateForDayInMonth(afterDate, day)
  if (sameMonth.isAfter(afterDate, 'day')) return sameMonth
  return dateForDayInMonth(afterDate.add(1, 'month'), day)
}

function previousClosingBefore(closingDate: dayjs.Dayjs, closingDay: number): dayjs.Dayjs {
  const previousMonth = closingDate.subtract(1, 'month')
  return dateForDayInMonth(previousMonth, closingDay)
}

function cycleForDate(input: {
  closingDay: number
  dueDay: number
  date: dayjs.Dayjs
  explicitClosingDate?: string
  explicitDueDate?: string
}) {
  const currentCycleClosing = input.explicitClosingDate
    ? dayjs(input.explicitClosingDate)
    : (() => {
        const thisMonthClosing = dateForDayInMonth(input.date, input.closingDay)
        return input.date.isAfter(thisMonthClosing, 'day')
          ? dateForDayInMonth(input.date.add(1, 'month'), input.closingDay)
          : thisMonthClosing
      })()
  const previousClosing = previousClosingBefore(currentCycleClosing, input.closingDay)
  const nextCycleClosing = dateForDayInMonth(currentCycleClosing.add(1, 'month'), input.closingDay)
  const currentCycleExpectedDue = input.explicitDueDate
    ? dayjs(input.explicitDueDate)
    : nextDateForDayAfter(input.dueDay, currentCycleClosing)
  const nextCycleExpectedDue = nextDateForDayAfter(input.dueDay, nextCycleClosing)

  return {
    currentCycleStartDate: previousClosing.add(1, 'day').format('YYYY-MM-DD'),
    currentCycleClosingDate: currentCycleClosing.format('YYYY-MM-DD'),
    currentCycleExpectedDueDate: currentCycleExpectedDue.format('YYYY-MM-DD'),
    nextCycleStartDate: currentCycleClosing.add(1, 'day').format('YYYY-MM-DD'),
    nextClosingDate: nextCycleClosing.format('YYYY-MM-DD'),
    nextCycleExpectedDueDate: nextCycleExpectedDue.format('YYYY-MM-DD'),
  }
}

function getCurrentPeriodSpending(
  card: CreditCardAccountRow,
  latest: CreditCardStatementRow | null,
  asOf: dayjs.Dayjs
) {
  const endDate = asOf.format('YYYY-MM-DD')
  const scheduledClosing = card.statement_closing_day
    ? previousDateForDay(card.statement_closing_day, asOf)
    : null
  const statementClosing = latest ? dayjs(latest.statement_end_date) : null
  const closing =
    scheduledClosing && (!statementClosing || scheduledClosing.isAfter(statementClosing, 'day'))
      ? scheduledClosing
      : statementClosing
  const startDate = (closing ? closing.add(1, 'day') : asOf.startOf('month')).format('YYYY-MM-DD')
  const basis = scheduledClosing
    ? 'billing_cycle'
    : closing
      ? 'since_last_statement'
      : 'calendar_month'
  const window = { startDate, endDate, basis }
  const incomplete = (reason: string) => ({
    ...window,
    complete: false as const,
    reason,
    spending: null,
    spendingCentavos: null,
  })

  const cardCurrency = normalizeCurrencyCode(card.currency)
  if (!cardCurrency) return incomplete('unknown_account_currency')
  const failure = reportingReadFailure(startDate, endDate, { accountId: card.id })
  if (failure) return incomplete(failure.reason)

  const spending = query<{ currency: string; total: number }>(
    `SELECT UPPER(TRIM(t.currency)) AS currency, SUM(t.amount) AS total
     FROM transactions t
     WHERE t.account_id = $1 AND t.type = 'expense'
       AND t.date >= $2 AND t.date <= $3 AND ${CASH_FLOW_SQL}
     GROUP BY UPPER(TRIM(t.currency))`,
    [card.id, startDate, endDate]
  )
  if (spending.length > 1 || (spending[0] && spending[0].currency !== cardCurrency))
    return incomplete('currency_mismatch')
  const total = spending[0]?.total ?? 0
  return {
    ...window,
    complete: true as const,
    spending: fromCentavos(total),
    spendingCentavos: total,
  }
}

type StatementTotalsInput = {
  currency: string
  statementBalanceCentavos: number
  amountToPayCentavos: number
  minimumPaymentDueCentavos: number
}

const UNKNOWN_DUE_LABEL: Record<UnknownDueReason, string> = {
  statement_missing: 'statement missing',
  statement_currency_missing: 'statement has no stored currency',
  statement_outdated: 'latest statement is outdated',
}

/** The issuer owes the cardholder any positive balance. */
const creditBalanceCentavos = (balance: number) => Math.max(balance, 0)

/** Card balances and limits use the card currency; statement amounts use the statement
 * currency. An amount is never added to another currency's total or relabeled. Dues are summed
 * from known statements only; a card without one is listed as unknown, never counted as 0. */
function cardTotalsByCurrency(
  rows: ReadonlyArray<{
    card: CreditCardAccountRow
    statement: StatementTotalsInput | null
    dueReason: UnknownDueReason | null
  }>
) {
  const cardAmounts: Array<CurrencyAmount & { creditCentavos: number }> = []
  const cardLimits: CurrencyAmount[] = []
  const currenciesWithUnknownLimit = new Set<string>()
  const statements: Array<{ currency: string; statement: StatementTotalsInput }> = []
  const unknownCurrencyCards: Array<{ id: string; name: string }> = []
  const unknownDueCards: Array<{
    id: string
    name: string
    reason: UnknownDueReason
    currency: string
  }> = []
  for (const { card, statement, dueReason } of rows) {
    const cardCurrency = normalizeCurrencyCode(card.currency)
    const statementCurrency = statement ? normalizeCurrencyCode(statement.currency) : null
    if (!cardCurrency || statementCurrency === '')
      unknownCurrencyCards.push({ id: card.id, name: card.name })
    if (cardCurrency) {
      cardAmounts.push({
        currency: cardCurrency,
        amountCentavos: owedBalanceCentavos(card.balance),
        creditCentavos: creditBalanceCentavos(card.balance),
      })
      if (card.credit_limit === null) currenciesWithUnknownLimit.add(cardCurrency)
      else cardLimits.push({ currency: cardCurrency, amountCentavos: card.credit_limit })
    }
    if (statement && statementCurrency && dueReason === null)
      statements.push({ currency: statementCurrency, statement })
    if (dueReason)
      unknownDueCards.push({
        id: card.id,
        name: card.name,
        reason: dueReason,
        currency: cardCurrency,
      })
  }
  const totalsOf = (amounts: CurrencyAmount[]) =>
    new Map(
      aggregateCentavosByCurrency(amounts).map((total) => [total.currency, total.amountCentavos])
    )
  const balances = totalsOf(cardAmounts)
  const credits = totalsOf(
    cardAmounts.map(({ currency, creditCentavos }) => ({
      currency,
      amountCentavos: creditCentavos,
    }))
  )
  const limits = totalsOf(cardLimits)
  const statementTotals = (pick: (statement: StatementTotalsInput) => number) =>
    totalsOf(
      statements.map(({ currency, statement }) => ({ currency, amountCentavos: pick(statement) }))
    )
  const statementBalances = statementTotals((statement) => statement.statementBalanceCentavos)
  const amountsToPay = statementTotals((statement) => statement.amountToPayCentavos)
  const minimumsDue = statementTotals((statement) => statement.minimumPaymentDueCentavos)
  const currencies = [...new Set([...balances.keys(), ...statementBalances.keys()])].sort()

  return {
    unknownCurrencyCards,
    cardsWithUnknownDue: unknownDueCards.map(({ id, name, reason }) => ({ id, name, reason })),
    totalsByCurrency: currencies.map((currency) => {
      const balance = balances.get(currency) ?? 0
      const limit = currenciesWithUnknownLimit.has(currency) ? null : (limits.get(currency) ?? null)
      const knownDueCount = statements.filter((entry) => entry.currency === currency).length
      return {
        currency,
        cardCount: cardAmounts.filter((amount) => amount.currency === currency).length,
        totalBalance: fromCentavos(balance),
        totalCreditBalance: fromCentavos(credits.get(currency) ?? 0),
        totalLimit: limit === null ? null : fromCentavos(limit),
        totalAvailable: limit === null ? null : fromCentavos(limit - balance),
        overallUtilization:
          limit !== null && limit > 0 ? Math.round((balance / limit) * 100) : null,
        totalStatementBalance: fromCentavos(statementBalances.get(currency) ?? 0),
        totalAmountToPay: knownDueCount > 0 ? fromCentavos(amountsToPay.get(currency) ?? 0) : null,
        totalMinimumDue: knownDueCount > 0 ? fromCentavos(minimumsDue.get(currency) ?? 0) : null,
        dueComplete: !unknownDueCards.some((card) => card.currency === currency),
        cardsWithUnknownDue: unknownDueCards
          .filter((card) => card.currency === currency)
          .map(({ id, name, reason }) => ({ id, name, reason })),
      }
    }),
  }
}

/** Cards whose amount due cannot be computed: no known total is ever inferred for them. */
function withUnresolvedCards<T extends { reason: string | null; unresolvedIds: readonly string[] }>(
  conversion: T,
  cardIds: readonly string[]
) {
  if (cardIds.length === 0) return conversion
  return {
    ...conversion,
    complete: false as const,
    reason: conversion.reason ?? 'statement_missing',
    totalCentavos: null,
    unresolvedIds: [...conversion.unresolvedIds, ...cardIds].sort(),
  }
}

function unknownDueSentence(cards: ReadonlyArray<{ name: string; reason: UnknownDueReason }>) {
  return `Amount due unknown for: ${cards.map((card) => `${card.name} (${UNKNOWN_DUE_LABEL[card.reason]})`).join(', ')}.`
}

/** Known statement dues for one currency; says so when other cards' dues are unknown. */
function dueSentence(
  total: {
    totalAmountToPay: number | null
    totalMinimumDue: number | null
    dueComplete: boolean
    cardsWithUnknownDue: ReadonlyArray<{ name: string; reason: UnknownDueReason }>
  },
  label: (amount: number) => string
) {
  if (total.totalAmountToPay === null || total.totalMinimumDue === null)
    return total.cardsWithUnknownDue.length > 0
      ? `Statements due: unknown. ${unknownDueSentence(total.cardsWithUnknownDue)}`
      : 'Statements due: no statement recorded in this currency.'
  const known = `${label(total.totalAmountToPay)} total, ${label(total.totalMinimumDue)} minimum`
  return total.dueComplete
    ? `Statements due: ${known}.`
    : `Statements due (known only; incomplete): ${known}. ${unknownDueSentence(total.cardsWithUnknownDue)}`
}

// A tied updated_at is possible. Compare the entire stored statement, leaving joined
// account fields to the separate account and currency checks under the same lock.
function sameStatement(a: CreditCardStatementRow, b: CreditCardStatementRow) {
  return (
    a.id === b.id &&
    a.account_id === b.account_id &&
    a.statement_start_date === b.statement_start_date &&
    a.statement_end_date === b.statement_end_date &&
    a.due_date === b.due_date &&
    a.statement_balance === b.statement_balance &&
    a.minimum_payment === b.minimum_payment &&
    a.paid_amount === b.paid_amount &&
    a.unattributed_paid_amount === b.unattributed_paid_amount &&
    a.currency === b.currency &&
    a.status === b.status &&
    a.source === b.source &&
    a.note === b.note &&
    a.created_at === b.created_at &&
    a.updated_at === b.updated_at
  )
}

/** Recheck the same target and amounts after taking the write lock, including a missing latest statement. */
function lockPaymentStatement(
  cardId: string,
  selected: CreditCardStatementRow | null,
  useLatest: boolean
) {
  const current = useLatest
    ? readLatestStatementForAccount(cardId, null)
    : selected
      ? getStatement(selected.id)
      : null
  if (!selected && !current) return null
  if (
    !selected ||
    !current ||
    current.account_id !== cardId ||
    !sameStatement(current, selected)
  ) {
    throw new Error('Credit card statement changed; retry the payment.')
  }
  return current
}

const recordCardPayment: ToolDefinition = {
  name: 'record-card-payment',
  description:
    'Record or preview a credit-card payment as an accounting transfer, cleanup expense, or statement-only payment update.',
  schema: z.object({
    fromAccount: boundedIdentifier(
      'Source account reference',
      'Paying account alias, ID, or exact name. Required unless mode is statement-payment-only',
      128
    ).optional(),
    cardAccount: boundedIdentifier('Card account reference', 'Credit card alias, ID, or exact name', 128),
    amount: positiveMoneyAmount('Payment amount in the card currency unit'),
    date: isoDate('Payment date').optional(),
    mode: cardPaymentModeSchema.optional().default('transfer'),
    statementId: boundedIdentifier('Statement ID', 'Statement to mark as paid', 128).optional(),
    applyToLatestStatement: z
      .boolean()
      .optional()
      .default(false)
      .describe('Apply the payment amount to the latest statement for the card account'),
    description: boundedText('Description', 'Transaction description', 240).optional(),
    category: boundedText(
      'Category reference',
      'Category ID or exact category name for cleanup-expense mode',
      128
    ).optional(),
    notes: z.string().trim().max(2000).optional().describe('Transaction notes'),
    source: z.string().trim().max(120).optional().describe('Automation source or origin label'),
    note: z.string().trim().max(1000).optional().describe('Workflow changelog note'),
    dryRun: z.boolean().optional().default(false).describe('Validate and preview without writing'),
    allowDuplicate: z
      .boolean()
      .optional()
      .default(false)
      .describe('Allow recording even when a similar transaction already exists'),
  }),
  effects: {
    writesTo: [
      'transactions',
      'accounts',
      'credit_card_statements',
      'card_statement_payment_links',
      'audit_log',
      'app_data_state',
    ],
  },
  execute: async ({
    fromAccount,
    cardAccount,
    amount,
    date,
    mode,
    statementId,
    applyToLatestStatement,
    description,
    category,
    notes,
    source,
    note,
    dryRun,
    allowDuplicate,
  }) => {
    const belowOneCentavo = belowOneCentavoFailure([amount])
    if (belowOneCentavo) return belowOneCentavo
    const paymentDate = date ?? dayjs().format('YYYY-MM-DD')
    const amountCentavos = toCentavos(amount)
    const warnings: Array<{ type: string; message: string; [key: string]: unknown }> = []

    const resolvedCard = resolveCreditCardAccount(undefined, cardAccount)
    if (!resolvedCard.success) return resolvedCard
    const card = resolvedCard.account

    let sourceAccount: PaymentSourceAccountRow | null = null
    if (mode !== 'statement-payment-only') {
      if (!fromAccount) {
        return {
          success: false,
          reason: 'from_account_required',
          message: 'fromAccount is required unless mode is statement-payment-only.',
        }
      }
      const resolvedSource = resolvePaymentSourceAccount(fromAccount)
      if (!resolvedSource.success) return resolvedSource
      sourceAccount = resolvedSource.account
      if (
        normalizeCurrencyCode(sourceAccount.currency ?? undefined) !==
        normalizeCurrencyCode(card.currency)
      ) {
        return {
          success: false,
          reason: 'currency_mismatch',
          message: `Payment source currency ${sourceAccount.currency} does not match card currency ${card.currency}.`,
        }
      }
    }

    let categoryId: string | null = null
    if (mode === 'cleanup-expense') {
      if (!category) {
        return {
          success: false,
          reason: 'category_required',
          message:
            'category is required for cleanup-expense mode so the cleanup spend is explicit.',
        }
      }
      const resolvedCategory = resolveCategoryId(category, 'expense')
      if (!resolvedCategory.success) return resolvedCategory
      categoryId = resolvedCategory.id
    }

    if (mode !== 'cleanup-expense' && category) {
      warnings.push({
        type: 'category_ignored',
        message: 'category is only used for cleanup-expense mode and will be ignored.',
      })
    }

    let selectedStatement: CreditCardStatementRow | null = null
    if (statementId) {
      selectedStatement = getStatement(statementId)
      if (!selectedStatement) {
        return {
          success: false,
          reason: 'statement_not_found',
          message: `Credit card statement ${statementId} not found.`,
        }
      }
      const writable = ensureStatementWritable(selectedStatement)
      if (!writable.success) return writable
      if (selectedStatement.account_id !== card.id) {
        return {
          success: false,
          reason: 'statement_card_mismatch',
          message: `Statement ${statementId} belongs to account ${selectedStatement.account_id}, not ${card.id}.`,
        }
      }
    } else if (applyToLatestStatement) {
      selectedStatement = readLatestStatementForAccount(card.id, null)
      if (!selectedStatement) {
        warnings.push({
          type: 'statement_not_found',
          message:
            'No latest statement exists for this card account; no statement paid amount will be updated.',
        })
      }
    }

    const selectedStatementActiveAmount = selectedStatement
      ? assertStatementPaymentInvariant(selectedStatement)
      : 0

    if (mode === 'statement-payment-only' && !selectedStatement) {
      return {
        success: false,
        reason: 'statement_required',
        message:
          'statement-payment-only mode requires statementId or applyToLatestStatement with an existing statement.',
        warnings,
      }
    }

    let statementImpact
    try {
      statementImpact = selectedStatement
        ? buildStatementPaymentImpact({
            statement: selectedStatement,
            cardCurrency: card.currency,
            activeLinkedAmount: selectedStatementActiveAmount,
            amountCentavos,
            attribution: mode === 'statement-payment-only' ? 'baseline' : 'link',
            source,
            note,
          })
        : null
    } catch (error) {
      if (!(error instanceof StatementDenominationError)) throw error
      return { success: false, reason: error.reason, message: error.message }
    }

    const transactionDescription =
      description ??
      (mode === 'cleanup-expense'
        ? `Credit card payment cleanup: ${card.name}`
        : `Credit card payment: ${card.name}`)
    const transactionPreview: CardPaymentTransactionPreview | null =
      mode === 'statement-payment-only' || !sourceAccount
        ? null
        : {
            id: generateId(),
            accountId: sourceAccount.id,
            accountName: sourceAccount.name,
            transferToAccountId: mode === 'transfer' ? card.id : null,
            transferToAccountName: mode === 'transfer' ? card.name : null,
            categoryId,
            type: mode === 'transfer' ? 'transfer' : 'expense',
            amount: fromCentavos(amountCentavos),
            amountCentavos,
            currency: normalizeCurrencyCode(sourceAccount.currency ?? card.currency),
            description: transactionDescription,
            notes: notes ?? null,
            source: source ?? null,
            note: note ?? null,
            status: 'posted',
            date: paymentDate,
          }
    if (transactionPreview) {
      try {
        assertCardPaymentLedger(transactionPreview, sourceAccount!, card)
      } catch (error) {
        return {
          success: false,
          reason: 'invalid_ledger_evidence',
          message: `Invalid payment ledger evidence: ${error instanceof Error ? error.message : String(error)}. Correct the account evidence before recording a payment.`,
        }
      }
    }

    const balanceImpact = buildCardPaymentBalanceImpact({
      mode,
      amountCentavos,
      fromAccount: sourceAccount,
      cardAccount: card,
    })

    if (
      balanceImpact.accounts.some(
        (change) =>
          !Number.isSafeInteger(change.previousBalanceCentavos) ||
          !Number.isSafeInteger(change.deltaCentavos) ||
          !Number.isSafeInteger(change.newBalanceCentavos)
      )
    ) {
      return {
        success: false,
        reason: 'unsafe_amount',
        message: 'A card payment balance would exceed the safe centavo range.',
      }
    }

    const checkDuplicate = () => {
      const duplicateCheck = transactionPreview
        ? findTransactionDuplicate({
            accountId: transactionPreview.accountId,
            date: transactionPreview.date,
            amountCentavos,
            type: transactionPreview.type,
            status: transactionPreview.status,
            transferToAccountId: transactionPreview.transferToAccountId,
            description: transactionPreview.description,
          })
        : null
      const duplicateWarnings = duplicateCheck ? cardPaymentDuplicateWarnings(duplicateCheck) : []
      return { duplicateCheck, duplicateWarnings }
    }

    const wouldCreateTransactions = transactionPreview ? [transactionPreview] : []
    const wouldUpdateStatements = statementImpact ? [statementImpact.preview] : []
    const paymentLinkId = transactionPreview && selectedStatement ? generateId() : null
    const paymentLinkPreview: CardPaymentLinkEvidencePreview | null =
      paymentLinkId && transactionPreview && selectedStatement && statementImpact
        ? {
            id: paymentLinkId,
            statementId: selectedStatement.id,
            transactionId: transactionPreview.id,
            originalStatementId: selectedStatement.id,
            originalTransactionId: transactionPreview.id,
            requestedTransactionId: transactionPreview.id,
            amount: fromCentavos(amountCentavos),
            amountCentavos,
            mode: 'apply_to_unpaid' as const,
            source: source ?? null,
            note: note ?? null,
            createdAt: null,
            voidedAt: null,
          }
        : null
    const transactionAuditPreview = transactionPreview
      ? {
          entity: 'transaction',
          entityId: transactionPreview.id,
          action: 'create',
          before: null,
          after: {
            transaction: cardPaymentTransactionSnapshot(transactionPreview),
            balances: balanceImpact.accounts.map((change) => ({
              accountId: change.accountId,
              balanceCentavos: change.newBalanceCentavos,
              balance: change.newBalance,
            })),
          },
          source: source ?? null,
          note: note ?? null,
          balanceChanges: balanceImpact.accounts,
        }
      : null
    const statementAuditPreview = statementImpact
      ? {
          entity: 'credit_card_statement',
          entityId: statementImpact.statement.id,
          action: 'update',
          before: { statement: statementAuditSnapshot(selectedStatement!) },
          after: { statement: statementAuditSnapshot(statementImpact.statement) },
          source: source ?? null,
          note: note ?? null,
        }
      : null
    const paymentLinkAuditPreview =
      paymentLinkPreview && statementImpact && selectedStatement && transactionPreview
        ? {
            entity: 'card_statement_payment_link',
            entityId: paymentLinkPreview.id,
            action: 'record-payment',
            before: {
              link: null,
              statement: paymentLinkStatementAuditSnapshot(selectedStatement),
            },
            after: {
              link: paymentLinkPreview,
              statement: paymentLinkStatementAuditSnapshot(statementImpact.statement),
              evidence: {
                shape: mode === 'transfer' ? 'canonical_transfer' : 'ordinary_bank_expense',
                requestedTransactionId: transactionPreview.id,
                canonicalTransactionId: transactionPreview.id,
                aliasTransactionIds: [transactionPreview.id],
                eligibleCapacityCentavos: amountCentavos,
                activeLinkedAmountBeforeCentavos: 0,
                explicitRepaymentConfirmation: mode === 'cleanup-expense',
              },
            },
            source: source ?? null,
            note: note ?? null,
          }
        : null

    if (dryRun) {
      const { duplicateCheck, duplicateWarnings } = checkDuplicate()
      return {
        success: true,
        action: 'recorded' as const,
        dryRun: true,
        mode,
        amount: fromCentavos(amountCentavos),
        amountCentavos,
        wouldCreateTransactions,
        wouldUpdateStatements,
        wouldCreatePaymentLinks: paymentLinkPreview ? [paymentLinkPreview] : [],
        balanceImpact,
        statementImpact: statementImpact?.preview ?? null,
        duplicateWarnings,
        duplicatePolicy: duplicateCheck?.match
          ? {
              allowDuplicate,
              applyBlocked: !allowDuplicate,
              reason: transactionDuplicateReason(duplicateCheck.match.kind),
            }
          : { allowDuplicate, applyBlocked: false, reason: null },
        warnings,
        auditPreview: [
          transactionAuditPreview,
          paymentLinkAuditPreview ?? statementAuditPreview,
        ].filter(Boolean),
        message: `Dry run: ${mode} card payment for ${card.name} would be recorded.`,
      }
    }

    return transaction(() => {
      const { duplicateCheck, duplicateWarnings } = checkDuplicate()
      if (duplicateCheck?.match && !allowDuplicate) {
        return {
          success: false,
          reason: transactionDuplicateReason(duplicateCheck.match.kind),
          duplicate: duplicateCheck.match,
          duplicateCheck,
          duplicateWarnings,
          message:
            duplicateCheck.match.kind === 'exact_duplicate'
              ? `Exact duplicate transaction ${duplicateCheck.match.existingTransactionId} already exists. Re-run with allowDuplicate to record it anyway.`
              : `Potential duplicate transaction ${duplicateCheck.match.existingTransactionId} is within ${duplicateCheck.match.windowDays} days with similar description. Re-run with allowDuplicate to record it anyway.`,
        }
      }

      let appliedPaymentLink = paymentLinkPreview
      const lockedStatement = lockPaymentStatement(
        card.id,
        selectedStatement,
        !statementId && applyToLatestStatement
      )
      if (transactionPreview) {
        const lockedSource = readPaymentSourceAccount(sourceAccount!.id)
        const lockedCard = getCreditCardAccountById(card.id)
        if (
          !lockedSource.success ||
          !lockedCard.success ||
          lockedSource.account.balance !== sourceAccount!.balance ||
          lockedCard.account.balance !== card.balance ||
          normalizeCurrencyCode(lockedSource.account.currency ?? undefined) !==
            transactionPreview.currency ||
          normalizeCurrencyCode(lockedCard.account.currency) !== transactionPreview.currency
        ) {
          throw new Error('A payment account changed; retry the card payment.')
        }
        assertCardPaymentLedger(transactionPreview, lockedSource.account, lockedCard.account)
        execute(
          `INSERT INTO transactions
             (id, account_id, category_id, transfer_to_account_id, type, amount, currency, description, notes, status, source, note, date)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            transactionPreview.id,
            transactionPreview.accountId,
            transactionPreview.categoryId,
            transactionPreview.transferToAccountId,
            transactionPreview.type,
            transactionPreview.amountCentavos,
            transactionPreview.currency,
            transactionPreview.description,
            transactionPreview.notes,
            transactionPreview.status,
            transactionPreview.source,
            transactionPreview.note,
            transactionPreview.date,
          ]
        )
        for (const change of balanceImpact.accounts) {
          const update = execute(
            `UPDATE accounts SET balance = balance + $1,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id = $2 AND balance = $3 AND is_archived = 0
               AND COALESCE(account_mode, 'transactional') = 'transactional'`,
            [change.deltaCentavos, change.accountId, change.previousBalanceCentavos]
          )
          assertSingleRowUpdated(update, `Payment account ${change.accountId} changed; retry.`)
        }
        writeAuditLog({
          entity: 'transaction',
          entityId: transactionPreview.id,
          action: 'create',
          before: null,
          after: transactionAuditPreview?.after ?? null,
          source,
          note,
        })
      }

      if (statementImpact && transactionPreview && paymentLinkId) {
        const applied = applyExistingPaymentLink({
          id: paymentLinkId,
          statementId: statementImpact.statement.id,
          transactionId: transactionPreview.id,
          amountCentavos,
          mode: 'apply_to_unpaid',
          explicitRepaymentConfirmation: mode === 'cleanup-expense',
          source,
          note,
          action: 'record-payment',
        })
        appliedPaymentLink = {
          ...paymentLinkPreview!,
          transactionId: applied.plan.link.transaction_id!,
          originalTransactionId: applied.plan.link.original_transaction_id,
          createdAt: applied.plan.link.created_at,
        }
      } else if (statementImpact && lockedStatement) {
        const lockedActiveAmount = assertStatementPaymentInvariant(lockedStatement)
        const lockedCard = getCreditCardAccountById(card.id)
        if (!lockedCard.success) throw new Error(lockedCard.message)
        const lockedImpact = buildStatementPaymentImpact({
          statement: lockedStatement,
          cardCurrency: lockedCard.account.currency,
          activeLinkedAmount: lockedActiveAmount,
          amountCentavos,
          attribution: 'baseline',
          source,
          note,
        })
        const updateResult = execute(
          `UPDATE credit_card_statements
           SET unattributed_paid_amount = $1, paid_amount = $2, status = $3, source = $4, note = $5,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = $6 AND paid_amount = $7 AND unattributed_paid_amount = $8`,
          [
            lockedImpact.statement.unattributed_paid_amount,
            lockedImpact.statement.paid_amount,
            lockedImpact.statement.status,
            lockedImpact.statement.source,
            lockedImpact.statement.note,
            lockedImpact.statement.id,
            selectedStatement!.paid_amount,
            selectedStatement!.unattributed_paid_amount ?? selectedStatement!.paid_amount,
          ]
        )
        assertSingleRowUpdated(
          updateResult,
          `Credit card statement ${statementImpact.statement.id} could not be updated safely.`
        )
        writeAuditLog({
          entity: 'credit_card_statement',
          entityId: lockedImpact.statement.id,
          action: 'update',
          before: { statement: statementAuditSnapshot(lockedStatement) },
          after: { statement: statementAuditSnapshot(lockedImpact.statement) },
          source,
          note,
        })
      }

      return {
        success: true,
        action: 'recorded' as const,
        dryRun: false,
        mode,
        transactions: wouldCreateTransactions,
        updatedStatements: wouldUpdateStatements,
        paymentLinks: appliedPaymentLink ? [appliedPaymentLink] : [],
        balanceImpact,
        statementImpact: statementImpact?.preview ?? null,
        duplicateWarnings,
        warnings,
        message: `${mode} card payment for ${card.name} recorded.`,
      }
    })
  },
}

const creditCardCycleExplain: ToolDefinition = {
  name: 'credit-card-cycle-explain',
  description:
    'Explain a credit-card statement cycle, due-date status, next upcoming due date, and optional purchase-date classification.',
  schema: z.object({
    accountId: boundedIdentifier('Account ID', 'Credit card account ID', 128).optional(),
    account: boundedIdentifier(
      'Account reference',
      'Credit card account alias, ID, or exact name',
      128
    ).optional(),
    asOf: isoDate('Date to explain the cycle from').optional(),
    purchaseDate: isoDate('Optional purchase date to classify into a statement cycle').optional(),
    closingDate: isoDate('Explicit current cycle closing date override').optional(),
    dueDate: isoDate('Explicit current cycle expected due date override').optional(),
  }),
  effects: { readOnly: true, writesTo: [] },
  execute: async ({ accountId, account, asOf, purchaseDate, closingDate, dueDate }) => {
    const resolved = resolveCreditCardAccount(accountId, account)
    if (!resolved.success) return resolved
    const card = resolved.account
    const asOfDate = dayjs(asOf ?? dayjs().format('YYYY-MM-DD'))
    const closingDay =
      card.statement_closing_day ?? (closingDate ? dayjs(closingDate).date() : null)
    const dueDay = card.payment_due_day ?? (dueDate ? dayjs(dueDate).date() : null)

    if (!closingDay || !dueDay) {
      return {
        success: false,
        reason: 'cycle_settings_required',
        message:
          'Credit-card cycle explanation requires statement closing and payment due days, or explicit closingDate and dueDate overrides.',
      }
    }

    const cycle = cycleForDate({
      closingDay,
      dueDay,
      date: asOfDate,
      explicitClosingDate: closingDate,
      explicitDueDate: dueDate,
    })
    const latest = readLatestStatementForAccount(card.id, asOfDate.format('YYYY-MM-DD'))
    const latestPaymentStatus = latest ? effectiveStatementStatus(latest, asOfDate) : null
    const latestPayment = latest ? paymentAmounts(latest) : null
    const latestDuePassed = latest ? dayjs(latest.due_date).isBefore(asOfDate, 'day') : null
    const latestStatement = latest
      ? {
          ...statementSnapshot({ ...latest, account_name: card.name }),
          paymentStatus: latestPaymentStatus,
          duePassed: latestDuePassed,
        }
      : null
    const latestStatementHasFutureDue =
      latest && latestPayment && latestPayment.amountToPayCentavos > 0 && !latestDuePassed
    const nextUpcomingDueDate = latestStatementHasFutureDue
      ? latest.due_date
      : cycle.currentCycleExpectedDueDate

    let purchaseClassification: null | {
      purchaseDate: string
      cycleStartDate: string
      cycleClosingDate: string
      expectedDueDate: string
      classification: string
      summary: string
    } = null
    if (purchaseDate) {
      const purchase = dayjs(purchaseDate)
      const purchaseCycle = cycleForDate({ closingDay, dueDay, date: purchase })
      const classification =
        latest &&
        !purchase.isAfter(dayjs(latest.statement_end_date), 'day') &&
        !purchase.isBefore(dayjs(latest.statement_start_date ?? latest.statement_end_date), 'day')
          ? 'latest_statement'
          : purchase.isBefore(asOfDate, 'day')
            ? 'past_cycle_or_current_unstatemented'
            : 'current_or_future_cycle'
      purchaseClassification = {
        purchaseDate,
        cycleStartDate: purchaseCycle.currentCycleStartDate,
        cycleClosingDate: purchaseCycle.currentCycleClosingDate,
        expectedDueDate: purchaseCycle.currentCycleExpectedDueDate,
        classification,
        summary: `A purchase on ${purchaseDate} is expected to close on ${purchaseCycle.currentCycleClosingDate} and be due on ${purchaseCycle.currentCycleExpectedDueDate}.`,
      }
    }

    const humanSummary = latest
      ? `${card.name}: latest statement closed ${latest.statement_end_date} and is ${latestPaymentStatus} with ${latestPayment?.amountToPay.toFixed(2)} ${latest.currency} remaining. Current cycle closes ${cycle.currentCycleClosingDate} and is expected due ${cycle.currentCycleExpectedDueDate}.`
      : `${card.name}: no persisted statements yet. Current cycle closes ${cycle.currentCycleClosingDate} and is expected due ${cycle.currentCycleExpectedDueDate}.`

    return {
      success: true,
      account: {
        id: card.id,
        name: card.name,
        currency: card.currency,
        statementClosingDay: card.statement_closing_day ?? null,
        paymentDueDay: card.payment_due_day ?? null,
      },
      asOf: asOfDate.format('YYYY-MM-DD'),
      latestStatement,
      latestStatementDueDate: latest?.due_date ?? null,
      latestStatementPaymentStatus: latestPaymentStatus,
      latestStatementDuePassed: latestDuePassed,
      currentCycleStartDate: cycle.currentCycleStartDate,
      currentCycleClosingDate: cycle.currentCycleClosingDate,
      currentCycleExpectedDueDate: cycle.currentCycleExpectedDueDate,
      nextCycleStartDate: cycle.nextCycleStartDate,
      nextClosingDate: cycle.nextClosingDate,
      nextCycleExpectedDueDate: cycle.nextCycleExpectedDueDate,
      nextUpcomingDueDate,
      purchaseClassification,
      summary: humanSummary,
      message: humanSummary,
    }
  },
}

const createCreditCardStatement: ToolDefinition = {
  name: 'create-credit-card-statement',
  description:
    'Create a persisted credit-card statement with closing/due dates, statement balance, minimum payment, paid amount, status, source, and note.',
  schema: z.object({
    accountId: boundedIdentifier('Account ID', 'Credit card account ID', 128).optional(),
    account: boundedIdentifier(
      'Account reference',
      'Credit card account alias, ID, or exact name',
      128
    ).optional(),
    statementStartDate: isoDate('Statement period start date').optional(),
    statementEndDate: isoDate('Statement period end/closing date').optional(),
    closingDate: isoDate('Alias for statementEndDate/closing date').optional(),
    dueDate: isoDate('Payment due date'),
    statementBalance: nonNegativeMoneyAmount('Statement balance in the card currency unit'),
    minimumPayment: nonNegativeMoneyAmount('Minimum payment in the card currency unit')
      .optional()
      .default(0),
    paidAmount: nonNegativeMoneyAmount('Paid amount in the card currency unit')
      .optional()
      .default(0),
    status: statementStatusSchema
      .optional()
      .describe('Payment status. Defaults from balance, paid amount, and due date.'),
    currency: currencyCode(
      'Statement currency. Defaults to the credit card account currency'
    ).optional(),
    source: z.string().trim().max(120).optional().describe('Optional source identifier'),
    note: z.string().trim().max(1000).optional().describe('Optional note'),
    dryRun: z.boolean().optional().default(false).describe('Validate and preview without writing'),
  }),
  effects: {
    writesTo: ['credit_card_statements', 'audit_log', 'app_data_state'],
  },
  execute: async ({
    accountId,
    account,
    statementStartDate,
    statementEndDate,
    closingDate,
    dueDate,
    statementBalance,
    minimumPayment,
    paidAmount,
    status,
    currency,
    source,
    note,
    dryRun,
  }) => {
    const closing = resolveClosingDate({ statementEndDate, closingDate })
    if (!closing.success) return closing
    const dateValidation = validateStatementDates({
      statementStartDate: statementStartDate ?? null,
      statementEndDate: closing.date,
      dueDate,
    })
    if (!dateValidation.success) return dateValidation

    const resolvedAccount = resolveCreditCardAccount(accountId, account)
    if (!resolvedAccount.success) return resolvedAccount

    const resolvedCurrency = resolveStatementCurrency(resolvedAccount.account.currency, currency)
    if (!resolvedCurrency.success) return resolvedCurrency

    const conflict = statementConflictExists(resolvedAccount.account.id, closing.date)
    if (conflict) {
      return {
        success: false,
        reason: 'statement_exists',
        message: `A statement already exists for account ${resolvedAccount.account.id} ending ${closing.date}. Update ${conflict.id} instead.`,
        statementId: conflict.id,
      }
    }

    const id = generateId()
    const statementBalanceCentavos = toCentavos(statementBalance)
    const paidAmountCentavos = toCentavos(paidAmount)
    if (paidAmountCentavos > statementBalanceCentavos) {
      return {
        success: false,
        reason: 'statement_payment_exceeds_balance',
        message: 'A new statement paid amount cannot exceed its statement balance.',
      }
    }
    const statementStatus = deriveStatementStatus({
      statementBalance: statementBalanceCentavos,
      paidAmount: paidAmountCentavos,
      dueDate,
      explicitStatus: status,
    })
    const statusValidation = validateStatementStatusConsistency({
      status: statementStatus,
      statementBalance: statementBalanceCentavos,
      paidAmount: paidAmountCentavos,
      currency: resolvedCurrency.currency,
    })
    if (!statusValidation.success) return statusValidation

    const row: CreditCardStatementRow = {
      id,
      account_id: resolvedAccount.account.id,
      account_name: resolvedAccount.account.name,
      statement_start_date: statementStartDate ?? null,
      statement_end_date: closing.date,
      due_date: dueDate,
      statement_balance: statementBalanceCentavos,
      minimum_payment: toCentavos(minimumPayment),
      paid_amount: paidAmountCentavos,
      unattributed_paid_amount: paidAmountCentavos,
      currency: resolvedCurrency.currency,
      status: statementStatus,
      source: source ?? null,
      note: note ?? null,
    }

    if (dryRun) {
      return {
        success: true,
        action: 'created' as const,
        dryRun: true,
        wouldCreate: statementSnapshot(row),
        message: `Dry run: statement for ${resolvedAccount.account.name} ending ${closing.date} would be created.`,
      }
    }

    transaction(() => {
      const locked = resolveCreditCardAccount(accountId, account)
      if (
        !locked.success ||
        locked.account.id !== row.account_id ||
        locked.account.currency !== resolvedAccount.account.currency
      ) {
        throw new Error('Credit card account changed; retry statement creation.')
      }
      execute(
        `INSERT INTO credit_card_statements
           (id, account_id, statement_start_date, statement_end_date, due_date, statement_balance, minimum_payment, paid_amount, unattributed_paid_amount, currency, status, source, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          row.id,
          row.account_id,
          row.statement_start_date,
          row.statement_end_date,
          row.due_date,
          row.statement_balance,
          row.minimum_payment,
          row.paid_amount,
          row.unattributed_paid_amount,
          row.currency,
          row.status,
          row.source,
          row.note,
        ]
      )
      writeAuditLog({
        entity: 'credit_card_statement',
        entityId: row.id,
        action: 'create',
        before: null,
        after: { statement: statementAuditSnapshot(row) },
        source,
        note,
      })
    })

    return {
      success: true,
      action: 'created' as const,
      statement: statementSnapshot(row),
      message: `Created statement for ${resolvedAccount.account.name} ending ${closing.date}.`,
    }
  },
}

const updateCreditCardStatement: ToolDefinition = {
  name: 'update-credit-card-statement',
  description:
    'Update a persisted credit-card statement, including paid amount and payment status.',
  schema: z.object({
    statementId: boundedIdentifier('Statement ID', 'Credit card statement ID to update', 128),
    accountId: boundedIdentifier(
      'Account ID',
      'Move statement to this credit card account ID',
      128
    ).optional(),
    account: boundedIdentifier(
      'Account reference',
      'Move statement to this credit card account alias, ID, or exact name',
      128
    ).optional(),
    statementStartDate: isoDate('New statement period start date').optional(),
    statementEndDate: isoDate('New statement period end/closing date').optional(),
    closingDate: isoDate('Alias for statementEndDate/closing date').optional(),
    dueDate: isoDate('New payment due date').optional(),
    statementBalance: nonNegativeMoneyAmount(
      'New statement balance in the card currency unit'
    ).optional(),
    minimumPayment: nonNegativeMoneyAmount(
      'New minimum payment in the card currency unit'
    ).optional(),
    paidAmount: nonNegativeMoneyAmount('New paid amount in the card currency unit').optional(),
    status: statementStatusSchema
      .optional()
      .describe(
        'New payment status. Defaults from updated amounts and due date when amount/date fields change.'
      ),
    currency: currencyCode('New statement currency').optional(),
    source: z.string().trim().max(120).optional().describe('Optional source identifier'),
    note: z.string().trim().max(1000).optional().describe('Optional note'),
    dryRun: z.boolean().optional().default(false).describe('Validate and preview without writing'),
  }),
  effects: {
    writesTo: ['credit_card_statements', 'audit_log', 'app_data_state'],
  },
  execute: async ({
    statementId,
    accountId,
    account,
    statementStartDate,
    statementEndDate,
    closingDate,
    dueDate,
    statementBalance,
    minimumPayment,
    paidAmount,
    status,
    currency,
    source,
    note,
    dryRun,
  }) => {
    const existing = getStatement(statementId)
    if (!existing) {
      return {
        success: false,
        reason: 'statement_not_found',
        message: `Credit card statement ${statementId} not found.`,
      }
    }

    const writable = ensureStatementWritable(existing)
    if (!writable.success) return writable
    const activeLinkedAmount = assertStatementPaymentInvariant(existing)

    if (accountId && account) {
      return {
        success: false,
        reason: 'account_reference_conflict',
        message: 'Use either accountId or account, not both.',
      }
    }

    let targetAccount: CreditCardAccountRow | null = null
    if (accountId || account) {
      const resolved = resolveCreditCardAccount(accountId, account)
      if (!resolved.success) return resolved
      targetAccount = resolved.account
    }

    const closing =
      statementEndDate || closingDate
        ? resolveClosingDate({ statementEndDate, closingDate })
        : { success: true as const, date: existing.statement_end_date }
    if (!closing.success) return closing

    const updated: CreditCardStatementRow = {
      ...existing,
      account_id: targetAccount?.id ?? existing.account_id,
      account_name: targetAccount?.name ?? existing.account_name,
      statement_start_date:
        statementStartDate !== undefined ? statementStartDate : existing.statement_start_date,
      statement_end_date: closing.date,
      due_date: dueDate ?? existing.due_date,
      statement_balance: existing.statement_balance,
      minimum_payment:
        minimumPayment !== undefined ? toCentavos(minimumPayment) : existing.minimum_payment,
      paid_amount: existing.paid_amount,
      unattributed_paid_amount: existing.unattributed_paid_amount ?? existing.paid_amount,
      source: source !== undefined ? source : existing.source,
      note: note !== undefined ? note : existing.note,
      status: existing.status,
    }

    if (activeLinkedAmount > 0 && updated.account_id !== existing.account_id) {
      return {
        success: false,
        reason: 'active_payment_links',
        message: 'Unlink active payments before moving a statement.',
      }
    }
    try {
      const totals = planStatementTotalsEdit({
        statement: coreStatementPaymentState(existing),
        statementCurrency: existing.currency,
        cardCurrency: existing.account_currency ?? null,
        requestedCurrency: currency,
        targetCardCurrency: targetAccount ? (targetAccount.currency ?? null) : undefined,
        activeLinkedAmount,
        statementBalance: statementBalance === undefined ? undefined : toCentavos(statementBalance),
        paidAmount: paidAmount === undefined ? undefined : toCentavos(paidAmount),
        dueDate: updated.due_date,
        today: dayjs().format('YYYY-MM-DD'),
      })
      updated.statement_balance = totals.after.statementBalance
      updated.paid_amount = totals.after.paidAmount
      updated.unattributed_paid_amount = totals.after.unattributedPaidAmount
      updated.status = totals.after.status
    } catch (error) {
      if (error instanceof StatementDenominationError)
        return { success: false, reason: error.reason, message: error.message }
      const message = error instanceof Error ? error.message : String(error)
      const reason = message.includes('balance cannot be lower')
        ? 'statement_balance_below_links'
        : message.includes('Paid amount cannot be lower')
          ? 'statement_paid_below_links'
          : 'statement_payment_exceeds_balance'
      return { success: false, reason, message }
    }

    const dates = validateStatementDates({
      statementStartDate: updated.statement_start_date,
      statementEndDate: updated.statement_end_date,
      dueDate: updated.due_date,
    })
    if (!dates.success) return dates

    const shouldDeriveStatus =
      status === undefined &&
      (statementBalance !== undefined ||
        minimumPayment !== undefined ||
        paidAmount !== undefined ||
        dueDate !== undefined)
    updated.status = shouldDeriveStatus ? updated.status : (status ?? existing.status)

    const statusValidation = validateStatementStatusConsistency({
      status: updated.status,
      statementBalance: updated.statement_balance,
      paidAmount: updated.paid_amount,
      currency: updated.currency,
    })
    if (!statusValidation.success) return statusValidation

    if (
      updated.account_id !== existing.account_id ||
      updated.statement_end_date !== existing.statement_end_date
    ) {
      const conflict = statementConflictExists(
        updated.account_id,
        updated.statement_end_date,
        statementId
      )
      if (conflict) {
        return {
          success: false,
          reason: 'statement_exists',
          message: `A statement already exists for account ${updated.account_id} ending ${updated.statement_end_date}.`,
          statementId: conflict.id,
        }
      }
    }

    const setClauses: string[] = []
    const params: unknown[] = []
    let paramIdx = 1
    const addSet = (column: string, value: unknown) => {
      setClauses.push(`${column} = $${paramIdx++}`)
      params.push(value)
    }

    if (updated.account_id !== existing.account_id) addSet('account_id', updated.account_id)
    if (updated.statement_start_date !== existing.statement_start_date)
      addSet('statement_start_date', updated.statement_start_date)
    if (updated.statement_end_date !== existing.statement_end_date)
      addSet('statement_end_date', updated.statement_end_date)
    if (updated.due_date !== existing.due_date) addSet('due_date', updated.due_date)
    if (updated.statement_balance !== existing.statement_balance)
      addSet('statement_balance', updated.statement_balance)
    if (updated.minimum_payment !== existing.minimum_payment)
      addSet('minimum_payment', updated.minimum_payment)
    if (updated.paid_amount !== existing.paid_amount) addSet('paid_amount', updated.paid_amount)
    if (
      updated.unattributed_paid_amount !==
      (existing.unattributed_paid_amount ?? existing.paid_amount)
    )
      addSet('unattributed_paid_amount', updated.unattributed_paid_amount)
    if (updated.status !== existing.status) addSet('status', updated.status)
    if (source !== undefined && updated.source !== existing.source) addSet('source', updated.source)
    if (note !== undefined && updated.note !== existing.note) addSet('note', updated.note)

    if (setClauses.length === 0) {
      return {
        success: true,
        action: 'updated' as const,
        changed: false,
        ...(dryRun ? { dryRun: true } : {}),
        statement: statementSnapshot(existing),
        message: dryRun
          ? `Dry run: statement ${statementId} already matches the requested values.`
          : `Statement ${statementId} already matches the requested values.`,
      }
    }

    if (dryRun) {
      return {
        success: true,
        action: 'updated' as const,
        dryRun: true,
        changed: true,
        wouldUpdate: {
          statementId,
          before: statementSnapshot(existing),
          after: statementSnapshot(updated),
        },
        message: `Dry run: statement ${statementId} would be updated.`,
      }
    }

    transaction(() => {
      const locked = getStatement(statementId)
      if (!locked || !sameStatement(locked, existing)) {
        throw new Error(`Credit card statement ${statementId} changed; retry the update.`)
      }
      const writable = ensureStatementWritable(locked)
      if (!writable.success) throw new Error(writable.message)
      const lockedTarget = targetAccount && getCreditCardAccountById(targetAccount.id)
      if (lockedTarget && !lockedTarget.success) throw new Error(lockedTarget.message)
      const lockedActiveAmount = assertStatementPaymentInvariant(locked)
      const lockedTotals = planStatementTotalsEdit({
        statement: coreStatementPaymentState(locked),
        statementCurrency: locked.currency,
        cardCurrency: locked.account_currency ?? null,
        requestedCurrency: currency,
        targetCardCurrency: lockedTarget ? (lockedTarget.account.currency ?? null) : undefined,
        activeLinkedAmount: lockedActiveAmount,
        statementBalance: statementBalance === undefined ? undefined : toCentavos(statementBalance),
        paidAmount: paidAmount === undefined ? undefined : toCentavos(paidAmount),
        dueDate: dueDate ?? locked.due_date,
        today: dayjs().format('YYYY-MM-DD'),
      })
      if (
        lockedTotals.after.statementBalance !== updated.statement_balance ||
        lockedTotals.after.paidAmount !== updated.paid_amount ||
        lockedTotals.after.unattributedPaidAmount !== updated.unattributed_paid_amount
      )
        throw new Error(`Credit card statement ${statementId} changed; retry the update.`)
      setClauses.push(`updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`)
      params.push(statementId)
      const updateResult = execute(
        `UPDATE credit_card_statements SET ${setClauses.join(', ')} WHERE id = $${paramIdx}`,
        params
      )
      assertSingleRowUpdated(
        updateResult,
        `Credit card statement ${statementId} could not be updated safely.`
      )
      writeAuditLog({
        entity: 'credit_card_statement',
        entityId: statementId,
        action: 'update',
        before: { statement: statementAuditSnapshot(existing) },
        after: { statement: statementAuditSnapshot(updated) },
        source,
        note,
      })
    })

    return {
      success: true,
      action: 'updated' as const,
      changed: true,
      statement: statementSnapshot(updated),
      message: `Updated statement ${statementId}.`,
    }
  },
}

const listCreditCardStatements: ToolDefinition = {
  name: 'list-credit-card-statements',
  description: 'List persisted credit-card statements with payment amounts and statuses.',
  schema: z.object({
    accountId: boundedIdentifier('Account ID', 'Filter by credit card account ID', 128).optional(),
    account: boundedIdentifier(
      'Account reference',
      'Filter by credit card account alias, ID, or exact name',
      128
    ).optional(),
    status: z.enum(['all', 'open', 'partial', 'paid', 'overdue']).optional().default('all'),
    startDate: isoDate('Statement end date lower bound').optional(),
    endDate: isoDate('Statement end date upper bound').optional(),
    includeArchivedAccounts: z
      .boolean()
      .optional()
      .default(false)
      .describe('Include statements linked to archived accounts'),
    limit: z.number().int().min(1).max(500).optional().default(100),
  }),
  effects: { readOnly: true, writesTo: [] },
  execute: async ({
    accountId,
    account,
    status,
    startDate,
    endDate,
    includeArchivedAccounts,
    limit,
  }) => {
    if (startDate && endDate && dayjs(startDate).isAfter(dayjs(endDate), 'day')) {
      return {
        success: false,
        reason: 'invalid_statement_dates',
        message: 'startDate must be on or before endDate.',
      }
    }

    const resolvedAccount = resolveStatementAccountFilter(
      accountId,
      account,
      includeArchivedAccounts
    )
    if (!resolvedAccount.success) return resolvedAccount
    const resolvedAccountId = resolvedAccount.accountId

    const filters: string[] = []
    const params: unknown[] = []
    const addFilter = (sql: string, value: unknown) => {
      params.push(value)
      filters.push(sql.replace('?', `$${params.length}`))
    }
    if (resolvedAccountId) addFilter('s.account_id = ?', resolvedAccountId)
    if (startDate) addFilter('s.statement_end_date >= ?', startDate)
    if (endDate) addFilter('s.statement_end_date <= ?', endDate)
    if (!includeArchivedAccounts) filters.push('COALESCE(a.is_archived, 0) = 0')

    const statements = []
    const pageSize = status === 'all' ? limit : Math.max(limit, 100)
    const asOf = dayjs()
    let after: CreditCardStatementRow | undefined
    // Use canonical display status without letting nonmatching rows consume the result limit.
    while (statements.length < limit) {
      const pageFilters = [...filters]
      const pageParams = [...params]
      if (after) {
        const n = pageParams.length
        pageFilters.push(
          `(s.statement_end_date, s.due_date, s.id) < ($${n + 1}, $${n + 2}, $${n + 3})`
        )
        pageParams.push(after.statement_end_date, after.due_date, after.id)
      }
      pageParams.push(pageSize)
      const rows: CreditCardStatementRow[] = query<CreditCardStatementRow>(
        `SELECT s.*, a.name as account_name, a.currency as account_currency, a.type as account_type,
                a.is_archived as account_is_archived
         FROM credit_card_statements s
         LEFT JOIN accounts a ON s.account_id = a.id
         ${pageFilters.length ? `WHERE ${pageFilters.join(' AND ')}` : ''}
         ORDER BY s.statement_end_date DESC, s.due_date DESC, s.id DESC
         LIMIT $${pageParams.length}`,
        pageParams
      )
      for (const row of rows) {
        if (status !== 'all' && effectiveStatementStatus(row, asOf) !== status) continue
        assertStatementPaymentInvariant(row)
        const statement = statementSnapshot(row)
        if (status !== 'all') statement.paymentStatus = status
        statements.push(statement)
        if (statements.length === limit) break
      }
      if (rows.length < pageSize) break
      after = rows.at(-1)
    }

    return {
      success: true,
      statements,
      count: statements.length,
      message:
        statements.length === 0
          ? 'No credit-card statements found.'
          : `Found ${statements.length} credit-card statement(s).`,
    }
  },
}

const deleteCreditCardStatement: ToolDefinition = {
  name: 'delete-credit-card-statement',
  description:
    'Delete a persisted credit-card statement. Previews by default; pass apply:true to delete. The undo tool can restore it.',
  schema: z.object({
    statementId: boundedIdentifier('Statement ID', 'Credit card statement ID to delete', 128),
    source: z.string().trim().max(120).optional().describe('Optional source identifier'),
    note: z.string().trim().max(1000).optional().describe('Optional note'),
    ...applyGateFields('statement deletion'),
  }),
  effects: {
    destructive: true,
    writesTo: [
      'credit_card_statements',
      'card_statement_payment_links',
      'audit_log',
      'app_data_state',
    ],
  },
  execute: async ({ statementId, source, note, apply, dryRun }) => {
    const gate = resolveApplyGate({ apply, dryRun }, DELETE_APPLY_GATE)
    if (!gate.success) return gate

    const existing = getStatement(statementId)
    if (!existing) {
      return {
        success: false,
        reason: 'statement_not_found',
        message: `Credit card statement ${statementId} not found.`,
      }
    }

    const writable = ensureStatementWritable(existing)
    if (!writable.success) return writable
    const activeLinkedAmount = assertStatementPaymentInvariant(existing)
    if (activeLinkedAmount > 0) {
      return {
        success: false,
        reason: 'active_payment_links',
        message: 'Unlink active payments before deleting this statement.',
      }
    }

    if (!gate.apply) {
      return {
        success: true,
        action: 'would_delete' as const,
        ...applyGatePreview(
          `Dry run: statement ${statementId} would be deleted; no changes were written.`,
          'delete it'
        ),
        wouldDelete: statementSnapshot(existing),
      }
    }

    transaction(() => {
      const locked = getStatement(statementId)
      if (!locked || !sameStatement(locked, existing)) {
        throw new Error(`Credit card statement ${statementId} changed; retry the deletion.`)
      }
      const writable = ensureStatementWritable(locked)
      if (!writable.success) throw new Error(writable.message)
      if (assertStatementPaymentInvariant(locked) > 0)
        throw new Error('Unlink active payments before deleting this statement.')
      const deleteResult = execute('DELETE FROM credit_card_statements WHERE id = $1', [
        statementId,
      ])
      assertSingleRowUpdated(
        deleteResult,
        `Credit card statement ${statementId} could not be deleted safely.`
      )
      writeAuditLog({
        entity: 'credit_card_statement',
        entityId: statementId,
        action: 'delete',
        before: { statement: statementAuditSnapshot(locked) },
        after: null,
        source,
        note,
      })
    })

    return {
      success: true,
      action: 'deleted' as const,
      statement: statementSnapshot(existing),
      message: `Deleted statement ${statementId}.`,
    }
  },
}

const getCreditCardStatus: ToolDefinition = {
  name: 'get-credit-card-status',
  description:
    'Get credit card status including credit utilization, persisted statement balances, minimum payments, payment status, due dates, and current-period spending.',
  schema: z.object({
    accountId: z
      .string()
      .optional()
      .describe('Specific credit card account ID. Omit to get all credit cards.'),
  }),
  effects: { readOnly: true, writesTo: [] },
  execute: async ({ accountId }) => {
    let cards: CreditCardAccountRow[]

    if (accountId) {
      cards = query<CreditCardAccountRow>(
        "SELECT * FROM accounts WHERE id = $1 AND type = 'credit_card' AND is_archived = 0",
        [accountId]
      )
      if (cards.length === 0) {
        return {
          success: false,
          reason: 'credit_card_not_found',
          message: `Credit card ${accountId} not found.`,
        }
      }
    } else {
      cards = query<CreditCardAccountRow>(
        "SELECT * FROM accounts WHERE type = 'credit_card' AND is_archived = 0 ORDER BY name"
      )
      if (cards.length === 0) {
        return {
          success: false,
          reason: 'credit_card_not_found',
          message: 'No credit cards found.',
        }
      }
    }

    const asOf = dayjs()
    const today = asOf.format('YYYY-MM-DD')
    const rows = cards.map((card) => {
      const latestStatement = readLatestStatementForAccount(card.id, today)
      const statement = latestStatement
        ? statementSnapshot({ ...latestStatement, account_name: card.name })
        : null
      return { card, latestStatement, statement, dueReason: unknownDueReason(card, statement) }
    })
    const statuses = rows.map(({ card, latestStatement, statement, dueReason }) => {
      const owedCentavos = owedBalanceCentavos(card.balance)
      const limitCentavos = card.credit_limit
      const available = limitCentavos === null ? null : fromCentavos(limitCentavos - owedCentavos)
      const utilization =
        limitCentavos !== null && limitCentavos > 0
          ? Math.round((owedCentavos / limitCentavos) * 100)
          : null
      const currentPeriod = getCurrentPeriodSpending(card, latestStatement, asOf)
      // A past due date is shown as the next one only while that statement still has an amount due.
      const showsStatementDueDate =
        statement !== null &&
        dueReason !== 'statement_outdated' &&
        (statement.amountToPayCentavos > 0 || statement.dueDate >= today)

      return {
        id: card.id,
        name: card.name,
        // No stored currency is reported as unknown, never relabeled.
        currency: normalizeCurrencyCode(card.currency) || null,
        // Amount owed; a credit balance (money the issuer owes you) is never shown as debt.
        currentBalance: fromCentavos(owedCentavos),
        creditBalance: fromCentavos(creditBalanceCentavos(card.balance)),
        creditLimit: limitCentavos === null ? null : fromCentavos(limitCentavos),
        availableCredit: available,
        utilizationPercent: utilization,
        nextClosingDate: card.statement_closing_day
          ? nextDateForDay(card.statement_closing_day).format('YYYY-MM-DD')
          : null,
        nextPaymentDueDate: showsStatementDueDate
          ? statement.dueDate
          : card.payment_due_day
            ? nextDateForDay(card.payment_due_day).format('YYYY-MM-DD')
            : null,
        statementClosingDay: card.statement_closing_day ?? null,
        paymentDueDay: card.payment_due_day ?? null,
        latestStatement: statement,
        dueKnown: dueReason === null,
        dueNote: dueReason ? UNKNOWN_DUE_NOTE[dueReason] : null,
        statementBalance: statement?.statementBalance ?? null,
        minimumPayment: statement?.minimumPayment ?? null,
        minimumPaymentDue: dueReason === null ? (statement?.minimumPaymentDue ?? null) : null,
        paidAmount: statement?.paidAmount ?? null,
        amountToPay: dueReason === null ? (statement?.amountToPay ?? null) : null,
        paymentStatus: statement?.paymentStatus ?? null,
        statementDueDate: statement?.dueDate ?? null,
        currentPeriod,
        currentPeriodSpending:
          currentPeriod.basis === 'billing_cycle' ? currentPeriod.spending : null,
      }
    })

    const totals = cardTotalsByCurrency(rows)
    const single = totals.unknownCurrencyCards.length === 0 ? totals.totalsByCurrency : []
    const singleTotals = single.length === 1 ? single[0] : null
    const { mainCurrency } = getCurrencySettings()
    const unresolvedDueCardIds = totals.cardsWithUnknownDue
      .filter((card) => card.reason !== 'statement_currency_missing')
      .map((card) => card.id)
    // A statement with no stored currency stays in the conversion so its own reason is reported.
    const dueStatements = rows.flatMap(({ statement, dueReason }) =>
      statement && (dueReason === null || dueReason === 'statement_currency_missing')
        ? [statement]
        : []
    )
    const mainConversion = {
      balance: readCurrentAmountsWithUnknown(
        rows.map(({ card }) => ({
          id: card.id,
          amountCentavos: owedBalanceCentavos(card.balance),
          currency: card.currency,
        })),
        mainCurrency
      ),
      amountToPay: withUnresolvedCards(
        readCurrentAmountsWithUnknown(
          dueStatements.map((statement) => ({
            id: statement.id,
            amountCentavos: statement.amountToPayCentavos,
            currency: statement.currency,
          })),
          mainCurrency
        ),
        unresolvedDueCardIds
      ),
      minimumDue: withUnresolvedCards(
        readCurrentAmountsWithUnknown(
          dueStatements.map((statement) => ({
            id: statement.id,
            amountCentavos: statement.minimumPaymentDueCentavos,
            currency: statement.currency,
          })),
          mainCurrency
        ),
        unresolvedDueCardIds
      ),
    }
    const creditNotes = rows
      .filter(({ card }) => creditBalanceCentavos(card.balance) > 0)
      .map(
        ({ card }) =>
          `${card.name} has a credit balance of ${normalizeCurrencyCode(card.currency) || 'unknown currency'} ${fromCentavos(creditBalanceCentavos(card.balance)).toFixed(2)} (money owed to you, not debt or a payment due).`
      )

    return {
      success: true,
      cards: statuses,
      summary: {
        totalCards: statuses.length,
        currency: singleTotals?.currency ?? null,
        mixedCurrency: totals.totalsByCurrency.length > 1,
        totalBalance: singleTotals?.totalBalance ?? null,
        totalCreditBalance: singleTotals?.totalCreditBalance ?? null,
        totalLimit: singleTotals?.totalLimit ?? null,
        totalAvailable: singleTotals?.totalAvailable ?? null,
        overallUtilization: singleTotals?.overallUtilization ?? null,
        totalStatementBalance: singleTotals?.totalStatementBalance ?? null,
        totalAmountToPay: singleTotals?.totalAmountToPay ?? null,
        totalMinimumDue: singleTotals?.totalMinimumDue ?? null,
        dueComplete: totals.cardsWithUnknownDue.length === 0,
        cardsWithUnknownDue: totals.cardsWithUnknownDue,
        totalsByCurrency: totals.totalsByCurrency,
        unknownCurrencyCards: totals.unknownCurrencyCards,
        paymentStatusCounts: {
          open: statuses.filter((card) => card.paymentStatus === 'open').length,
          partial: statuses.filter((card) => card.paymentStatus === 'partial').length,
          paid: statuses.filter((card) => card.paymentStatus === 'paid').length,
          overdue: statuses.filter((card) => card.paymentStatus === 'overdue').length,
        },
      },
      mainConversion,
      message: singleTotals
        ? [
            `${statuses.length} credit card(s). Total balance: ${singleTotals.currency} ${singleTotals.totalBalance.toFixed(2)}${singleTotals.overallUtilization !== null ? `, utilization: ${singleTotals.overallUtilization}%` : ''}.`,
            dueSentence(singleTotals, (amount) => `${singleTotals.currency} ${amount.toFixed(2)}`),
            ...creditNotes,
          ].join(' ')
        : [
            `${statuses.length} credit card(s); totals are kept per currency and never added across currencies.`,
            ...totals.totalsByCurrency.map(
              (total) =>
                `${total.currency}: balance ${total.totalBalance.toFixed(2)}. ${dueSentence(total, (amount) => amount.toFixed(2))}`
            ),
            totals.unknownCurrencyCards.length > 0
              ? `${totals.unknownCurrencyCards.length} card(s) have no stored currency and are left out of the totals.`
              : '',
            mainConversion.balance.complete && mainConversion.balance.totalCentavos !== null
              ? `Combined balance in main currency: ${mainConversion.balance.toCurrency} ${fromCentavos(mainConversion.balance.totalCentavos).toFixed(2)} at today's dated rates.`
              : `No combined main-currency balance: incomplete (${mainConversion.balance.reason}).`,
            ...creditNotes,
          ]
            .filter(Boolean)
            .join(' '),
    }
  },
}

export const creditCardsTools: ToolDefinition[] = [
  getCreditCardStatus,
  recordCardPayment,
  ...paymentLinkTools,
  creditCardCycleExplain,
  createCreditCardStatement,
  updateCreditCardStatement,
  listCreditCardStatements,
  deleteCreditCardStatement,
]

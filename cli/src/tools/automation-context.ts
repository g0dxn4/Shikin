import {
  checkedBalanceAfterDelta,
  goalFundingPercent,
  goalProgressPercent,
  recurringEquivalentCentavos,
} from '@shikin/finance-core'
import {
  decimalFromCentavos,
  decimalFromNumber,
  multiplyDecimalsToCentavos,
} from '@shikin/finance-core/valuation'
import { INVALID_SUBSCRIPTION_ESTIMATE, summarizeCurrencyTotals } from '../insights/shared.js'
import {
  z,
  query,
  fromCentavos,
  dayjs,
  nextDateForDay,
  getAccountAliases,
  getJsonSetting,
  FINANCE_PROFILE_SETTING_KEY,
  normalizeCurrencyCode,
  type ToolDefinition,
} from './shared.js'
import { parseToolInput } from '../tool-input.js'
import { goalTotalsByCurrency } from '../dated-read.js'
import { setupStatusTools } from './setup-status.js'
import { recurringTools } from './recurring.js'
import {
  paymentAmounts,
  effectiveStatementStatus,
  LATEST_STATEMENT_ORDER_SQL,
  statementAmountDueCentavos,
  UNKNOWN_DUE_NOTE,
  unknownDueReason,
  type DueCheckStatement,
} from '../statement-read.js'
import {
  isPlainObject,
  redactAuditStructuredValue,
  redactText,
  readAuditRows,
} from '../audit-read.js'
import {
  type AccountContextRow,
  type SubscriptionContextRow,
  type CreditCardStatementContextRow,
  tableExists,
  tableHasColumns,
  maybeRedactObject,
} from '../automation-read.js'

/*
Automation context source inventory (kept here so future maintainers can audit each section):
- setup: direct `setup-status` tool execute from `cli/src/tools/setup-status.ts` (no CLI shell), which reads counts from accounts/categories/transactions/budgets/recurring_rules/subscriptions, goal/debt/investment support surfaces, credit-card billing-date gaps, account_aliases/finance_profile/database_backups settings, and account_balance_history freshness.
- accounts: SQL `SELECT id, name, type, currency, balance, is_archived, is_primary, credit_limit, statement_closing_day, payment_due_day FROM accounts WHERE is_archived = 0 ORDER BY is_primary DESC, name ASC, id ASC` plus `getAccountAliases()` from settings key `account_aliases`.
- financeProfile: `getJsonSetting(FINANCE_PROFILE_SETTING_KEY)` from settings key `finance_profile`.
- budgets: active `budgets` and their category names, plus `MAX(superseded_on)` per origin among the active `budget_revisions` for each budget.
- subscriptions: SQL `SELECT s.*, a.name AS account_name, c.name AS category_name FROM subscriptions s LEFT JOIN accounts a ON a.id = s.account_id LEFT JOIN categories c ON c.id = s.category_id WHERE s.is_active = 1 ORDER BY s.next_billing_date ASC, s.name ASC, s.id ASC`.
- creditCards: active credit card accounts and their closed statements. Counts and dues use the complete statement set; statement details are capped for display.
- recurring: direct `get-recurring-expected-vs-paid` tool execute from `cli/src/tools/recurring.ts` for the next 30 days (no CLI shell).
- support.goals: SQL `SELECT g.id, g.name, g.currency, g.target_amount, g.current_amount, g.deadline, g.account_id, g.notes, a.name AS account_name FROM goals g LEFT JOIN accounts a ON a.id = g.account_id ORDER BY g.deadline IS NULL ASC, g.deadline ASC, g.name ASC, g.id ASC`; mirrors existing `get-goal-status` table shape without invoking CLI. Summary totals are per currency (shared `goalTotalsByCurrency`); scalar totals only for a single currency. Display rows are capped after summaries are computed.
- support.debt: SQL `SELECT id, name, currency, balance, credit_limit, statement_closing_day, payment_due_day FROM accounts WHERE type = 'credit_card' AND is_archived = 0 AND balance < 0 ORDER BY ABS(balance) DESC, name ASC, id ASC`; mirrors existing `get-debt-payoff-plan` source and its no-APR limitation.
- support.investments: stored holdings and exact known cost basis, without price fetching. Discoverability points to `list-investments`, `manage-investment`, and `generate-portfolio-review`. Display rows are capped after summaries are computed.
- recentAuditEntries: bounded count from `audit_log` for summary, latest rows via the shared audit reader in `cli/src/audit-read.ts` for full detail.
*/

type BudgetContextRow = {
  id: string
  name: string
  currency: string
  scope_json: string
  basis: string
  amount: number
  period: string
  category_id: string | null
  category_name: string | null
  is_active: number
  definition_changed_on: string | null
  history_baseline_on: string | null
}

type CreditCardAccountContextRow = {
  id: string
  name: string
  currency: string
  balance: number
  credit_limit: number | null
  statement_closing_day: number | null
  payment_due_day: number | null
}

type GoalContextRow = {
  id: string
  name: string
  currency: string
  target_amount: number
  current_amount: number
  deadline: string | null
  account_id: string | null
  notes: string | null
  account_name: string | null
}

type InvestmentContextRow = {
  id: string
  account_id: string | null
  symbol: string
  name: string
  type: string
  shares: number
  quantity_decimal: string | null
  avg_cost_basis: number
  avg_cost_basis_decimal: string | null
  cost_basis_known: number
  currency: string
  notes: string | null
}

type ContextWarning = {
  section: string
  key?: string
  severity: 'warning' | 'gap'
  message: string
  hint?: string
}

const SUMMARY_ITEM_LIMIT = 10

const SUMMARY_ACCOUNT_LIMIT = 25

const ASSISTANT_CONTEXT_AUDIT_LIMIT = 10

const ASSISTANT_CONTEXT_RECURRING_DAYS = 30

const ASSISTANT_CONTEXT_ITEM_LIMIT = 50

const GOAL_SUPPORT_TOOLS = ['create-goal', 'update-goal', 'get-goal-status'] as const

const DEBT_SUPPORT_TOOLS = ['get-debt-payoff-plan'] as const

const INVESTMENT_SUPPORT_TOOLS = [
  'list-investments',
  'manage-investment',
  'generate-portfolio-review',
] as const

function stableJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableJsonValue)
  if (!isPlainObject(value)) return value

  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, nested]) => [key, stableJsonValue(nested)])
  )
}

type ContextTotals = Map<string, number | null>

function currencyTotalsSnapshot(totals: ContextTotals) {
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amountCentavos]) => ({
      currency,
      amount: amountCentavos === null ? null : fromCentavos(amountCentavos),
      amountCentavos,
      ...(amountCentavos === null ? { reason: 'unsafe_amount' } : {}),
    }))
}

function addCurrencyTotal(
  totals: ContextTotals,
  currency: string,
  amountCentavos: number,
  section: string,
  warnings: ContextWarning[]
) {
  const previous = totals.get(currency)
  if (previous === null) return // A later row cannot restart an unsafe subtotal.
  try {
    totals.set(currency, checkedBalanceAfterDelta(previous ?? 0, amountCentavos))
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    totals.set(currency, null)
    warnings.push({
      section,
      severity: 'gap',
      message: `${currency} total unavailable because it exceeds the safe centavo range.`,
    })
  }
}

function getAccountsContext(redacted: boolean) {
  const accounts = query<AccountContextRow>(
    `SELECT id, name, type, currency, balance, is_archived, is_primary, credit_limit,
            statement_closing_day, payment_due_day
     FROM accounts
     WHERE is_archived = 0
     ORDER BY is_primary DESC, name ASC, id ASC`
  )
  const aliases = getAccountAliases()
  const aliasesByAccount = Object.entries(aliases).reduce<Record<string, string[]>>(
    (acc, [alias, accountId]) => {
      acc[accountId] = [...(acc[accountId] ?? []), alias].sort((a, b) => a.localeCompare(b))
      return acc
    },
    {}
  )

  return {
    count: accounts.length,
    aliasCount: Object.keys(aliases).length,
    aliasesRedacted: redacted,
    aliases: redacted ? {} : aliases,
    aliasesByAccount: redacted ? {} : aliasesByAccount,
    rows: accounts.map((account) => ({
      id: account.id,
      name: redactText(account.name, redacted),
      type: account.type,
      currency: account.currency,
      balance: fromCentavos(account.balance),
      balanceCentavos: account.balance,
      isPrimary: account.is_primary === 1,
      creditLimit:
        account.credit_limit === null || account.credit_limit === undefined
          ? null
          : fromCentavos(account.credit_limit),
      creditLimitCentavos: account.credit_limit ?? null,
      statementClosingDay: account.statement_closing_day ?? null,
      paymentDueDay: account.payment_due_day ?? null,
      aliases: redacted ? [] : (aliasesByAccount[account.id] ?? []),
    })),
  }
}

function getFinanceProfileContext(redacted: boolean, summary: boolean) {
  const profile = getJsonSetting<unknown>(FINANCE_PROFILE_SETTING_KEY, {})
  const keys = isPlainObject(profile) ? Object.keys(profile).sort((a, b) => a.localeCompare(b)) : []
  const present = keys.length > 0
  if (summary) return { present, keys }

  const ordered = stableJsonValue(profile)
  return {
    present,
    keys,
    profile: redacted ? redactAuditStructuredValue(ordered) : ordered,
    profileRedacted: redacted && present,
  }
}

function getBudgetsContext(redacted: boolean, summary: boolean, warnings: ContextWarning[]) {
  if (
    !tableHasColumns('budgets', [
      'id',
      'name',
      'amount',
      'currency',
      'scope_json',
      'basis',
      'period',
      'category_id',
      'is_active',
    ])
  ) {
    warnings.push({
      section: 'budgets',
      severity: 'gap',
      message: 'budgets table is missing or incomplete; active budget context is unavailable.',
    })
    return { available: false, count: 0, active: [] }
  }

  const budgets = query<BudgetContextRow>(
    `SELECT b.id, b.name, b.amount, b.currency, b.scope_json, b.basis, b.period, b.category_id, b.is_active,
            c.name AS category_name,
            (SELECT MAX(superseded_on) FROM budget_revisions
             WHERE budget_id = b.id AND overridden_at IS NULL AND origin = 'recorded') AS definition_changed_on,
            (SELECT MAX(superseded_on) FROM budget_revisions
             WHERE budget_id = b.id AND overridden_at IS NULL AND origin = 'upgrade_baseline') AS history_baseline_on
     FROM budgets b
     LEFT JOIN categories c ON c.id = b.category_id
     WHERE b.is_active = 1
     ORDER BY b.period ASC, b.name ASC, b.id ASC`
  )
  const totals: ContextTotals = new Map()
  if (budgets.length === 1)
    addCurrencyTotal(totals, budgets[0].currency, budgets[0].amount, 'budgets', warnings)

  return {
    available: true,
    count: budgets.length,
    active: (summary ? budgets.slice(0, SUMMARY_ITEM_LIMIT) : budgets).map((budget) => ({
      id: budget.id,
      name: redactText(budget.name, redacted),
      categoryId: budget.category_id,
      categoryName: redactText(budget.category_name, redacted),
      amount: fromCentavos(budget.amount),
      amountCentavos: budget.amount,
      currency: budget.currency,
      scope: summary
        ? undefined
        : maybeRedactObject(
            (() => {
              try {
                return JSON.parse(budget.scope_json)
              } catch {
                return null
              }
            })(),
            redacted
          ),
      basis: budget.basis,
      period: budget.period,
      isActive: budget.is_active === 1,
      definitionChangedOn: budget.definition_changed_on ?? null,
      historyBaselineOn: budget.history_baseline_on ?? null,
    })),
    summary: {
      activeCount: budgets.length,
      totalsByCurrency: currencyTotalsSnapshot(totals),
      currencyNote:
        budgets.length > 1
          ? 'Independent budgets are nonadditive; no aggregate total.'
          : 'Stored native plan currency; not a dated valuation.',
      historyNote: 'Earlier periods may use earlier limits; use get-budget-status with asOf.',
    },
  }
}

function getSubscriptionsContext(redacted: boolean, warnings: ContextWarning[]) {
  if (
    !tableHasColumns('subscriptions', [
      'id',
      'account_id',
      'category_id',
      'name',
      'amount',
      'currency',
      'billing_cycle',
      'next_billing_date',
      'url',
      'notes',
      'is_active',
    ])
  ) {
    warnings.push({
      section: 'subscriptions',
      severity: 'gap',
      message:
        'subscriptions table is missing or incomplete; active subscription context is unavailable.',
    })
    return { available: false, count: 0, active: [] }
  }

  const subscriptions = query<SubscriptionContextRow>(
    `SELECT s.*, a.name AS account_name, c.name AS category_name
     FROM subscriptions s
     LEFT JOIN accounts a ON a.id = s.account_id
     LEFT JOIN categories c ON c.id = s.category_id
     WHERE s.is_active = 1
     ORDER BY s.next_billing_date ASC, s.name ASC, s.id ASC`
  )
  const equivalents = new Map(
    subscriptions.map((subscription) => {
      try {
        return [
          subscription.id,
          recurringEquivalentCentavos(
            subscription.amount,
            subscription.billing_cycle,
            'subscription'
          ),
        ] as const
      } catch {
        return [subscription.id, null] as const
      }
    })
  )
  const invalidIds = subscriptions
    .filter((subscription) => equivalents.get(subscription.id) === null)
    .map((subscription) => subscription.id)
  if (invalidIds.length > 0)
    warnings.push({
      section: 'subscriptions',
      severity: 'warning',
      message: `Active subscription(s) ${invalidIds.join(', ')} have an invalid stored amount or billing cycle; their equivalents and their currency's totals are unavailable, not zero.`,
    })
  const { centavosByCurrency } = summarizeCurrencyTotals(subscriptions)
  const totalsSnapshot = (field: 'monthlyCentavos' | 'yearlyCentavos') =>
    centavosByCurrency.map(({ currency, totals }) =>
      totals === null
        ? { currency, amount: null, amountCentavos: null, reason: INVALID_SUBSCRIPTION_ESTIMATE }
        : { currency, amount: fromCentavos(totals[field]), amountCentavos: totals[field] }
    )

  return {
    available: true,
    count: subscriptions.length,
    active: subscriptions.slice(0, ASSISTANT_CONTEXT_ITEM_LIMIT).map((subscription) => {
      const equivalent = equivalents.get(subscription.id) ?? null
      return {
        id: subscription.id,
        name: redactText(subscription.name, redacted),
        accountId: subscription.account_id,
        accountName: redactText(subscription.account_name, redacted),
        categoryId: subscription.category_id,
        categoryName: redactText(subscription.category_name, redacted),
        amount: fromCentavos(subscription.amount),
        amountCentavos: subscription.amount,
        currency: subscription.currency,
        billingCycle: subscription.billing_cycle,
        nextBillingDate: subscription.next_billing_date,
        monthlyEquivalent: equivalent && fromCentavos(equivalent.monthlyCentavos),
        monthlyEquivalentCentavos: equivalent && equivalent.monthlyCentavos,
        yearlyEquivalent: equivalent && fromCentavos(equivalent.yearlyCentavos),
        yearlyEquivalentCentavos: equivalent && equivalent.yearlyCentavos,
        url: redactText(subscription.url, redacted),
        notes: redactText(subscription.notes, redacted),
      }
    }),
    summary: {
      activeCount: subscriptions.length,
      monthlyTotalsByCurrency: totalsSnapshot('monthlyCentavos'),
      yearlyTotalsByCurrency: totalsSnapshot('yearlyCentavos'),
    },
  }
}

function getCreditCardsContext(redacted: boolean, warnings: ContextWarning[]) {
  const cards = query<CreditCardAccountContextRow>(
    `SELECT id, name, currency, balance, credit_limit, statement_closing_day, payment_due_day
     FROM accounts
     WHERE type = 'credit_card' AND is_archived = 0
     ORDER BY name ASC, id ASC`
  )
  const hasStatementColumns = tableHasColumns('credit_card_statements', [
    'id',
    'account_id',
    'statement_start_date',
    'statement_end_date',
    'due_date',
    'statement_balance',
    'minimum_payment',
    'paid_amount',
    'currency',
    'status',
    'source',
    'note',
  ])
  if (!hasStatementColumns) {
    warnings.push({
      section: 'creditCards',
      severity: 'gap',
      message:
        'credit_card_statements table is missing or incomplete; persisted statement context is unavailable.',
    })
  }
  const asOf = dayjs()
  const today = asOf.format('YYYY-MM-DD')
  const closedStatements = hasStatementColumns
    ? query<
        Pick<
          CreditCardStatementContextRow,
          | 'account_id'
          | 'currency'
          | 'statement_end_date'
          | 'due_date'
          | 'statement_balance'
          | 'paid_amount'
          | 'status'
        >
      >(
        `SELECT s.account_id, s.currency, s.statement_end_date, s.due_date,
                s.statement_balance, s.paid_amount, s.status
         FROM credit_card_statements s
         JOIN accounts a ON a.id = s.account_id
         WHERE a.type = 'credit_card'
           AND a.is_archived = 0
           AND s.statement_end_date <= $1
         ORDER BY s.account_id ASC, ${LATEST_STATEMENT_ORDER_SQL}`,
        [today]
      )
    : []
  // The newest closed statement of each card decides whether its amount due is known.
  const newestStatements = new Map<string, DueCheckStatement>()
  for (const row of closedStatements) {
    if (newestStatements.has(row.account_id)) continue
    newestStatements.set(row.account_id, {
      currency: row.currency,
      statementEndDate: row.statement_end_date,
      dueDate: row.due_date,
      amountToPayCentavos: statementAmountDueCentavos(row),
    })
  }
  const cardRows = cards.map((card) => ({
    card,
    dueReason: unknownDueReason(card, newestStatements.get(card.id) ?? null),
    currency: normalizeCurrencyCode(card.currency),
  }))
  const knownDueAccountIds = new Set(
    cardRows.filter((row) => row.dueReason === null).map((row) => row.card.id)
  )

  const dueTotals: ContextTotals = new Map()
  const dueCurrencies = new Set(cardRows.map((row) => row.currency).filter(Boolean))
  const paymentStatusCounts = { open: 0, partial: 0, paid: 0, overdue: 0 }
  let dueCount = 0
  for (const statement of closedStatements) {
    const due = statementAmountDueCentavos(statement)
    const dueCurrency = normalizeCurrencyCode(statement.currency)
    if (due > 0) dueCount += 1
    paymentStatusCounts[effectiveStatementStatus(statement, asOf)] += 1
    if (dueCurrency) {
      dueCurrencies.add(dueCurrency)
      if (knownDueAccountIds.has(statement.account_id))
        addCurrencyTotal(dueTotals, dueCurrency, due, 'creditCards', warnings)
    }
  }

  const statements = hasStatementColumns
    ? query<CreditCardStatementContextRow>(
        `SELECT s.*, a.name AS account_name
         FROM credit_card_statements s
         JOIN accounts a ON a.id = s.account_id
         WHERE a.type = 'credit_card'
           AND a.is_archived = 0
           AND s.statement_end_date <= $1
          ORDER BY CASE WHEN s.statement_balance > s.paid_amount THEN 0 ELSE 1 END ASC,
                   s.due_date ASC, s.statement_end_date DESC, s.id ASC
          LIMIT 50`,
        [today]
      )
    : []
  const statementRows = statements.map((statement) => {
    const payment = paymentAmounts(statement)
    return {
      id: statement.id,
      accountId: statement.account_id,
      accountName: redactText(statement.account_name, redacted),
      statementStartDate: statement.statement_start_date,
      statementEndDate: statement.statement_end_date,
      dueDate: statement.due_date,
      statementBalance: fromCentavos(statement.statement_balance),
      statementBalanceCentavos: statement.statement_balance,
      minimumPayment: fromCentavos(statement.minimum_payment),
      minimumPaymentCentavos: statement.minimum_payment,
      paidAmount: fromCentavos(statement.paid_amount),
      paidAmountCentavos: statement.paid_amount,
      unattributedPaidAmount: fromCentavos(
        statement.unattributed_paid_amount ?? statement.paid_amount
      ),
      unattributedPaidAmountCentavos: statement.unattributed_paid_amount ?? statement.paid_amount,
      linkedPaidAmount: fromCentavos(
        statement.paid_amount - (statement.unattributed_paid_amount ?? statement.paid_amount)
      ),
      linkedPaidAmountCentavos:
        statement.paid_amount - (statement.unattributed_paid_amount ?? statement.paid_amount),
      legacyOverpaid: statement.paid_amount > statement.statement_balance,
      ...payment,
      currency: statement.currency,
      status: statement.status,
      paymentStatus: effectiveStatementStatus(statement, asOf),
      source: redactText(statement.source, redacted),
      note: redactText(statement.note, redacted),
    }
  })
  const dues = statementRows.filter((statement) => statement.amountToPayCentavos > 0)

  // An amount due is known only from the newest statement while it can still describe the card.
  // It is never inferred from the card balance and never defaults to 0.
  const cardsWithUnknownDue = cardRows
    .filter((row) => row.dueReason !== null)
    .map(({ card, dueReason, currency }) => ({
      id: card.id,
      name: redactText(card.name, redacted),
      currency: currency || null,
      reason: dueReason,
    }))
  const totalDueByCurrency = [...dueCurrencies].sort().map((currency) => {
    const total = dueTotals.get(currency) ?? null
    const unknown = cardsWithUnknownDue.filter((card) => card.currency === currency)
    return {
      currency,
      amount: total === null ? null : fromCentavos(total),
      amountCentavos: total,
      dueComplete: unknown.length === 0 && dueTotals.get(currency) !== null,
      cardsWithUnknownDue: unknown.map(({ id, name, reason }) => ({ id, name, reason })),
    }
  })

  return {
    available: true,
    cards: cardRows.map(({ card, dueReason }) => {
      const owed = Math.max(-card.balance, 0)
      const credit = Math.max(card.balance, 0)
      return {
        id: card.id,
        name: redactText(card.name, redacted),
        currency: card.currency,
        // Amount owed; a credit balance (money the issuer owes you) is never shown as debt.
        currentBalance: fromCentavos(owed),
        currentBalanceCentavos: owed,
        creditBalance: fromCentavos(credit),
        creditBalanceCentavos: credit,
        creditLimit: card.credit_limit === null ? null : fromCentavos(card.credit_limit),
        creditLimitCentavos: card.credit_limit,
        statementClosingDay: card.statement_closing_day,
        paymentDueDay: card.payment_due_day,
        nextClosingDate: card.statement_closing_day
          ? nextDateForDay(card.statement_closing_day).format('YYYY-MM-DD')
          : null,
        nextPaymentDueDate: card.payment_due_day
          ? nextDateForDay(card.payment_due_day).format('YYYY-MM-DD')
          : null,
        dueKnown: dueReason === null,
        dueNote: dueReason ? UNKNOWN_DUE_NOTE[dueReason] : null,
      }
    }),
    statements: statementRows,
    statementsOmitted: closedStatements.length - statementRows.length,
    dues,
    duesOmitted: dueCount - dues.length,
    summary: {
      cardCount: cards.length,
      statementCount: closedStatements.length,
      dueCount,
      dueComplete: cardsWithUnknownDue.length === 0 && ![...dueTotals.values()].includes(null),
      cardsWithUnknownDue,
      totalDueByCurrency,
      paymentStatusCounts,
    },
  }
}

async function getRecurringContext(redacted: boolean, warnings: ContextWarning[]) {
  const unavailable = {
    available: false,
    success: false,
    period: null,
    scheduleBasis: null,
    scheduleNote: null,
    fallbackWindowDays: null,
    summary: null,
    expected: [],
  }

  if (!tableExists('recurring_rules')) {
    warnings.push({
      section: 'recurring',
      severity: 'gap',
      message: 'recurring_rules table is missing; expected-vs-paid context is unavailable.',
    })
    return unavailable
  }

  const tool = recurringTools.find(
    (candidate) => candidate.name === 'get-recurring-expected-vs-paid'
  )
  if (!tool) {
    warnings.push({
      section: 'recurring',
      severity: 'gap',
      message: 'get-recurring-expected-vs-paid tool is not registered.',
    })
    return unavailable
  }

  const startDate = dayjs().format('YYYY-MM-DD')
  const endDate = dayjs().add(ASSISTANT_CONTEXT_RECURRING_DAYS, 'day').format('YYYY-MM-DD')
  let result: Awaited<ReturnType<typeof tool.execute>>
  try {
    result = await tool.execute(
      parseToolInput(tool.schema, {
        startDate,
        endDate,
        type: 'expense',
        includeInactive: false,
        fallbackWindowDays: 3,
        asOfDate: startDate,
      })
    )
  } catch (error) {
    warnings.push({
      section: 'recurring',
      severity: 'warning',
      message: `Recurring expected-vs-paid summary failed: ${error instanceof Error ? error.message : String(error)}`,
    })
    return {
      available: true,
      success: false,
      period: { startDate, endDate },
      scheduleBasis: null,
      scheduleNote: null,
      fallbackWindowDays: null,
      summary: null,
      expected: [],
    }
  }

  if (result?.success === false) {
    warnings.push({
      section: 'recurring',
      severity: 'warning',
      message: String(result.message ?? 'Recurring expected-vs-paid summary failed.'),
    })
    return {
      available: true,
      success: false,
      period: { startDate, endDate },
      scheduleBasis: null,
      scheduleNote: null,
      fallbackWindowDays: null,
      summary: null,
      expected: [],
    }
  }

  return {
    available: true,
    success: true,
    period: result.period,
    scheduleBasis: result.scheduleBasis,
    scheduleNote: result.scheduleNote,
    fallbackWindowDays: result.fallbackWindowDays,
    summary: result.summary,
    expected: maybeRedactObject(
      Array.isArray(result.expected) ? result.expected.slice(0, ASSISTANT_CONTEXT_ITEM_LIMIT) : [],
      redacted
    ),
  }
}

function getGoalsSupport(redacted: boolean, warnings: ContextWarning[]) {
  function unavailable(message: string) {
    warnings.push({ section: 'support.goals', severity: 'gap', message })
    return {
      available: false,
      tool: 'get-goal-status',
      availableTools: [],
      catalogTools: GOAL_SUPPORT_TOOLS,
      count: 0,
      goals: [],
    }
  }
  if (
    !tableHasColumns('goals', [
      'id',
      'name',
      'target_amount',
      'current_amount',
      'deadline',
      'account_id',
      'icon',
      'color',
      'notes',
      'created_at',
      'updated_at',
    ])
  ) {
    return unavailable('goals table is missing or incomplete; goal support context is unavailable.')
  }

  const goals = query<GoalContextRow>(
    `SELECT g.id, g.name, g.currency, g.target_amount, g.current_amount, g.deadline, g.account_id,
            g.notes, a.name AS account_name
     FROM goals g
     LEFT JOIN accounts a ON a.id = g.account_id
     ORDER BY g.deadline IS NULL ASC, g.deadline ASC, g.name ASC, g.id ASC`
  )
  const totals = goalTotalsByCurrency(goals)
  if (!totals)
    return unavailable('A goal amount or currency total is outside the safe centavo range.')
  const totalsByCurrency = totals.map(({ currency, targetCentavos, savedCentavos }) => ({
    currency,
    totalTarget: fromCentavos(targetCentavos),
    totalTargetCentavos: targetCentavos,
    totalSaved: fromCentavos(savedCentavos),
    totalSavedCentavos: savedCentavos,
    overallProgressPercent: goalFundingPercent(savedCentavos, targetCentavos),
  }))
  // No goals total zero; goals in different currencies have no combined scalar total.
  const single =
    goals.length === 0
      ? {
          currency: null,
          totalTarget: 0,
          totalTargetCentavos: 0,
          totalSaved: 0,
          totalSavedCentavos: 0,
          overallProgressPercent: 0,
        }
      : totalsByCurrency.length === 1
        ? totalsByCurrency[0]
        : null
  const completed = goals.filter((goal) => goal.current_amount >= goal.target_amount).length

  return {
    available: true,
    tool: 'get-goal-status',
    availableTools: GOAL_SUPPORT_TOOLS,
    count: goals.length,
    goals: goals.slice(0, ASSISTANT_CONTEXT_ITEM_LIMIT).map((goal) => ({
      id: goal.id,
      name: redactText(goal.name, redacted),
      currency: goal.currency,
      accountId: goal.account_id,
      accountName: redactText(goal.account_name, redacted),
      targetAmount: fromCentavos(goal.target_amount),
      targetAmountCentavos: goal.target_amount,
      currentAmount: fromCentavos(goal.current_amount),
      currentAmountCentavos: goal.current_amount,
      remainingAmount: fromCentavos(Math.max(goal.target_amount - goal.current_amount, 0)),
      remainingAmountCentavos: Math.max(goal.target_amount - goal.current_amount, 0),
      progressPercent: goalProgressPercent(goal.current_amount, goal.target_amount),
      completed: goal.current_amount >= goal.target_amount,
      deadline: goal.deadline,
      notes: redactText(goal.notes, redacted),
    })),
    summary: {
      totalGoals: goals.length,
      completedGoals: completed,
      currency: single?.currency ?? null,
      totalTarget: single?.totalTarget ?? null,
      totalTargetCentavos: single?.totalTargetCentavos ?? null,
      totalSaved: single?.totalSaved ?? null,
      totalSavedCentavos: single?.totalSavedCentavos ?? null,
      overallProgressPercent: single?.overallProgressPercent ?? null,
      totalsByCurrency,
    },
  }
}

function getDebtSupport(redacted: boolean, warnings: ContextWarning[]) {
  const debts = query<CreditCardAccountContextRow>(
    `SELECT id, name, currency, balance, credit_limit, statement_closing_day, payment_due_day
     FROM accounts
     WHERE type = 'credit_card' AND is_archived = 0 AND balance < 0
     ORDER BY ABS(balance) DESC, name ASC, id ASC`
  )
  const totals: ContextTotals = new Map()
  for (const debt of debts)
    addCurrencyTotal(totals, debt.currency, Math.abs(debt.balance), 'support.debt', warnings)

  return {
    available: true,
    tool: 'get-debt-payoff-plan',
    availableTools: DEBT_SUPPORT_TOOLS,
    source: 'active credit_card accounts with negative balances',
    count: debts.length,
    debts: debts.map((debt) => ({
      accountId: debt.id,
      accountName: redactText(debt.name, redacted),
      currency: debt.currency,
      balance: fromCentavos(Math.abs(debt.balance)),
      balanceCentavos: Math.abs(debt.balance),
      minimumPaymentEstimate: fromCentavos(
        Math.max(Math.round(Math.abs(debt.balance) * 0.02), 2500)
      ),
      minimumPaymentEstimateCentavos: Math.max(Math.round(Math.abs(debt.balance) * 0.02), 2500),
      aprAvailable: false,
    })),
    summary: {
      debtCount: debts.length,
      totalDebtByCurrency: currencyTotalsSnapshot(totals),
      limitation: 'APR is not stored on accounts, so payoff projections exclude interest.',
    },
  }
}

function getInvestmentSupport(redacted: boolean, summary: boolean, warnings: ContextWarning[]) {
  const stockPricesAvailable = tableHasColumns('stock_prices', [
    'id',
    'symbol',
    'price',
    'currency',
    'date',
    'created_at',
  ])
  if (
    !tableHasColumns('investments', [
      'id',
      'account_id',
      'symbol',
      'name',
      'type',
      'shares',
      'quantity_decimal',
      'avg_cost_basis',
      'avg_cost_basis_decimal',
      'cost_basis_known',
      'currency',
      'notes',
      'created_at',
      'updated_at',
    ])
  ) {
    warnings.push({
      section: 'support.investments',
      severity: 'gap',
      message:
        'investments table is missing or incomplete; investment support context is unavailable.',
    })
    return {
      available: false,
      tool: 'manage-investment',
      availableTools: [],
      catalogTools: INVESTMENT_SUPPORT_TOOLS,
      count: 0,
      holdings: [],
    }
  }

  const holdings = query<InvestmentContextRow>(
    `SELECT id, account_id, symbol, name, type, shares, quantity_decimal, avg_cost_basis,
            avg_cost_basis_decimal, cost_basis_known, currency, notes
     FROM investments
     ORDER BY symbol ASC, id ASC`
  )
  const costBasisTotals: ContextTotals = new Map()
  const countByType = new Map<string, number>()
  const availableTools = [
    'list-investments',
    'manage-investment',
    ...(stockPricesAvailable ? ['generate-portfolio-review'] : []),
  ]
  const unknownCosts = new Map<string, number>()
  const holdingDetails = []
  for (const holding of holdings) {
    const avgCostBasisDecimal =
      holding.cost_basis_known === 1
        ? holding.avg_cost_basis_decimal?.trim() || decimalFromCentavos(holding.avg_cost_basis)
        : null
    let costBasisCentavos: number | null = null
    if (avgCostBasisDecimal !== null) {
      try {
        costBasisCentavos = multiplyDecimalsToCentavos([
          holding.quantity_decimal?.trim() || decimalFromNumber(holding.shares),
          avgCostBasisDecimal,
        ])
      } catch (error) {
        if (!(error instanceof RangeError)) throw error
        warnings.push({
          section: 'support.investments',
          severity: 'gap',
          message: `Holding ${holding.id} cost basis exceeds the supported range.`,
        })
      }
    }
    if (costBasisCentavos === null)
      unknownCosts.set(holding.currency, (unknownCosts.get(holding.currency) ?? 0) + 1)
    else
      addCurrencyTotal(
        costBasisTotals,
        holding.currency,
        costBasisCentavos,
        'support.investments',
        warnings
      )
    countByType.set(holding.type, (countByType.get(holding.type) ?? 0) + 1)
    if (!summary && holdingDetails.length < ASSISTANT_CONTEXT_ITEM_LIMIT) {
      holdingDetails.push({
        id: holding.id,
        accountId: holding.account_id,
        symbol: holding.symbol,
        name: redactText(holding.name, redacted),
        type: holding.type,
        shares: holding.shares,
        avgCostBasis: avgCostBasisDecimal === null ? null : Number(avgCostBasisDecimal),
        avgCostBasisCentavos: avgCostBasisDecimal === null ? null : holding.avg_cost_basis,
        costBasisKnown: costBasisCentavos !== null,
        costBasis: costBasisCentavos === null ? null : fromCentavos(costBasisCentavos),
        costBasisCentavos,
        currency: holding.currency,
        notes: redactText(holding.notes, redacted),
      })
    }
  }

  return {
    available: true,
    tool: 'manage-investment',
    availableTools,
    catalogTools: INVESTMENT_SUPPORT_TOOLS,
    stockPricesAvailable,
    count: holdings.length,
    holdings: holdingDetails,
    summary: {
      holdingCount: holdings.length,
      countByType: Object.fromEntries(
        [...countByType.entries()].sort(([a], [b]) => a.localeCompare(b))
      ),
      costBasisByCurrency: [...new Set([...costBasisTotals.keys(), ...unknownCosts.keys()])]
        .sort((a, b) => a.localeCompare(b))
        .map((currency) => {
          const amountCentavos = costBasisTotals.get(currency) ?? null
          const unknownHoldingCount = unknownCosts.get(currency) ?? 0
          return {
            currency,
            amount: amountCentavos === null ? null : fromCentavos(amountCentavos),
            amountCentavos,
            complete: unknownHoldingCount === 0 && amountCentavos !== null,
            unknownHoldingCount,
          }
        }),
      limitation:
        'Investment context uses stored holdings only; no new pricing or portfolio features are expanded here.',
    },
  }
}

function getSupportSummary(support: {
  goals: { available: boolean; count: number; availableTools?: readonly string[] }
  debt: { available: boolean; count: number; availableTools?: readonly string[] }
  investments: {
    available: boolean
    count: number
    availableTools?: readonly string[]
    catalogTools?: readonly string[]
  }
}) {
  const availableTools = [
    ...(support.goals.availableTools ?? []),
    ...(support.debt.availableTools ?? []),
    ...(support.investments.availableTools ?? []),
  ]
  return {
    availableTools,
    catalogTools: [...GOAL_SUPPORT_TOOLS, ...DEBT_SUPPORT_TOOLS, ...INVESTMENT_SUPPORT_TOOLS],
    surfaces: {
      goals: {
        available: support.goals.available,
        count: support.goals.count,
        availableTools: support.goals.availableTools ?? [],
        catalogTools: GOAL_SUPPORT_TOOLS,
      },
      debt: {
        available: support.debt.available,
        count: support.debt.count,
        availableTools: support.debt.availableTools ?? [],
        catalogTools: DEBT_SUPPORT_TOOLS,
      },
      investments: {
        available: support.investments.available,
        count: support.investments.count,
        availableTools: support.investments.availableTools ?? [],
        catalogTools: support.investments.catalogTools ?? INVESTMENT_SUPPORT_TOOLS,
      },
    },
    scopeNote:
      'Goal, debt, and investment support reflects existing CLI/MCP tools; investment context remains limited to stored holdings and portfolio review.',
  }
}

async function getSetupContext(redacted: boolean, summary: boolean) {
  const setupTool = setupStatusTools.find((tool) => tool.name === 'setup-status')
  if (!setupTool) {
    return {
      setupComplete: false,
      checks: [],
      warnings: [
        {
          section: 'setup',
          severity: 'gap' as const,
          message: 'setup-status tool is not registered.',
        },
      ],
    }
  }

  let setup: Record<string, unknown>
  try {
    setup = await setupTool.execute(parseToolInput(setupTool.schema, {}))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      setupComplete: false,
      checks: [],
      warnings: [
        {
          section: 'setup',
          severity: 'warning' as const,
          message: `setup-status could not be read: ${message}`,
        },
      ],
      message: 'Setup status is unavailable; automation context returned partial data.',
    }
  }
  const checks = Array.isArray(setup.checks) ? setup.checks : []
  const warnings: ContextWarning[] = checks
    .filter((check: Record<string, unknown>) => check.ok === false)
    .map((check: Record<string, unknown>) => ({
      section: 'setup',
      key: typeof check.key === 'string' ? check.key : undefined,
      severity: 'warning' as const,
      message:
        typeof check.hint === 'string'
          ? check.hint
          : `Setup check ${String(check.key ?? 'unknown')} is not ready.`,
      hint: typeof check.hint === 'string' ? check.hint : undefined,
    }))

  return {
    setupComplete: Boolean(setup.setupComplete),
    checks: summary ? undefined : maybeRedactObject(checks, redacted),
    warnings,
    message: setup.message,
  }
}

export const automationContext: ToolDefinition = {
  name: 'automation-context',
  effects: { readOnly: true, writesTo: [] },
  description:
    'Use for a broad ledger overview or setup/context questions, not simple questions with a dedicated tool. Includes accounts, aliases, budgets, subscriptions, cards, recurring bills, support and recent audits.',
  schema: z.object({
    redacted: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        'Redact free-text and sensitive fields while preserving IDs, dates, amounts, and statuses'
      ),
    detail: z
      .enum(['summary', 'full'])
      .optional()
      .default('summary')
      .describe(
        'summary (default): readiness, accounts, per-section counts and totals, top items and warnings. full: every row, aliases, finance profile, setup checks, statements and recent audit entries.'
      ),
  }),
  execute: async ({ redacted, detail }) => {
    const summary = detail === 'summary'
    const generatedAt = dayjs().toISOString()
    const warnings: ContextWarning[] = []
    const setup = await getSetupContext(redacted, summary)
    warnings.push(...setup.warnings)

    const accounts = getAccountsContext(redacted)
    const financeProfile = getFinanceProfileContext(redacted, summary)
    const budgets = getBudgetsContext(redacted, summary, warnings)
    const subscriptions = getSubscriptionsContext(redacted, warnings)
    const creditCards = getCreditCardsContext(redacted, warnings)
    const recurring = await getRecurringContext(redacted, warnings)
    const support = {
      goals: getGoalsSupport(redacted, warnings),
      debt: getDebtSupport(redacted, warnings),
      investments: getInvestmentSupport(redacted, summary, warnings),
    }
    const supportSummary = getSupportSummary(support)
    const hasAuditLog = tableExists('audit_log')
    if (!hasAuditLog) {
      warnings.push({
        section: 'recentAuditEntries',
        severity: 'gap',
        message: 'audit_log table is missing; recent audit context is unavailable.',
      })
    }
    if (summary) {
      const auditCount = hasAuditLog
        ? (query<{ count: number }>(
            'SELECT COUNT(*) AS count FROM (SELECT 1 FROM audit_log LIMIT $1)',
            [ASSISTANT_CONTEXT_AUDIT_LIMIT]
          )[0]?.count ?? 0)
        : 0
      const dues = creditCards.dues
      return {
        success: true,
        generatedAt,
        redacted,
        detail,
        setup: { setupComplete: setup.setupComplete, message: setup.message },
        accounts: {
          count: accounts.count,
          aliasCount: accounts.aliasCount,
          aliasesRedacted: accounts.aliasesRedacted,
          rows: accounts.rows
            .slice(0, SUMMARY_ACCOUNT_LIMIT)
            .map(({ id, name, type, currency, balance, balanceCentavos, isPrimary, aliases }) => ({
              id,
              name,
              type,
              currency,
              balance,
              balanceCentavos,
              isPrimary,
              aliases,
            })),
          rowsOmitted: Math.max(accounts.count - SUMMARY_ACCOUNT_LIMIT, 0),
        },
        financeProfile: { present: financeProfile.present, keys: financeProfile.keys },
        budgets: {
          available: budgets.available,
          count: budgets.count,
          summary: 'summary' in budgets ? budgets.summary : null,
          active: budgets.active.map((budget) => ({
            id: budget.id,
            name: budget.name,
            categoryName: budget.categoryName,
            amount: budget.amount,
            amountCentavos: budget.amountCentavos,
            currency: budget.currency,
            period: budget.period,
            basis: budget.basis,
            definitionChangedOn: budget.definitionChangedOn,
            historyBaselineOn: budget.historyBaselineOn,
          })),
          activeOmitted: Math.max(budgets.count - SUMMARY_ITEM_LIMIT, 0),
        },
        subscriptions: {
          available: subscriptions.available,
          count: subscriptions.count,
          summary: 'summary' in subscriptions ? subscriptions.summary : null,
          active: subscriptions.active
            .slice(0, SUMMARY_ITEM_LIMIT)
            .map(
              ({ id, name, amount, amountCentavos, currency, billingCycle, nextBillingDate }) => ({
                id,
                name,
                amount,
                amountCentavos,
                currency,
                billingCycle,
                nextBillingDate,
              })
            ),
          activeOmitted: Math.max(subscriptions.count - SUMMARY_ITEM_LIMIT, 0),
        },
        creditCards: {
          available: creditCards.available,
          cards: creditCards.cards,
          dues: dues
            .slice(0, SUMMARY_ITEM_LIMIT)
            .map(
              ({
                id,
                accountId,
                accountName,
                dueDate,
                amountToPay,
                amountToPayCentavos,
                currency,
                paymentStatus,
              }) => ({
                id,
                accountId,
                accountName,
                dueDate,
                amountToPay,
                amountToPayCentavos,
                currency,
                paymentStatus,
              })
            ),
          duesOmitted: Math.max(creditCards.summary.dueCount - SUMMARY_ITEM_LIMIT, 0),
          summary: creditCards.summary,
        },
        recurring: {
          available: recurring.available,
          success: recurring.success,
          period: recurring.period,
          scheduleBasis: recurring.scheduleBasis,
          summary: recurring.summary,
          expected: Array.isArray(recurring.expected)
            ? recurring.expected.slice(0, SUMMARY_ITEM_LIMIT)
            : [],
          expectedOmitted: Array.isArray(recurring.expected)
            ? Math.max(recurring.expected.length - SUMMARY_ITEM_LIMIT, 0)
            : 0,
        },
        support: {
          goals: {
            available: support.goals.available,
            count: support.goals.count,
            summary: 'summary' in support.goals ? support.goals.summary : null,
          },
          debt: {
            available: support.debt.available,
            count: support.debt.count,
            summary: support.debt.summary,
          },
          investments: {
            available: support.investments.available,
            count: support.investments.count,
            summary: 'summary' in support.investments ? support.investments.summary : null,
          },
          availableTools: supportSummary.availableTools,
        },
        recentAuditEntries: { redacted, count: auditCount },
        warnings,
        gaps: warnings.filter((warning) => warning.severity === 'gap'),
        message: `Automation context generated with ${warnings.length} warning(s).`,
        detailNote:
          'Summary view. Pass detail:"full" for every row, aliases, finance profile, setup checks, statements and recent audit entries.',
      }
    }

    const recentAuditRows = hasAuditLog
      ? readAuditRows({ limit: ASSISTANT_CONTEXT_AUDIT_LIMIT, redacted })
      : []
    return {
      success: true,
      generatedAt,
      redacted,
      detail,
      setup,
      accounts,
      financeProfile,
      budgets,
      subscriptions,
      creditCards,
      recurring,
      support,
      supportSummary,
      recentAuditEntries: {
        redacted,
        count: recentAuditRows.length,
        rows: recentAuditRows,
      },
      warnings,
      gaps: warnings.filter((warning) => warning.severity === 'gap'),
      message: `Automation context generated with ${warnings.length} warning(s).`,
    }
  },
}

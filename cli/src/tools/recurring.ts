import {
  aggregateCentavosByCurrency,
  projectRuleDates,
  APPLY_RECURRING_BALANCE_SQL,
  assertRecurringBalanceApplied,
  planRecurringOccurrence,
  RECORDED_RECURRING_OCCURRENCES_SQL,
  RecurringAnchorRequiredError,
  recurringOccurrenceFailureMessage,
  resolveRecurringRuleAnchor,
  validateRecurringOccurrences,
  validateRecurringRuleWrite,
  type RecordedRecurringOccurrence,
  type StoredRecurrenceAnchor,
  type RecurringEstimateFrequency,
} from '@shikin/finance-core'
import { validateCategory } from '../transaction-corrections.js'
import { belowOneCentavoFailure } from '../money.js'
import {
  z,
  query,
  execute,
  transaction,
  generateId,
  toCentavos,
  fromCentavos,
  dayjs,
  calendarDayDistance,
  advanceDate,
  boundedText,
  isoDate,
  resolveAccountId,
  recurringRulesHasCurrencyColumn,
  crossCurrencyMoveMessage,
  unknownRecurringRuleCurrencyFailure,
  normalizeCurrencyCode,
  invalidAccountCurrencyMessage,
  unsupportedRecurringTransferFailure,
  resolveCategoryId,
  CATEGORY_DIRECTION_MISMATCH,
  applyGateFields,
  applyGatePreview,
  resolveApplyGate,
  DELETE_APPLY_GATE,
  type ToolDefinition,
} from './shared.js'

type RecurringRuleRow = {
  id: string
  description: string
  amount: number
  type: 'expense' | 'income' | 'transfer'
  frequency: RecurringEstimateFrequency
  next_date: string
  end_date: string | null
  account_id: string
  category_id: string | null
  subcategory_id: string | null
  tags?: string | null
  to_account_id?: string | null
  notes: string | null
  active: number
  currency: string | null
  account_name?: string | null
  category_name?: string | null
  account_currency?: string | null
  account_is_archived?: number | null
  account_mode?: 'transactional' | 'snapshot_only' | null
  anchor_kind: 'fixed_day' | 'end_of_month' | null
  anchor_day: number | null
}

type CountRow = { count: number }

type RecurringExpectedRuleRow = RecurringRuleRow & {
  account_name: string | null
  category_name: string | null
}

type RecurringPaidTransactionRow = {
  id: string
  recurring_rule_id: string | null
  account_id: string
  type: 'expense' | 'income' | 'transfer'
  amount: number
  currency: string
  description: string
  date: string
  status: string | null
  ledger_treatment?: string | null
  reporting_treatment?: string | null
  transaction_kind?: string | null
  is_archived?: number | null
}

type RecurringOccurrence = {
  rule: RecurringExpectedRuleRow
  dueDate: string
  amount: number
  currency: string
}

function countLinkedRecurringTransactions(ruleId: string) {
  const rows = query<CountRow>(
    'SELECT COUNT(*) as count FROM transactions WHERE recurring_rule_id = $1',
    [ruleId]
  )
  return rows?.[0]?.count ?? 0
}

function normalizeMatcherText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function descriptionMatchesRecurringRule(ruleDescription: string, transactionDescription: string) {
  const rule = normalizeMatcherText(ruleDescription)
  const transaction = normalizeMatcherText(transactionDescription)
  if (!rule || !transaction) return false
  if (rule === transaction) return true
  if (
    (rule.length >= 8 || transaction.length >= 8) &&
    (rule.includes(transaction) || transaction.includes(rule))
  ) {
    return true
  }

  const ruleTokens = new Set(rule.split(' ').filter((token) => token.length >= 4))
  const transactionTokens = new Set(transaction.split(' ').filter((token) => token.length >= 4))
  if (ruleTokens.size === 0 || transactionTokens.size === 0) return false

  let shared = 0
  for (const token of ruleTokens) {
    if (transactionTokens.has(token)) shared += 1
  }
  const smallerTokenSetSize = Math.min(ruleTokens.size, transactionTokens.size)
  return shared >= 2 && shared / smallerTokenSetSize >= 0.75
}

function isPaidTransactionStatus(status: string | null | undefined) {
  const normalized =
    typeof status === 'string' && status.trim() ? status.trim().toLowerCase() : 'posted'
  return normalized === 'posted' || normalized === 'cleared'
}

function isRecurringPaymentCandidate(transaction: RecurringPaidTransactionRow) {
  const status =
    typeof transaction.status === 'string' && transaction.status.trim()
      ? transaction.status.trim().toLowerCase()
      : 'posted'
  return (
    (transaction.type === 'income' || transaction.type === 'expense') &&
    (transaction.reporting_treatment ?? 'normal') === 'normal' &&
    (transaction.ledger_treatment ?? 'normal') === 'normal' &&
    (transaction.transaction_kind ?? 'standard') === 'standard' &&
    (transaction.is_archived ?? 0) === 0 &&
    (status === 'pending' || status === 'posted' || status === 'cleared')
  )
}

// SQL compares stored civil dates. Local midnight can advance into a different day.
function paymentWindowBound(date: string, offset: number): string {
  const bound = new Date(date)
  bound.setUTCDate(bound.getUTCDate() + offset)
  if (bound.getUTCFullYear() < 0) return '0000-01-01'
  if (bound.getUTCFullYear() > 9999) return '9999-12-31'
  return bound.toISOString().slice(0, 10)
}

function occurrencePaymentStatus(
  matched: RecurringPaidTransactionRow | null,
  dueDate: string,
  asOfDate: string
) {
  if (matched && isPaidTransactionStatus(matched.status)) return 'paid' as const
  return dueDate < asOfDate ? ('late' as const) : ('unpaid' as const)
}

function buildRecurringOccurrences(
  rules: RecurringExpectedRuleRow[],
  startDate: string,
  endDate: string
): RecurringOccurrence[] | null {
  const occurrences: RecurringOccurrence[] = []

  for (const rule of rules) {
    const currency = normalizeCurrencyCode(rule.currency)

    const projection = projectRuleDates(rule, endDate, startDate)
    if (projection.unresolved) return null
    for (const dueDate of projection.dates) {
      occurrences.push({ rule, dueDate, amount: rule.amount, currency })
    }
  }

  return occurrences.sort((a, b) =>
    a.dueDate === b.dueDate
      ? a.rule.description.localeCompare(b.rule.description)
      : a.dueDate.localeCompare(b.dueDate)
  )
}

function findRecurringMatch(input: {
  occurrence: RecurringOccurrence
  transactions: RecurringPaidTransactionRow[]
  usedTransactionIds: Set<string>
  fallbackWindowDays: number
}): {
  transaction: RecurringPaidTransactionRow
  method: 'recurring_rule_id' | 'fallback_heuristic'
} | null {
  const { occurrence, transactions, usedTransactionIds, fallbackWindowDays } = input
  const sameShape = (tx: RecurringPaidTransactionRow) =>
    !usedTransactionIds.has(tx.id) &&
    tx.account_id === occurrence.rule.account_id &&
    tx.type === occurrence.rule.type &&
    normalizeCurrencyCode(tx.currency) === occurrence.currency

  const byLink = transactions.find(
    (tx) =>
      tx.recurring_rule_id === occurrence.rule.id && tx.date === occurrence.dueDate && sameShape(tx)
  )
  if (byLink) return { transaction: byLink, method: 'recurring_rule_id' }

  // Candidates already put settled peers first. Keep the first at equal distance.
  let nearest: RecurringPaidTransactionRow | null = null
  let bestDistance = fallbackWindowDays + 1
  for (const tx of transactions) {
    if (tx.recurring_rule_id || tx.amount !== occurrence.amount || !sameShape(tx)) continue
    const distance = calendarDayDistance(tx.date, occurrence.dueDate)
    if (
      distance === null ||
      distance >= bestDistance ||
      !descriptionMatchesRecurringRule(occurrence.rule.description, tx.description)
    )
      continue
    nearest = tx
    bestDistance = distance
    if (distance === 0) break
  }
  return nearest ? { transaction: nearest, method: 'fallback_heuristic' } : null
}

const unsafeRecurringAmount = {
  success: false as const,
  reason: 'unsafe_amount',
  message: 'A recurring amount or currency total is outside the safe centavo range.',
}

function currencyTotalsSnapshot(items: { currency: string; amountCentavos: number }[]) {
  return aggregateCentavosByCurrency(items)
    .map(({ currency, amountCentavos }) => ({
      currency,
      amount: fromCentavos(amountCentavos),
      amountCentavos,
    }))
    .sort((a, b) => a.currency.localeCompare(b.currency))
}

type RecurringRuleActionInput = {
  action: 'create' | 'update' | 'delete' | 'list' | 'toggle'
  ruleId?: string
  description?: string
  amount?: number
  type?: 'expense' | 'income' | 'transfer'
  frequency?: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly'
  nextDate?: string
  anchorKind?: 'fixed_day' | 'end_of_month'
  endDate?: string | null
  category?: string | null
  notes?: string | null
  accountId?: string
  clearEndDate?: boolean
  clearNotes?: boolean
  clearCategory?: boolean
  apply?: boolean
  dryRun?: boolean
}

function nullableClearConflict(
  clear: boolean | undefined,
  value: unknown,
  field: string,
  flag: string
) {
  if (clear && value !== undefined) {
    return {
      success: false as const,
      message: `${field} conflicts with ${flag}; provide one or the other.`,
    }
  }
  return null
}

type ResolvedRecurringAccount = { success: true; id: string; currency: string; accountMode: string }

function validateRecurringWrite(
  rule: {
    type: RecurringRuleRow['type']
    amountCentavos: number
    previousType?: RecurringRuleRow['type']
    nextDate: string
    endDate: string | null
    retainedCategoryId?: string | null
  },
  account: ResolvedRecurringAccount
): RecurringRuleActionFailure | null {
  const failure = validateRecurringRuleWrite({
    ...rule,
    account: { id: account.id, mode: account.accountMode, isArchived: 0 },
  })
  if (failure) return { success: false, ...failure }

  try {
    validateCategory(rule.retainedCategoryId, null, rule.type)
  } catch (error) {
    if (!(error instanceof Error)) throw error
    if (error.message === CATEGORY_DIRECTION_MISMATCH) {
      return recurringCategoryFailure(error.message)
    }
    if (error.message === 'Category not found.' || error.message === 'Category cannot be blank.') {
      return { success: false, message: error.message }
    }
    throw error
  }
  return null
}

function recurringCategoryFailure(message: string): RecurringRuleActionFailure {
  return {
    success: false,
    message:
      message === CATEGORY_DIRECTION_MISMATCH
        ? 'Category direction must match the recurring rule type.'
        : message,
  }
}

function requireRecurringRuleId(
  action: 'update' | 'delete' | 'toggle',
  ruleId: string | undefined
): { success: true; ruleId: string } | { success: false; message: string } {
  if (!ruleId) {
    return { success: false, message: `ruleId is required for ${action}.` }
  }
  return { success: true, ruleId }
}

function findRecurringRule(ruleId: string): RecurringRuleRow | null {
  const existing = query<RecurringRuleRow>('SELECT * FROM recurring_rules WHERE id = $1', [ruleId])
  return existing.length === 0 ? null : existing[0]
}

async function listRecurringRules() {
  const rules = await query<RecurringRuleRow>(
    `SELECT r.*, a.name as account_name, c.name as category_name
     FROM recurring_rules r
     LEFT JOIN accounts a ON r.account_id = a.id
     LEFT JOIN categories c ON r.category_id = c.id
     ORDER BY r.active DESC, r.next_date ASC`
  )

  if (rules.length === 0) {
    return { success: true, rules: [], message: 'No recurring rules found.' }
  }

  return {
    success: true,
    rules: rules.map((r) => ({
      id: r.id,
      description: r.description,
      amount: fromCentavos(r.amount),
      type: r.type,
      frequency: r.frequency,
      nextDate: r.next_date,
      endDate: r.end_date,
      active: !!r.active,
      anchorKind: r.anchor_kind,
      anchorDay: r.anchor_day,
      account: r.account_name,
      category: r.category_name,
    })),
    message: `Found ${rules.length} recurring rule(s).`,
  }
}

type RecurringRuleCreationPlan = {
  success: true
  id: string
  description: string
  amount: number
  amountCentavos: number
  type: 'expense' | 'income'
  frequency: NonNullable<RecurringRuleActionInput['frequency']>
  nextDate: string
  endDate: string | null
  accountId: string
  categoryId: string | null
  notes: string | null
  currency: string
  hasCurrencyColumn: boolean
  anchor: StoredRecurrenceAnchor
}

function planRecurringRuleCreation(
  input: RecurringRuleActionInput
): RecurringRuleCreationPlan | RecurringRuleActionFailure {
  const {
    description,
    amount,
    type,
    frequency,
    nextDate,
    anchorKind,
    endDate,
    category,
    notes,
    accountId,
  } = input

  if (!description || !amount || !type || !frequency) {
    return {
      success: false,
      message: 'description, amount, type, and frequency are required to create a recurring rule.',
    }
  }
  if (type === 'transfer') return unsupportedRecurringTransferFailure()

  const resolvedCategory = resolveCategoryId(category ?? undefined, type)
  if (!resolvedCategory.success) return recurringCategoryFailure(resolvedCategory.message)

  const resolvedAccount = resolveAccountId(accountId)
  if (!resolvedAccount.success) {
    return { success: false, message: resolvedAccount.message }
  }
  const resolvedNextDate = nextDate ?? dayjs().format('YYYY-MM-DD')
  const amountCentavos = toCentavos(amount)
  const failure = validateRecurringWrite(
    { type, amountCentavos, nextDate: resolvedNextDate, endDate: endDate ?? null },
    resolvedAccount
  )
  if (failure) return failure

  const currency = normalizeCurrencyCode(resolvedAccount.currency)
  if (currency === '') {
    return { success: false, message: invalidAccountCurrencyMessage(resolvedAccount.id) }
  }

  const id = generateId()
  const hasCurrencyColumn = recurringRulesHasCurrencyColumn()
  const anchor = resolveRecurringRuleAnchor({ nextDate: resolvedNextDate, frequency, anchorKind })

  return {
    success: true,
    id,
    description,
    amount: fromCentavos(amountCentavos),
    amountCentavos,
    type,
    frequency,
    nextDate: resolvedNextDate,
    endDate: endDate ?? null,
    accountId: resolvedAccount.id,
    categoryId: resolvedCategory.id,
    notes: notes ?? null,
    currency,
    hasCurrencyColumn,
    anchor,
  }
}

function insertRecurringRule(plan: RecurringRuleCreationPlan, hasCurrencyColumn: boolean): void {
  execute(
    hasCurrencyColumn
      ? `INSERT INTO recurring_rules (id, description, amount, type, frequency, next_date, end_date, account_id, category_id, notes, currency, anchor_kind, anchor_day)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`
      : `INSERT INTO recurring_rules (id, description, amount, type, frequency, next_date, end_date, account_id, category_id, notes, anchor_kind, anchor_day)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    hasCurrencyColumn
      ? [
          plan.id,
          plan.description,
          plan.amountCentavos,
          plan.type,
          plan.frequency,
          plan.nextDate,
          plan.endDate,
          plan.accountId,
          plan.categoryId,
          plan.notes,
          plan.currency,
          plan.anchor.anchor_kind,
          plan.anchor.anchor_day,
        ]
      : [
          plan.id,
          plan.description,
          plan.amountCentavos,
          plan.type,
          plan.frequency,
          plan.nextDate,
          plan.endDate,
          plan.accountId,
          plan.categoryId,
          plan.notes,
          plan.anchor.anchor_kind,
          plan.anchor.anchor_day,
        ]
  )
}

function createRecurringRule(input: RecurringRuleActionInput) {
  const plan = planRecurringRuleCreation(input)
  if (!plan.success) return plan

  if (input.dryRun) {
    return {
      success: true,
      dryRun: true,
      wouldCreate: {
        id: plan.id,
        description: plan.description,
        amount: plan.amount,
        amountCentavos: plan.amountCentavos,
        type: plan.type,
        frequency: plan.frequency,
        nextDate: plan.nextDate,
        endDate: plan.endDate,
        accountId: plan.accountId,
        categoryId: plan.categoryId,
        notes: plan.notes,
        currency: plan.currency,
        anchorKind: plan.anchor.anchor_kind,
        anchorDay: plan.anchor.anchor_day,
      },
      message: `Dry run: ${plan.frequency} recurring ${plan.type} "${plan.description}" would be created starting ${plan.nextDate}.`,
    }
  }

  insertRecurringRule(plan, plan.hasCurrencyColumn)

  return {
    success: true,
    rule: {
      id: plan.id,
      description: plan.description,
      amount: plan.amount,
      type: plan.type,
      frequency: plan.frequency,
      nextDate: plan.nextDate,
    },
    message: `Created ${plan.frequency} recurring ${plan.type}: "${plan.currency} ${plan.amount.toFixed(2)} — ${plan.description}" starting ${plan.nextDate}.`,
  }
}

type RecurringRuleActionFailure = {
  success: false
  message: string
  reason?: string
}

type RecurringRuleUpdatePlan = {
  setClauses: string[]
  params: unknown[]
  parameterIndex: number
  resolvedAccount: ResolvedRecurringAccount | null
  updatedCategoryId: string | null
}

function addRecurringRuleUpdateClause(
  plan: RecurringRuleUpdatePlan,
  column: string,
  value: unknown
): void {
  plan.setClauses.push(`${column} = $${plan.parameterIndex++}`)
  plan.params.push(value)
}

function appendRecurringRuleValueUpdates(
  plan: RecurringRuleUpdatePlan,
  input: RecurringRuleActionInput
): void {
  const { description, amount, type, frequency, nextDate, endDate, notes } = input

  if (description !== undefined) addRecurringRuleUpdateClause(plan, 'description', description)
  if (amount !== undefined) addRecurringRuleUpdateClause(plan, 'amount', toCentavos(amount))
  if (type !== undefined) addRecurringRuleUpdateClause(plan, 'type', type)
  if (frequency !== undefined) addRecurringRuleUpdateClause(plan, 'frequency', frequency)
  if (nextDate !== undefined) addRecurringRuleUpdateClause(plan, 'next_date', nextDate)
  if (endDate !== undefined) addRecurringRuleUpdateClause(plan, 'end_date', endDate)
  if (notes !== undefined) addRecurringRuleUpdateClause(plan, 'notes', notes)
}

function appendRecurringRuleReferenceUpdates(
  plan: RecurringRuleUpdatePlan,
  input: RecurringRuleActionInput,
  rule: RecurringRuleRow,
  sourceCurrency: string
): RecurringRuleActionFailure | null {
  if (input.category !== undefined) {
    const resolvedCategory = resolveCategoryId(input.category ?? undefined, input.type ?? rule.type)
    if (!resolvedCategory.success) return recurringCategoryFailure(resolvedCategory.message)
    addRecurringRuleUpdateClause(plan, 'category_id', resolvedCategory.id)
    plan.updatedCategoryId = resolvedCategory.id
    if (rule.subcategory_id && resolvedCategory.id !== rule.category_id) {
      if (resolvedCategory.id === null) {
        addRecurringRuleUpdateClause(plan, 'subcategory_id', null)
      } else {
        const owned = query<{ id: string }>(
          'SELECT id FROM subcategories WHERE id = $1 AND category_id = $2 LIMIT 1',
          [rule.subcategory_id, resolvedCategory.id]
        )
        if (owned.length === 0) addRecurringRuleUpdateClause(plan, 'subcategory_id', null)
      }
    }
  }

  if (input.accountId !== undefined) {
    const resolvedAccount = resolveAccountId(input.accountId)
    if (!resolvedAccount.success) return { success: false, message: resolvedAccount.message }

    if (
      rule.account_id !== resolvedAccount.id &&
      sourceCurrency !== normalizeCurrencyCode(resolvedAccount.currency)
    ) {
      return {
        success: false,
        message: crossCurrencyMoveMessage(
          'recurring rule',
          sourceCurrency,
          resolvedAccount.currency
        ),
      }
    }

    addRecurringRuleUpdateClause(plan, 'account_id', resolvedAccount.id)
    plan.resolvedAccount = resolvedAccount
  }

  if (recurringRulesHasCurrencyColumn()) {
    const isMovingAccounts =
      plan.resolvedAccount?.success && plan.resolvedAccount.id !== rule.account_id
    if (isMovingAccounts) addRecurringRuleUpdateClause(plan, 'currency', sourceCurrency)
  }

  return null
}

function buildUpdatedRecurringRule(
  input: RecurringRuleActionInput,
  rule: RecurringRuleRow,
  plan: RecurringRuleUpdatePlan,
  sourceCurrency: string
) {
  const amountCentavos = input.amount !== undefined ? toCentavos(input.amount) : rule.amount
  return {
    id: rule.id,
    description: input.description ?? rule.description,
    amount: fromCentavos(amountCentavos),
    amountCentavos,
    type: input.type ?? rule.type,
    frequency: input.frequency ?? rule.frequency,
    nextDate: input.nextDate ?? rule.next_date,
    endDate: input.endDate !== undefined ? input.endDate : rule.end_date,
    accountId: plan.resolvedAccount?.success ? plan.resolvedAccount.id : rule.account_id,
    categoryId: plan.updatedCategoryId,
    notes: input.notes !== undefined ? input.notes : rule.notes,
    active: Boolean(rule.active),
    currency: sourceCurrency,
  }
}

function updateRecurringRule(input: RecurringRuleActionInput) {
  const endDateConflict = nullableClearConflict(
    input.clearEndDate,
    input.endDate,
    'endDate',
    'clearEndDate'
  )
  if (endDateConflict) return endDateConflict
  const notesConflict = nullableClearConflict(input.clearNotes, input.notes, 'notes', 'clearNotes')
  if (notesConflict) return notesConflict
  const categoryConflict = nullableClearConflict(
    input.clearCategory,
    input.category,
    'category',
    'clearCategory'
  )
  if (categoryConflict) return categoryConflict

  if (input.clearEndDate) input = { ...input, endDate: null }
  if (input.clearNotes) input = { ...input, notes: null }
  if (input.clearCategory) input = { ...input, category: null }

  const ruleIdResult = requireRecurringRuleId('update', input.ruleId)
  if (!ruleIdResult.success) return ruleIdResult
  const { ruleId } = ruleIdResult

  const rule = findRecurringRule(ruleId)
  if (!rule) {
    return { success: false, message: `Recurring rule ${ruleId} not found.` }
  }
  if (rule.type === 'transfer' || input.type === 'transfer')
    return unsupportedRecurringTransferFailure()
  if (normalizeCurrencyCode(rule.currency) === '') {
    return unknownRecurringRuleCurrencyFailure(rule)
  }

  const sourceCurrency = normalizeCurrencyCode(rule.currency)
  const plan: RecurringRuleUpdatePlan = {
    setClauses: [],
    params: [],
    parameterIndex: 1,
    resolvedAccount: null,
    updatedCategoryId: rule.category_id,
  }
  appendRecurringRuleValueUpdates(plan, input)
  const referenceFailure = appendRecurringRuleReferenceUpdates(plan, input, rule, sourceCurrency)
  if (referenceFailure) return referenceFailure

  if (plan.setClauses.length === 0 && input.anchorKind === undefined) {
    return { success: false, message: 'No fields to update.' }
  }

  const updatedRule = buildUpdatedRecurringRule(input, rule, plan, sourceCurrency)
  const identityChanged =
    updatedRule.type !== rule.type || updatedRule.accountId !== rule.account_id
  if (identityChanged) {
    const linkedTransactionCount = countLinkedRecurringTransactions(rule.id)
    if (linkedTransactionCount > 0) {
      return {
        success: false,
        message: `Recurring rule ${rule.id} has ${linkedTransactionCount} linked transaction${linkedTransactionCount === 1 ? '' : 's'}. Clear or migrate those links before changing the rule account or type.`,
      }
    }
  }

  const account = plan.resolvedAccount ?? resolveAccountId(updatedRule.accountId)
  if (!account.success) return account
  const failure = validateRecurringWrite(
    {
      ...updatedRule,
      previousType: rule.type,
      retainedCategoryId: input.category === undefined ? rule.category_id : undefined,
    },
    account
  )
  if (failure) return failure
  if (sourceCurrency !== normalizeCurrencyCode(account.currency)) {
    return {
      success: false,
      message: recurringOccurrenceFailureMessage({
        reason: 'rule_account_currency_mismatch',
        rule: { ...rule, account_currency: account.currency },
      }),
    }
  }
  if (
    input.nextDate !== undefined ||
    input.frequency !== undefined ||
    input.anchorKind !== undefined
  ) {
    const anchor = resolveRecurringRuleAnchor(
      { ...updatedRule, anchorKind: input.anchorKind },
      rule
    )
    addRecurringRuleUpdateClause(plan, 'anchor_kind', anchor.anchor_kind)
    addRecurringRuleUpdateClause(plan, 'anchor_day', anchor.anchor_day)
  }

  if (input.dryRun) {
    return {
      success: true,
      dryRun: true,
      wouldUpdate: {
        ruleId,
        before: {
          id: rule.id,
          description: rule.description,
          amount: fromCentavos(rule.amount),
          amountCentavos: rule.amount,
          type: rule.type,
          frequency: rule.frequency,
          nextDate: rule.next_date,
          endDate: rule.end_date,
          accountId: rule.account_id,
          categoryId: rule.category_id,
          notes: rule.notes,
          active: Boolean(rule.active),
          currency: sourceCurrency,
        },
        after: updatedRule,
      },
      message: `Dry run: recurring rule "${updatedRule.description}" would be updated.`,
    }
  }

  plan.setClauses.push(`updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`)
  plan.params.push(ruleId)

  execute(
    `UPDATE recurring_rules SET ${plan.setClauses.join(', ')} WHERE id = $${plan.parameterIndex}`,
    plan.params
  )

  return {
    success: true,
    message: `Updated recurring rule "${input.description ?? rule.description}".`,
  }
}

async function deleteRecurringRule(input: RecurringRuleActionInput) {
  const gate = resolveApplyGate({ apply: input.apply, dryRun: input.dryRun }, DELETE_APPLY_GATE)
  if (!gate.success) return gate

  const ruleIdResult = requireRecurringRuleId('delete', input.ruleId)
  if (!ruleIdResult.success) return ruleIdResult
  const { ruleId } = ruleIdResult

  const rule = findRecurringRule(ruleId)
  if (!rule) {
    return { success: false, message: `Recurring rule ${ruleId} not found.` }
  }

  const linkedTransactionCount = countLinkedRecurringTransactions(ruleId)

  if (!gate.apply) {
    return {
      success: true,
      ...applyGatePreview(
        `Dry run: recurring rule "${rule.description}" would be deleted${linkedTransactionCount > 0 ? ` after unlinking ${linkedTransactionCount} linked transaction${linkedTransactionCount === 1 ? '' : 's'}` : ''}.`,
        'delete it'
      ),
      wouldDelete: {
        id: rule.id,
        description: rule.description,
        amount: fromCentavos(rule.amount),
        type: rule.type,
        frequency: rule.frequency,
        nextDate: rule.next_date,
        active: Boolean(rule.active),
        linkedTransactionCount,
      },
    }
  }

  transaction(() => {
    execute('UPDATE transactions SET recurring_rule_id = NULL WHERE recurring_rule_id = $1', [
      ruleId,
    ])
    execute('DELETE FROM recurring_rules WHERE id = $1', [ruleId])
  })

  return {
    success: true,
    message: `Deleted recurring rule "${rule.description}"${linkedTransactionCount > 0 ? ` and unlinked ${linkedTransactionCount} transaction${linkedTransactionCount === 1 ? '' : 's'}` : ''}.`,
  }
}

function toggleRecurringRule(input: RecurringRuleActionInput) {
  const ruleIdResult = requireRecurringRuleId('toggle', input.ruleId)
  if (!ruleIdResult.success) return ruleIdResult
  const { ruleId } = ruleIdResult
  const { dryRun } = input

  const rule = findRecurringRule(ruleId)
  if (!rule) {
    return { success: false, message: `Recurring rule ${ruleId} not found.` }
  }

  const newActive = rule.active ? 0 : 1
  if (newActive) {
    const account = resolveAccountId(rule.account_id)
    if (!account.success) return account
    const failure = validateRecurringWrite(
      {
        type: rule.type,
        amountCentavos: rule.amount,
        nextDate: rule.next_date,
        endDate: rule.end_date,
        retainedCategoryId: rule.category_id,
      },
      account
    )
    if (failure) return failure
    const currency = normalizeCurrencyCode(rule.currency)
    if (!currency) return unknownRecurringRuleCurrencyFailure(rule)
    if (currency !== normalizeCurrencyCode(account.currency)) {
      return {
        success: false,
        message: recurringOccurrenceFailureMessage({
          reason: 'rule_account_currency_mismatch',
          rule: { ...rule, account_currency: account.currency },
        }),
      }
    }
  }
  if (dryRun) {
    return {
      success: true,
      dryRun: true,
      wouldToggle: {
        id: rule.id,
        description: rule.description,
        previousActive: Boolean(rule.active),
        newActive: Boolean(newActive),
      },
      message: `Dry run: recurring rule "${rule.description}" would be ${newActive ? 'activated' : 'paused'}.`,
    }
  }
  execute(
    "UPDATE recurring_rules SET active = $1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = $2",
    [newActive, ruleId]
  )

  return {
    success: true,
    message: `${newActive ? 'Activated' : 'Paused'} recurring rule "${rule.description}".`,
  }
}

const manageRecurringTransaction: ToolDefinition = {
  name: 'manage-recurring-transaction',
  description:
    'Create, update, delete, list, or toggle recurring transaction rules. Recurring rules automatically generate transactions on a schedule. Delete previews by default; pass apply:true to delete. Deletion cannot be undone.',
  schema: z.object({
    action: z
      .enum(['create', 'update', 'delete', 'list', 'toggle'])
      .describe('The action to perform on recurring rules'),
    ruleId: z
      .string()
      .optional()
      .describe('Required for update/delete/toggle. The recurring rule ID.'),
    description: z.string().optional().describe('Description of the recurring transaction'),
    amount: z.number().positive().optional().describe('Amount in the rule account currency unit'),
    type: z.enum(['expense', 'income', 'transfer']).optional().describe('Transaction type'),
    frequency: z
      .enum(['daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'])
      .optional()
      .describe('How often this recurs'),
    nextDate: z.string().optional().describe('Next occurrence date in YYYY-MM-DD format'),
    anchorKind: z
      .enum(['fixed_day', 'end_of_month'])
      .optional()
      .describe('For monthly/quarterly/yearly rules, keep the calendar day or use month-end'),
    endDate: isoDate('Optional end date in YYYY-MM-DD format').nullable().optional(),
    category: z
      .string()
      .nullable()
      .optional()
      .describe('Category name to match. Pass null or clearCategory to clear; omit to preserve.'),
    notes: z
      .string()
      .nullable()
      .optional()
      .describe('Optional notes. Pass null or clearNotes to clear; omit to preserve.'),
    clearEndDate: z.boolean().optional().describe('Clear the recurring rule end date'),
    clearNotes: z.boolean().optional().describe('Clear recurring rule notes'),
    clearCategory: z.boolean().optional().describe('Clear the linked category'),
    accountId: boundedText(
      'Account ID',
      'Optional account ID for the recurring rule. Required when multiple accounts exist.',
      128
    ).optional(),
    ...applyGateFields('deletion', {
      apply:
        'Apply a delete action. Omit to preview the delete without writing changes. Not used by create, update, list, or toggle.',
      dryRun:
        'Validate and preview create/update/delete/toggle actions without writing them. Delete previews unless apply:true; dryRun:false alone does not delete.',
    }),
  }),
  effects: {
    writesTo: ['recurring_rules', 'transactions', 'app_data_state'],
    destructive: true,
  },
  execute: async (input: RecurringRuleActionInput) => {
    if (input.action === 'create' || input.action === 'update') {
      if (input.amount !== undefined && input.amount > Number.MAX_SAFE_INTEGER / 100) {
        return unsafeRecurringAmount
      }
      const belowOneCentavo = belowOneCentavoFailure([input.amount])
      if (belowOneCentavo) return belowOneCentavo
    }
    switch (input.action) {
      case 'list':
        return listRecurringRules()
      case 'create':
        return input.dryRun
          ? createRecurringRule(input)
          : transaction(() => createRecurringRule(input))
      case 'update':
        return input.dryRun
          ? updateRecurringRule(input)
          : transaction(() => updateRecurringRule(input))
      case 'delete':
        return deleteRecurringRule(input)
      case 'toggle':
        return input.dryRun
          ? toggleRecurringRule(input)
          : transaction(() => toggleRecurringRule(input))
      default:
        return { success: false, message: `Unknown action: ${input.action}` }
    }
  },
}

// ---------------------------------------------------------------------------
// 34. materialize-recurring
// ---------------------------------------------------------------------------
async function materializeDueRecurringRules() {
  const today = dayjs().format('YYYY-MM-DD')
  try {
    return transaction(() => {
      const dueRules = query<RecurringRuleRow>(
        `SELECT r.*, a.name as account_name, a.currency as account_currency,
                a.is_archived as account_is_archived, a.account_mode
         FROM recurring_rules r
         LEFT JOIN accounts a ON r.account_id = a.id
         WHERE r.active = 1 AND r.next_date <= $1`,
        [today]
      )
      const failure = validateRecurringOccurrences(dueRules)
      if (failure) {
        const { rule } = failure
        return {
          success: false,
          reason: failure.reason,
          message:
            failure.reason === 'rule_account_currency_mismatch'
              ? `Recurring rule "${rule.description}" has stored currency ${rule.currency} but the linked account is now ${rule.account_currency}. Repair or recreate the rule before materializing it.`
              : recurringOccurrenceFailureMessage(failure),
        }
      }

      let created = 0
      let advancedRecorded = false
      for (const rule of dueRules) {
        let date = rule.next_date
        while (date <= today) {
          const advancedDate =
            rule.frequency === 'daily' ||
            rule.frequency === 'weekly' ||
            rule.frequency === 'biweekly'
              ? advanceDate(date, rule.frequency)
              : undefined
          const recorded = query<RecordedRecurringOccurrence>(RECORDED_RECURRING_OCCURRENCES_SQL, [
            rule.id,
            date,
          ])
          const plan = planRecurringOccurrence(rule, date, today, advancedDate, recorded)
          if (!plan) break
          if (plan.kind === 'deactivate') {
            execute(
              "UPDATE recurring_rules SET active = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = $1 AND active = 1 AND next_date = $2",
              [rule.id, plan.date]
            )
            break
          }
          const claimResult = execute(
            "UPDATE recurring_rules SET active = $1, next_date = $2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = $3 AND active = 1 AND next_date = $4",
            [plan.active, plan.nextDate, rule.id, plan.date]
          )
          if (claimResult.rowsAffected !== 1) break
          if (plan.kind === 'advance') {
            advancedRecorded = true
            if (plan.active === 0) break
            date = plan.nextDate
            continue
          }

          const occurrence = plan.transaction
          execute(
            `INSERT INTO transactions (id, account_id, category_id, subcategory_id, type, amount, currency, description, notes, date, tags, is_recurring, transfer_to_account_id, status, recurring_rule_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, $12, 'posted', $13)`,
            [
              generateId(),
              occurrence.account_id,
              occurrence.category_id,
              occurrence.subcategory_id,
              occurrence.type,
              occurrence.amount,
              occurrence.currency,
              occurrence.description,
              occurrence.notes,
              occurrence.date,
              occurrence.tags,
              occurrence.transfer_to_account_id,
              occurrence.recurring_rule_id,
            ]
          )
          const balanceWrite = execute(APPLY_RECURRING_BALANCE_SQL, [
            plan.balanceDelta,
            occurrence.account_id,
            plan.balanceDelta,
          ])
          assertRecurringBalanceApplied(balanceWrite.rowsAffected)
          created += 1
          if (plan.active === 0) break
          date = plan.nextDate
        }
      }
      return {
        success: true,
        created,
        message:
          created > 0
            ? `Created ${created} transaction(s) from recurring rules.`
            : advancedRecorded
              ? 'Advanced recurring rules for already recorded transactions without posting again.'
              : 'No recurring transactions were due.',
      }
    })
  } catch (error) {
    if (error instanceof RecurringAnchorRequiredError) {
      error.message = `Recurring date ${error.date} needs an explicit fixed-day or end-of-month anchor. Update and save the rule before materializing it.`
    }
    throw error
  }
}

const materializeRecurring: ToolDefinition = {
  name: 'materialize-recurring',
  description:
    'Manually trigger materialization of due recurring transactions. Creates actual transactions for any recurring rules whose next_date has passed.',
  schema: z.object({}),
  effects: { writesTo: ['recurring_rules', 'transactions', 'accounts', 'app_data_state'] },
  execute: materializeDueRecurringRules,
}

// ---------------------------------------------------------------------------
// 35. get-forecasted-cash-flow
// ---------------------------------------------------------------------------

const getRecurringExpectedVsPaid: ToolDefinition = {
  name: 'get-recurring-expected-vs-paid',
  description:
    'Report expected recurring bills over a date range using the current next_date schedule with paid, unpaid, or late status. Uses recurring_rule_id links first and clearly marks conservative fallback matches.',
  schema: z.object({
    startDate: isoDate('Date range start in YYYY-MM-DD format'),
    endDate: isoDate('Date range end in YYYY-MM-DD format'),
    type: z
      .enum(['expense', 'income'])
      .optional()
      .default('expense')
      .describe('Recurring rule type to report. Defaults to expense bills.'),
    accountId: boundedText('Account ID', 'Optional account ID filter', 128).optional(),
    includeInactive: z
      .boolean()
      .optional()
      .default(false)
      .describe('Include inactive recurring rules'),
    fallbackWindowDays: z
      .number()
      .int()
      .min(0)
      .max(14)
      .optional()
      .default(3)
      .describe('Date tolerance for legacy fallback matching'),
    asOfDate: isoDate('Date used to decide whether unpaid occurrences are late').optional(),
  }),
  effects: { readOnly: true, writesTo: [] },
  execute: async ({
    startDate,
    endDate,
    type,
    accountId,
    includeInactive,
    fallbackWindowDays,
    asOfDate,
  }) => {
    if (startDate > endDate) {
      return {
        success: false,
        reason: 'invalid_report_range',
        message: 'startDate must be on or before endDate.',
      }
    }

    const filters = ['r.type = $1', 'r.next_date <= $2', '(r.end_date IS NULL OR r.end_date >= $3)']
    const params: unknown[] = [type, endDate, startDate]
    if (!includeInactive) filters.push('r.active = 1')
    if (accountId) {
      filters.push(`r.account_id = $${params.length + 1}`)
      params.push(accountId)
    }

    const rules = query<RecurringExpectedRuleRow>(
      `SELECT r.*, a.name as account_name, c.name as category_name
       FROM recurring_rules r
       LEFT JOIN accounts a ON r.account_id = a.id
       LEFT JOIN categories c ON r.category_id = c.id
       WHERE ${filters.join(' AND ')}
       ORDER BY r.next_date ASC, r.description ASC`,
      params
    )

    const missingCurrency = rules.find((rule) => !normalizeCurrencyCode(rule.currency))
    if (missingCurrency) return unknownRecurringRuleCurrencyFailure(missingCurrency)
    if (rules.some((rule) => !Number.isSafeInteger(rule.amount) || rule.amount < 0)) {
      return unsafeRecurringAmount
    }
    const occurrences = buildRecurringOccurrences(rules, startDate, endDate)
    if (!occurrences) {
      return {
        success: false,
        reason: 'recurring_dates_unresolved',
        message:
          'Could not project all recurring dates. Check each rule’s dates and fixed-day or end-of-month anchor, or try a shorter range.',
      }
    }
    const extendedStart = paymentWindowBound(startDate, -fallbackWindowDays)
    const extendedEnd = paymentWindowBound(endDate, fallbackWindowDays)
    const txFilters = [
      't.type = $1',
      't.date >= $2',
      't.date <= $3',
      "COALESCE(t.reporting_treatment, 'normal') = 'normal'",
      "COALESCE(t.ledger_treatment, 'normal') = 'normal'",
      "COALESCE(t.transaction_kind, 'standard') = 'standard'",
      'COALESCE(t.is_archived, 0) = 0',
      "COALESCE(NULLIF(LOWER(TRIM(t.status, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))), ''), 'posted') IN ('pending', 'posted', 'cleared')",
    ]
    const txParams: unknown[] = [type, extendedStart, extendedEnd]
    if (accountId) {
      txFilters.push(`t.account_id = $${txParams.length + 1}`)
      txParams.push(accountId)
    }
    const transactions = query<RecurringPaidTransactionRow>(
      `SELECT t.id, t.recurring_rule_id, t.account_id, t.type, t.amount, t.currency,
              t.description, t.date, t.status, t.ledger_treatment, t.reporting_treatment,
              t.transaction_kind, t.is_archived
       FROM transactions t
       WHERE ${txFilters.join(' AND ')}
       ORDER BY t.date ASC,
                CASE WHEN t.recurring_rule_id IS NOT NULL THEN t.id END DESC,
                t.id ASC`,
      txParams
    )
      .filter(isRecurringPaymentCandidate)
      // Upcoming keeps the last ID among equally settled links for a rule/date.
      // Read those IDs descending so find() agrees. Keep fallback ties ascending.
      .sort(
        (a, b) =>
          Number(isPaidTransactionStatus(b.status)) - Number(isPaidTransactionStatus(a.status))
      )

    const usedTransactionIds = new Set<string>()
    const reportAsOfDate = asOfDate ?? dayjs().format('YYYY-MM-DD')

    const expected = occurrences.map((occurrence) => {
      const match = findRecurringMatch({
        occurrence,
        transactions,
        usedTransactionIds,
        fallbackWindowDays,
      })
      if (match) usedTransactionIds.add(match.transaction.id)
      const paymentStatus = occurrencePaymentStatus(
        match?.transaction ?? null,
        occurrence.dueDate,
        reportAsOfDate
      )

      return {
        ruleId: occurrence.rule.id,
        description: occurrence.rule.description,
        dueDate: occurrence.dueDate,
        amount: fromCentavos(occurrence.amount),
        amountCentavos: occurrence.amount,
        currency: occurrence.currency,
        type: occurrence.rule.type,
        accountId: occurrence.rule.account_id,
        accountName: occurrence.rule.account_name,
        categoryId: occurrence.rule.category_id,
        categoryName: occurrence.rule.category_name,
        frequency: occurrence.rule.frequency,
        status: paymentStatus,
        paid: paymentStatus === 'paid',
        late: paymentStatus === 'late',
        match: match
          ? {
              transactionId: match.transaction.id,
              amountCentavos: match.transaction.amount,
              amount: fromCentavos(match.transaction.amount),
              date: match.transaction.date,
              status: match.transaction.status ?? 'posted',
              method: match.method,
              fallback: match.method === 'fallback_heuristic',
            }
          : null,
        fallbackMatched: match?.method === 'fallback_heuristic',
      }
    })

    if (
      expected.some(
        ({ match }) =>
          match && (!Number.isSafeInteger(match.amountCentavos) || match.amountCentavos < 0)
      )
    ) {
      return unsafeRecurringAmount
    }
    const paid = expected.flatMap(({ paid, currency, match }) =>
      paid && match ? [{ currency, amountCentavos: match.amountCentavos }] : []
    )
    let totalsByCurrency
    let paidTotalsByCurrency
    try {
      totalsByCurrency = currencyTotalsSnapshot(expected)
      paidTotalsByCurrency = currencyTotalsSnapshot(paid)
    } catch (error) {
      if (error instanceof RangeError) return unsafeRecurringAmount
      throw error
    }

    const byRule = rules.map((rule) => ({
      id: rule.id,
      description: rule.description,
      amount: fromCentavos(rule.amount),
      amountCentavos: rule.amount,
      currency: normalizeCurrencyCode(rule.currency),
      type: rule.type,
      frequency: rule.frequency,
      active: Boolean(rule.active),
      accountId: rule.account_id,
      accountName: rule.account_name,
      categoryId: rule.category_id,
      categoryName: rule.category_name,
      expected: expected.filter((item) => item.ruleId === rule.id),
    }))

    const paidCount = paid.length
    const lateCount = expected.filter((item) => item.status === 'late').length
    const unpaidCount = expected.filter((item) => item.status === 'unpaid').length
    const fallbackMatches = expected.filter((item) => item.fallbackMatched).length
    const linkedMatches = expected.filter(
      (item) => item.match?.method === 'recurring_rule_id'
    ).length

    return {
      success: true,
      period: { startDate, endDate, asOfDate: reportAsOfDate },
      scheduleBasis: 'current_next_date',
      scheduleNote:
        'Expected items are generated forward from each rule current next_date; historical linked transactions can match expected items but do not create earlier expected occurrences without a persisted recurrence anchor. Expected dates follow the calendar even when the local time zone skipped a date during posting.',
      fallbackWindowDays,
      rules: byRule,
      expected,
      summary: {
        ruleCount: rules.length,
        expectedCount: expected.length,
        paidCount,
        unpaidCount,
        lateCount,
        linkedMatches,
        fallbackMatches,
        totalsByCurrency,
        paidTotalsByCurrency,
      },
      message:
        expected.length === 0
          ? `No expected recurring ${type} item(s) found from ${startDate} to ${endDate}.`
          : `Found ${expected.length} expected recurring ${type} item(s): ${paidCount} paid, ${unpaidCount} unpaid, ${lateCount} late.`,
    }
  },
}

export const recurringTools: ToolDefinition[] = [
  manageRecurringTransaction,
  materializeRecurring,
  getRecurringExpectedVsPaid,
]

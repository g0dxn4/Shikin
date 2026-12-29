import {
  checkedBalanceAfterDelta,
  calculateSignedLedgerDeltas,
  assertUnambiguousLedgerHistory,
  checkTransactionWrite,
  normalizePostingStatus,
  splitPartsRefusal,
  TransactionWriteRefusalError,
  type LedgerEntry,
  type SignedLedgerDeltaResult,
  type TransactionWriteFacts,
  type TransactionWriteRow,
} from '@shikin/finance-core'
import { applyMetadataCorrection, type MetadataCorrection } from '@shikin/finance-core/corrections'
import { create } from 'zustand'
import { query, withTransaction } from '@/lib/database'
import type { TransactionClient } from '@/lib/database'
import { getErrorMessage } from '@/lib/errors'
import { invalidateTransactionPage } from '@/lib/transaction-query-events'
import { generateId } from '@/lib/ulid'
import { fromCentavos, toCentavos } from '@/lib/money'
import { learnFromTransaction } from '@/lib/auto-categorize'
import {
  appendTransactionFxEvidence,
  getLatestTransactionFxEvidence,
  publicTransactionFxEvidence,
  resolveTransactionFxPreviewInTransaction,
  type TransactionFxAcceptanceGuard,
  type TransactionFxPreview,
} from '@/lib/transaction-fx'
import { useAccountStore } from './account-store'
import {
  createSplits,
  getSplits as fetchSplits,
  getSplitCategoryMembership,
} from '@/lib/split-service'
import type { SplitInput } from '@/lib/split-service'
import { guardFrontendEvidence, auditFrontendCorrection } from '@/lib/transaction-evidence'
import type {
  Account,
  Transaction,
  TransactionSplit,
  TransactionSplitWithCategory,
} from '@/types/database'
import type { TransactionType, CurrencyCode } from '@/types/common'

interface TransactionFormData {
  /** Original entered amount when inputCurrency differs from the selected account. */
  amount: number
  inputCurrency?: CurrencyCode
  fxAcceptanceGuard?: TransactionFxAcceptanceGuard | null
  /** Existing FX rows require this explicit flag for any financial replacement. */
  fxFinancialEdit?: boolean
  type: TransactionType
  description: string
  categoryId: string | null
  accountId: string
  transferToAccountId: string | null
  currency: CurrencyCode
  date: string
  notes: string | null
  status?: Transaction['status'] | null
  subcategoryId?: string | null
  reportingTreatment?: 'normal' | 'exclude_from_cashflow'
}

interface MutationOptions {
  skipRefresh?: boolean
}

export interface ReviewFieldUpdate {
  categoryId?: string | null
  accountId?: string
}

type BalanceImpactInput = {
  type: TransactionType
  amount: number
  currency: string
  sourceCurrency: string | null | undefined
  transferCurrency?: string | null
  transactionKind?: Transaction['transaction_kind']
  historical?: boolean
  accountId: string
  transferToAccountId?: string | null
  status?: Transaction['status'] | null
  ledgerTreatment?: Transaction['ledger_treatment'] | null
  isArchived?: number | null
  sourceAccountMode?: Account['account_mode'] | null
  transferAccountMode?: Account['account_mode'] | null
}

type WritableAccountRef = {
  id: string
  currency: CurrencyCode
  reference: string
  accountMode: Account['account_mode']
} & AccountWriteFacts

/** What the write policy and the audit row need about one account, read before any write. */
type AccountWriteFacts = { name: string | null; isArchived: boolean; balance: number | null }

function formatAccountReference(accountId: string, accountName: string | null | undefined) {
  const name = accountName?.trim()
  return name ? `"${name}" (${accountId})` : accountId
}

function normalizeCurrency(value: string | null | undefined) {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

async function readRecurringRule(
  tx: TransactionClient,
  recurringRuleId: string | null | undefined
): Promise<TransactionWriteFacts['recurringRule']> {
  if (!recurringRuleId) return null
  const rules =
    (await tx.query<{
      account_id: string
      type: TransactionType
      currency: string | null
    }>('SELECT account_id, type, currency FROM recurring_rules WHERE id = ? LIMIT 1', [
      recurringRuleId,
    ])) ?? []
  const rule = rules[0]
  return rule
    ? { id: recurringRuleId, account_id: rule.account_id, type: rule.type, currency: rule.currency }
    : null
}

function storedWriteRow(transaction: Transaction): TransactionWriteRow {
  return {
    type: transaction.type,
    amount: transaction.amount,
    date: transaction.date,
    currency: transaction.currency,
    account_id: transaction.account_id,
    transfer_to_account_id: transaction.transfer_to_account_id ?? null,
    status: transaction.status,
    ledger_treatment: transaction.ledger_treatment,
    category_id: transaction.category_id ?? null,
    subcategory_id: transaction.subcategory_id ?? null,
    recurring_rule_id: transaction.recurring_rule_id ?? null,
  }
}

/** The shared write policy; refusals are thrown before the caller's first write. */
function assertTransactionWrite(
  facts: Omit<TransactionWriteFacts, 'accounts'> & {
    accounts: ReadonlyMap<string, AccountWriteFacts>
  }
) {
  const refusal = checkTransactionWrite(facts)
  if (refusal) throw new TransactionWriteRefusalError(refusal)
  for (const [accountId, delta] of facts.balanceDeltas) {
    const balance = facts.accounts.get(accountId)?.balance
    if (balance !== null && balance !== undefined) checkedBalanceAfterDelta(balance, delta)
  }
}

function storedAccountFacts(existing: TransactionForMutation) {
  const facts = new Map<string, AccountWriteFacts>([
    [
      existing.account_id,
      {
        name: existing.source_account_name ?? null,
        isArchived: existing.source_account_archived === 1,
        balance: existing.source_account_balance ?? null,
      },
    ],
  ])
  if (existing.transfer_to_account_id)
    facts.set(existing.transfer_to_account_id, {
      name: existing.transfer_account_name ?? null,
      isArchived: existing.transfer_account_archived === 1,
      balance: existing.transfer_account_balance ?? null,
    })
  return facts
}

function withAccountFacts(
  facts: Map<string, AccountWriteFacts>,
  ...accounts: Array<WritableAccountRef | null>
) {
  for (const account of accounts) {
    if (account)
      facts.set(account.id, {
        name: account.name,
        isArchived: account.isArchived,
        balance: account.balance,
      })
  }
  return facts
}

function balancesFrom(facts: Map<string, AccountWriteFacts>) {
  const balances = new Map<string, number>()
  for (const [accountId, { balance }] of facts) {
    if (balance !== null) balances.set(accountId, balance)
  }
  return balances
}

/**
 * A subcategory the caller left as it was (or omitted) cannot outlive a category change; a
 * subcategory the caller chose is kept and validated against the new category.
 */
function resolveSubcategory(
  existing: Transaction,
  categoryId: string | null,
  requested: string | null | undefined
): string | null {
  const stored = existing.subcategory_id ?? null
  const keptStored = requested === undefined || requested === stored
  if (keptStored) return categoryId === (existing.category_id ?? null) ? stored : null
  return requested
}

async function resolveWritableTransactionAccount(
  tx: TransactionClient,
  accountId: string | null | undefined,
  label = 'Account',
  allowArchived = false
): Promise<WritableAccountRef> {
  if (!accountId) throw new Error(`${label} is required.`)

  const accounts =
    (await tx.query<{
      id: string | null
      name: string | null
      currency: string | null
      is_archived: number | null
      account_mode?: Account['account_mode'] | null
      balance?: number | null
    }>(
      'SELECT id, name, currency, is_archived, account_mode, balance FROM accounts WHERE id = ? LIMIT 1',
      [accountId]
    )) ?? []
  if (accounts.length === 0) {
    throw new Error(`${label} ${accountId} not found.`)
  }
  const account = accounts[0]
  const accountReference = formatAccountReference(account.id ?? accountId, account.name)

  // A stored account may stay archived; the write policy refuses any balance change on it.
  if (account.is_archived !== 0 && !allowArchived) {
    throw new Error(
      `${label} ${accountReference} is archived. Unarchive it before using it for new writes.`
    )
  }

  const currency = normalizeCurrency(account.currency)
  if (!currency) {
    throw new Error(
      `${label} ${accountReference} has no stored currency. Repair it before writing transactions.`
    )
  }

  return {
    id: account.id ?? accountId,
    currency,
    reference: accountReference,
    accountMode: account.account_mode ?? 'transactional',
    name: account.name ?? null,
    isArchived: account.is_archived === 1,
    balance: account.balance ?? null,
  }
}

function assertTransactionCurrencyMatchesAccount(
  transactionCurrency: string | null | undefined,
  account: WritableAccountRef
) {
  const normalizedTransactionCurrency = normalizeCurrency(transactionCurrency)
  if (!normalizedTransactionCurrency) {
    throw new Error(
      `Transaction currency is required and must match account ${account.reference} ` +
        `currency ${account.currency}.`
    )
  }
  if (normalizedTransactionCurrency !== account.currency) {
    throw new Error(
      `Transaction currency ${normalizedTransactionCurrency} does not match account ` +
        `${account.reference} currency ${account.currency}.`
    )
  }
}

/** `stored` is the row being edited; its own accounts may stay archived (balance-neutral edits). */
async function resolveTransactionWriteAccounts(
  tx: TransactionClient,
  data: TransactionFormData,
  stored?: Pick<Transaction, 'account_id' | 'transfer_to_account_id'>
) {
  const sourceAccount = await resolveWritableTransactionAccount(
    tx,
    data.accountId,
    'Account',
    stored?.account_id === data.accountId
  )
  assertTransactionCurrencyMatchesAccount(data.currency, sourceAccount)

  if (data.type !== 'transfer') {
    return { sourceAccount, transferDestination: null, currency: sourceAccount.currency }
  }

  const transferDestination = await resolveWritableTransactionAccount(
    tx,
    data.transferToAccountId,
    'Transfer destination account',
    Boolean(stored?.transfer_to_account_id) &&
      stored?.transfer_to_account_id === data.transferToAccountId
  )
  if (transferDestination.id === sourceAccount.id) {
    throw new Error('Transfer destination account must be different from the source account.')
  }
  if (transferDestination.currency !== sourceAccount.currency) {
    throw new Error(
      `Cannot transfer from ${sourceAccount.currency} to ${transferDestination.currency}. Cross-currency transfers are not supported because no FX conversion is applied.`
    )
  }

  return { sourceAccount, transferDestination, currency: sourceAccount.currency }
}

function frontendLedgerLegs(input: BalanceImpactInput) {
  try {
    const result = calculateSignedLedgerDeltas({
      type: input.type,
      amountCentavos: input.amount,
      currency: input.currency,
      account: {
        accountId: input.accountId,
        currency: input.sourceCurrency as string,
        accountMode: input.sourceAccountMode ?? 'transactional',
      },
      transferToAccount:
        input.type === 'transfer' && input.transferToAccountId
          ? {
              accountId: input.transferToAccountId,
              currency: input.transferCurrency as string,
              accountMode: input.transferAccountMode ?? 'transactional',
            }
          : null,
      status: input.status,
      ledgerTreatment: input.ledgerTreatment,
      transactionKind: input.transactionKind,
      isArchived: input.isArchived as LedgerEntry['isArchived'],
    })
    if (result.status === 'rejected' || result.status === 'unresolved')
      throw new Error(result.reason)
    if (input.historical) assertUnambiguousLedgerHistory(input)
    return result.deltas
  } catch (error) {
    const failure = new Error(
      `Invalid ledger transaction: ${getErrorMessage(error)}. Use an audited financial correction to repair the transaction and account evidence before retrying; no historical balance inverse was inferred.`
    ) as Error & { cause?: unknown }
    failure.cause = error
    throw failure
  }
}

function newPostingStatus(status: string | null | undefined) {
  const normalized = normalizePostingStatus(status)
  if (normalized === 'invalid') throw new Error('Invalid ledger status: invalid_status')
  return normalized
}

async function applyBalanceImpact(
  tx: TransactionClient,
  legs: SignedLedgerDeltaResult['deltas'],
  now: string,
  direction: 1 | -1
) {
  // Keep valid source/destination writes ordered, including signed-zero legs.
  for (const leg of legs) {
    await tx.execute('UPDATE accounts SET balance = balance + ?, updated_at = ? WHERE id = ?', [
      leg.deltaCentavos * direction,
      now,
      leg.accountId,
    ])
  }
}

function balanceImpactMap(input: BalanceImpactInput): Map<string, number> {
  const impacts = new Map<string, number>()
  for (const leg of frontendLedgerLegs(input)) {
    impacts.set(leg.accountId, leg.deltaCentavos)
  }
  return impacts
}

function diffImpacts(before: Map<string, number>, after: Map<string, number>) {
  const result = new Map<string, number>()
  for (const accountId of new Set([...before.keys(), ...after.keys()])) {
    const delta = (after.get(accountId) ?? 0) - (before.get(accountId) ?? 0)
    if (delta !== 0) result.set(accountId, delta)
  }
  return result
}

/** Applies only non-zero deltas, in account-id order, as the CLI's `applyBalanceDeltas` does. */
async function applyBalanceDeltas(
  tx: TransactionClient,
  deltas: ReadonlyMap<string, number>,
  now: string
) {
  for (const [accountId, delta] of [...deltas].sort(([a], [b]) => a.localeCompare(b))) {
    if (delta === 0) continue
    await tx.execute('UPDATE accounts SET balance = balance + ?, updated_at = ? WHERE id = ?', [
      delta,
      now,
      accountId,
    ])
  }
}

/** Public audit labels. Stored keys and legacy objects are retained separately for undo. */
function storedTagLabels(rawTags: unknown): string[] {
  if (typeof rawTags !== 'string' || !rawTags.trim()) return []
  try {
    const parsed: unknown = JSON.parse(rawTags)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((tag: unknown) => {
      if (typeof tag === 'string') return [tag]
      if (tag && typeof tag === 'object' && 'label' in tag && typeof tag.label === 'string')
        return [tag.label]
      return []
    })
  } catch {
    return []
  }
}

function frontendAuditSnapshot(transaction: Transaction | TransactionForMutation) {
  return {
    id: transaction.id,
    accountId: transaction.account_id,
    categoryId: transaction.category_id,
    subcategoryId: transaction.subcategory_id ?? null,
    transferToAccountId: transaction.transfer_to_account_id,
    type: transaction.type,
    amount: fromCentavos(transaction.amount),
    amountCentavos: transaction.amount,
    currency: transaction.currency,
    description: transaction.description,
    notes: transaction.notes,
    status: transaction.status ?? 'posted',
    source: transaction.source ?? null,
    note: transaction.note ?? null,
    recurringRuleId: transaction.recurring_rule_id ?? null,
    ledgerTreatment: transaction.ledger_treatment ?? 'normal',
    reportingTreatment: transaction.reporting_treatment ?? 'normal',
    transactionKind: transaction.transaction_kind ?? 'standard',
    stagingBatchId: transaction.staging_batch_id ?? null,
    finalizationId: transaction.finalization_id ?? null,
    reconciliationId: transaction.reconciliation_id ?? null,
    matchedTransactionId: transaction.matched_transaction_id ?? null,
    isArchived: transaction.is_archived === 1,
    tags: storedTagLabels(transaction.tags),
    isPlaceholder: Boolean(transaction.is_placeholder),
    placeholderStatus: transaction.placeholder_status ?? null,
    resolvedAt: transaction.resolved_at ?? null,
    resolvedByTransactionId: transaction.resolved_by_transaction_id ?? null,
    placeholderReason: transaction.placeholder_reason ?? null,
    placeholderParentTransactionId: transaction.placeholder_parent_transaction_id ?? null,
    date: transaction.date,
  }
}

/**
 * Writes the create/update/delete audit row in the snapshot shape the CLI's `undo` reads
 * (`{ transaction: { id, accountId, amountCentavos, … } }`). FX rows keep their evidence and source.
 * A delete also records the stored split parts beside the transaction so undo can recreate them.
 */
async function writeFrontendTransactionAudit(
  tx: TransactionClient,
  action: 'create' | 'update' | 'delete',
  before: Transaction | TransactionForMutation | null,
  after: Transaction | TransactionForMutation | null,
  balanceDeltas: ReadonlyMap<string, number>,
  balancesBefore: ReadonlyMap<string, number>,
  fxEvidence: { before: unknown; after: unknown } | null = null,
  beforeSplits: TransactionSplit[] | null = null
) {
  const balanceChanges = [...balanceDeltas.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([accountId, deltaCentavos]) => {
      const previousBalanceCentavos = balancesBefore.get(accountId) ?? null
      return {
        accountId,
        deltaCentavos,
        previousBalanceCentavos,
        newBalanceCentavos:
          previousBalanceCentavos === null ? null : previousBalanceCentavos + deltaCentavos,
      }
    })
  const snapshot = (transaction: Transaction | TransactionForMutation, evidence: unknown) => ({
    transaction: {
      ...frontendAuditSnapshot(transaction),
      ...(action === 'delete'
        ? { createdAt: transaction.created_at, isRecurring: transaction.is_recurring === 1 }
        : {}),
    },
    storedTags: transaction.tags,
    ...(transaction === before && beforeSplits ? { splits: beforeSplits } : {}),
    ...(fxEvidence ? { fxEvidence: evidence } : {}),
    balances: balanceChanges.map((change) => ({
      accountId: change.accountId,
      balanceCentavos:
        transaction === before ? change.previousBalanceCentavos : change.newBalanceCentavos,
    })),
    balanceChanges,
  })
  await auditFrontendCorrection(
    tx,
    after?.id ?? before!.id,
    action,
    before ? snapshot(before, fxEvidence?.before) : null,
    after ? snapshot(after, fxEvidence?.after) : null,
    fxEvidence ? 'frontend-transaction-fx' : 'frontend-transaction'
  )
}

async function resolveFxAcceptance(
  tx: TransactionClient,
  data: TransactionFormData,
  account: WritableAccountRef,
  forceEvidence: boolean,
  ledgerTreatment: Transaction['ledger_treatment'] = 'normal'
): Promise<TransactionFxPreview | null> {
  const inputCurrency = normalizeCurrency(data.inputCurrency ?? data.currency)
  const isForeignInput = inputCurrency !== account.currency
  if (!isForeignInput && !forceEvidence) return null
  if (data.type === 'transfer') {
    throw new Error('Foreign input is not supported for transfers.')
  }
  if (!data.fxAcceptanceGuard) {
    throw new Error('Preview and accept the foreign-input conversion before saving.')
  }
  return resolveTransactionFxPreviewInTransaction(
    tx,
    {
      inputAmountCentavos: toCentavos(data.amount),
      inputCurrency,
      accountId: account.id,
      transactionDate: data.date,
      transactionType: data.type,
      status: data.status ?? 'posted',
      ledgerTreatment: ledgerTreatment ?? 'normal',
    },
    data.fxAcceptanceGuard
  )
}

type TransactionForMutation = Transaction & {
  source_account_mode?: Account['account_mode'] | null
  transfer_account_mode?: Account['account_mode'] | null
  source_currency?: string | null
  transfer_currency?: string | null
  source_account_name?: string | null
  source_account_archived?: number | null
  source_account_balance?: number | null
  transfer_account_name?: string | null
  transfer_account_archived?: number | null
  transfer_account_balance?: number | null
  is_receivable_payment?: number
  is_reconciliation_adjustment?: number
  is_finalized_statement?: number
  has_splits?: number
}

async function getTransactionForMutation(
  tx: TransactionClient,
  id: string
): Promise<TransactionForMutation | null> {
  const rows =
    (await tx.query<TransactionForMutation>(
      `SELECT t.*, a.account_mode AS source_account_mode,
              ta.account_mode AS transfer_account_mode,
              a.currency AS source_currency, ta.currency AS transfer_currency,
              a.name AS source_account_name, a.is_archived AS source_account_archived,
              a.balance AS source_account_balance,
              ta.name AS transfer_account_name, ta.is_archived AS transfer_account_archived,
              ta.balance AS transfer_account_balance,
              EXISTS(SELECT 1 FROM receivables r WHERE r.matched_transaction_id = t.id) AS is_receivable_payment,
              EXISTS(SELECT 1 FROM account_reconciliations ar WHERE ar.adjustment_transaction_id = t.id) AS is_reconciliation_adjustment,
              (t.finalization_id IS NOT NULL OR EXISTS(
                SELECT 1 FROM account_reconciliations ar
                WHERE ar.account_id = t.account_id AND ar.staging_batch_id = t.staging_batch_id AND ar.selection_mode = 'legacy_batch' AND COALESCE(t.ledger_treatment, 'normal') = 'normal' AND COALESCE(t.status, 'posted') != 'pending'
              )) AS is_finalized_statement,
              EXISTS(
                SELECT 1 FROM transaction_splits ts WHERE ts.transaction_id = t.id
              ) AS has_splits
       FROM transactions t
       LEFT JOIN accounts a ON a.id = t.account_id
       LEFT JOIN accounts ta ON ta.id = t.transfer_to_account_id
       WHERE t.id = ?
       LIMIT 1`,
      [id]
    )) ?? []
  return rows[0] ?? null
}

async function requireTransactionForMutation(tx: TransactionClient, id: string) {
  const existing = await getTransactionForMutation(tx, id)
  if (!existing) throw new Error('Transaction not found.')
  return existing
}

function assertMutableTransaction(transaction: TransactionForMutation, metadataOnly = false): void {
  if (transaction.is_archived === 1) {
    throw new Error('Archived transaction provenance cannot be edited or deleted.')
  }
  if ((transaction.transaction_kind ?? 'standard') !== 'standard') {
    throw new Error('This financial record requires its dedicated workflow.')
  }
  if (
    transaction.is_placeholder === 1 &&
    (transaction.placeholder_status ?? 'unresolved') !== 'unresolved'
  ) {
    throw new Error('Completed placeholder lifecycle rows require their dedicated workflow.')
  }
  if (
    transaction.matched_transaction_id ||
    transaction.is_receivable_payment ||
    transaction.is_reconciliation_adjustment ||
    (!metadataOnly && (transaction.finalization_id || transaction.is_finalized_statement))
  ) {
    throw new Error(
      'Linked financial provenance requires an explicit unmatch or reversal workflow.'
    )
  }
}

function assertTransactionLedgerAccount(account: WritableAccountRef | null | undefined): void {
  if (account?.accountMode === 'snapshot_only') {
    throw new Error(
      `Account ${account.id} is snapshot-only and cannot accept transaction ledger rows.`
    )
  }
}

function assertSingleRowAffected(result: { rowsAffected: number }, message: string) {
  if (result.rowsAffected !== 1) {
    throw new Error(message)
  }
}

async function updateTransactionWithData(
  tx: TransactionClient,
  existing: TransactionForMutation,
  data: TransactionFormData,
  options?: { preserveLegacyStatus?: boolean }
): Promise<void> {
  const { id } = existing
  const latestFxEvidence = await getLatestTransactionFxEvidence(id, tx)
  const financialIdentityUnchanged =
    data.type === existing.type &&
    data.accountId === existing.account_id &&
    data.transferToAccountId === existing.transfer_to_account_id &&
    data.currency === existing.currency &&
    data.date === existing.date &&
    (data.status ?? existing.status ?? 'posted') === (existing.status ?? 'posted')
  const enteredAmountCentavos = toCentavos(data.amount)
  const enteredOriginalUnchanged =
    enteredAmountCentavos === (latestFxEvidence?.input_amount_centavos ?? existing.amount) &&
    normalizeCurrency(data.inputCurrency ?? data.currency) ===
      (latestFxEvidence?.input_currency ?? normalizeCurrency(existing.currency))
  const metadataOnly =
    financialIdentityUnchanged && enteredOriginalUnchanged && data.fxFinancialEdit !== true
  const newIsTransfer = data.type === 'transfer'
  const newCategoryId = newIsTransfer ? null : data.categoryId
  const newSubcategoryId = resolveSubcategory(existing, newCategoryId, data.subcategoryId)
  if (metadataOnly && existing.type !== 'transfer') {
    await correctMetadata(tx, existing, {
      description: data.description,
      category_id: data.categoryId,
      subcategory_id:
        newSubcategoryId === (existing.subcategory_id ?? null) ? undefined : newSubcategoryId,
      notes: data.notes,
      reporting_treatment: data.reportingTreatment,
    })
    return
  }
  if (latestFxEvidence && data.fxFinancialEdit !== true) {
    throw new Error(
      'FX financial edits require explicit original amount/currency re-entry and conversion confirmation.'
    )
  }
  assertMutableTransaction(existing)
  const oldImpact = balanceImpactMap({
    type: existing.type,
    amount: existing.amount,
    currency: existing.currency,
    sourceCurrency: existing.source_currency,
    transferCurrency: existing.transfer_currency,
    transactionKind: existing.transaction_kind,
    historical: true,
    accountId: existing.account_id,
    transferToAccountId: existing.transfer_to_account_id,
    status: existing.status,
    ledgerTreatment: existing.ledger_treatment,
    isArchived: existing.is_archived,
    sourceAccountMode: existing.source_account_mode,
    transferAccountMode: existing.transfer_account_mode,
  })

  const now = new Date().toISOString()
  let newAmountCentavos = enteredAmountCentavos
  const newStatus = options?.preserveLegacyStatus
    ? (existing.status ?? null)
    : data.status === undefined || data.status === null || data.status === existing.status
      ? (existing.status ?? 'posted')
      : newPostingStatus(data.status)
  const { sourceAccount, transferDestination, currency } = await resolveTransactionWriteAccounts(
    tx,
    data,
    existing
  )
  assertTransactionLedgerAccount(sourceAccount)
  assertTransactionLedgerAccount(transferDestination)
  const acceptedFx = await resolveFxAcceptance(
    tx,
    { ...data, status: newStatus },
    sourceAccount,
    Boolean(latestFxEvidence),
    existing.ledger_treatment
  )
  if (acceptedFx) newAmountCentavos = acceptedFx.accountAmountCentavos
  if (existing.source_account_mode === 'snapshot_only') {
    throw new Error(
      `Account ${existing.account_id} is snapshot-only and cannot accept transaction ledger rows.`
    )
  }
  if (existing.transfer_account_mode === 'snapshot_only') {
    throw new Error(
      `Account ${existing.transfer_to_account_id} is snapshot-only and cannot accept transaction ledger rows.`
    )
  }
  const recurringRule = await readRecurringRule(tx, existing.recurring_rule_id)
  if (
    newCategoryId !== (existing.category_id ?? null) ||
    newSubcategoryId !== (existing.subcategory_id ?? null) ||
    data.type !== existing.type
  ) {
    await assertCategoryAssignment(tx, newCategoryId, newSubcategoryId, data.type)
  }
  await guardFrontendEvidence(tx, existing, {
    ...existing,
    amount: newAmountCentavos,
    type: data.type,
    account_id: sourceAccount.id,
    transfer_to_account_id: transferDestination?.id ?? null,
    currency,
    status: newStatus,
    date: data.date,
    reporting_treatment: data.reportingTreatment ?? existing.reporting_treatment,
  })
  const newImpact = balanceImpactMap({
    type: data.type,
    amount: newAmountCentavos,
    currency,
    sourceCurrency: sourceAccount.currency,
    transferCurrency: transferDestination?.currency,
    transactionKind: existing.transaction_kind,
    accountId: sourceAccount.id,
    transferToAccountId: transferDestination?.id ?? null,
    status: newStatus,
    ledgerTreatment: existing.ledger_treatment,
    isArchived: existing.is_archived,
    sourceAccountMode: sourceAccount.accountMode,
    transferAccountMode: transferDestination?.accountMode,
  })
  const balanceDeltas = diffImpacts(oldImpact, newImpact)
  const accountFacts = withAccountFacts(
    storedAccountFacts(existing),
    sourceAccount,
    transferDestination
  )
  const updated: TransactionForMutation = {
    ...existing,
    account_id: sourceAccount.id,
    category_id: newCategoryId,
    transfer_to_account_id: transferDestination?.id ?? null,
    type: data.type,
    amount: newAmountCentavos,
    currency,
    description: data.description,
    notes: data.notes,
    status: newStatus ?? undefined,
    date: data.date,
    subcategory_id: newSubcategoryId,
    reporting_treatment: data.reportingTreatment ?? existing.reporting_treatment ?? 'normal',
  }
  assertTransactionWrite({
    before: storedWriteRow(existing),
    after: storedWriteRow(updated),
    enteredAmount: enteredOriginalUnchanged ? undefined : data.amount,
    hasSplits: Boolean(existing.has_splits),
    recurringRule,
    balanceDeltas,
    accounts: accountFacts,
  })

  const updateResult = await tx.execute(
    `UPDATE transactions SET account_id = ?, category_id = ?, transfer_to_account_id = ?, type = ?, amount = ?, currency = ?, description = ?, notes = ?, status = ?, date = ?, updated_at = ?, subcategory_id = ?, reporting_treatment = ?
      WHERE id = ?`,
    [
      sourceAccount.id,
      newCategoryId,
      transferDestination?.id ?? null,
      data.type,
      newAmountCentavos,
      currency,
      data.description,
      data.notes,
      newStatus,
      data.date,
      now,
      newSubcategoryId,
      updated.reporting_treatment,
      id,
    ]
  )
  assertSingleRowAffected(updateResult, `Transaction ${id} could not be updated safely.`)

  await applyBalanceDeltas(tx, balanceDeltas, now)
  const nextEvidence = acceptedFx
    ? await appendTransactionFxEvidence(tx, id, acceptedFx, now)
    : null
  await writeFrontendTransactionAudit(
    tx,
    'update',
    existing,
    updated,
    balanceDeltas,
    balancesFrom(accountFacts),
    acceptedFx
      ? { before: publicTransactionFxEvidence(latestFxEvidence), after: nextEvidence }
      : null
  )
}

async function assertCategoryAssignment(
  tx: TransactionClient,
  categoryId: string | null,
  subcategoryId: string | null | undefined,
  transactionType: string
) {
  if (categoryId === null) {
    if (subcategoryId) throw new Error('Subcategory must belong to the selected category.')
    return
  }
  if (!categoryId.trim()) throw new Error('Category cannot be blank.')
  const category = await tx.query<{ type: string }>('SELECT type FROM categories WHERE id = ?', [
    categoryId,
  ])
  if (!category.length) throw new Error('Category not found.')
  if (category[0].type !== transactionType)
    throw new Error('Category direction must match the transaction direction.')
  if (
    subcategoryId &&
    !(
      await tx.query('SELECT id FROM subcategories WHERE id = ? AND category_id = ?', [
        subcategoryId,
        categoryId,
      ])
    ).length
  )
    throw new Error('Subcategory must belong to the selected category.')
}

function transactionCorrectionSnapshot({
  source_currency: _sourceCurrency,
  transfer_currency: _transferCurrency,
  source_account_name: _sourceAccountName,
  source_account_archived: _sourceAccountArchived,
  source_account_balance: _sourceAccountBalance,
  transfer_account_name: _transferAccountName,
  transfer_account_archived: _transferAccountArchived,
  transfer_account_balance: _transferAccountBalance,
  ...transaction
}: TransactionForMutation) {
  return transaction
}

async function correctMetadata(
  tx: TransactionClient,
  existing: TransactionForMutation,
  patch: MetadataCorrection,
  splits?: SplitInput[],
  auditSource?: string,
  auditNote?: string
) {
  assertMutableTransaction(existing, true)
  const after = applyMetadataCorrection(
    transactionCorrectionSnapshot(existing),
    patch,
    !!existing.has_splits,
    splits !== undefined
  )
  await assertCategoryAssignment(tx, after.category_id ?? null, after.subcategory_id, existing.type)
  await guardFrontendEvidence(tx, existing, after)
  if (splits) await createSplits(existing.id, splits, existing.amount, tx)
  await tx.execute(
    'UPDATE transactions SET description = ?, category_id = ?, subcategory_id = ?, notes = ?, reporting_treatment = ?, updated_at = ? WHERE id = ?',
    [
      after.description,
      after.category_id,
      after.subcategory_id ?? null,
      after.notes,
      after.reporting_treatment === undefined ? 'normal' : after.reporting_treatment,
      new Date().toISOString(),
      existing.id,
    ]
  )
  await auditFrontendCorrection(
    tx,
    existing.id,
    'correct-metadata',
    transactionCorrectionSnapshot(existing),
    after,
    auditSource,
    auditNote
  )
}

/** Transaction row with joined display names */
export interface TransactionWithDetails extends Transaction {
  account_name?: string
  transfer_to_account_name?: string
  category_name?: string
  category_color?: string
  is_receivable_payment?: number
  is_reconciliation_adjustment?: number
  is_finalized_statement?: number
}

interface TransactionState {
  transactions: TransactionWithDetails[]
  splitTransactionIds: Set<string>
  splitCategoryIdsByTransaction: Map<string, Set<string>>
  isLoading: boolean
  fetchError: string | null
  error: string | null
  fetch: () => Promise<void>
  add: (data: TransactionFormData, options?: MutationOptions) => Promise<void>
  addWithSplits: (data: TransactionFormData, splits: SplitInput[]) => Promise<void>
  update: (id: string, data: TransactionFormData) => Promise<void>
  correctMetadata: (
    id: string,
    patch: MetadataCorrection,
    splits?: SplitInput[],
    auditSource?: string,
    auditNote?: string
  ) => Promise<void>
  updateReviewFields: (id: string, fields: ReviewFieldUpdate) => Promise<void>
  remove: (id: string) => Promise<void>
  getById: (id: string) => TransactionWithDetails | undefined
  getSplits: (id: string) => Promise<TransactionSplitWithCategory[]>
  isSplit: (id: string) => boolean
}

async function refreshTransactionViews(includeAccounts = true): Promise<void> {
  const reads = [Promise.resolve().then(() => useTransactionStore.getState().fetch())]
  if (includeAccounts) {
    reads.push(Promise.resolve().then(() => useAccountStore.getState().fetch()))
  }
  const results = await Promise.allSettled(reads)
  const errors = results.flatMap((result) =>
    result.status === 'rejected' ? [getErrorMessage(result.reason)] : []
  )
  if (errors.length > 0) useTransactionStore.setState({ fetchError: errors.join('; ') })
}

export const useTransactionStore = create<TransactionState>((set, get) => ({
  transactions: [],
  splitTransactionIds: new Set<string>(),
  splitCategoryIdsByTransaction: new Map<string, Set<string>>(),
  isLoading: false,
  fetchError: null,
  error: null,

  fetch: async () => {
    set({ isLoading: true, fetchError: null })
    try {
      const [transactions, splitCategoryIdsByTransaction] = await Promise.all([
        query<TransactionWithDetails>(
          `SELECT t.*, a.name as account_name, c.name as category_name, c.color as category_color,
                  ta.name as transfer_to_account_name,
                  EXISTS(SELECT 1 FROM receivables r WHERE r.matched_transaction_id = t.id) AS is_receivable_payment,
                  EXISTS(SELECT 1 FROM account_reconciliations ar WHERE ar.adjustment_transaction_id = t.id) AS is_reconciliation_adjustment,
                  (t.finalization_id IS NOT NULL OR EXISTS(
                    SELECT 1 FROM account_reconciliations ar
                    WHERE ar.account_id = t.account_id AND ar.staging_batch_id = t.staging_batch_id AND ar.selection_mode = 'legacy_batch' AND COALESCE(t.ledger_treatment, 'normal') = 'normal' AND COALESCE(t.status, 'posted') != 'pending'
                  )) AS is_finalized_statement
           FROM transactions t
           LEFT JOIN accounts a ON t.account_id = a.id
           LEFT JOIN categories c ON t.category_id = c.id
           LEFT JOIN accounts ta ON t.transfer_to_account_id = ta.id
           WHERE COALESCE(t.is_archived, 0) = 0
           ORDER BY t.date DESC, t.created_at DESC`
        ),
        getSplitCategoryMembership(),
      ])
      set({
        transactions,
        splitTransactionIds: new Set(splitCategoryIdsByTransaction.keys()),
        splitCategoryIdsByTransaction,
        fetchError: null,
      })
    } catch (error) {
      set({ fetchError: getErrorMessage(error) })
      throw error
    } finally {
      set({ isLoading: false })
    }
  },

  add: async (data, options) => {
    set({ error: null })
    try {
      data = { ...data, status: newPostingStatus(data.status) }
      await withTransaction(async (tx) => {
        const id = generateId()
        const now = new Date().toISOString()
        let amountCentavos = toCentavos(data.amount)
        const isTransfer = data.type === 'transfer'
        const { sourceAccount, transferDestination, currency } =
          await resolveTransactionWriteAccounts(tx, data)
        assertTransactionLedgerAccount(sourceAccount)
        assertTransactionLedgerAccount(transferDestination)
        const acceptedFx = await resolveFxAcceptance(tx, data, sourceAccount, false)
        if (acceptedFx) amountCentavos = acceptedFx.accountAmountCentavos
        const createdTransaction = {
          id,
          account_id: sourceAccount.id,
          category_id: isTransfer ? null : data.categoryId,
          // The INSERT below stores no subcategory; the audit must describe the stored row.
          subcategory_id: null,
          transfer_to_account_id: transferDestination?.id ?? null,
          type: data.type,
          amount: amountCentavos,
          currency,
          description: data.description,
          notes: data.notes,
          status: data.status ?? 'posted',
          date: data.date,
          tags: '[]',
          is_recurring: 0,
          created_at: now,
          updated_at: now,
        } as Transaction
        const createdImpact = balanceImpactMap({
          type: data.type,
          amount: amountCentavos,
          currency,
          sourceCurrency: sourceAccount.currency,
          transferCurrency: transferDestination?.currency,
          accountId: sourceAccount.id,
          transferToAccountId: transferDestination?.id ?? null,
          status: data.status ?? 'posted',
          sourceAccountMode: sourceAccount.accountMode,
          transferAccountMode: transferDestination?.accountMode,
        })
        const accountFacts = withAccountFacts(new Map(), sourceAccount, transferDestination)
        assertTransactionWrite({
          before: null,
          after: storedWriteRow(createdTransaction),
          enteredAmount: data.amount,
          hasSplits: false,
          recurringRule: null,
          balanceDeltas: createdImpact,
          accounts: accountFacts,
        })

        await tx.execute(
          `INSERT INTO transactions (id, account_id, category_id, transfer_to_account_id, type, amount, currency, description, notes, status, date, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            sourceAccount.id,
            isTransfer ? null : data.categoryId,
            transferDestination?.id ?? null,
            data.type,
            amountCentavos,
            currency,
            data.description,
            data.notes,
            data.status ?? 'posted',
            data.date,
            now,
            now,
          ]
        )

        await applyBalanceImpact(
          tx,
          frontendLedgerLegs({
            type: data.type,
            amount: amountCentavos,
            currency,
            sourceCurrency: sourceAccount.currency,
            transferCurrency: transferDestination?.currency,
            accountId: sourceAccount.id,
            transferToAccountId: transferDestination?.id ?? null,
            status: data.status ?? 'posted',
            sourceAccountMode: sourceAccount.accountMode,
            transferAccountMode: transferDestination?.accountMode,
          }),
          now,
          1
        )
        const evidence = acceptedFx
          ? await appendTransactionFxEvidence(tx, id, acceptedFx, now)
          : null
        await writeFrontendTransactionAudit(
          tx,
          'create',
          null,
          createdTransaction,
          createdImpact,
          balancesFrom(accountFacts),
          acceptedFx ? { before: null, after: evidence } : null
        )
      })
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }

    invalidateTransactionPage('add')
    // Learn categorization from this transaction
    if (data.categoryId && data.description) {
      learnFromTransaction(data.description, data.categoryId).catch(() => {})
    }
    if (!options?.skipRefresh) {
      await refreshTransactionViews()
    }
  },

  update: async (id, data) => {
    set({ error: null })
    try {
      await withTransaction(async (tx) =>
        updateTransactionWithData(tx, await requireTransactionForMutation(tx, id), data)
      )
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }

    invalidateTransactionPage('edit')
    await refreshTransactionViews()
  },

  correctMetadata: async (id, patch, splits, auditSource, auditNote) => {
    set({ error: null })
    try {
      await withTransaction(async (tx) => {
        const existing = await requireTransactionForMutation(tx, id)
        await correctMetadata(tx, existing, patch, splits, auditSource, auditNote)
      })
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }
    invalidateTransactionPage('edit')
    await refreshTransactionViews(false)
  },

  updateReviewFields: async (id, fields) => {
    set({ error: null })
    try {
      const changed = await withTransaction(async (tx) => {
        const existing = await requireTransactionForMutation(tx, id)
        assertMutableTransaction(
          existing,
          fields.accountId === undefined || fields.accountId === existing.account_id
        )
        if (existing.type === 'transfer') {
          throw new Error('Transfers require their dedicated edit workflow.')
        }
        const splits = await tx.query<{ id: string }>(
          'SELECT id FROM transaction_splits WHERE transaction_id = ? LIMIT 1',
          [id]
        )
        if (splits.length > 0) {
          throw new Error('Split transactions require their dedicated review workflow.')
        }
        if (fields.categoryId === undefined && fields.accountId === undefined) return false
        if (fields.accountId === undefined || fields.accountId === existing.account_id) {
          const categoryId =
            fields.categoryId === undefined ? existing.category_id : fields.categoryId
          const subcategoryId = resolveSubcategory(existing, categoryId, undefined)
          await correctMetadata(tx, existing, {
            category_id: categoryId,
            subcategory_id:
              subcategoryId === (existing.subcategory_id ?? null) ? undefined : subcategoryId,
          })
          return true
        }
        if (await getLatestTransactionFxEvidence(id, tx)) {
          throw new Error(
            'FX financial edits require the full transaction form with original amount/currency confirmation.'
          )
        }

        await updateTransactionWithData(
          tx,
          existing,
          {
            amount: fromCentavos(existing.amount),
            type: existing.type,
            description: existing.description,
            categoryId: fields.categoryId === undefined ? existing.category_id : fields.categoryId,
            accountId: fields.accountId ?? existing.account_id,
            transferToAccountId: existing.transfer_to_account_id,
            currency: existing.currency,
            date: existing.date,
            notes: existing.notes,
            status: existing.status ?? null,
          },
          { preserveLegacyStatus: true }
        )
        return true
      })
      if (!changed) return
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }

    invalidateTransactionPage('review')
    await refreshTransactionViews()
  },

  remove: async (id) => {
    set({ error: null })
    try {
      const changed = await withTransaction(async (tx) => {
        const existing = await getTransactionForMutation(tx, id)
        if (!existing) return false
        assertMutableTransaction(existing)
        await guardFrontendEvidence(tx, existing, null)
        if (
          existing.source_account_mode === 'snapshot_only' ||
          existing.transfer_account_mode === 'snapshot_only'
        ) {
          throw new Error('Snapshot-only accounts cannot accept transaction ledger rows.')
        }

        const now = new Date().toISOString()
        const latestFxEvidence = await getLatestTransactionFxEvidence(id, tx)
        const existingImpact = balanceImpactMap({
          type: existing.type,
          amount: existing.amount,
          currency: existing.currency,
          sourceCurrency: existing.source_currency,
          transferCurrency: existing.transfer_currency,
          transactionKind: existing.transaction_kind,
          historical: true,
          accountId: existing.account_id,
          transferToAccountId: existing.transfer_to_account_id,
          status: existing.status,
          ledgerTreatment: existing.ledger_treatment,
          isArchived: existing.is_archived,
          sourceAccountMode: existing.source_account_mode,
          transferAccountMode: existing.transfer_account_mode,
        })
        const deletionDeltas = new Map(
          [...existingImpact.entries()].map(([accountId, amount]) => [accountId, -amount])
        )
        const accountFacts = storedAccountFacts(existing)
        assertTransactionWrite({
          before: storedWriteRow(existing),
          after: null,
          hasSplits: Boolean(existing.has_splits),
          recurringRule: null,
          balanceDeltas: deletionDeltas,
          accounts: accountFacts,
        })

        await applyBalanceImpact(
          tx,
          frontendLedgerLegs({
            type: existing.type,
            amount: existing.amount,
            currency: existing.currency,
            sourceCurrency: existing.source_currency,
            transferCurrency: existing.transfer_currency,
            transactionKind: existing.transaction_kind,
            historical: true,
            accountId: existing.account_id,
            transferToAccountId: existing.transfer_to_account_id,
            status: existing.status,
            ledgerTreatment: existing.ledger_treatment,
            isArchived: existing.is_archived,
            sourceAccountMode: existing.source_account_mode,
            transferAccountMode: existing.transfer_account_mode,
          }),
          now,
          -1
        )

        // The cascade removes split parts with the row; the audit keeps them for undo.
        const splits = await tx.query<TransactionSplit>(
          'SELECT * FROM transaction_splits WHERE transaction_id = ? ORDER BY id',
          [id]
        )
        const deleteResult = await tx.execute('DELETE FROM transactions WHERE id = ?', [id])
        assertSingleRowAffected(deleteResult, `Transaction ${id} could not be deleted safely.`)
        await writeFrontendTransactionAudit(
          tx,
          'delete',
          existing,
          null,
          deletionDeltas,
          balancesFrom(accountFacts),
          latestFxEvidence
            ? { before: publicTransactionFxEvidence(latestFxEvidence), after: null }
            : null,
          splits
        )
        return true
      })
      if (!changed) return
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }

    invalidateTransactionPage('delete', id)
    await refreshTransactionViews()
  },

  addWithSplits: async (data, splits) => {
    set({ error: null })
    try {
      data = { ...data, status: newPostingStatus(data.status) }
      await withTransaction(async (tx) => {
        const id = generateId()
        const now = new Date().toISOString()
        const amountCentavos = toCentavos(data.amount)

        if (data.type === 'transfer') {
          throw new Error('Split transactions cannot be transfers.')
        }
        const { sourceAccount, currency } = await resolveTransactionWriteAccounts(tx, data)
        assertTransactionLedgerAccount(sourceAccount)
        if (normalizeCurrency(data.inputCurrency ?? currency) !== sourceAccount.currency) {
          throw new Error(
            'Foreign-input split transactions are not supported. Save in account units before allocating splits.'
          )
        }
        const createdImpact = balanceImpactMap({
          type: data.type,
          amount: amountCentavos,
          currency,
          sourceCurrency: sourceAccount.currency,
          accountId: sourceAccount.id,
          status: data.status,
          sourceAccountMode: sourceAccount.accountMode,
        })
        const createdTransaction = {
          id,
          account_id: sourceAccount.id,
          category_id: data.categoryId,
          subcategory_id: null,
          transfer_to_account_id: null,
          type: data.type,
          amount: amountCentavos,
          currency,
          description: data.description,
          notes: data.notes,
          status: data.status ?? 'posted',
          date: data.date,
          tags: '[]',
          is_recurring: 0,
          created_at: now,
          updated_at: now,
        } as Transaction
        const accountFacts = withAccountFacts(new Map(), sourceAccount)
        assertTransactionWrite({
          before: null,
          after: storedWriteRow(createdTransaction),
          enteredAmount: data.amount,
          hasSplits: false,
          recurringRule: null,
          balanceDeltas: createdImpact,
          accounts: accountFacts,
        })
        const partsRefusal = splitPartsRefusal(splits.length)
        if (partsRefusal) throw new TransactionWriteRefusalError(partsRefusal)

        await tx.execute(
          `INSERT INTO transactions (id, account_id, category_id, type, amount, currency, description, notes, status, date, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            sourceAccount.id,
            data.categoryId,
            data.type,
            amountCentavos,
            currency,
            data.description,
            data.notes,
            data.status ?? 'posted',
            data.date,
            now,
            now,
          ]
        )
        await applyBalanceDeltas(tx, createdImpact, now)
        await writeFrontendTransactionAudit(
          tx,
          'create',
          null,
          createdTransaction,
          createdImpact,
          balancesFrom(accountFacts)
        )

        await createSplits(id, splits, amountCentavos, tx)
      })
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }

    invalidateTransactionPage('add')
    await refreshTransactionViews()
  },

  getSplits: async (id) => {
    try {
      return await fetchSplits(id)
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }
  },

  isSplit: (id) => {
    return get().splitTransactionIds.has(id)
  },

  getById: (id) => {
    return get().transactions.find((t) => t.id === id)
  },
}))

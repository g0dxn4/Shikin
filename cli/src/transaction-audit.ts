import {
  calculateSignedLedgerDeltas,
  assertUnambiguousLedgerHistory,
  type LedgerEntry,
} from '@shikin/finance-core'
import type { CorrectionTransaction } from '@shikin/finance-core/corrections'
import { guardTransactionEvidence } from './transaction-corrections.js'
import { query, execute, fromCentavos } from './tools/shared.js'
import {
  type AuditLogRow,
  asString,
  asNumber,
  asStringArray,
  nestedSnapshot,
  parseAuditJson,
  isPlainObject,
  failure,
} from './audit-read.js'
import {
  type TransactionRow,
  normalizeTransactionStatus,
  normalizeLedgerTreatment,
  normalizeReportingTreatment,
  parseStoredTransactionTags,
} from './transaction-values.js'

export function transactionAuditSnapshot(tx: TransactionRow) {
  const tagDetails = parseStoredTransactionTags(tx.tags)
  return {
    id: tx.id,
    accountId: tx.account_id,
    categoryId: tx.category_id,
    subcategoryId: tx.subcategory_id ?? null,
    transferToAccountId: tx.transfer_to_account_id,
    type: tx.type,
    amount: fromCentavos(tx.amount),
    amountCentavos: tx.amount,
    currency: tx.currency,
    description: tx.description,
    notes: tx.notes,
    status: normalizeTransactionStatus(tx.status),
    source: tx.source ?? null,
    note: tx.note ?? null,
    recurringRuleId: tx.recurring_rule_id ?? null,
    ledgerTreatment: normalizeLedgerTreatment(tx.ledger_treatment),
    reportingTreatment: normalizeReportingTreatment(tx.reporting_treatment),
    transactionKind: tx.transaction_kind ?? 'standard',
    stagingBatchId: tx.staging_batch_id ?? null,
    finalizationId: tx.finalization_id ?? null,
    importSource: tx.import_source ?? null,
    importExternalId: tx.import_external_id ?? null,
    importFingerprint: tx.import_fingerprint ?? null,
    importContentFingerprint: tx.import_content_fingerprint ?? null,
    reconciliationId: tx.reconciliation_id ?? null,
    matchedTransactionId: tx.matched_transaction_id ?? null,
    isArchived: tx.is_archived === 1,
    tags: tagDetails.map((tag) => tag.label),
    tagDetails,
    isPlaceholder: Boolean(tx.is_placeholder),
    placeholderStatus: tx.placeholder_status ?? null,
    resolvedAt: tx.resolved_at ?? null,
    resolvedByTransactionId: tx.resolved_by_transaction_id ?? null,
    placeholderReason: tx.placeholder_reason ?? null,
    placeholderParentTransactionId: tx.placeholder_parent_transaction_id ?? null,
    date: tx.date,
  }
}

export type UndoTransactionSnapshot = {
  id: string
  accountId: string
  categoryId: string | null
  /** Absent in audits written before subcategories were captured; undo then leaves it alone. */
  subcategoryId?: string | null
  transferToAccountId: string | null
  type: 'expense' | 'income' | 'transfer'
  amountCentavos: number
  currency: string | null
  description: string
  notes: string | null
  status: 'pending' | 'posted' | 'cleared'
  source: string | null
  note: string | null
  recurringRuleId: string | null
  tags: string[]
  isPlaceholder: boolean
  placeholderStatus: string | null
  resolvedAt: string | null
  resolvedByTransactionId: string | null
  placeholderReason: string | null
  placeholderParentTransactionId: string | null
  date: string
}

/** A stored split part exactly as `transaction_splits` holds it; delete audits carry these. */
export type UndoSplitSnapshot = {
  id: string
  transaction_id: string
  category_id: string
  subcategory_id: string | null
  amount: number
  notes: string | null
  created_at: string
}

function normalizeUndoTransactionStatus(value: unknown): UndoTransactionSnapshot['status'] {
  return value === 'pending' || value === 'cleared' || value === 'posted' ? value : 'posted'
}

export function transactionSnapshotFromAudit(value: unknown): UndoTransactionSnapshot | null {
  const tx = nestedSnapshot(value, 'transaction')
  if (!tx) return null
  const id = asString(tx.id)
  const accountId = asString(tx.accountId)
  const type = asString(tx.type)
  const amountCentavos = asNumber(tx.amountCentavos)
  const description = asString(tx.description)
  const date = asString(tx.date)
  if (
    !id ||
    !accountId ||
    !(type === 'expense' || type === 'income' || type === 'transfer') ||
    amountCentavos === null ||
    !description ||
    !date
  ) {
    return null
  }

  return {
    id,
    accountId,
    categoryId: asString(tx.categoryId),
    ...('subcategoryId' in tx ? { subcategoryId: asString(tx.subcategoryId) } : {}),
    transferToAccountId: asString(tx.transferToAccountId),
    type,
    amountCentavos,
    currency: asString(tx.currency),
    description,
    notes: asString(tx.notes),
    status: normalizeUndoTransactionStatus(tx.status),
    source: asString(tx.source),
    note: asString(tx.note),
    recurringRuleId: asString(tx.recurringRuleId),
    tags: asStringArray(tx.tags),
    isPlaceholder: Boolean(tx.isPlaceholder),
    placeholderStatus: asString(tx.placeholderStatus),
    resolvedAt: asString(tx.resolvedAt),
    resolvedByTransactionId: asString(tx.resolvedByTransactionId),
    placeholderReason: asString(tx.placeholderReason),
    placeholderParentTransactionId: asString(tx.placeholderParentTransactionId),
    date,
  }
}

/**
 * The split parts a delete audit recorded beside its transaction snapshot. `null` means the audit
 * predates split capture, so undo cannot know whether the deleted row had parts.
 */
export function splitSnapshotsFromAudit(
  value: unknown,
  transactionId: string
): UndoSplitSnapshot[] | null {
  if (!isPlainObject(value) || !('splits' in value)) return null
  const malformed = () =>
    new Error(`The split parts recorded for transaction ${transactionId} are malformed.`)
  if (!Array.isArray(value.splits)) throw malformed()
  return value.splits.map((split: unknown) => {
    if (!isPlainObject(split)) throw malformed()
    const id = asString(split.id)
    const categoryId = asString(split.category_id)
    const amount = asNumber(split.amount)
    const createdAt = asString(split.created_at)
    if (
      !id ||
      !categoryId ||
      amount === null ||
      !Number.isSafeInteger(amount) ||
      !createdAt ||
      split.transaction_id !== transactionId
    )
      throw malformed()
    return {
      id,
      transaction_id: transactionId,
      category_id: categoryId,
      subcategory_id: asString(split.subcategory_id),
      amount,
      notes: asString(split.notes),
      created_at: createdAt,
    }
  })
}

function missingIds(table: 'categories' | 'subcategories', ids: string[]) {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return []
  const placeholders = unique.map((_, index) => `$${index + 1}`).join(', ')
  const found = new Set(
    query<{ id: string }>(`SELECT id FROM ${table} WHERE id IN (${placeholders})`, unique).map(
      (row) => row.id
    )
  )
  return unique.filter((id) => !found.has(id))
}

/**
 * Why recreating a deleted transaction with its subcategory and split parts would fail or
 * overwrite data; checked before any write so undo refuses instead of half-restoring.
 */
export function undoRecreateConflict(
  tx: UndoTransactionSnapshot,
  splits: UndoSplitSnapshot[] | null
): string | null {
  const parts = splits ?? []
  const [category] = missingIds(
    'categories',
    parts.map((split) => split.category_id)
  )
  if (category)
    return `Split category ${category} no longer exists, so the split parts cannot be restored. Recreate the category first; nothing was restored.`
  const [subcategory] = missingIds(
    'subcategories',
    [tx.subcategoryId, ...parts.map((split) => split.subcategory_id)].filter((id): id is string =>
      Boolean(id)
    )
  )
  if (subcategory)
    return `Subcategory ${subcategory} no longer exists, so transaction ${tx.id} cannot be restored exactly. Recreate the subcategory first; nothing was restored.`
  if (parts.length > 0) {
    const placeholders = parts.map((_, index) => `$${index + 1}`).join(', ')
    const existing = query<{ id: string }>(
      `SELECT id FROM transaction_splits WHERE id IN (${placeholders}) LIMIT 1`,
      parts.map((split) => split.id)
    )[0]
    if (existing)
      return `Split part ${existing.id} already exists; restoring transaction ${tx.id} would overwrite it. Nothing was restored.`
  }
  return null
}

export function protectedUndoSemanticsFailure(entry: AuditLogRow) {
  if (entry.entity !== 'transaction') return null
  const transactionIds = new Set<string>()
  if (entry.entity_id) transactionIds.add(entry.entity_id)
  for (const value of [parseAuditJson(entry.before_json), parseAuditJson(entry.after_json)]) {
    const snapshot = transactionSnapshotFromAudit(value)
    if (snapshot) transactionIds.add(snapshot.id)
  }
  if (entry.action !== 'create' && transactionIds.size > 0) {
    const ids = [...transactionIds]
    const originalPlaceholders = ids.map((_, index) => `$${index + 1}`).join(', ')
    const livePlaceholders = ids.map((_, index) => `$${ids.length + index + 1}`).join(', ')
    const fxEvidence = query<{ id: string }>(
      `SELECT id FROM transaction_fx_evidence
       WHERE original_transaction_id IN (${originalPlaceholders})
          OR transaction_id IN (${livePlaceholders})
       LIMIT 1`,
      [...ids, ...ids]
    )[0]
    if (fxEvidence) {
      return failure(
        'dedicated_financial_undo_required',
        'FX-bearing transaction updates and deletions cannot be restored through generic undo. Use a dedicated financial correction workflow.'
      )
    }
  }
  for (const value of [parseAuditJson(entry.before_json), parseAuditJson(entry.after_json)]) {
    const tx = nestedSnapshot(value, 'transaction')
    if (!tx) continue
    if (
      (tx.ledgerTreatment !== undefined && tx.ledgerTreatment !== 'normal') ||
      (tx.reportingTreatment !== undefined && tx.reportingTreatment !== 'normal') ||
      (tx.transactionKind !== undefined && tx.transactionKind !== 'standard') ||
      Boolean(tx.stagingBatchId) ||
      Boolean(tx.reconciliationId) ||
      Boolean(tx.matchedTransactionId) ||
      tx.isArchived === true ||
      tx.isArchived === 1
    ) {
      return failure(
        'dedicated_financial_undo_required',
        'This transaction uses staging, reconciliation, matching, archive, or reporting semantics and cannot be restored through generic undo. Use its dedicated reversal or unmatch workflow.'
      )
    }

    for (const accountId of [asString(tx.accountId), asString(tx.transferToAccountId)].filter(
      (value): value is string => Boolean(value)
    )) {
      const account = (query<{ account_mode?: 'transactional' | 'snapshot_only' | null }>(
        'SELECT account_mode FROM accounts WHERE id = $1 LIMIT 1',
        [accountId]
      ) ?? [])[0]
      if ((account?.account_mode ?? 'transactional') === 'snapshot_only') {
        return failure(
          'snapshot_only_account',
          `Generic undo cannot mutate transaction history for snapshot-only account ${accountId}.`
        )
      }
    }
    try {
      transactionBalanceImpacts(tx as unknown as UndoTransactionSnapshot)
      // The decoder must not hide unknown discriminants or ambiguous legacy status.
      const flag = tx.isArchived
      if (flag !== undefined && flag !== null && flag !== false && flag !== 0)
        throw new Error(`Unsupported archive flag: ${String(flag)}`)
    } catch (error) {
      return failure(
        'invalid_ledger_evidence',
        `Invalid ledger transaction ${String(tx.id)}: ${error instanceof Error ? error.message : String(error)}. Use an audited financial correction before undo; no historical inverse was inferred.`
      )
    }
  }
  return null
}

export function transactionSnapshotPublic(tx: UndoTransactionSnapshot) {
  return {
    ...tx,
    amount: fromCentavos(tx.amountCentavos),
  }
}

export function transactionBalanceImpacts(tx: UndoTransactionSnapshot): Map<string, number> {
  const impacts = new Map<string, number>()
  const context = (id: string) => {
    const account = query<{
      id: string
      currency: string
      account_mode: LedgerEntry['account']['accountMode'] | null
    }>('SELECT id, currency, account_mode FROM accounts WHERE id = $1 LIMIT 1', [id])[0]
    if (!account) throw new Error(`Account ${id} not found`)
    return {
      accountId: account.id,
      currency: account.currency,
      accountMode: account.account_mode ?? ('transactional' as const),
    }
  }
  const result = calculateSignedLedgerDeltas({
    type: tx.type,
    amountCentavos: tx.amountCentavos,
    currency: tx.currency as string,
    account: context(tx.accountId),
    transferToAccount:
      tx.type === 'transfer' && tx.transferToAccountId ? context(tx.transferToAccountId) : null,
    status: tx.status,
  })
  if (result.status === 'rejected' || result.status === 'unresolved') throw new Error(result.reason)
  assertUnambiguousLedgerHistory(tx)
  for (const leg of result.deltas) {
    impacts.set(leg.accountId, (impacts.get(leg.accountId) ?? 0) + leg.deltaCentavos)
  }
  return impacts
}

function serializedUndoTags(tx: UndoTransactionSnapshot) {
  return JSON.stringify(tx.tags ?? [])
}

/** Audits from before subcategory capture keep today's statements, so undo never guesses one. */
function knowsSubcategory(tx: UndoTransactionSnapshot): tx is UndoTransactionSnapshot & {
  subcategoryId: string | null
} {
  return tx.subcategoryId !== undefined
}

export function insertUndoTransaction(tx: UndoTransactionSnapshot) {
  const subcategory = knowsSubcategory(tx)
  execute(
    `INSERT INTO transactions (id, account_id, category_id, transfer_to_account_id, type, amount, currency, description, notes, status, source, note, recurring_rule_id, tags, is_placeholder, placeholder_status, resolved_at, resolved_by_transaction_id, placeholder_reason, placeholder_parent_transaction_id, date${subcategory ? ', subcategory_id' : ''})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21${subcategory ? ', $22' : ''})`,
    [
      tx.id,
      tx.accountId,
      tx.categoryId,
      tx.transferToAccountId,
      tx.type,
      tx.amountCentavos,
      tx.currency,
      tx.description,
      tx.notes,
      tx.status,
      tx.source,
      tx.note,
      tx.recurringRuleId,
      serializedUndoTags(tx),
      tx.isPlaceholder ? 1 : 0,
      tx.placeholderStatus,
      tx.resolvedAt,
      tx.resolvedByTransactionId,
      tx.placeholderReason,
      tx.placeholderParentTransactionId,
      tx.date,
      ...(subcategory ? [tx.subcategoryId] : []),
    ]
  )
}

/** Recreates a deleted transaction's split parts byte for byte, ids and timestamps included. */
export function insertUndoSplits(splits: UndoSplitSnapshot[]) {
  for (const split of splits)
    execute(
      'INSERT INTO transaction_splits (id, transaction_id, category_id, subcategory_id, amount, notes, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [
        split.id,
        split.transaction_id,
        split.category_id,
        split.subcategory_id,
        split.amount,
        split.notes,
        split.created_at,
      ]
    )
}

export function updateUndoTransaction(tx: UndoTransactionSnapshot) {
  const subcategory = knowsSubcategory(tx)
  const result = execute(
    `UPDATE transactions
     SET account_id = $1, category_id = $2, transfer_to_account_id = $3, type = $4, amount = $5,
         currency = $6, description = $7, notes = $8, status = $9, source = $10, note = $11,
         recurring_rule_id = $12, tags = $13, is_placeholder = $14, placeholder_status = $15,
         resolved_at = $16, resolved_by_transaction_id = $17, placeholder_reason = $18,
         placeholder_parent_transaction_id = $19, date = $20,${subcategory ? ' subcategory_id = $21,' : ''}
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = $${subcategory ? 22 : 21}`,
    [
      tx.accountId,
      tx.categoryId,
      tx.transferToAccountId,
      tx.type,
      tx.amountCentavos,
      tx.currency,
      tx.description,
      tx.notes,
      tx.status,
      tx.source,
      tx.note,
      tx.recurringRuleId,
      serializedUndoTags(tx),
      tx.isPlaceholder ? 1 : 0,
      tx.placeholderStatus,
      tx.resolvedAt,
      tx.resolvedByTransactionId,
      tx.placeholderReason,
      tx.placeholderParentTransactionId,
      tx.date,
      ...(subcategory ? [tx.subcategoryId] : []),
      tx.id,
    ]
  )
  if (result.rowsAffected !== 1)
    throw new Error(`Transaction ${tx.id} could not be restored safely.`)
}

export function deleteUndoTransaction(transactionId: string) {
  const result = execute('DELETE FROM transactions WHERE id = $1', [transactionId])
  if (result.rowsAffected !== 1)
    throw new Error(`Transaction ${transactionId} could not be deleted safely.`)
}

function currentTransactionMatchesAudit(
  current: Record<string, unknown>,
  expected: UndoTransactionSnapshot
) {
  let tags: string[] = []
  try {
    const parsed = JSON.parse(asString(current.tags) ?? '[]') as unknown
    if (Array.isArray(parsed)) {
      tags = parsed
        .map((tag) =>
          typeof tag === 'string'
            ? tag
            : isPlainObject(tag) && typeof tag.label === 'string'
              ? tag.label
              : null
        )
        .filter((tag): tag is string => Boolean(tag))
    }
  } catch {
    return false
  }

  return (
    current.account_id === expected.accountId &&
    (current.category_id ?? null) === expected.categoryId &&
    (!knowsSubcategory(expected) || (current.subcategory_id ?? null) === expected.subcategoryId) &&
    (current.transfer_to_account_id ?? null) === expected.transferToAccountId &&
    current.type === expected.type &&
    current.amount === expected.amountCentavos &&
    (current.currency ?? null) === expected.currency &&
    current.description === expected.description &&
    (current.notes ?? null) === expected.notes &&
    normalizeUndoTransactionStatus(current.status) === expected.status &&
    (current.source ?? null) === expected.source &&
    (current.note ?? null) === expected.note &&
    (current.recurring_rule_id ?? null) === expected.recurringRuleId &&
    JSON.stringify(tags) === JSON.stringify(expected.tags) &&
    Boolean(current.is_placeholder) === expected.isPlaceholder &&
    (current.placeholder_status ?? null) === expected.placeholderStatus &&
    (current.resolved_at ?? null) === expected.resolvedAt &&
    (current.resolved_by_transaction_id ?? null) === expected.resolvedByTransactionId &&
    (current.placeholder_reason ?? null) === expected.placeholderReason &&
    (current.placeholder_parent_transaction_id ?? null) ===
      expected.placeholderParentTransactionId &&
    current.date === expected.date
  )
}

export function assertCurrentTransactionUndoState(
  entry: AuditLogRow,
  plan: { entityId: string; inverseAction: 'create' | 'update' | 'delete' }
) {
  for (const json of [entry.before_json, entry.after_json]) {
    const snapshot = parseAuditJson(json)
    if (!snapshot || typeof snapshot !== 'object') continue
    const root = snapshot as Record<string, unknown>
    const row = (root.transaction ?? root) as Record<string, unknown>
    if (
      [
        'finalizationId',
        'finalization_id',
        'importSource',
        'import_source',
        'importExternalId',
        'import_external_id',
        'importFingerprint',
        'import_fingerprint',
        'importContentFingerprint',
        'import_content_fingerprint',
      ].some((key) => row[key])
    )
      throw new Error('Imported or finalized evidence cannot be restored by generic undo.')
  }

  const current = (query<Record<string, unknown>>(
    'SELECT * FROM transactions WHERE id = $1 LIMIT 1',
    [plan.entityId]
  ) ?? [])[0]

  if (plan.inverseAction === 'create') {
    if (current)
      throw new Error(`Transaction ${plan.entityId} was recreated after this audit entry.`)
    return
  }
  if (!current) throw new Error(`Transaction ${plan.entityId} no longer exists.`)

  const expectedCurrent = transactionSnapshotFromAudit(parseAuditJson(entry.after_json))
  if (!expectedCurrent || !currentTransactionMatchesAudit(current, expectedCurrent)) {
    throw new Error(
      `Transaction ${plan.entityId} changed after audit entry ${entry.id}; refresh the undo preview.`
    )
  }
  if (
    (current.ledger_treatment ?? 'normal') !== 'normal' ||
    (current.reporting_treatment ?? 'normal') !== 'normal' ||
    (current.transaction_kind ?? 'standard') !== 'standard' ||
    current.staging_batch_id ||
    current.reconciliation_id ||
    current.finalization_id ||
    current.import_source ||
    current.import_external_id ||
    current.import_fingerprint ||
    current.import_content_fingerprint ||
    current.matched_transaction_id ||
    current.is_archived === 1
  ) {
    throw new Error(
      `Transaction ${plan.entityId} now uses protected financial semantics and requires a dedicated workflow.`
    )
  }
  transactionBalanceImpacts({
    ...expectedCurrent,
    status: current.status as UndoTransactionSnapshot['status'],
  })
  if (
    current.is_archived !== undefined &&
    current.is_archived !== null &&
    current.is_archived !== 0 &&
    current.is_archived !== false
  )
    throw new Error(
      `Invalid archive evidence for transaction ${plan.entityId}; use an audited financial correction before undo.`
    )

  guardTransactionEvidence(current as unknown as CorrectionTransaction, null)
  if (
    query('SELECT id FROM transaction_splits WHERE transaction_id = $1 LIMIT 1', [plan.entityId])
      .length
  )
    throw new Error('Split transactions require the dedicated correction workflow.')

  const references = (query<{
    reconciliation_count: number
    receivable_count: number
    finalized_statement_count: number
  }>(
    `SELECT
         (SELECT COUNT(*) FROM account_reconciliations WHERE adjustment_transaction_id = $1) AS reconciliation_count,
         (SELECT COUNT(*) FROM receivables WHERE matched_transaction_id = $2) AS receivable_count,
         (SELECT COUNT(*) FROM account_reconciliations
          WHERE account_id = $3 AND staging_batch_id = $4 AND selection_mode = 'legacy_batch') AS finalized_statement_count`,
    [plan.entityId, plan.entityId, current.account_id, current.staging_batch_id ?? null]
  ) ?? [])[0]
  if (
    (references?.reconciliation_count ?? 0) > 0 ||
    (references?.receivable_count ?? 0) > 0 ||
    ((current.ledger_treatment ?? 'normal') === 'normal' &&
      (current.status ?? 'posted') !== 'pending' &&
      (references?.finalized_statement_count ?? 0) > 0)
  ) {
    throw new Error(
      `Transaction ${plan.entityId} is now linked financial provenance and cannot be changed by generic undo.`
    )
  }
}

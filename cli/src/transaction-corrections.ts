import {
  applyMetadataCorrection,
  assertBucketSourcePreserved,
  assertEvidenceMutationAllowed,
  assertSplitReplacementAllowed,
  financialFieldsChanged,
  setConsumptionClassificationInEvidence,
  clearConsumptionClassificationInEvidence,
  validateConsumptionEvidence,
  type ConsumptionEvidence,
  type ConsumptionClassification,
  type CorrectionTransaction,
  type CorrectionSplit,
  type MetadataCorrection,
} from '@shikin/finance-core/corrections'
import {
  currentClassificationTypeRevision,
  type ClassificationType,
  type ClassificationTypeRevision,
} from '@shikin/finance-core'
import {
  query,
  execute,
  transaction,
  generateId,
  writeAuditLog,
  fromCentavos,
  z,
  type ToolDefinition,
} from './tools/shared.js'
import { consumptionRoles } from '@shikin/finance-core/corrections'
import { assertActivePaymentCapacity } from './payment-links.js'
import { transactionAuditSnapshot, type TransactionRow } from './transaction-values.js'

type StoredSplit = CorrectionSplit & { subcategory_id: string | null; notes: string | null }

/** Public split fields: money is `amount` in units beside `amountCentavos`, like transactions. */
function splitReceipt(split: {
  id?: string
  categoryId: string | null
  subcategoryId: string | null
  amountCentavos: number
  notes: string | null
}) {
  return { ...split, amount: fromCentavos(split.amountCentavos) }
}
function storedSplitReceipt(split: StoredSplit) {
  return splitReceipt({
    id: split.id,
    categoryId: split.category_id,
    subcategoryId: split.subcategory_id ?? null,
    amountCentavos: split.amount,
    notes: split.notes ?? null,
  })
}

export function readConsumptionEvidence(): ConsumptionEvidence {
  return {
    transactions: query<CorrectionTransaction>('SELECT * FROM transactions'),
    splits: query<CorrectionSplit>('SELECT * FROM transaction_splits'),
    classifications: query<ConsumptionClassification>(
      'SELECT * FROM transaction_consumption_classifications'
    ),
    typeRevisions: query<ClassificationTypeRevision>('SELECT * FROM classification_type_revisions'),
  }
}
function activeTransactionEvidence(id: string) {
  return {
    payments:
      query<{ id: string }>(
        `SELECT l.id
         FROM card_statement_payment_links l
         LEFT JOIN transactions linked ON linked.id = l.transaction_id
         WHERE l.voided_at IS NULL
           AND (l.transaction_id = $1 OR linked.matched_transaction_id = $2)
         LIMIT 1`,
        [id, id]
      ).length > 0,
    buckets:
      query<{ total: number }>(
        'SELECT COALESCE(SUM(amount), 0) AS total FROM cashflow_bucket_allocations WHERE transaction_id = $1',
        [id]
      )[0]?.total > 0,
  }
}
export function guardTransactionEvidence(
  before: CorrectionTransaction,
  after: CorrectionTransaction | null
) {
  const active = activeTransactionEvidence(before.id)
  const changed = !after || financialFieldsChanged(before, after)
  if (changed) {
    const currentTransactions = query<CorrectionTransaction>('SELECT * FROM transactions')
    assertActivePaymentCapacity({
      transactionId: before.id,
      transactions: after
        ? currentTransactions.map((row) => (row.id === before.id ? after : row))
        : currentTransactions.filter((row) => row.id !== before.id),
    })
  }
  assertEvidenceMutationAllowed(changed, false, false)
  if (changed && active.buckets)
    assertBucketSourcePreserved(
      before,
      after,
      query<{ currency: string; total: number }>(
        'SELECT currency, SUM(amount) AS total FROM cashflow_bucket_allocations WHERE transaction_id = $1 GROUP BY currency',
        [before.id]
      )
    )
  const evidence = readConsumptionEvidence()
  if (!after && evidence.classifications.some((item) => item.transaction_id === before.id))
    throw new Error('Clear classifications before deleting or matching this transaction.')
  if (after && financialFieldsChanged(before, after))
    validateConsumptionEvidence({
      ...evidence,
      transactions: evidence.transactions.map((row) => (row.id === before.id ? after : row)),
    })
}
function assertCorrectionReferences(id: string): void {
  if (
    query('SELECT id FROM receivables WHERE matched_transaction_id = $1', [id]).length ||
    query('SELECT id FROM account_reconciliations WHERE adjustment_transaction_id = $1', [id])
      .length
  )
    throw new Error('Protected financial provenance requires its dedicated workflow.')
}
export function validateCategory(
  categoryId: string | null | undefined,
  subcategoryId: string | null | undefined,
  transactionType: string,
  required = false,
  /** Appended when the subcategory does not fit, e.g. to say how to drop a kept one. */
  subcategoryHint = ''
) {
  const subcategoryMismatch = `Subcategory must belong to the selected category.${subcategoryHint}`
  if (categoryId === null || categoryId === undefined) {
    if (required) throw new Error('A split category is required.')
    if (subcategoryId) throw new Error(subcategoryMismatch)
    return
  }
  if (!categoryId.trim()) throw new Error('Category cannot be blank.')
  const category = query<{ type: string }>('SELECT type FROM categories WHERE id = $1', [
    categoryId,
  ])[0]
  if (!category) throw new Error('Category not found.')
  if (category.type !== transactionType)
    throw new Error('Category direction must match the transaction direction.')
  if (
    subcategoryId &&
    !query('SELECT id FROM subcategories WHERE id = $1 AND category_id = $2', [
      subcategoryId,
      categoryId,
    ]).length
  )
    throw new Error(subcategoryMismatch)
}
const categoryIdentifier = () => z.string().min(1).refine((id) => !!id.trim())
const splitSchema = z
  .object({
    categoryId: categoryIdentifier(),
    subcategoryId: z.string().nullable().optional(),
    amountCentavos: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    notes: z.string().max(1000).nullable().optional(),
  })
  .strict()
const correctTransactionMetadataSchema = z
  .object({
    transactionId: z.string(),
    description: z.string().trim().min(1).max(200).optional(),
    clearCategory: z.boolean().optional(),
    clearSubcategory: z.boolean().optional(),
    clearNotes: z.boolean().optional(),
    categoryId: categoryIdentifier().nullable().optional(),
    subcategoryId: categoryIdentifier().nullable().optional(),
    notes: z.string().max(1000).nullable().optional(),
    reportingTreatment: z.enum(['normal', 'exclude_from_cashflow']).optional(),
    splits: z.array(splitSchema).min(2).optional(),
    auditSource: z.string().max(120).optional(),
    auditNote: z.string().max(1000).optional(),
    dryRun: z.boolean().default(false),
  })
  .strict()
export const correctTransactionMetadata: ToolDefinition = {
  name: 'correct-transaction-metadata',
  description:
    'Audited metadata-only correction, including finalized ordinary rows. Null explicitly clears optional fields; omission preserves them. Optional splits explicitly replace allocations; classified allocations must be cleared first. Never changes original source, note, import identity or balances.',
  schema: correctTransactionMetadataSchema,
  effects: {
    writesTo: ['transactions', 'transaction_splits', 'audit_log', 'app_data_state'],
  },
  execute: async (input) => correctMetadataMutation(input),
}
export function correctMetadataMutation(input: z.infer<typeof correctTransactionMetadataSchema>) {
  return transaction(() => {
    const before = query<TransactionRow & CorrectionTransaction>(
      'SELECT * FROM transactions WHERE id = $1',
      [input.transactionId]
    )[0]
    if (!before) throw new Error('Transaction not found.')
    assertCorrectionReferences(before.id)
    const oldSplits = query<StoredSplit>(
      'SELECT * FROM transaction_splits WHERE transaction_id = $1',
      [before.id]
    )
    for (const [clear, value] of [
      [input.clearCategory, input.categoryId],
      [input.clearSubcategory, input.subcategoryId],
      [input.clearNotes, input.notes],
    ])
      if (clear && value !== undefined && value !== null)
        throw new Error('Clear flags cannot be combined with a value for the same field.')
    const patch: MetadataCorrection = {
      description: input.description,
      category_id: input.clearCategory ? null : input.categoryId,
      subcategory_id: input.clearSubcategory ? null : input.subcategoryId,
      notes: input.clearNotes ? null : input.notes,
      reporting_treatment: input.reportingTreatment,
    }
    const after = applyMetadataCorrection(
      before,
      patch,
      oldSplits.length > 0,
      input.splits !== undefined
    )
    // An omitted subcategory is kept on purpose here; tell the caller how to drop a stale one.
    validateCategory(
      after.category_id,
      after.subcategory_id,
      before.type,
      false,
      input.subcategoryId === undefined && !input.clearSubcategory
        ? ' Pass clearSubcategory to remove the old subcategory.'
        : ''
    )
    guardTransactionEvidence(before, after)
    if (input.splits) {
      const active = activeTransactionEvidence(before.id)
      const correctionEvidence = readConsumptionEvidence()
      assertSplitReplacementAllowed(before.id, correctionEvidence, false, active.buckets)
      const total = input.splits.reduce(
        (sum: number, split: { amountCentavos: number }) => sum + split.amountCentavos,
        0
      )
      if (!Number.isSafeInteger(total) || total !== before.amount)
        throw new Error('Split amounts must equal the transaction amount.')
      for (const split of input.splits)
        validateCategory(split.categoryId, split.subcategoryId, before.type, true)
      assertActivePaymentCapacity({
        transactionId: before.id,
        splits: [
          ...correctionEvidence.splits.filter((split) => split.transaction_id !== before.id),
          ...input.splits.map((split: z.infer<typeof splitSchema>, index: number) => ({
            id: `payment-preview-${index}`,
            transaction_id: before.id,
            category_id: split.categoryId,
            amount: split.amountCentavos,
          })),
        ],
      })
    }
    if (input.dryRun)
      return {
        success: true,
        dryRun: true,
        before: transactionAuditSnapshot(before),
        after: transactionAuditSnapshot(after),
        splits: input.splits
          ? input.splits.map((split) =>
              splitReceipt({
                categoryId: split.categoryId,
                subcategoryId: split.subcategoryId ?? null,
                amountCentavos: split.amountCentavos,
                notes: split.notes ?? null,
              })
            )
          : oldSplits.map(storedSplitReceipt),
      }
    execute(
      "UPDATE transactions SET description = $1, category_id = $2, subcategory_id = $3, notes = $4, reporting_treatment = $5, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = $6",
      [
        after.description,
        after.category_id ?? null,
        after.subcategory_id ?? null,
        after.notes ?? null,
        after.reporting_treatment === undefined ? 'normal' : after.reporting_treatment,
        before.id,
      ]
    )
    if (input.splits) {
      execute('DELETE FROM transaction_splits WHERE transaction_id = $1', [before.id])
      for (const split of input.splits)
        execute(
          'INSERT INTO transaction_splits (id, transaction_id, category_id, subcategory_id, amount, notes) VALUES ($1,$2,$3,$4,$5,$6)',
          [
            generateId(),
            before.id,
            split.categoryId,
            split.subcategoryId ?? null,
            split.amountCentavos,
            split.notes ?? null,
          ]
        )
    }
    writeAuditLog({
      entity: 'transaction',
      entityId: before.id,
      action: 'correct-metadata',
      before: { transaction: before, splits: oldSplits },
      after: { transaction: after, splits: input.splits ?? oldSplits },
      source: input.auditSource ?? 'correct-transaction-metadata',
      note: input.auditNote,
    })
    return { success: true, transaction: transactionAuditSnapshot(after) }
  })
}

export const setTransactionConsumption: ToolDefinition = {
  name: 'set-transaction-consumption',
  description:
    'Set an explicit allocation-level consumption classification. Choose one builtin role or one active custom type/current revision. Refund/principal treatments require a same-currency purchase classification; each treatment has an independent aggregate cap.',
  schema: z
    .object({
      transactionId: z.string(),
      splitId: z.string().nullable().optional(),
      role: z.enum(consumptionRoles).optional(),
      customTypeId: z.string().trim().min(1).optional(),
      expectedRevisionId: z.string().trim().min(1).optional(),
      referencedPurchaseId: z.string().nullable().optional(),
      auditSource: z.string().max(120).optional(),
      auditNote: z.string().max(1000).optional(),
    })
    .strict(),
  effects: {
    writesTo: ['transaction_consumption_classifications', 'audit_log', 'app_data_state'],
  },
  execute: async (input) =>
    transaction(() => {
      assertCorrectionReferences(input.transactionId)
      const customSelection = Boolean(input.customTypeId || input.expectedRevisionId)
      if (Boolean(input.role) === customSelection)
        throw new Error('Choose exactly one role or custom type with expected revision.')
      if (customSelection && (!input.customTypeId || !input.expectedRevisionId))
        throw new Error('Custom type and expected revision are both required.')
      const evidence = readConsumptionEvidence()
      const before = evidence.classifications.find(
        (item) =>
          item.transaction_id === input.transactionId && item.split_id === (input.splitId ?? null)
      )
      const custom = input.customTypeId
        ? currentClassificationTypeRevision(
            input.customTypeId,
            input.expectedRevisionId!,
            query<ClassificationType>('SELECT * FROM classification_types'),
            evidence.typeRevisions ?? []
          )
        : null
      const after: ConsumptionClassification = {
        id: before?.id ?? generateId(),
        transaction_id: input.transactionId,
        split_id: input.splitId ?? null,
        role: custom?.revision.financial_treatment ?? input.role!,
        referenced_purchase_id: input.referencedPurchaseId ?? null,
        type_revision_id: custom?.revision.id ?? null,
      }
      const updatedClassifications = setConsumptionClassificationInEvidence(evidence, after)
      if (
        before &&
        before.role === after.role &&
        before.referenced_purchase_id === after.referenced_purchase_id &&
        (before.type_revision_id ?? null) === (after.type_revision_id ?? null)
      )
        return { success: true, classification: before, changed: false }
      assertActivePaymentCapacity({
        transactionId: input.transactionId,
        classifications: updatedClassifications,
      })
      execute(
        "INSERT INTO transaction_consumption_classifications (id, transaction_id, split_id, role, referenced_purchase_id, type_revision_id) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET role = excluded.role, referenced_purchase_id = excluded.referenced_purchase_id, type_revision_id = excluded.type_revision_id, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
        [
          after.id,
          after.transaction_id,
          after.split_id,
          after.role,
          after.referenced_purchase_id,
          after.type_revision_id,
        ]
      )
      writeAuditLog({
        entity: 'transaction',
        entityId: input.transactionId,
        action: 'classify-consumption',
        before: before ?? null,
        after,
        source: input.auditSource ?? 'set-transaction-consumption',
        note: input.auditNote,
      })
      return { success: true, classification: after }
    }),
}
export const clearTransactionConsumption: ToolDefinition = {
  name: 'clear-transaction-consumption',
  description:
    'Clear an explicit classification only when no refund/principal references it. Does not change ledger rows or balances.',
  schema: z
    .object({
      classificationId: z.string(),
      auditSource: z.string().max(120).optional(),
      auditNote: z.string().max(1000).optional(),
    })
    .strict(),
  effects: {
    writesTo: ['transaction_consumption_classifications', 'audit_log', 'app_data_state'],
  },
  execute: async (input) =>
    transaction(() => {
      const evidence = readConsumptionEvidence()
      const before = evidence.classifications.find((item) => item.id === input.classificationId)
      if (!before) return { success: true, cleared: false }
      const cleared = clearConsumptionClassificationInEvidence(evidence, before.id)
      assertActivePaymentCapacity({
        transactionId: before.transaction_id,
        classifications: cleared.classifications,
      })
      execute('DELETE FROM transaction_consumption_classifications WHERE id = $1', [before.id])
      writeAuditLog({
        entity: 'transaction',
        entityId: before.transaction_id,
        action: 'clear-consumption',
        before,
        after: null,
        source: input.auditSource ?? 'clear-transaction-consumption',
        note: input.auditNote,
      })
      return { success: true, cleared: true }
    }),
}

import {
  classificationContribution,
  financialTreatment,
  resolveClassificationTypeRevision,
  type ClassificationContribution,
  type ClassificationTypeRevision,
  type ConsumptionRole,
} from './classification-policy.js'
import { normalizePostingStatus } from './ledger.js'
import { isRealCalendarDate } from './transaction-write-policy.js'

export { consumptionRoles, type ConsumptionRole } from './classification-policy.js'

/** Shared, side-effect-free correction and explicit consumption policy. Amounts are centavos. */
export interface CorrectionTransaction {
  id: string
  type: string
  amount: number
  currency: string | null
  category_id?: string | null
  subcategory_id?: string | null
  description?: string
  notes?: string | null
  date?: string
  account_id?: string
  import_source?: string | null
  transfer_to_account_id?: string | null
  status?: string | null
  ledger_treatment?: string | null
  reporting_treatment?: string | null
  transaction_kind?: string | null
  matched_transaction_id?: string | null
  is_archived?: number | null
  is_placeholder?: number | null
  placeholder_status?: string | null
  finalization_id?: string | null
}
export interface CorrectionSplit {
  id: string
  transaction_id: string
  amount: number
  category_id: string | null
}
export interface ConsumptionClassification {
  id: string
  transaction_id: string
  split_id: string | null
  role: ConsumptionRole
  referenced_purchase_id: string | null
  type_revision_id?: string | null
}
export interface ConsumptionEvidence {
  transactions: readonly CorrectionTransaction[]
  splits: readonly CorrectionSplit[]
  classifications: readonly ConsumptionClassification[]
  typeRevisions?: readonly ClassificationTypeRevision[]
}
export interface MetadataCorrection {
  description?: string
  category_id?: string | null
  subcategory_id?: string | null
  notes?: string | null
  reporting_treatment?: 'normal' | 'exclude_from_cashflow'
}
export function assertOrdinaryCorrection(row: CorrectionTransaction): void {
  if (
    row.is_archived ||
    (row.transaction_kind ?? 'standard') !== 'standard' ||
    row.matched_transaction_id ||
    row.type === 'transfer' ||
    (row.is_placeholder && (row.placeholder_status ?? 'unresolved') !== 'unresolved')
  ) {
    throw new Error('Protected financial provenance requires its dedicated workflow.')
  }
}
export function applyMetadataCorrection<T extends CorrectionTransaction>(
  row: T,
  patch: MetadataCorrection,
  hasSplits: boolean,
  replacingSplits = false
): T {
  assertOrdinaryCorrection(row)
  const allowed = ['description', 'category_id', 'subcategory_id', 'notes', 'reporting_treatment']
  if (Object.keys(patch).some((key) => !allowed.includes(key)))
    throw new Error('Only metadata correction fields are allowed.')
  if (patch.description !== undefined && !patch.description.trim())
    throw new Error('Description cannot be empty.')
  if (
    patch.reporting_treatment !== undefined &&
    !['normal', 'exclude_from_cashflow'].includes(patch.reporting_treatment)
  )
    throw new Error('Invalid reporting treatment.')
  if (
    hasSplits &&
    !replacingSplits &&
    ((patch.category_id !== undefined && patch.category_id !== row.category_id) ||
      (patch.subcategory_id !== undefined && patch.subcategory_id !== row.subcategory_id))
  )
    throw new Error('Parent categorization requires explicit split replacement.')
  return {
    ...row,
    ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
    ...(patch.category_id === null ? { subcategory_id: null } : {}),
  }
}
export function isConsumptionEligible(row: CorrectionTransaction): boolean {
  return (
    ['expense', 'income'].includes(row.type) &&
    ['posted', 'cleared'].includes(normalizePostingStatus(row.status)) &&
    (row.ledger_treatment ?? 'normal') === 'normal' &&
    (row.reporting_treatment ?? 'normal') === 'normal' &&
    (row.transaction_kind ?? 'standard') === 'standard' &&
    !row.is_archived &&
    !row.matched_transaction_id &&
    !row.is_placeholder
  )
}
export function owningAllocation(
  classification: ConsumptionClassification,
  evidence: ConsumptionEvidence
) {
  const row = evidence.transactions.find((tx) => tx.id === classification.transaction_id)
  if (!row || !isConsumptionEligible(row))
    throw new Error('Classification requires an eligible ordinary posted allocation.')
  if (!Number.isSafeInteger(row.amount) || row.amount <= 0)
    throw new Error('Owning amount requires a positive safe parent amount.')
  const ownedSplits = evidence.splits.filter((split) => split.transaction_id === row.id)
  const split = classification.split_id
    ? ownedSplits.find((item) => item.id === classification.split_id)
    : undefined
  if ((classification.split_id && !split) || (!classification.split_id && ownedSplits.length))
    throw new Error('Classification must identify an owned split, or an unsplit transaction.')
  let splitTotal = 0
  for (const item of ownedSplits) {
    if (!Number.isSafeInteger(item.amount) || item.amount <= 0)
      throw new Error('Invalid split allocation totals.')
    splitTotal += item.amount
    if (!Number.isSafeInteger(splitTotal)) throw new Error('Invalid split allocation totals.')
  }
  if (ownedSplits.length && splitTotal !== row.amount)
    throw new Error('Invalid split allocation totals.')
  const amount = split?.amount ?? row.amount
  if (
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !row.currency ||
    !/^[A-Z]{3}$/.test(row.currency.trim().toUpperCase())
  )
    throw new Error('Owning amount must be a positive safe integer with known currency.')
  resolveClassificationTypeRevision(classification, evidence.typeRevisions)
  if (row.type !== financialTreatment(classification.role).direction)
    throw new Error('Classification role does not match transaction direction.')
  return {
    row,
    amount,
    categoryId: split ? split.category_id : (row.category_id ?? null),
    currency: row.currency.trim().toUpperCase(),
  }
}
export function validateConsumptionClassification(
  item: ConsumptionClassification,
  evidence: ConsumptionEvidence
): void {
  const owner = owningAllocation(item, evidence)
  if (
    evidence.classifications.some(
      (other) =>
        other.id !== item.id &&
        other.transaction_id === item.transaction_id &&
        other.split_id === item.split_id
    )
  )
    throw new Error('Allocation already classified.')
  const needsPurchase = financialTreatment(item.role).requiresPurchase
  if (!needsPurchase) {
    if (item.referenced_purchase_id)
      throw new Error('Only refunds and principal may reference a purchase.')
    return
  }
  const target = evidence.classifications.find((other) => other.id === item.referenced_purchase_id)
  if (
    !target ||
    target.id === item.id ||
    target.role !== 'purchase' ||
    target.referenced_purchase_id
  )
    throw new Error('A same-currency purchase classification is required.')
  const purchase = owningAllocation(target, evidence)
  if (owner.currency !== purchase.currency) throw new Error('Purchase reference currency differs.')
  const total = evidence.classifications
    .filter((other) => other.referenced_purchase_id === target.id && other.role === item.role)
    .reduce((sum, other) => sum + owningAllocation(other, evidence).amount, 0)
  if (!Number.isSafeInteger(total) || total > purchase.amount)
    throw new Error(`${item.role} allocations exceed purchase capacity.`)
}
export function validateConsumptionEvidence(evidence: ConsumptionEvidence): void {
  for (const item of evidence.classifications) validateConsumptionClassification(item, evidence)
}

/** Build and validate an atomic allocation-classification replacement. */
export function setConsumptionClassificationInEvidence(
  evidence: ConsumptionEvidence,
  item: ConsumptionClassification
): readonly ConsumptionClassification[] {
  const existing = evidence.classifications.find(
    (entry) => entry.transaction_id === item.transaction_id && entry.split_id === item.split_id
  )
  if (existing && existing.id !== item.id)
    throw new Error('A stable classification ID is required for an existing allocation.')
  if (
    existing &&
    evidence.classifications.some((entry) => entry.referenced_purchase_id === existing.id) &&
    (item.role !== existing.role || item.referenced_purchase_id !== existing.referenced_purchase_id)
  )
    throw new Error(
      'Clear referencing refund/principal classifications before remapping this purchase.'
    )
  const classifications = [
    ...evidence.classifications.filter((entry) => entry.id !== item.id),
    item,
  ]
  validateConsumptionEvidence({ ...evidence, classifications })
  return classifications
}

/** Build and validate an explicit clear without silently cascading dependents. */
export function clearConsumptionClassificationInEvidence(
  evidence: ConsumptionEvidence,
  classificationId: string
): {
  before: ConsumptionClassification | null
  classifications: readonly ConsumptionClassification[]
} {
  const before = evidence.classifications.find((entry) => entry.id === classificationId) ?? null
  if (!before) return { before, classifications: evidence.classifications }
  if (evidence.classifications.some((entry) => entry.referenced_purchase_id === before.id))
    throw new Error('Clear referencing refund/principal classifications first.')
  const classifications = evidence.classifications.filter((entry) => entry.id !== before.id)
  return { before, classifications }
}

export interface ConsumptionCoverageRow {
  account_id: string
  source_namespace: string
  period_start: string
  period_end: string
  status: string
  zero_rows?: number
}

/** Transactions identify required sources, but never prove coverage for any date. */
export function consumptionCoverage(
  accountIds: readonly string[],
  rows: readonly ConsumptionCoverageRow[],
  start: string,
  end: string,
  transactions: readonly Pick<CorrectionTransaction, 'account_id' | 'date' | 'import_source'>[] = []
) {
  type Source = { periods: ConsumptionCoverageRow[]; hasEmptyPeriod: boolean }
  const byAccount = new Map(accountIds.map((id) => [id, new Map<string, Source>()]))
  for (const row of rows) {
    const sources = byAccount.get(row.account_id)
    if (!sources) continue
    let source = sources.get(row.source_namespace)
    if (!source) {
      source = { periods: [], hasEmptyPeriod: false }
      sources.set(row.source_namespace, source)
    }
    if (row.period_end >= start && row.period_start <= end) {
      source.periods.push(row)
      if (row.zero_rows === 1) source.hasEmptyPeriod = true
    }
  }
  const missingEvidence = new Set<string>()
  for (const { account_id, date, import_source } of transactions) {
    if (
      !account_id ||
      !import_source ||
      !date ||
      date < start ||
      date > end ||
      !isRealCalendarDate(date)
    )
      continue
    const source = byAccount.get(account_id)?.get(import_source)
    // Empty statements can close calendar gaps but cannot verify an imported row.
    // Ordinary sources only need the contiguous period check below.
    if (
      !source ||
      (source.hasEmptyPeriod &&
        !source.periods.some(
          (row) =>
            row.zero_rows !== 1 &&
            row.status === 'verified' &&
            row.period_start <= date &&
            date <= row.period_end
        ))
    )
      missingEvidence.add(account_id)
  }
  const uncoveredAccountIds = accountIds.filter((accountId) => {
    const sources = byAccount.get(accountId)!
    if (sources.size === 0 || missingEvidence.has(accountId)) return true
    for (const { periods } of sources.values()) {
      if (
        periods.some(
          (row) =>
            row.status !== 'verified' ||
            !isRealCalendarDate(row.period_start) ||
            !isRealCalendarDate(row.period_end) ||
            row.period_start > row.period_end
        )
      )
        return true
      let cursor = start
      let verifiedToEnd = false
      for (const row of periods.sort((a, b) => a.period_start.localeCompare(b.period_start))) {
        if (row.period_start > cursor) break
        if (row.period_end >= end) {
          verifiedToEnd = true
          break
        }
        if (row.period_end >= cursor) {
          const next = new Date(`${row.period_end}T00:00:00Z`)
          next.setUTCDate(next.getUTCDate() + 1)
          cursor = next.toISOString().slice(0, 10)
        }
      }
      if (!verifiedToEnd) return true
    }
    return false
  })
  return {
    coverageComplete: accountIds.length > 0 && uncoveredAccountIds.length === 0,
    uncoveredAccountIds,
  }
}

export function assertSplitReplacementAllowed(
  transactionId: string,
  evidence: ConsumptionEvidence,
  activePayments = false,
  activeBuckets = false
): void {
  if (
    activePayments ||
    activeBuckets ||
    evidence.classifications.some((item) => item.transaction_id === transactionId)
  )
    throw new Error(
      'Clear classifications, unlink payments or reverse bucket allocations before replacing splits.'
    )
}
export function assertEvidenceMutationAllowed(
  financialChanged: boolean,
  activePayments: boolean,
  activeBuckets: boolean
): void {
  if (financialChanged && (activePayments || activeBuckets))
    throw new Error(
      'Unlink active payments or reverse source bucket allocations before financial edits.'
    )
}
export function assertBucketSourcePreserved(
  before: CorrectionTransaction,
  after: CorrectionTransaction | null,
  allocations: readonly { currency: string; total: number }[]
): void {
  const active = allocations.filter((row) => row.total > 0)
  if (!active.length) return
  const total = active.reduce((sum, row) => sum + row.total, 0)
  if (
    !after ||
    !isConsumptionEligible(after) ||
    after.type !== 'income' ||
    after.account_id !== before.account_id ||
    after.date !== before.date ||
    !Number.isSafeInteger(after.amount) ||
    !Number.isSafeInteger(total) ||
    total > after.amount ||
    active.some((row) => row.currency.trim().toUpperCase() !== after.currency?.trim().toUpperCase())
  )
    throw new Error(
      'Reverse source bucket allocations before invalidating their evidence or capacity.'
    )
}
export function financialFieldsChanged(
  before: CorrectionTransaction,
  after: CorrectionTransaction
): boolean {
  return (
    [
      'type',
      'amount',
      'currency',
      'date',
      'account_id',
      'transfer_to_account_id',
      'status',
      'ledger_treatment',
      'reporting_treatment',
    ] as const
  ).some((field) => before[field] !== after[field])
}

function isConsumptionReportRelevant(row: CorrectionTransaction): boolean {
  return (
    row.type !== 'transfer' &&
    !row.is_archived &&
    !row.matched_transaction_id &&
    (!row.is_placeholder || (row.placeholder_status ?? 'unresolved') === 'unresolved') &&
    !['reconciliation_bridge', 'archived_transfer_mirror'].includes(
      row.transaction_kind ?? 'standard'
    ) &&
    row.reporting_treatment !== 'exclude_from_cashflow'
  )
}

/** Selection never removes reference/capacity evidence. Unknown income can refund any category. */
export interface ConsumptionSelectionContext {
  transaction: CorrectionTransaction | null
  allocationId: string
  categoryId: string | null
  classification: ConsumptionClassification | null
  classificationValid: boolean
}
export type ConsumptionAllocationSelection = (context: ConsumptionSelectionContext) => boolean

/** Known native-currency subtotals only. Coverage is independently verified by the caller. */
export function netConsumption(
  evidence: ConsumptionEvidence,
  start: string,
  end: string,
  selectAllocation?: ConsumptionAllocationSelection
) {
  return resolveNetConsumption(evidence, start, end, selectAllocation).native
}

/** Keep the allocation owner alongside each decision. Public IDs alone can name a
 * transaction, a split on a different transaction, or an orphan classification. */
export function resolveNetConsumption(
  evidence: ConsumptionEvidence,
  start: string,
  end: string,
  selectAllocation?: ConsumptionAllocationSelection
) {
  const accepted = new Map<
    ConsumptionClassification,
    { owner: ReturnType<typeof owningAllocation>; categoryId: string | null }
  >()
  const unresolved = evidence.classifications
    .filter((item) => {
      const row = evidence.transactions.find((tx) => tx.id === item.transaction_id)
      if (
        selectAllocation &&
        !selectAllocation({
          transaction: row ?? null,
          allocationId: item.split_id ?? item.transaction_id,
          categoryId: row?.category_id ?? null,
          classification: item,
          classificationValid: false,
        })
      )
        return false
      return (
        !row ||
        (row.date &&
          row.date >= start &&
          row.date <= end &&
          !isConsumptionEligible(row) &&
          !isConsumptionReportRelevant(row))
      )
    })
    .map((item) => ({ id: item.id, transactionId: item.transaction_id }))
  const totals = new Map<string, { currency: string } & ClassificationContribution>()
  const categories = new Map<
    string,
    { currency: string; categoryId: string | null; amountCentavos: number }
  >()
  for (const row of evidence.transactions) {
    if (!row.date || row.date < start || row.date > end) continue
    if (!isConsumptionEligible(row)) {
      if (
        isConsumptionReportRelevant(row) &&
        (!selectAllocation ||
          selectAllocation({
            transaction: row,
            allocationId: row.id,
            categoryId: row.category_id ?? null,
            classification: null,
            classificationValid: false,
          }))
      )
        unresolved.push({ id: row.id, transactionId: row.id })
      continue
    }
    const splits = evidence.splits.filter((split) => split.transaction_id === row.id)
    for (const splitId of splits.length ? splits.map((split) => split.id) : [null]) {
      const item = evidence.classifications.find(
        (entry) => entry.transaction_id === row.id && entry.split_id === splitId
      )
      try {
        if (!item) throw new Error('Unclassified allocation')
        validateConsumptionClassification(item, evidence)
        const owner = owningAllocation(item, evidence)
        let categoryId = owner.categoryId
        const contribution = classificationContribution(item.role, owner.amount)
        const consumption = contribution.consumptionCentavos
        if (item.role === 'refund') {
          const purchase = evidence.classifications.find(
            (entry) => entry.id === item.referenced_purchase_id
          )!
          categoryId = owningAllocation(purchase, evidence).categoryId
        }
        if (
          selectAllocation &&
          !selectAllocation({
            transaction: row,
            allocationId: splitId ?? row.id,
            categoryId,
            classification: item,
            classificationValid: true,
          })
        )
          continue
        const total = {
          ...(totals.get(owner.currency) ?? {
            currency: owner.currency,
            ...classificationContribution(item.role, 0),
          }),
        }
        for (const field of Object.keys(contribution) as (keyof ClassificationContribution)[]) {
          total[field] += contribution[field]
          if (!Number.isSafeInteger(total[field])) throw new Error('Unsafe aggregate')
        }
        if (consumption !== 0) {
          const key = JSON.stringify([owner.currency, categoryId])
          const category = {
            ...(categories.get(key) ?? {
              currency: owner.currency,
              categoryId,
              amountCentavos: 0,
            }),
          }
          category.amountCentavos += consumption
          if (!Number.isSafeInteger(category.amountCentavos))
            throw new Error('Unsafe category aggregate')
          categories.set(key, category)
        }
        totals.set(owner.currency, total)
        accepted.set(item, { owner, categoryId })
      } catch {
        const categoryId =
          splitId === null
            ? (row.category_id ?? null)
            : splits.find((split) => split.id === splitId)!.category_id
        if (
          !selectAllocation ||
          selectAllocation({
            transaction: row,
            allocationId: splitId ?? row.id,
            categoryId,
            classification: item ?? null,
            classificationValid: false,
          })
        )
          unresolved.push({ id: splitId ?? row.id, transactionId: row.id })
      }
    }
  }
  // Keep the original classification order for dated output, including refunds.
  const recognized = evidence.classifications.flatMap((item) => {
    const allocation = accepted.get(item)
    return allocation ? [{ item, ...allocation }] : []
  })
  const parentIds = new Set(recognized.map(({ item }) => item.transaction_id))
  const native = {
    basis: 'net_consumption' as const,
    classificationComplete: unresolved.length === 0,
    unresolvedIds: unresolved.map(({ id }) => id),
    totalsByCurrency: [...totals.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
    byCategory: [...categories.values()].sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b))
    ),
  }
  return {
    native,
    unresolved,
    recognized,
    parents: evidence.transactions.filter((row) => parentIds.has(row.id)),
    splits: evidence.splits,
  }
}

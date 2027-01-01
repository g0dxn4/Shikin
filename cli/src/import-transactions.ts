import { checkedBalanceAfterDelta, SQL_WHITESPACE } from '@shikin/finance-core'
import {
  canonicalReviewDecisions,
  existingImportEvidenceFingerprint,
  hasDistinctSameSourceExternalIdentity,
  legacyStatementId,
  importPlanToken,
  matchesImportReviewDecision,
  prepareImportIdentities,
  sha256Fingerprint,
  type ImportReviewDecision,
} from '@shikin/finance-core/imports'
import {
  execute,
  generateId,
  query,
  resolveAccountId,
  transaction,
  writeAuditLog,
} from './tools/shared.js'
import {
  createImportedTransactionSync,
  readAccountBalances,
  validateImportedTransactionSync,
  type ImportedTransactionCreateInput,
} from './transaction-mutations.js'

export type AtomicImportRow = {
  row: number
  lineNumber: number
  input: Omit<
    ImportedTransactionCreateInput,
    | 'id'
    | 'amountCentavos'
    | 'importSource'
    | 'importExternalId'
    | 'importFingerprint'
    | 'importContentFingerprint'
  > & { amountCentavos: number }
  externalId: string | null
}

export type AtomicImportOptions = {
  accountId: string
  accountCurrency: string
  decimalSeparator?: '.' | ','
  sourceNamespace: string
  ledgerTreatment: 'normal' | 'staged_no_balance_impact'
  reportingTreatment: 'normal' | 'exclude_from_cashflow'
  stagingBatchId?: string
}

export type AtomicImportRequest = {
  rawContent: string
  rows: AtomicImportRow[]
  options: AtomicImportOptions
  decisions?: ImportReviewDecision[]
  previewToken?: string
  apply: boolean
}

type ExistingImportRow = {
  id: string
  account_id: string
  type: 'income' | 'expense' | 'transfer'
  amount: number
  currency: string
  date: string
  description: string
  transfer_to_account_id: string | null
  import_source: string | null
  import_external_id: string | null
  import_fingerprint: string | null
  import_content_fingerprint: string | null
  updated_at: string | null
}

type PlannedRow = {
  row: number
  lineNumber: number
  status: 'create' | 'idempotent' | 'keep_existing' | 'distinct'
  identityKey: string
  importFingerprint: string
  contentFingerprint: string
  externalId: string | null
  existingTransactionId?: string
  legacyEvidenceUnverified?: boolean
  input: AtomicImportRow['input']
  reviewDecisions?: ImportReviewDecision[]
}

type ImportPlan = {
  unsafeBalance: boolean
  revision: number
  databaseId: string
  token: string
  rows: PlannedRow[]
  conflicts: Array<Record<string, unknown>>
  requiredDecisions: Array<Record<string, unknown>>
  unusedDecisions: ImportReviewDecision[]
}

function currentState(): { databaseId: string; revision: number } {
  const states = query<{ database_id: string; data_revision: number }>(
    'SELECT database_id, data_revision FROM app_data_state WHERE id = 1'
  )
  const state = states[0]
  if (!state || !state.database_id || !Number.isSafeInteger(state.data_revision)) {
    throw new Error('Import requires a ready app_data_state singleton.')
  }
  return { databaseId: state.database_id, revision: state.data_revision }
}

function existingEvidenceFingerprint(row: ExistingImportRow): string {
  return existingImportEvidenceFingerprint({
    id: row.id,
    accountId: row.account_id,
    sourceNamespace: row.import_source,
    externalId: row.import_external_id,
    identityFingerprint: row.import_fingerprint,
    contentFingerprint: row.import_content_fingerprint,
    type: row.type,
    amountCentavos: row.amount,
    currency: row.currency,
    date: row.date,
    transferToAccountId: row.transfer_to_account_id,
    updatedAt: row.updated_at,
  })
}

function exactIdentityRows(
  row: AtomicImportRow,
  sourceNamespace: string,
  importFingerprint: string,
  sourceAliasesByAccount: Map<string, string | null>
): ExistingImportRow[] {
  if (row.externalId !== null) {
    // Resolve padded spellings once per plan so each lookup uses the full external-ID index.
    const accountId = row.input.accountId
    let aliases = sourceAliasesByAccount.get(accountId)
    if (aliases === undefined) {
      const padded = query<{ import_source: string }>(
        `SELECT DISTINCT import_source FROM transactions
         WHERE account_id = $1 AND import_external_id IS NOT NULL
           AND import_source <> $2 AND TRIM(import_source, ${SQL_WHITESPACE}) = $3`,
        [accountId, sourceNamespace, sourceNamespace]
      )
      aliases = padded.length
        ? JSON.stringify([sourceNamespace, ...padded.map((row) => row.import_source)])
        : null
      sourceAliasesByAccount.set(accountId, aliases)
    }
    const sourceFilter = aliases ? 'IN (SELECT value FROM json_each($2))' : '= $2'
    return query<ExistingImportRow>(
      `SELECT id, account_id, type, amount, currency, date, description, transfer_to_account_id,
              import_source, import_external_id, import_fingerprint, import_content_fingerprint, updated_at
       FROM transactions
       WHERE account_id = $1 AND import_source ${sourceFilter} AND import_external_id = $3
       ORDER BY id`,
      [accountId, aliases ?? sourceNamespace, row.externalId]
    )
  }
  return query<ExistingImportRow>(
    `SELECT id, account_id, type, amount, currency, date, description, transfer_to_account_id,
            import_source, import_external_id, import_fingerprint, import_content_fingerprint, updated_at
     FROM transactions WHERE account_id = $1 AND import_fingerprint = $2 ORDER BY id`,
    [row.input.accountId, importFingerprint]
  )
}

function ambiguousCandidates(row: AtomicImportRow, accountCurrency: string): ExistingImportRow[] {
  return query<ExistingImportRow>(
    `SELECT id, account_id, type, amount, currency, date, description, transfer_to_account_id,
            import_source, import_external_id, import_fingerprint, import_content_fingerprint, updated_at
     FROM transactions
     WHERE account_id = $1 AND type = $2 AND amount = $3 AND UPPER(currency) = $4
       AND date BETWEEN date($5, '-1 day') AND date($6, '+1 day')
       AND COALESCE(is_archived, 0) = 0
     ORDER BY date DESC, created_at DESC, id DESC`,
    [
      row.input.accountId,
      row.input.type,
      row.input.amountCentavos,
      accountCurrency.toUpperCase(),
      row.input.date,
      row.input.date,
    ]
  )
}

function readPersistedDecision(
  identityKey: string,
  contentFingerprint: string,
  existing: ExistingImportRow
): ImportReviewDecision | undefined {
  const evidence = existingEvidenceFingerprint(existing)
  return query<ImportReviewDecision>(
    `SELECT candidate_identity_key AS candidateIdentityKey,
            candidate_content_fingerprint AS candidateContentFingerprint,
            existing_transaction_id AS existingTransactionId,
            existing_evidence_fingerprint AS existingEvidenceFingerprint,
            decision
     FROM duplicate_review_decisions
     WHERE account_id = $1 AND candidate_identity_key = $2
       AND candidate_content_fingerprint = $3 AND existing_transaction_id = $4
       AND existing_evidence_fingerprint = $5
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [rowAccount(existing), identityKey, contentFingerprint, existing.id, evidence]
  )[0]
}

function rowAccount(row: ExistingImportRow): string {
  return row.account_id
}

function hasUnsafeBalance(deltas: [string, number][]): boolean {
  const balances = readAccountBalances(deltas.map(([id]) => id))
  for (const [id, delta] of deltas) {
    const balance = balances.get(id)
    if (balance === undefined)
      throw new Error(`Imported balance update account ${id} was not found.`)
    try {
      balances.set(id, checkedBalanceAfterDelta(balance, delta))
    } catch (error) {
      if (error instanceof RangeError) return true
      throw error
    }
  }
  return false
}

function planImport(request: AtomicImportRequest): ImportPlan {
  // The file is read outside SQLite. Validate its bound denomination under the same
  // transaction that constructs the evidence and, on apply, writes the rows.
  const { accountId, accountCurrency } = request.options
  const account = resolveAccountId(accountId)
  if (!account.success) throw new Error(account.message)
  if (account.currency !== accountCurrency) {
    throw new Error(
      `Account currency changed from ${accountCurrency} to ${account.currency}. Preview the file again before importing.`
    )
  }
  const state = currentState()
  const decisions = canonicalReviewDecisions(request.decisions ?? [])
  const identityInputs = request.rows.map((row) => ({
    accountId: row.input.accountId,
    sourceNamespace: request.options.sourceNamespace,
    date: row.input.date,
    type: row.input.type,
    amountCentavos: row.input.amountCentavos,
    currency: request.options.accountCurrency,
    description: row.input.description,
    externalId: row.externalId,
  }))
  const prepared = prepareImportIdentities(
    identityInputs,
    request.rows.map((row) => ({
      accountId: row.input.accountId,
      sourceNamespace: request.options.sourceNamespace,
      externalId: row.externalId,
      date: row.input.date,
      type: row.input.type,
      amountCentavos: row.input.amountCentavos,
      currency: request.options.accountCurrency,
      transferToAccountId: null,
    }))
  )
  const previewDeltas: [string, number][] = []
  const rows: PlannedRow[] = []
  const conflicts: Array<Record<string, unknown>> = []
  const requiredDecisions: Array<Record<string, unknown>> = []
  const usedDecisions = new Set<ImportReviewDecision>()
  const earlierByIdentity = new Map<string, PlannedRow>()
  const sourceAliasesByAccount = new Map<string, string | null>()

  for (const [index, candidate] of request.rows.entries()) {
    const identity = prepared[index]
    const { impact } = validateImportedTransactionSync({
      ...candidate.input,
      importSource: request.options.sourceNamespace,
      importExternalId: candidate.externalId,
      importFingerprint: identity.identity.canonicalMaterial!,
      importContentFingerprint: identity.contentFingerprint,
    })
    const earlier = earlierByIdentity.get(identity.identityKey)
    if (earlier) {
      if (earlier.contentFingerprint !== identity.contentFingerprint) {
        conflicts.push({
          row: candidate.row,
          reason: 'intrafile_identity_content_conflict',
          identityKey: identity.identityKey,
          earlierRow: earlier.row,
        })
        continue
      }
      rows.push({
        row: candidate.row,
        lineNumber: candidate.lineNumber,
        status: 'idempotent',
        identityKey: identity.identityKey,
        importFingerprint: identity.identity.canonicalMaterial!,
        contentFingerprint: identity.contentFingerprint,
        externalId: candidate.externalId,
        input: candidate.input,
      })
      continue
    }

    const exact = exactIdentityRows(
      candidate,
      request.options.sourceNamespace.trim(),
      identity.identity.canonicalMaterial!,
      sourceAliasesByAccount
    )
    if (exact.length > 1) {
      conflicts.push({
        row: candidate.row,
        reason: 'ambiguous_existing_identity',
        identityKey: identity.identityKey,
        existingTransactionIds: exact.map((existing) => existing.id),
      })
      continue
    }
    const existing = exact[0]
    if (existing) {
      const verifiedContent = existing.import_content_fingerprint
      const legacyMatches =
        existing.account_id === candidate.input.accountId &&
        existing.type === candidate.input.type &&
        existing.amount === candidate.input.amountCentavos &&
        existing.currency.trim().toUpperCase() === request.options.accountCurrency.toUpperCase() &&
        existing.date === candidate.input.date &&
        existing.transfer_to_account_id === null
      if (
        (verifiedContent && verifiedContent !== identity.contentFingerprint) ||
        (!verifiedContent && !legacyMatches)
      ) {
        conflicts.push({
          row: candidate.row,
          reason: 'identity_financial_content_conflict',
          identityKey: identity.identityKey,
          existingTransactionId: existing.id,
          legacyEvidenceUnverified: !verifiedContent,
        })
        continue
      }
      // Unverified, padded legacy evidence still requires review before skipping.
      if (
        verifiedContent ||
        candidate.externalId === null ||
        existing.import_source === request.options.sourceNamespace.trim()
      ) {
        const planned: PlannedRow = {
          row: candidate.row,
          lineNumber: candidate.lineNumber,
          status: 'idempotent',
          identityKey: identity.identityKey,
          importFingerprint: identity.identity.canonicalMaterial!,
          contentFingerprint: identity.contentFingerprint,
          externalId: candidate.externalId,
          existingTransactionId: existing.id,
          legacyEvidenceUnverified: !verifiedContent,
          input: candidate.input,
        }
        rows.push(planned)
        earlierByIdentity.set(identity.identityKey, planned)
        continue
      }
    }
    let plannedStatus: PlannedRow['status'] = 'create'
    const reviewedDecisions: ImportReviewDecision[] = []
    let reviewedExisting: ExistingImportRow | undefined
    const candidates = existing
      ? [existing]
      : ambiguousCandidates(candidate, request.options.accountCurrency)
    const legacyId = legacyStatementId(request.options.sourceNamespace, candidate.externalId)
    const legacyRows =
      !existing && legacyId
        ? exactIdentityRows(
            { ...candidate, externalId: legacyId },
            request.options.sourceNamespace.trim(),
            identity.identity.canonicalMaterial!,
            sourceAliasesByAccount
          )
        : []
    for (const legacy of legacyRows) {
      if (!candidates.some((row) => row.id === legacy.id)) candidates.push(legacy)
    }
    for (const possible of candidates) {
      // Only distinct IDs issued within the same namespace prove that two physical records differ.
      // Cross-namespace IDs and otherwise unbound legacy rows still require candidate review.
      if (
        !legacyRows.some((row) => row.id === possible.id) &&
        hasDistinctSameSourceExternalIdentity(
          possible.import_source,
          possible.import_external_id,
          request.options.sourceNamespace,
          candidate.externalId
        )
      )
        continue
      const evidence = existingEvidenceFingerprint(possible)
      const decision =
        decisions.find((decision) =>
          matchesImportReviewDecision(
            decision,
            identity.identityKey,
            identity.contentFingerprint,
            possible.id,
            evidence
          )
        ) ?? readPersistedDecision(identity.identityKey, identity.contentFingerprint, possible)
      if (!decision || (existing && decision.decision !== 'keep_existing')) {
        requiredDecisions.push({
          row: candidate.row,
          candidateIdentityKey: identity.identityKey,
          candidateContentFingerprint: identity.contentFingerprint,
          existingTransactionId: possible.id,
          existingEvidenceFingerprint: evidence,
          allowedDecisions: existing ? ['keep_existing'] : ['keep_existing', 'distinct'],
        })
        continue
      }
      const supplied = decisions.find((item) => item === decision)
      if (supplied) usedDecisions.add(supplied)
      if (decision.decision === 'keep_existing') {
        plannedStatus = 'keep_existing'
        reviewedExisting = possible
      } else if (plannedStatus !== 'keep_existing') {
        plannedStatus = 'distinct'
        reviewedExisting = possible
      }
      reviewedDecisions.push(decision)
    }
    const planned: PlannedRow = {
      row: candidate.row,
      lineNumber: candidate.lineNumber,
      status: plannedStatus,
      identityKey: identity.identityKey,
      importFingerprint: identity.identity.canonicalMaterial!,
      contentFingerprint: identity.contentFingerprint,
      externalId: candidate.externalId,
      existingTransactionId: reviewedExisting?.id,
      input: candidate.input,
      reviewDecisions: reviewedDecisions.length ? reviewedDecisions : undefined,
    }
    // Repeated identities and kept rows do not post. Apply checks each actual write separately.
    if (!request.apply && plannedStatus !== 'keep_existing') previewDeltas.push(...impact.impacts)
    rows.push(planned)
    earlierByIdentity.set(identity.identityKey, planned)
  }

  const unusedDecisions = decisions.filter((decision) => !usedDecisions.has(decision))
  if (unusedDecisions.length) {
    conflicts.push({ reason: 'unused_or_stale_review_decisions', count: unusedDecisions.length })
  }
  const planBinding = rows.map((row) => ({
    row: row.row,
    status: row.status,
    identityKey: row.identityKey,
    contentFingerprint: row.contentFingerprint,
    existingTransactionId: row.existingTransactionId ?? null,
  }))
  const token = importPlanToken({
    version: 1,
    rawFileDigest: sha256Fingerprint(request.rawContent),
    databaseId: state.databaseId,
    dataRevision: state.revision,
    options: request.options,
    decisions,
    plan: planBinding,
    conflicts,
    requiredDecisions,
  })
  return {
    unsafeBalance:
      conflicts.length === 0 && requiredDecisions.length === 0 && hasUnsafeBalance(previewDeltas),
    revision: state.revision,
    databaseId: state.databaseId,
    token,
    rows,
    conflicts,
    requiredDecisions,
    unusedDecisions,
  }
}

function persistDecision(accountId: string, decision: ImportReviewDecision): void {
  const existing = query<{ id: string }>(
    `SELECT id FROM duplicate_review_decisions
     WHERE account_id=$1 AND candidate_identity_key=$2 AND candidate_content_fingerprint=$3
       AND existing_transaction_id=$4 AND existing_evidence_fingerprint=$5 AND decision=$6 LIMIT 1`,
    [
      accountId,
      decision.candidateIdentityKey,
      decision.candidateContentFingerprint,
      decision.existingTransactionId,
      decision.existingEvidenceFingerprint,
      decision.decision,
    ]
  )[0]
  if (existing) return
  const id = generateId()
  const source = 'csv-import'
  const note = 'Reviewed during atomic CSV import'
  execute(
    `INSERT INTO duplicate_review_decisions
       (id, account_id, existing_transaction_id, candidate_identity_key,
        candidate_content_fingerprint, existing_evidence_fingerprint, decision, source, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      id,
      accountId,
      decision.existingTransactionId,
      decision.candidateIdentityKey,
      decision.candidateContentFingerprint,
      decision.existingEvidenceFingerprint,
      decision.decision,
      source,
      note,
    ]
  )
  writeAuditLog({
    entity: 'duplicate_review_decision',
    entityId: id,
    action: 'review-import-duplicate',
    before: null,
    after: { id, accountId, ...decision, source, note },
    source,
    note,
  })
}

function publicPlan(
  plan: ImportPlan,
  applyMode: 'preview' | 'reviewed_atomic' | 'unreviewed_atomic'
) {
  const imported = plan.rows.filter(
    (row) => row.status === 'create' || row.status === 'distinct'
  ).length
  const skipped = plan.rows.length - imported
  return {
    success: plan.conflicts.length === 0 && plan.requiredDecisions.length === 0,
    mode: applyMode,
    ...(plan.unsafeBalance
      ? {
          applyBlocked: true,
          reason: 'unsafe_amount',
          message:
            'An imported row would put the balance outside the safe centavo range. Posting is blocked.',
        }
      : {}),
    previewToken: plan.token,
    databaseId: plan.databaseId,
    dataRevision: plan.revision,
    summary: {
      totalRows: plan.rows.length + plan.conflicts.length,
      importedRows: imported,
      skippedRows: skipped,
    },
    rows: plan.rows.map(({ input: _input, reviewDecisions: _reviewDecisions, ...row }) => row),
    conflicts: plan.conflicts,
    requiredDecisions: plan.requiredDecisions,
    ...(plan.unusedDecisions.length ? { unusedDecisions: plan.unusedDecisions } : {}),
  }
}

export function executeAtomicImport(request: AtomicImportRequest): Record<string, unknown> {
  if (!request.apply) {
    return transaction(() => publicPlan(planImport(request), 'preview'))
  }
  return transaction(() => {
    const plan = planImport(request)
    if (request.previewToken && request.previewToken !== plan.token) {
      throw new Error(
        'The supplied import preview token is stale or does not match this file, options, decisions, or database revision. No rows were imported.'
      )
    }
    if (plan.conflicts.length || plan.requiredDecisions.length) {
      throw new Error(
        'The atomic import plan has unresolved conflicts or duplicate decisions. No rows were imported.'
      )
    }
    for (const row of plan.rows) {
      for (const decision of row.reviewDecisions ?? []) {
        if (
          (request.decisions ?? []).some(
            (item) =>
              matchesImportReviewDecision(
                item,
                decision.candidateIdentityKey,
                decision.candidateContentFingerprint,
                decision.existingTransactionId,
                decision.existingEvidenceFingerprint
              ) && item.decision === decision.decision
          )
        ) {
          persistDecision(request.options.accountId, decision)
        }
      }
      if (row.status !== 'create' && row.status !== 'distinct') continue
      createImportedTransactionSync({
        ...row.input,
        importSource: request.options.sourceNamespace,
        importExternalId: row.externalId,
        importFingerprint: row.importFingerprint,
        importContentFingerprint: row.contentFingerprint,
      })
    }
    return publicPlan(plan, request.previewToken ? 'reviewed_atomic' : 'unreviewed_atomic')
  })
}

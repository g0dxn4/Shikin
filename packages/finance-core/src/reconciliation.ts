import {
  calculateSignedLedgerDeltas,
  signedLedgerDeltaForAccount,
  type AccountMode,
  type LedgerAccountContext,
  type LedgerEntry,
} from './ledger.js'

export type ReconciliationInput =
  | {
      accountMode: 'transactional'
      observedBalanceCentavos: number
      effectiveLedgerBalanceCentavos: number
    }
  | {
      accountMode: 'snapshot_only'
      observedBalanceCentavos: number
    }

export type ReconciliationAdjustment =
  | {
      status: 'ledger_adjustment'
      accountMode: 'transactional'
      observedBalanceCentavos: number
      effectiveLedgerBalanceCentavos: number
      adjustmentCentavos: number
      bridge: null | {
        type: 'income' | 'expense'
        amountCentavos: number
        reportingTreatment: 'exclude_from_cashflow'
        transactionKind: 'reconciliation_bridge'
      }
    }
  | {
      status: 'observed_balance'
      accountMode: 'snapshot_only'
      observedBalanceCentavos: number
      effectiveLedgerBalanceCentavos: null
      adjustmentCentavos: null
      bridge: null
    }

/** Reconcile a transactional ledger or record a snapshot-only observed balance. */
export function calculateReconciliationAdjustment(
  input: ReconciliationInput
): ReconciliationAdjustment {
  assertAccountMode(input.accountMode)
  assertCentavos(input.observedBalanceCentavos, 'observedBalanceCentavos')

  if (input.accountMode === 'snapshot_only') {
    return {
      status: 'observed_balance',
      accountMode: input.accountMode,
      observedBalanceCentavos: input.observedBalanceCentavos,
      effectiveLedgerBalanceCentavos: null,
      adjustmentCentavos: null,
      bridge: null,
    }
  }

  assertCentavos(input.effectiveLedgerBalanceCentavos, 'effectiveLedgerBalanceCentavos')
  const adjustmentCentavos = input.observedBalanceCentavos - input.effectiveLedgerBalanceCentavos
  if (!Number.isSafeInteger(adjustmentCentavos)) {
    throw new RangeError('reconciliation adjustment exceeds the safe integer range')
  }

  return {
    status: 'ledger_adjustment',
    accountMode: input.accountMode,
    observedBalanceCentavos: input.observedBalanceCentavos,
    effectiveLedgerBalanceCentavos: input.effectiveLedgerBalanceCentavos,
    adjustmentCentavos,
    bridge:
      adjustmentCentavos === 0
        ? null
        : {
            type: adjustmentCentavos > 0 ? 'income' : 'expense',
            amountCentavos: Math.abs(adjustmentCentavos),
            reportingTreatment: 'exclude_from_cashflow',
            transactionKind: 'reconciliation_bridge',
          },
  }
}

function assertAccountMode(value: unknown): asserts value is AccountMode {
  if (value !== 'transactional' && value !== 'snapshot_only') {
    throw new TypeError(`Unsupported account mode: ${String(value)}`)
  }
}

function assertCentavos(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${label} must be a safe integer`)
}

export type ValuationDeclaration = 'cash_plus_holdings' | 'portfolio_snapshot' | 'unresolved'

/** Explicit declarations always win; never infer ownership from a balance. */
export function accountValuationDeclaration(input: {
  type: string
  accountMode?: string | undefined
  valuationMode?: ValuationDeclaration | undefined
  creating?: boolean
}): ValuationDeclaration {
  if (input.valuationMode !== undefined) {
    if (!['cash_plus_holdings', 'portfolio_snapshot', 'unresolved'].includes(input.valuationMode)) {
      throw new Error('Invalid valuationMode.')
    }
    return input.valuationMode
  }
  if (input.creating && ['investment', 'crypto'].includes(input.type)) {
    throw new Error(
      'Portfolio accounts require an explicit valuationMode: cash_plus_holdings, portfolio_snapshot, or unresolved. Choose who owns the balance; do not infer from its amount.'
    )
  }
  if (input.accountMode === 'snapshot_only') return 'portfolio_snapshot'
  return ['investment', 'crypto'].includes(input.type) ? 'unresolved' : 'cash_plus_holdings'
}

export function safeMoney(value: number): number {
  if (!Number.isSafeInteger(value))
    throw new RangeError('Financial result exceeds safe integer centavos.')
  return value
}

/** Check both operands. A compensating delta must not disguise an unsafe starting balance. */
export function checkedBalanceAfterDelta(balance: number, delta: number): number {
  return safeMoney(safeMoney(balance) + safeMoney(delta))
}

/** Validate a bridge account even when an empty ledger or a zero adjustment has no legs. */
export function assertReconciliationLedgerAccount(account: LedgerAccountContext): void {
  try {
    const result = calculateSignedLedgerDeltas({
      type: 'income',
      amountCentavos: 0,
      currency: account.currency,
      account,
      status: 'posted',
      transactionKind: 'reconciliation_bridge',
    })
    if (result.status === 'rejected' || result.status === 'unresolved')
      throw new Error(result.reason)
  } catch (error) {
    const failure = new Error(
      `Account ${account.accountId} has invalid reconciliation ledger evidence: ${error instanceof Error ? error.message : String(error)}. Correct the account evidence through an audited workflow before retrying.`
    ) as Error & { cause?: unknown }
    failure.cause = error
    throw failure
  }
}

export function assertObservationDate(date: string, today: string): void {
  assertLedgerDate(date)
  if (date > today)
    throw new Error(
      'Observed date cannot be in the future. Observations are end-of-day, not intraday.'
    )
}

function assertLedgerDate(date: string): void {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  ) {
    throw new Error(`Invalid end-of-day ledger date: ${date}`)
  }
}

export type SnapshotBalanceEvidence = {
  latestReconciliationDate: string | null
  latestAuditedDate: string | null
  auditedBalanceOnDate: number | null
  balanceOnDate: number | null
}

export type SnapshotBalanceObservationPlan = {
  date: string
  observedBalance: number
  historical: boolean
  currentBalanceAfter: number
  historyChanged: boolean
  recordObservation: boolean
}

// Chart copies and history-only manual snapshots never order the current balance.
export const snapshotBalanceEvidenceQuery = `WITH audited_observations AS (
  SELECT rowid, CASE WHEN json_valid(after_json)
      THEN json_extract(after_json, '$.balanceObservation.date') END AS date,
    CASE WHEN json_valid(after_json)
      THEN json_extract(after_json, '$.balanceObservation.balanceCentavos') END AS balance
  FROM audit_log
  WHERE entity = 'account' AND entity_id = $1 AND action IN ('create', 'update')
)
SELECT
  (SELECT MAX(reconciliation_date) FROM account_reconciliations WHERE account_id = $2) AS latestReconciliationDate,
  (SELECT MAX(date) FROM audited_observations) AS latestAuditedDate,
  (SELECT balance FROM audited_observations WHERE date = $3 ORDER BY rowid DESC LIMIT 1) AS auditedBalanceOnDate,
  (SELECT balance FROM account_balance_history WHERE account_id = $4 AND date = $5) AS balanceOnDate`

export const upsertSnapshotBalanceQuery = `INSERT INTO account_balance_history (id, account_id, date, balance)
  VALUES ($1, $2, $3, $4)
  ON CONFLICT(account_id, date) DO UPDATE SET
    balance = excluded.balance,
    created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`

/** Older observations belong in history, not in the current balance. Same-day observations can revise it. */
export function planSnapshotBalanceObservation(
  date: string,
  storedBalance: number,
  observedBalance: number,
  evidence: SnapshotBalanceEvidence
): SnapshotBalanceObservationPlan {
  const historical =
    (evidence.latestReconciliationDate !== null && evidence.latestReconciliationDate > date) ||
    (evidence.latestAuditedDate !== null && evidence.latestAuditedDate > date)
  const currentBalanceAfter = historical ? storedBalance : observedBalance
  const historyChanged = evidence.balanceOnDate !== observedBalance
  return {
    date,
    observedBalance,
    historical,
    currentBalanceAfter,
    historyChanged,
    recordObservation:
      historyChanged ||
      currentBalanceAfter !== storedBalance ||
      evidence.auditedBalanceOnDate !== observedBalance,
  }
}

export interface DatedLedgerRow {
  id: string
  date: string
  type: LedgerEntry['type']
  amount: number
  currency: string
  account_id: string
  transfer_to_account_id: string | null
  matched_transaction_id: string | null
  status: string | null
  ledger_treatment: LedgerEntry['ledgerTreatment']
  transaction_kind: LedgerEntry['transactionKind']
  reporting_treatment: string | null
  is_archived: 0 | 1 | null
  source_account_id: string | null
  source_currency: string | null
  source_account_mode: LedgerEntry['account']['accountMode'] | null
  destination_account_id: string | null
  destination_currency: string | null
  destination_account_mode: LedgerEntry['account']['accountMode'] | null
}

/** Query ALL relevant rows, including archived mirrors and reverse links. Never prefilter dates. */
export const datedLedgerQuery = `SELECT t.*,
 source.id AS source_account_id, source.currency AS source_currency,
 source.account_mode AS source_account_mode,
 destination.id AS destination_account_id, destination.currency AS destination_currency,
 destination.account_mode AS destination_account_mode
 FROM transactions t
 LEFT JOIN accounts source ON source.id = t.account_id
 LEFT JOIN accounts destination ON destination.id = t.transfer_to_account_id
 WHERE t.account_id = ? OR t.transfer_to_account_id = ?
 OR t.id IN (SELECT matched_transaction_id FROM transactions WHERE account_id = ? OR transfer_to_account_id = ?)
 OR t.matched_transaction_id IN (SELECT id FROM transactions WHERE account_id = ? OR transfer_to_account_id = ?)
 ORDER BY t.id`

function validatePair(source: DatedLedgerRow, mirror: DatedLedgerRow | undefined): void {
  const posted = (r: DatedLedgerRow) => r.status === 'posted' || r.status === 'cleared'
  const currency = (value: string | null) => value?.trim().toUpperCase()
  if (
    !mirror ||
    mirror.id === source.id ||
    source.matched_transaction_id !== mirror.id ||
    mirror.matched_transaction_id !== source.id ||
    source.type !== 'transfer' ||
    source.transaction_kind !== 'standard' ||
    source.is_archived !== 0 ||
    mirror.type !== 'income' ||
    mirror.transaction_kind !== 'archived_transfer_mirror' ||
    mirror.is_archived !== 1 ||
    source.transfer_to_account_id !== mirror.account_id ||
    source.destination_account_id !== mirror.account_id ||
    source.account_id === mirror.account_id ||
    mirror.transfer_to_account_id !== null ||
    source.ledger_treatment !== 'normal' ||
    mirror.ledger_treatment !== 'normal' ||
    source.reporting_treatment !== 'exclude_from_cashflow' ||
    mirror.reporting_treatment !== 'exclude_from_cashflow' ||
    !posted(source) ||
    !posted(mirror) ||
    source.amount <= 0 ||
    !Number.isSafeInteger(source.amount) ||
    source.amount !== mirror.amount ||
    currency(source.currency) !== currency(mirror.currency) ||
    currency(source.currency) !== currency(source.source_currency) ||
    currency(mirror.currency) !== currency(mirror.source_currency) ||
    currency(source.destination_currency) !== currency(mirror.currency) ||
    source.source_account_id !== source.account_id ||
    mirror.source_account_id !== mirror.account_id ||
    (source.source_account_mode ?? 'transactional') !== 'transactional' ||
    (mirror.source_account_mode ?? 'transactional') !== 'transactional' ||
    (source.destination_account_mode ?? 'transactional') !== 'transactional'
  ) {
    throw new Error(
      `Broken or ambiguous matched transfer ${source.id}; repair the pair explicitly before reconciliation.`
    )
  }
  assertLedgerDate(source.date)
  assertLedgerDate(mirror.date)
}

export function projectDatedLedger(
  rows: readonly DatedLedgerRow[],
  accountId: string,
  asOf?: string
): number {
  if (asOf !== undefined) assertLedgerDate(asOf)
  const byId = new Map(rows.map((row) => [row.id, row]))
  if (byId.size !== rows.length) throw new Error('Duplicate projection row IDs.')
  let balance = 0
  for (const row of rows) {
    assertLedgerDate(row.date)
    if (!row.source_account_id || !row.source_currency)
      throw new Error(`Missing account for ${row.id}.`)
    const result = signedLedgerDeltaForAccount(
      {
        type: row.type,
        amountCentavos: row.amount,
        currency: row.currency,
        account: {
          accountId: row.source_account_id,
          currency: row.source_currency,
          accountMode: row.source_account_mode ?? 'transactional',
        },
        transferToAccount:
          row.destination_account_id && row.destination_currency
            ? {
                accountId: row.destination_account_id,
                currency: row.destination_currency,
                accountMode: row.destination_account_mode ?? 'transactional',
              }
            : null,
        status: row.status,
        ledgerTreatment: row.ledger_treatment ?? null,
        transactionKind: row.transaction_kind ?? null,
        isArchived: row.is_archived,
      },
      accountId
    )
    if (result.status === 'rejected' || result.status === 'unresolved')
      throw new Error(`Invalid ledger row ${row.id}: ${result.reason}`)
    if (row.matched_transaction_id || row.transaction_kind === 'archived_transfer_mirror') {
      const source =
        row.transaction_kind === 'archived_transfer_mirror'
          ? byId.get(row.matched_transaction_id ?? '')
          : row
      if (!source) throw new Error(`Missing matched source for ${row.id}.`)
      const mirror = byId.get(source.matched_transaction_id ?? '')
      validatePair(source, mirror)
      if (row !== source) continue
      if (source.account_id === accountId && (!asOf || source.date <= asOf))
        balance = safeMoney(balance - source.amount)
      if (mirror!.account_id === accountId && (!asOf || mirror!.date <= asOf))
        balance = safeMoney(balance + source.amount)
      continue
    }
    if (result.status === 'applied' && (!asOf || row.date <= asOf))
      balance = safeMoney(balance + result.deltaCentavos)
  }
  return balance
}

export function planDatedReconciliation(input: {
  rows: readonly DatedLedgerRow[]
  accountId: string
  date: string
  today: string
  observedBalance: number
  storedBalance: number
  laterAnchorDates: readonly string[]
}) {
  assertObservationDate(input.date, input.today)
  const asOfLedger = projectDatedLedger(input.rows, input.accountId, input.date)
  const currentLedger = projectDatedLedger(input.rows, input.accountId)
  const adjustment = safeMoney(safeMoney(input.observedBalance) - asOfLedger)
  if (adjustment !== 0 && input.laterAnchorDates.some((date) => date > input.date)) {
    throw new Error(
      'Nonzero backdated reconciliation crosses a later anchor. Use reviewed bridge supersession instead.'
    )
  }
  const currentBalanceAfter = safeMoney(currentLedger + adjustment)
  return {
    asOfLedger,
    currentLedger,
    adjustment,
    currentBalanceAfter,
    storedVsLedgerDiscrepancy: safeMoney(input.storedBalance - currentLedger),
    storedBalanceEffect: safeMoney(currentBalanceAfter - input.storedBalance),
    laterActivityRetained: safeMoney(currentLedger - asOfLedger),
  }
}

export interface ReconciliationSelectionRow extends DatedLedgerRow {
  description?: string
  finalization_id: string | null
  reconciliation_id: string | null
  import_source: string | null
  staging_batch_id: string | null
}

export interface SourceCoverageEvidence {
  id: string
  account_id: string
  source_namespace: string
  period_start: string
  period_end: string
  status: 'verified' | 'provisional' | 'gap'
  zero_rows: number
  document_ref: string | null
  source: string | null
  note: string | null
}

export interface ReconciliationObservation {
  id: string
  account_id: string
  reconciliation_date: string
  actual_balance: number
  adjustment_amount: number
  adjustment_transaction_id: string | null
}

/** Deterministically materialize and validate exact staged membership. */
export function selectStagedReconciliationRows(input: {
  rows: readonly ReconciliationSelectionRow[]
  accountId: string
  accountCurrency: string
  accountMode: string
  transactionIds?: readonly string[]
  stagingBatchId?: string
  allowPending?: boolean
}): ReconciliationSelectionRow[] {
  if (input.accountMode !== 'transactional')
    throw new Error('Staged finalization requires a transactional account.')
  assertReconciliationLedgerAccount({
    accountId: input.accountId,
    currency: input.accountCurrency,
    accountMode: input.accountMode,
  })
  if (!input.transactionIds?.length && !input.stagingBatchId)
    throw new Error('Provide exact transactionIds or stagingBatchId.')
  if (input.transactionIds && new Set(input.transactionIds).size !== input.transactionIds.length)
    throw new Error('Duplicate selected IDs.')

  const allowPending = input.allowPending ?? false
  const byId = new Map(input.rows.map((row) => [row.id, row]))
  const selected = input.transactionIds
    ? input.transactionIds.map((id) => {
        const row = byId.get(id)
        if (!row) throw new Error(`Selected row ${id} not found in account scope.`)
        return row
      })
    : input.rows.filter(
        (row) =>
          row.account_id === input.accountId &&
          row.staging_batch_id === input.stagingBatchId &&
          row.ledger_treatment === 'staged_no_balance_impact' &&
          row.is_archived === 0 &&
          (allowPending
            ? row.status === 'pending'
            : row.status === 'posted' || row.status === 'cleared')
      )
  if (!selected.length)
    throw new Error(
      'No eligible staged rows; pending holds require settle-staged-transactions first.'
    )

  for (const row of selected) {
    if (
      row.account_id !== input.accountId ||
      row.is_archived !== 0 ||
      row.transaction_kind !== 'standard' ||
      row.matched_transaction_id ||
      row.reconciliation_id ||
      row.finalization_id ||
      row.transfer_to_account_id ||
      (row.type !== 'income' && row.type !== 'expense') ||
      row.ledger_treatment !== 'staged_no_balance_impact' ||
      row.currency?.trim().toUpperCase() !== input.accountCurrency.trim().toUpperCase() ||
      !Number.isSafeInteger(row.amount) ||
      row.amount <= 0 ||
      (input.stagingBatchId && row.staging_batch_id !== input.stagingBatchId) ||
      (allowPending
        ? row.status !== 'pending'
        : row.status !== 'posted' && row.status !== 'cleared')
    )
      throw new Error(
        `Row ${row.id} is not an eligible ${allowPending ? 'pending' : 'posted/cleared'} ordinary staged selection. Already-finalized, matched and technical rows reject.`
      )
    const ledger = calculateSignedLedgerDeltas({
      type: row.type,
      amountCentavos: row.amount,
      currency: row.currency,
      account: {
        accountId: input.accountId,
        currency: input.accountCurrency,
        accountMode: 'transactional',
      },
      status: row.status,
      ledgerTreatment: row.ledger_treatment,
      transactionKind: row.transaction_kind,
      isArchived: row.is_archived,
    })
    if (ledger.status === 'rejected' || ledger.status === 'unresolved')
      throw new Error(
        `Invalid ledger row ${row.id}: ${ledger.reason}. Use an audited financial correction before settling or finalizing it.`
      )
  }
  return [...selected].sort((a, b) => a.id.localeCompare(b.id))
}

/** Validate independent printed-period evidence; row extrema are never coverage proof. */
export function selectReconciliationCoverage(input: {
  coverage: readonly SourceCoverageEvidence[]
  coverageIds?: readonly string[]
  accountId: string
  rows: readonly ReconciliationSelectionRow[]
  boundary: string
  verifiedOnly?: boolean
  acknowledgeProvisional?: boolean
  provisionalProvenance?: string
}): SourceCoverageEvidence[] {
  if (!input.coverageIds?.length || new Set(input.coverageIds).size !== input.coverageIds.length)
    throw new Error(
      'Provide unique coverageIds from set-source-coverage. Record actual printed periods, or provisional evidence with explicit acknowledgment and provenance.'
    )
  const byId = new Map(input.coverage.map((row) => [row.id, row]))
  const evidence = input.coverageIds.map((id) => {
    const row = byId.get(id)
    if (!row || row.account_id !== input.accountId || row.status === 'gap')
      throw new Error(`Coverage ${id} is missing, a gap, or belongs to another account.`)
    if (
      row.status === 'provisional' &&
      (input.verifiedOnly || !input.acknowledgeProvisional || !input.provisionalProvenance?.trim())
    )
      throw new Error(
        'Provisional evidence requires acknowledgeProvisional=true and provisionalProvenance; supersession requires verified evidence.'
      )
    return row
  })
  for (const row of input.rows) {
    if (
      row.date > input.boundary ||
      !evidence.some(
        (coverage) =>
          coverage.zero_rows === 0 &&
          coverage.source_namespace === row.import_source &&
          coverage.period_start <= row.date &&
          row.date <= coverage.period_end
      )
    )
      throw new Error(
        `Row ${row.id} lacks matching case-sensitive source/printed-period coverage or crosses the observation boundary.`
      )
  }
  return evidence
}

function nextDate(date: string): string {
  assertLedgerDate(date)
  const next = new Date(`${date}T00:00:00.000Z`)
  next.setUTCDate(next.getUTCDate() + 1)
  return next.toISOString().slice(0, 10)
}

export function assertReconciliationPeriodCovered(
  evidence: readonly SourceCoverageEvidence[],
  rows: readonly ReconciliationSelectionRow[],
  start: string,
  end: string
): void {
  assertLedgerDate(start)
  assertLedgerDate(end)
  for (const source of new Set(rows.map((row) => row.import_source))) {
    const periods = evidence
      .filter((coverage) => coverage.source_namespace === source)
      .sort((a, b) => a.period_start.localeCompare(b.period_start))
    let next = start
    for (const period of periods) {
      if (period.period_start > next) break
      if (period.period_end >= end) {
        next = ''
        break
      }
      if (period.period_end >= next) next = nextDate(period.period_end)
    }
    if (next)
      throw new Error(
        `Source ${source} lacks independent coverage for the full declared period. Record the missing printed period, or provide explicitly acknowledged provisional evidence.`
      )
  }
}

function activateSelectedRows(
  rows: readonly ReconciliationSelectionRow[],
  selectedRows: readonly ReconciliationSelectionRow[],
  archivedBridgeId?: string
) {
  const ids = new Set(selectedRows.map((row) => row.id))
  return rows.map((row) => {
    if (ids.has(row.id)) return { ...row, ledger_treatment: 'normal' as const }
    if (row.id === archivedBridgeId) return { ...row, is_archived: 1 as const }
    return row
  })
}

function earliestChangedDate(boundary: string, rows: readonly ReconciliationSelectionRow[]) {
  return rows.reduce((date, row) => (row.date < date ? row.date : date), boundary)
}

function assertAnchorUnchanged(
  activatedRows: readonly DatedLedgerRow[],
  accountId: string,
  date: string,
  effectiveBefore: number,
  bridgeDeltaByDate: number
) {
  const effectiveAfter = safeMoney(
    projectDatedLedger(activatedRows, accountId, date) + bridgeDeltaByDate
  )
  if (effectiveAfter !== effectiveBefore)
    throw new Error(`Cannot change the reconciled balance at the existing anchor on ${date}.`)
}

export function planStatementFinalization(input: {
  rows: readonly ReconciliationSelectionRow[]
  selectedRows: readonly ReconciliationSelectionRow[]
  accountId: string
  accountBalance: number
  date: string
  today: string
  observedBalance: number
  laterAnchorDates: readonly string[]
}) {
  const effectiveRows = activateSelectedRows(input.rows, input.selectedRows)
  const plan = planDatedReconciliation({
    rows: effectiveRows,
    accountId: input.accountId,
    date: input.date,
    today: input.today,
    observedBalance: input.observedBalance,
    storedBalance: input.accountBalance,
    // The intermediate ledger is not the proposed result: the bridge can offset activation.
    laterAnchorDates: [],
  })
  const currentLedgerBefore = projectDatedLedger(input.rows, input.accountId)
  const asOfLedgerBefore = projectDatedLedger(input.rows, input.accountId, input.date)
  const totalEffectiveLedgerChange = safeMoney(plan.currentBalanceAfter - currentLedgerBefore)
  const firstChangedDate = earliestChangedDate(input.date, input.selectedRows)
  for (const date of new Set(input.laterAnchorDates)) {
    if (date < firstChangedDate) continue
    assertAnchorUnchanged(
      effectiveRows,
      input.accountId,
      date,
      date === input.date
        ? asOfLedgerBefore
        : projectDatedLedger(input.rows, input.accountId, date),
      date >= input.date ? plan.adjustment : 0
    )
  }
  return {
    ...plan,
    asOfLedgerBefore,
    currentLedgerBefore,
    asOfLedgerAfterSelection: plan.asOfLedger,
    currentLedgerAfterSelection: plan.currentLedger,
    stagedBalanceEffect: safeMoney(plan.currentLedger - currentLedgerBefore),
    totalEffectiveLedgerChange,
  }
}

export function planReconciliationBridgeSupersession(input: {
  rows: readonly ReconciliationSelectionRow[]
  selectedRows: readonly ReconciliationSelectionRow[]
  accountId: string
  accountBalance: number
  original: ReconciliationObservation
  bridge: ReconciliationSelectionRow
  observations: readonly ReconciliationObservation[]
}) {
  const { original, bridge } = input
  if (
    original.account_id !== input.accountId ||
    bridge.account_id !== input.accountId ||
    original.adjustment_transaction_id !== bridge.id ||
    bridge.reconciliation_id !== original.id ||
    bridge.transaction_kind !== 'reconciliation_bridge' ||
    bridge.is_archived !== 0 ||
    bridge.ledger_treatment !== 'normal' ||
    bridge.reporting_treatment !== 'exclude_from_cashflow' ||
    (bridge.status !== 'posted' && bridge.status !== 'cleared') ||
    (bridge.type !== 'income' && bridge.type !== 'expense') ||
    bridge.transfer_to_account_id ||
    bridge.matched_transaction_id ||
    bridge.finalization_id ||
    bridge.date !== original.reconciliation_date ||
    !Number.isSafeInteger(bridge.amount) ||
    bridge.amount <= 0
  )
    throw new Error('Original bridge/observation references or immutable shape are invalid.')

  const originalSignedBridge = bridge.type === 'income' ? bridge.amount : -bridge.amount
  if (originalSignedBridge !== original.adjustment_amount)
    throw new Error('Original bridge amount disagrees with observation.')
  const replacementEffect = input.selectedRows.reduce(
    (sum, row) => safeMoney(sum + (row.type === 'income' ? row.amount : -row.amount)),
    0
  )
  const successorSignedBridge = safeMoney(originalSignedBridge - replacementEffect)
  if (safeMoney(safeMoney(replacementEffect + successorSignedBridge) - originalSignedBridge) !== 0)
    throw new Error('Supersession conservation failed.')
  const currentEffective = projectDatedLedger(input.rows, input.accountId)
  const firstChangedDate = earliestChangedDate(original.reconciliation_date, input.selectedRows)
  const activatedRows = activateSelectedRows(input.rows, input.selectedRows, bridge.id)
  // Keep the receipt name, but include every potentially affected anchor in the postcondition.
  const laterAnchors = input.observations
    .filter((row) => row.reconciliation_date >= firstChangedDate)
    .map((row) => {
      const effectiveBalance = projectDatedLedger(
        input.rows,
        input.accountId,
        row.reconciliation_date
      )
      assertAnchorUnchanged(
        activatedRows,
        input.accountId,
        row.reconciliation_date,
        effectiveBalance,
        row.reconciliation_date >= original.reconciliation_date ? successorSignedBridge : 0
      )
      return {
        id: row.id,
        date: row.reconciliation_date,
        actualBalance: row.actual_balance,
        effectiveBalance,
        discrepancy: safeMoney(row.actual_balance - effectiveBalance),
      }
    })
  return {
    boundary: original.reconciliation_date,
    originalSignedBridge,
    replacementEffect,
    successorSignedBridge,
    laterAnchors,
    currentStored: input.accountBalance,
    currentEffective,
    storedDiscrepancy: safeMoney(input.accountBalance - currentEffective),
  }
}

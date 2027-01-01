import {
  checkedBalanceAfterDelta,
  archivedBalanceMutationRefusal,
  recurringRuleRefusal,
  RECORDED_RECURRING_OCCURRENCES_SQL,
} from '@shikin/finance-core'
import { readRecurringRule } from '../transaction-mutations.js'
import {
  z,
  query,
  execute,
  transaction,
  fromCentavos,
  dayjs,
  boundedIdentifier,
  boundedText,
  isoDateTimeWithOffset,
  resolveAccountId,
  writeAuditLog,
  type ToolDefinition,
} from './shared.js'
import {
  type AuditLogRow,
  type UndoSupportedEntity,
  type UndoSupportedAction,
  failure,
  parseAuditJson,
  formatAuditRow,
} from '../audit-read.js'
import {
  transactionSnapshotFromAudit,
  splitSnapshotsFromAudit,
  undoRecreateConflict,
  protectedUndoSemanticsFailure,
  transactionSnapshotPublic,
  transactionBalanceImpacts,
  insertUndoTransaction,
  insertUndoSplits,
  updateUndoTransaction,
  deleteUndoTransaction,
  assertCurrentTransactionUndoState,
  type UndoSplitSnapshot,
  type UndoTransactionSnapshot,
} from '../transaction-audit.js'
import {
  statementSnapshotFromAudit,
  statementUndoTargetFailure,
  statementSnapshotPublic,
  insertUndoStatement,
  updateUndoStatement,
  deleteUndoStatement,
  assertCurrentStatementUndoState,
} from '../statement-audit.js'

type UndoAccountBalance = { name: string | null; balance: number | null; isArchived: boolean }

type UndoPlan = {
  entityId: string
  action: UndoSupportedAction
  inverseAction: 'create' | 'update' | 'delete'
  beforeUndo: unknown
  balanceImpact: ReturnType<typeof formatUndoBalanceImpact>
} & (
  | {
      entity: 'transaction'
      afterUndo: (UndoTransactionSnapshot & { amount: number; splits?: UndoSplitSnapshot[] }) | null
    }
  | { entity: 'credit_card_statement'; afterUndo: unknown }
)

function supportedAuditAction(value: string): value is UndoSupportedAction {
  return value === 'create' || value === 'update' || value === 'delete'
}

function supportedAuditEntity(value: string): value is UndoSupportedEntity {
  return value === 'transaction' || value === 'credit_card_statement'
}

function addUndoImpact(target: Map<string, number>, source: Map<string, number>, multiplier = 1) {
  for (const [accountId, amount] of source) {
    const next = (target.get(accountId) ?? 0) + amount * multiplier
    if (next === 0) target.delete(accountId)
    else target.set(accountId, next)
  }
}

function readUndoAccountBalances(accountIds: string[]) {
  if (accountIds.length === 0) return new Map<string, UndoAccountBalance>()
  const placeholders = accountIds.map((_, index) => `$${index + 1}`).join(', ')
  const rows = query<{
    id: string
    name: string | null
    balance: number | null
    is_archived: number
  }>(
    `SELECT id, name, balance, is_archived FROM accounts WHERE id IN (${placeholders})`,
    accountIds
  )
  return new Map(
    rows.map(({ id, name, balance, is_archived }) => [
      id,
      { name, balance, isArchived: is_archived === 1 },
    ])
  )
}

function formatUndoBalanceImpact(
  deltas: Map<string, number>,
  balances: ReadonlyMap<string, UndoAccountBalance>
) {
  const sorted = [...deltas.entries()].sort(([a], [b]) => a.localeCompare(b))
  const accounts = sorted.map(([accountId, deltaCentavos]) => {
    const account = balances.get(accountId)
    const previousBalanceCentavos = account?.balance ?? null
    const newBalanceCentavos =
      previousBalanceCentavos === null
        ? null
        : checkedBalanceAfterDelta(previousBalanceCentavos, deltaCentavos)
    return {
      accountId,
      accountName: account?.name ?? null,
      previousBalance:
        previousBalanceCentavos === null ? null : fromCentavos(previousBalanceCentavos),
      newBalance: newBalanceCentavos === null ? null : fromCentavos(newBalanceCentavos),
      delta: fromCentavos(deltaCentavos),
      previousBalanceCentavos,
      newBalanceCentavos,
      deltaCentavos,
    }
  })

  return { affectsBalances: accounts.length > 0, accounts, deltas: accounts }
}

function undoGuidance(entry: AuditLogRow) {
  if (entry.entity === 'transaction' && entry.action === 'correct-metadata')
    return 'Use correct-transaction-metadata to set the intended values.'
  if (entry.entity === 'budget') {
    if (entry.action === 'delete')
      return 'A deleted budget and its history cannot be restored by undo. Create a new budget if needed.'
    return 'Use upsert-budget to set the intended budget values.'
  }
  if (entry.action === 'undo')
    return 'Undo does not support redo. Review the item and edit it directly.'
  return 'Review this change with audit-show and correct the item directly.'
}

// Older writers could trim the audit key while leaving the snapshot untouched.
// An update also needs both versions to refer to the same stored row.
function matchesUndoTarget(entry: AuditLogRow, sourceId: string, beforeId?: string) {
  return (
    (entry.entity_id === null || entry.entity_id === sourceId) &&
    (entry.action !== 'update' || beforeId === sourceId)
  )
}

function buildUndoPlan(entry: AuditLogRow): UndoPlan | ReturnType<typeof failure> {
  if (!supportedAuditEntity(entry.entity) || !supportedAuditAction(entry.action)) {
    return failure(
      'unsupported_undo_target',
      `Audit entry ${entry.id} (${entry.entity}/${entry.action}) cannot be undone. Nothing changed. ${undoGuidance(entry)}`,
      {
        auditEntry: {
          id: entry.id,
          entity: entry.entity,
          entityId: entry.entity_id,
          action: entry.action,
        },
      }
    )
  }
  const protectedSemanticsFailure = protectedUndoSemanticsFailure(entry)
  if (protectedSemanticsFailure) return protectedSemanticsFailure

  const before = parseAuditJson(entry.before_json)
  const after = parseAuditJson(entry.after_json)
  const inverseAction =
    entry.action === 'create' ? 'delete' : entry.action === 'delete' ? 'create' : 'update'

  if (entry.entity === 'transaction') {
    const beforeTx = transactionSnapshotFromAudit(before)
    const afterTx = transactionSnapshotFromAudit(after)
    const sourceTx = entry.action === 'delete' ? beforeTx : afterTx
    if (!sourceTx || !matchesUndoTarget(entry, sourceTx.id, beforeTx?.id)) {
      return failure(
        'unsupported_undo_snapshot',
        `Audit entry ${entry.id} does not contain the transaction snapshot required for undo.`
      )
    }

    const exists = query<{ id: string; is_recurring: number }>(
      'SELECT id, is_recurring FROM transactions WHERE id = $1 LIMIT 1',
      [sourceTx.id]
    )[0]
    if (entry.action === 'delete' && exists) {
      return failure(
        'undo_conflict_transaction_exists',
        `Transaction ${sourceTx.id} already exists; undoing delete audit ${entry.id} would overwrite data.`
      )
    }
    if (entry.action !== 'delete' && !exists) {
      return failure(
        'undo_conflict_transaction_missing',
        `Transaction ${sourceTx.id} no longer exists; audit ${entry.id} cannot be undone safely.`
      )
    }

    // A detached rule can change accounts or direction before undo restores its link.
    if (entry.action !== 'create' && beforeTx?.recurringRuleId) {
      const conflict = recurringRuleRefusal(
        { account_id: beforeTx.accountId, type: beforeTx.type, currency: beforeTx.currency },
        beforeTx.recurringRuleId,
        readRecurringRule(beforeTx.recurringRuleId)
      )
      if (conflict) return failure('undo_restore_conflict', conflict.message)

      // Older deletion audits omit the generation flag. Only an explicitly manual
      // deletion is safe to restore alongside a generated occurrence.
      const returnsToSchedule =
        entry.action === 'delete'
          ? beforeTx.isRecurring !== false
          : exists?.is_recurring === 1 &&
            (beforeTx.date !== afterTx?.date ||
              beforeTx.recurringRuleId !== afterTx?.recurringRuleId)
      if (returnsToSchedule) {
        const [replacement] = query(
          `${RECORDED_RECURRING_OCCURRENCES_SQL} AND is_recurring = 1 AND id <> $3 LIMIT 1`,
          [beforeTx.recurringRuleId, beforeTx.date, beforeTx.id]
        )
        if (replacement)
          return failure(
            'undo_restore_conflict',
            `Recurring rule ${beforeTx.recurringRuleId} already has a generated transaction for ${beforeTx.date}. Nothing was restored.`
          )
      }
    }

    // A delete audit may carry the split parts it removed; they come back with the row or not at all.
    let restoredSplits: UndoSplitSnapshot[] | null = null
    if (entry.action === 'delete') {
      try {
        restoredSplits = splitSnapshotsFromAudit(before, sourceTx.id)
      } catch (error) {
        return failure(
          'unsupported_undo_snapshot',
          `Audit entry ${entry.id}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
      const conflict = undoRecreateConflict(sourceTx, restoredSplits)
      if (conflict) return failure('undo_restore_conflict', conflict)
    }

    const deltas = new Map<string, number>()
    if (entry.action === 'create' && afterTx)
      addUndoImpact(deltas, transactionBalanceImpacts(afterTx), -1)
    if (entry.action === 'delete' && beforeTx)
      addUndoImpact(deltas, transactionBalanceImpacts(beforeTx), 1)
    if (entry.action === 'update' && beforeTx && afterTx) {
      addUndoImpact(deltas, transactionBalanceImpacts(beforeTx), 1)
      addUndoImpact(deltas, transactionBalanceImpacts(afterTx), -1)
    }
    const balances = readUndoAccountBalances([...deltas.keys()])
    const archivedMutationFailure = archivedBalanceMutationRefusal(deltas, balances)
    if (archivedMutationFailure) return archivedMutationFailure

    return {
      entity: 'transaction',
      entityId: sourceTx.id,
      action: entry.action,
      inverseAction,
      beforeUndo: entry.action === 'delete' ? null : transactionSnapshotPublic(afterTx!),
      afterUndo:
        entry.action === 'create'
          ? null
          : {
              ...transactionSnapshotPublic(beforeTx!),
              ...(restoredSplits ? { splits: restoredSplits } : {}),
            },
      balanceImpact: formatUndoBalanceImpact(deltas, balances),
    }
  }

  const beforeStatement = statementSnapshotFromAudit(before)
  const afterStatement = statementSnapshotFromAudit(after)
  const sourceStatement = entry.action === 'delete' ? beforeStatement : afterStatement
  if (!sourceStatement || !matchesUndoTarget(entry, sourceStatement.id, beforeStatement?.id)) {
    return failure(
      'unsupported_undo_snapshot',
      `Audit entry ${entry.id} does not contain the credit-card statement snapshot required for undo.`
    )
  }
  const exists = query<{ id: string }>(
    'SELECT id FROM credit_card_statements WHERE id = $1 LIMIT 1',
    [sourceStatement.id]
  )[0]
  if (entry.action === 'delete' && exists) {
    return failure(
      'undo_conflict_statement_exists',
      `Credit-card statement ${sourceStatement.id} already exists; undoing delete audit ${entry.id} would overwrite data.`
    )
  }
  if (entry.action !== 'delete' && !exists) {
    return failure(
      'undo_conflict_statement_missing',
      `Credit-card statement ${sourceStatement.id} no longer exists; audit ${entry.id} cannot be undone safely.`
    )
  }
  if (entry.action !== 'create' && beforeStatement) {
    const targetFailure = statementUndoTargetFailure(beforeStatement)
    if (targetFailure) return targetFailure
  }

  return {
    entity: 'credit_card_statement',
    entityId: sourceStatement.id,
    action: entry.action,
    inverseAction,
    beforeUndo: entry.action === 'delete' ? null : statementSnapshotPublic(afterStatement!),
    afterUndo: entry.action === 'create' ? null : statementSnapshotPublic(beforeStatement!),
    balanceImpact: { affectsBalances: false, accounts: [], deltas: [] },
  }
}

function dependentAuditRows(entry: AuditLogRow, limit = 5) {
  if (!entry.entity_id) return []
  return query<AuditLogRow>(
    `SELECT id, entity, entity_id, action, before_json, after_json, source, note, created_at
     FROM audit_log
     WHERE entity = $1 AND entity_id = $2 AND rowid > (SELECT rowid FROM audit_log WHERE id = $3)
     ORDER BY rowid DESC
     LIMIT $4`,
    [entry.entity, entry.entity_id, entry.id, limit]
  )
}

type UndoSelection = {
  auditId?: string
  transactionId?: string
  statementId?: string
  last?: boolean
  source?: string
  since?: string
  command?: string
  account?: string
}

function findUndoAuditEntry(
  input: UndoSelection,
  expectedId = input.last ? input.auditId : undefined
) {
  // With last, auditId pins the preview; filtering by it would hide a newer match.
  const exactId = input.last ? undefined : input.auditId
  const targetCount = [exactId, input.transactionId, input.statementId].filter(Boolean).length
  if (targetCount > 1) {
    return failure(
      'undo_target_conflict',
      'Use only one of auditId, transactionId, or statementId for undo target selection.'
    )
  }
  if (!input.auditId && !input.transactionId && !input.statementId && !input.last) {
    return failure(
      'undo_target_required',
      'Provide auditId, transactionId, statementId, or last=true to choose what to undo.'
    )
  }

  const filters: string[] = []
  const params: unknown[] = []
  const addFilter = (sql: string, value: unknown) => {
    params.push(value)
    filters.push(sql.replace('?', `$${params.length}`))
  }
  if (exactId) addFilter('id = ?', exactId)
  if (input.transactionId) {
    addFilter('entity = ?', 'transaction')
    addFilter('entity_id = ?', input.transactionId)
  }
  if (input.statementId) {
    addFilter('entity = ?', 'credit_card_statement')
    addFilter('entity_id = ?', input.statementId)
  }
  if (input.source) addFilter('source = ?', input.source)
  if (input.since) addFilter('created_at >= ?', input.since)
  if (input.command) addFilter('action = ?', input.command)
  if (input.account) {
    const resolved = resolveAccountId(undefined, input.account)
    if (!resolved.success) return resolved
    filters.push("entity IN ('transaction', 'credit_card_statement')")
    // Corrections store raw rows, transfer mirrors flat public rows, and undo its own envelope.
    const paths = [
      'transaction.accountId',
      'transaction.transferToAccountId',
      'transaction.account_id',
      'transaction.transfer_to_account_id',
      'accountId',
      'transferToAccountId',
      'account_id',
      'transfer_to_account_id',
      'statement.accountId',
      'statement.account_id',
    ]
    const snapshotAccounts = ['before', 'after'].flatMap((side) =>
      [...paths, `${side}Undo.accountId`, `${side}Undo.transferToAccountId`].map(
        (path) =>
          `CASE WHEN json_valid(${side}_json) THEN json_extract(${side}_json, '$.${path}') END`
      )
    )
    addFilter(`? IN (${snapshotAccounts.join(', ')})`, resolved.id)
  }

  // Match dependentAuditRows: clocks can run backward and same-millisecond ULIDs are unordered.
  params.push(1)
  const [row] = query<AuditLogRow>(
    `SELECT id, entity, entity_id, action, before_json, after_json, source, note, created_at
     FROM audit_log
     ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
     ORDER BY rowid DESC
     LIMIT $${params.length}`,
    params
  )
  if (expectedId && row?.id !== expectedId) {
    return failure(
      'undo_target_stale',
      `Audit entry ${expectedId} is no longer the latest match. Preview again; nothing changed.`
    )
  }
  if (!row) {
    return failure('undo_target_not_found', 'No audit entry matched the requested filters.')
  }
  return { success: true as const, entry: row }
}

function applyUndoBalanceDeltas(balanceImpact: UndoPlan['balanceImpact']) {
  for (const account of balanceImpact.accounts) {
    if (account.deltaCentavos === 0) continue
    execute(
      "UPDATE accounts SET balance = balance + $1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = $2",
      [account.deltaCentavos, account.accountId]
    )
  }
}

function applyUndoPlan(
  previewEntry: AuditLogRow,
  selection: UndoSelection,
  note: string | undefined,
  allowDependentWrites: boolean
) {
  return transaction(() => {
    const found = findUndoAuditEntry(selection, previewEntry.id)
    if (!found.success) return found
    const entry = found.entry
    if (
      entry.entity !== previewEntry.entity ||
      entry.entity_id !== previewEntry.entity_id ||
      entry.action !== previewEntry.action ||
      entry.before_json !== previewEntry.before_json ||
      entry.after_json !== previewEntry.after_json
    ) {
      throw new Error(`Audit entry ${previewEntry.id} changed; refresh the undo preview.`)
    }
    const plan = buildUndoPlan(entry)
    if ('success' in plan) throw new Error(plan.message)
    const currentDependentWrites = dependentAuditRows(entry)
    if (currentDependentWrites.length > 0 && !allowDependentWrites) {
      throw new Error(
        `Audit entry ${entry.id} now has later dependent writes; refresh the preview.`
      )
    }
    if (plan.entity === 'transaction') assertCurrentTransactionUndoState(entry, plan)
    else assertCurrentStatementUndoState(entry, plan)

    if (plan.entity === 'transaction') {
      if (plan.inverseAction === 'delete') deleteUndoTransaction(plan.entityId)
      if (plan.inverseAction === 'update') {
        const tx = transactionSnapshotFromAudit(parseAuditJson(entry.before_json))
        if (!tx) throw new Error(`Audit entry ${entry.id} has no transaction snapshot to restore.`)
        updateUndoTransaction(tx)
      }
      if (plan.inverseAction === 'create') {
        const tx = transactionSnapshotFromAudit(parseAuditJson(entry.before_json))
        if (!tx) throw new Error(`Audit entry ${entry.id} has no transaction snapshot to recreate.`)
        insertUndoTransaction(tx)
        const splits = splitSnapshotsFromAudit(parseAuditJson(entry.before_json), tx.id)
        if (splits) insertUndoSplits(splits)
      }
      applyUndoBalanceDeltas(plan.balanceImpact)
    } else {
      if (plan.inverseAction === 'delete') deleteUndoStatement(plan.entityId)
      if (plan.inverseAction === 'update') {
        const statement = statementSnapshotFromAudit(parseAuditJson(entry.before_json))
        if (!statement)
          throw new Error(`Audit entry ${entry.id} has no statement snapshot to restore.`)
        updateUndoStatement(statement)
      }
      if (plan.inverseAction === 'create') {
        const statement = statementSnapshotFromAudit(parseAuditJson(entry.before_json))
        if (!statement)
          throw new Error(`Audit entry ${entry.id} has no statement snapshot to recreate.`)
        insertUndoStatement(statement)
      }
    }

    writeAuditLog({
      entity: plan.entity,
      entityId: plan.entityId,
      action: 'undo',
      before: {
        auditEntryId: entry.id,
        originalAction: entry.action,
        beforeUndo: plan.beforeUndo,
      },
      after: {
        auditEntryId: entry.id,
        undoAction: plan.inverseAction,
        afterUndo: plan.afterUndo,
        balanceImpact: plan.balanceImpact,
      },
      source: selection.source ?? 'undo',
      note,
    })
    return plan
  })
}

export const undo: ToolDefinition = {
  name: 'undo',
  description:
    'Preview a transaction or card statement rollback. Never skips unsupported changes. Confirm the preview, then pass its auditId with apply=true.',
  schema: z.object({
    last: z
      .boolean()
      .optional()
      .default(false)
      .describe('Select the latest matching audit entry; apply requires its auditId'),
    source: boundedText('Source', 'Optional provenance source filter', 120).optional(),
    since: z
      .string()
      .trim()
      .check(isoDateTimeWithOffset())
      .transform((value) => dayjs(value).toISOString())
      .optional()
      .describe('Only consider audit entries at or after this ISO timestamp'),
    command: boundedText(
      'Command/action',
      'Optional audit action filter, e.g. create/update/delete',
      80
    )
      .optional()
      .describe('Optional audit action filter. Currently maps to audit_log.action.'),
    account: boundedIdentifier(
      'Account reference',
      'Optional account alias, ID, or exact name filter',
      128
    )
      .optional()
      .describe('Filter transaction/statement audit snapshots by account'),
    transactionId: boundedIdentifier(
      'Transaction ID',
      'Undo the latest audit entry for this transaction',
      128
    ).optional(),
    statementId: boundedIdentifier(
      'Statement ID',
      'Undo the latest audit entry for this credit-card statement',
      128
    ).optional(),
    auditId: boundedIdentifier('Audit ID', 'Undo this exact audit entry', 160).optional(),
    dryRun: z
      .boolean()
      .optional()
      .default(false)
      .describe('Force preview mode. Preview mode is also used whenever apply is false.'),
    apply: z
      .boolean()
      .optional()
      .default(false)
      .describe('Actually apply the undo. Without apply, the tool only previews.'),
    allowDependentWrites: z
      .boolean()
      .optional()
      .default(false)
      .describe('Allow undo even when later audit writes exist for the same entity'),
    note: boundedText('Undo note', 'Optional audit note for the undo operation', 1000).optional(),
  }),
  effects: {
    destructive: true,
    writesTo: [
      'transactions',
      'accounts',
      'credit_card_statements',
      'transaction_splits',
      'transaction_fx_evidence',
      'audit_log',
      'app_data_state',
    ],
  },
  execute: async ({ dryRun, apply, allowDependentWrites, note, ...selection }) => {
    const found = findUndoAuditEntry(selection)
    if (!found.success) return found

    const entry = found.entry
    const plan = buildUndoPlan(entry)
    if ('success' in plan) return plan
    if (apply && !dryRun && selection.last && !selection.auditId) {
      return failure(
        'undo_audit_id_required',
        'Preview with last=true first. After confirmation, keep last=true and pass auditEntry.id as auditId with apply=true. Nothing changed.'
      )
    }
    if (plan.entity === 'transaction') assertCurrentTransactionUndoState(entry, plan)
    const dependentWrites = dependentAuditRows(entry).map((row) => formatAuditRow(row, false))
    if (dependentWrites.length > 0 && !allowDependentWrites) {
      return failure(
        'dependent_writes_exist',
        `Audit entry ${entry.id} has later writes for the same entity. Re-run with allowDependentWrites only after reviewing them.`,
        { auditEntry: formatAuditRow(entry, false), dependentWrites, wouldUndo: plan }
      )
    }

    const timestampNotice =
      plan.entity === 'transaction' && plan.inverseAction === 'create' && !plan.afterUndo?.createdAt
        ? ' The original creation time is missing from this audit; a new creation time is used on restoration.'
        : ''

    if (!apply || dryRun) {
      return {
        success: true,
        dryRun: true,
        auditEntry: formatAuditRow(entry, false),
        dependentWrites,
        wouldUndo: plan,
        requiresApply: true,
        message: `Dry run: audit entry ${entry.id} would be undone with inverse action ${plan.inverseAction}.${timestampNotice}`,
      }
    }

    const appliedPlan = applyUndoPlan(entry, selection, note, allowDependentWrites)
    if ('success' in appliedPlan) return appliedPlan
    return {
      success: true,
      dryRun: false,
      auditEntry: formatAuditRow(entry, false),
      undone: appliedPlan,
      dependentWrites,
      message: `Undid audit entry ${entry.id} with inverse action ${appliedPlan.inverseAction}.${timestampNotice}`,
    }
  },
}

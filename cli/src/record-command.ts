import { errorResult, isFailureResult, normalizeResult } from './cli-output.js'
import {
  findTransactionDuplicate,
  transactionDuplicateReason,
  type TransactionDuplicateCheck,
} from './duplicate-detection.js'
import { toCentavos } from './money.js'
import type { ParsedRecordEntry } from './record-parser.js'
import { parseToolInput } from './tool-input.js'
import type { ToolDefinition } from './tools.js'

const RECORD_STATUSES = new Set(['pending', 'posted', 'cleared'])

type RecordParsePolicy = {
  strict: boolean
  minConfidence: number
  minConfidenceProvided: boolean
  requireExplicitType: boolean
  requireExplicitAccount: boolean
  requireExplicitAmount: boolean
}

function getRecordParsePolicy(
  options: Record<string, unknown>
):
  | { success: true; policy: RecordParsePolicy }
  | { success: false; result: Record<string, unknown> } {
  const strict = Boolean(options.strict)
  const minConfidenceProvided =
    options.minConfidence !== undefined && options.minConfidence !== null
  const minConfidence = minConfidenceProvided ? Number(options.minConfidence) : strict ? 0.75 : 0

  if (!Number.isFinite(minConfidence) || minConfidence < 0 || minConfidence > 1) {
    return {
      success: false,
      result: errorResult('VALIDATION_ERROR', 'Validation error', {
        issues: [
          {
            path: ['minConfidence'],
            message: 'Minimum confidence must be a number from 0 to 1.',
          },
        ],
      }),
    }
  }

  return {
    success: true,
    policy: {
      strict,
      minConfidence,
      minConfidenceProvided,
      requireExplicitType: Boolean(options.requireExplicitType),
      requireExplicitAccount: Boolean(options.requireExplicitAccount),
      requireExplicitAmount: Boolean(options.requireExplicitAmount),
    },
  }
}

function getRecordStrictAmbiguityReasons(
  parsed: ParsedRecordEntry,
  options: Record<string, unknown>,
  policy: RecordParsePolicy
): string[] {
  const reasons = new Set<string>()

  if (policy.strict) {
    for (const reason of parsed.ambiguityReasons) reasons.add(reason)
    if (parsed.amount === null) reasons.add('amount_missing')
    if (!parsed.description) reasons.add('description_missing')
  }
  if (policy.requireExplicitAmount && !parsed.explicit.amount) reasons.add('amount_required')
  if (policy.requireExplicitType && !parsed.explicit.type) reasons.add('type_required')
  if (policy.requireExplicitAccount && !hasExplicitRecordAccount(parsed, options)) {
    reasons.add('account_required')
  }
  if ((policy.strict || policy.minConfidenceProvided) && parsed.confidence < policy.minConfidence) {
    reasons.add('confidence_below_minimum')
  }

  return Array.from(reasons)
}

function hasExplicitRecordAccount(
  parsed: ParsedRecordEntry,
  options: Record<string, unknown>
): boolean {
  return (
    (typeof options.account === 'string' && options.account.trim().length > 0) ||
    (typeof options.accountId === 'string' && options.accountId.trim().length > 0) ||
    parsed.explicit.account
  )
}

function recordParseMetadata(parsed: ParsedRecordEntry): Record<string, unknown> {
  return {
    parseConfidence: parsed.confidence,
    parseWarnings: parsed.parseWarnings,
    candidates: parsed.candidates,
    ambiguityReasons: parsed.ambiguityReasons,
  }
}

type RecordCommandFlags = {
  apply: boolean
  explicitDryRun: boolean
  allowDuplicate: boolean
}

type PreparedRecordCommand = {
  apply: boolean
  allowDuplicate: boolean
  transactionArgs: Record<string, unknown>
  metadata: { source: string | null; note: string | null }
  suggestedCommand: { command: string; args: Record<string, unknown> }
  addTransaction: ToolDefinition | undefined
}

type RecordCommandPreparation =
  | { success: true; preparation: PreparedRecordCommand }
  | { success: false; result: Record<string, unknown> }

type RecordPreview = {
  normalizedPreview: Record<string, unknown>
  duplicateCheck: TransactionDuplicateCheck | null
}

type RecordPreviewResult =
  | { success: true; preview: RecordPreview }
  | { success: false; result: Record<string, unknown> }

export async function executeRecordCommand(
  parsed: ParsedRecordEntry,
  options: Record<string, unknown>,
  toolDefinitions: ToolDefinition[]
) {
  const prepared = prepareRecordCommand(parsed, options, toolDefinitions)
  if (!prepared.success) return prepared.result

  if (!prepared.preparation.addTransaction) {
    return createMissingRecordToolPreview(parsed, prepared.preparation)
  }

  const preview = await previewRecordCommand(parsed, prepared.preparation)
  if (!preview.success) return preview.result

  return completeRecordCommand(parsed, prepared.preparation, preview.preview)
}

function prepareRecordCommand(
  parsed: ParsedRecordEntry,
  options: Record<string, unknown>,
  toolDefinitions: ToolDefinition[]
): RecordCommandPreparation {
  const flags = getRecordCommandFlags(options)
  const validationError = validateRecordCommand(parsed, options, flags)
  if (validationError) return { success: false, result: validationError }

  const status = getRecordStatus(options)
  const transactionArgs = buildRecordTransactionArgs(parsed, options, status, flags.allowDuplicate)

  return {
    success: true,
    preparation: {
      apply: flags.apply,
      allowDuplicate: flags.allowDuplicate,
      transactionArgs,
      metadata: recordCommandMetadata(options),
      suggestedCommand: {
        command: 'add-transaction',
        args: compactRecordArgs({ ...transactionArgs, dryRun: undefined }),
      },
      addTransaction: toolDefinitions.find((tool) => tool.name === 'add-transaction'),
    },
  }
}

function getRecordCommandFlags(options: Record<string, unknown>): RecordCommandFlags {
  return {
    apply: Boolean(options.apply),
    explicitDryRun: Boolean(options.dryRun),
    allowDuplicate: Boolean(options.allowDuplicate),
  }
}

function validateRecordCommand(
  parsed: ParsedRecordEntry,
  options: Record<string, unknown>,
  flags: RecordCommandFlags
): Record<string, unknown> | null {
  if (flags.apply && flags.explicitDryRun) {
    return errorResult('RECORD_FLAG_CONFLICT', 'Use either --apply or --dry-run, not both.')
  }

  const parseValidationError = validateRecordParsePolicy(parsed, options)
  if (parseValidationError) return parseValidationError

  if (parsed.amount === null || !parsed.description) {
    return errorResult(
      'RECORD_PARSE_FAILED',
      'Could not confidently parse a transaction amount and description.',
      {
        parsed,
        ...recordParseMetadata(parsed),
        hint: 'Try shikin add-transaction with explicit --amount, --type, --description, and --account or --account-id.',
      }
    )
  }

  const status = getRecordStatus(options)
  return status && !RECORD_STATUSES.has(status) ? invalidRecordStatusResult() : null
}

function validateRecordParsePolicy(
  parsed: ParsedRecordEntry,
  options: Record<string, unknown>
): Record<string, unknown> | null {
  const parsePolicy = getRecordParsePolicy(options)
  if (!parsePolicy.success) return parsePolicy.result

  const strictAmbiguityReasons = getRecordStrictAmbiguityReasons(
    parsed,
    options,
    parsePolicy.policy
  )
  if (strictAmbiguityReasons.length === 0) return null

  return errorResult(
    'AMBIGUOUS_RECORD_PARSE',
    'Natural-language record parse is ambiguous. Use explicit flags or relax strict parsing.',
    {
      parsed,
      ...recordParseMetadata(parsed),
      ambiguityReasons: strictAmbiguityReasons,
      strict: parsePolicy.policy.strict,
      minConfidence: parsePolicy.policy.minConfidence,
      requirements: {
        explicitAmount: parsePolicy.policy.requireExplicitAmount,
        explicitType: parsePolicy.policy.requireExplicitType,
        explicitAccount: parsePolicy.policy.requireExplicitAccount,
      },
      hint: 'Try shikin add-transaction with explicit --amount, --type, --description, and --account or --account-id.',
    }
  )
}

function getRecordStatus(options: Record<string, unknown>): string | undefined {
  return typeof options.status === 'string' ? options.status.trim() : undefined
}

function invalidRecordStatusResult(): Record<string, unknown> {
  return errorResult('VALIDATION_ERROR', 'Validation error', {
    issues: [
      {
        path: ['status'],
        message: 'Status must be pending, posted, or cleared.',
      },
    ],
  })
}

function buildRecordTransactionArgs(
  parsed: ParsedRecordEntry,
  options: Record<string, unknown>,
  status: string | undefined,
  allowDuplicate: boolean
): Record<string, unknown> {
  return compactRecordArgs({
    amount: parsed.amount,
    type: parsed.type,
    description: parsed.description,
    category:
      typeof options.category === 'string' ? options.category : (parsed.category ?? undefined),
    date: parsed.date,
    notes: typeof options.notes === 'string' ? options.notes : undefined,
    source: typeof options.source === 'string' ? options.source : undefined,
    note: typeof options.note === 'string' ? options.note : undefined,
    status,
    allowDuplicate: allowDuplicate ? true : undefined,
    account: typeof options.account === 'string' ? options.account : (parsed.account ?? undefined),
    accountId: typeof options.accountId === 'string' ? options.accountId : undefined,
  })
}

function recordCommandMetadata(options: Record<string, unknown>): {
  source: string | null
  note: string | null
} {
  return {
    source: typeof options.source === 'string' ? options.source : null,
    note: typeof options.note === 'string' ? options.note : null,
  }
}

function createMissingRecordToolPreview(
  parsed: ParsedRecordEntry,
  preparation: PreparedRecordCommand
): Record<string, unknown> {
  return {
    success: true,
    dryRun: true,
    parsed,
    ...recordParseMetadata(parsed),
    metadata: preparation.metadata,
    requiresConfirmation: true,
    suggestedCommand: preparation.suggestedCommand,
    message:
      'Preview only. Review the parsed fields, then run add-transaction with the suggested args to record it.',
  }
}

async function previewRecordCommand(
  parsed: ParsedRecordEntry,
  preparation: PreparedRecordCommand
): Promise<RecordPreviewResult> {
  const addTransaction = requiredRecordTransactionTool(preparation, 'preview')
  const previewResult = await addTransaction.execute(
    buildRecordToolInput(addTransaction, preparation, true)
  )
  const normalizedPreview = normalizeResult(previewResult) as Record<string, unknown>
  const currencyError = getRecordPreviewCurrencyError(parsed, normalizedPreview)
  if (currencyError) return { success: false, result: currencyError }

  return {
    success: true,
    preview: {
      normalizedPreview,
      duplicateCheck: isFailureResult(normalizedPreview)
        ? null
        : findRecordDuplicateCheck(normalizedPreview, preparation.transactionArgs),
    },
  }
}

function getRecordPreviewCurrencyError(
  parsed: ParsedRecordEntry,
  normalizedPreview: Record<string, unknown>
): Record<string, unknown> | null {
  if (isFailureResult(normalizedPreview) || !parsed.currency) return null

  const previewCurrency = getRecordPreviewCurrency(normalizedPreview)
  if (!previewCurrency) {
    return errorResult(
      'RECORD_CURRENCY_UNKNOWN',
      `Record parsed currency ${parsed.currency}, but the resolved account currency is unknown.`,
      {
        parsed,
        ...recordParseMetadata(parsed),
        resolvedCurrency: previewCurrency,
        hint: 'Repair the account currency or run add-transaction explicitly after choosing a valid account.',
      }
    )
  }

  if (parsed.currency === previewCurrency) return null

  return errorResult(
    'RECORD_CURRENCY_MISMATCH',
    `Record parsed currency ${parsed.currency}, but the resolved account uses ${previewCurrency}.`,
    {
      parsed,
      ...recordParseMetadata(parsed),
      resolvedCurrency: previewCurrency,
      hint: 'Use an account with the same currency or run add-transaction explicitly after converting the amount.',
    }
  )
}

async function completeRecordCommand(
  parsed: ParsedRecordEntry,
  preparation: PreparedRecordCommand,
  preview: RecordPreview
): Promise<Record<string, unknown>> {
  if (!preparation.apply) return createRecordPreviewResponse(parsed, preparation, preview)

  if (isFailureResult(preview.normalizedPreview)) {
    return {
      ...preview.normalizedPreview,
      parsed,
      ...recordParseMetadata(parsed),
      metadata: preparation.metadata,
      suggestedCommand: preparation.suggestedCommand,
    }
  }

  if (preview.duplicateCheck?.match && !preparation.allowDuplicate) {
    return createRecordDuplicateResult(parsed, preparation, preview.duplicateCheck)
  }

  return applyRecordCommand(parsed, preparation, preview.duplicateCheck)
}

function createRecordPreviewResponse(
  parsed: ParsedRecordEntry,
  preparation: PreparedRecordCommand,
  preview: RecordPreview
): Record<string, unknown> {
  return {
    ...preview.normalizedPreview,
    ...(isFailureResult(preview.normalizedPreview)
      ? {}
      : { dryRun: true, requiresConfirmation: true }),
    parsed,
    ...recordParseMetadata(parsed),
    metadata: preparation.metadata,
    suggestedCommand: preparation.suggestedCommand,
    ...(preview.duplicateCheck?.match ? { duplicateCheck: preview.duplicateCheck } : {}),
  }
}

function createRecordDuplicateResult(
  parsed: ParsedRecordEntry,
  preparation: PreparedRecordCommand,
  duplicateCheck: TransactionDuplicateCheck
): Record<string, unknown> {
  const duplicate = duplicateCheck.match
  if (!duplicate) {
    throw new Error('A duplicate check result requires a duplicate match.')
  }

  return {
    success: false,
    reason: transactionDuplicateReason(duplicate.kind),
    duplicate,
    duplicateCheck,
    parsed,
    ...recordParseMetadata(parsed),
    metadata: preparation.metadata,
    suggestedCommand: {
      ...preparation.suggestedCommand,
      args: { ...preparation.suggestedCommand.args, allowDuplicate: true },
    },
    message:
      duplicate.kind === 'exact_duplicate'
        ? `Exact duplicate transaction ${duplicate.existingTransactionId} already exists. Re-run with --allow-duplicate to record it anyway.`
        : `Potential duplicate transaction ${duplicate.existingTransactionId} is within ${duplicate.windowDays} days with similar description. Re-run with --allow-duplicate to record it anyway.`,
  }
}

async function applyRecordCommand(
  parsed: ParsedRecordEntry,
  preparation: PreparedRecordCommand,
  duplicateCheck: TransactionDuplicateCheck | null
): Promise<Record<string, unknown>> {
  const addTransaction = requiredRecordTransactionTool(preparation, 'apply')
  const result = await addTransaction.execute(
    buildRecordToolInput(addTransaction, preparation, false)
  )
  return formatAppliedRecordResult(parsed, preparation, duplicateCheck, result)
}

function requiredRecordTransactionTool(
  preparation: PreparedRecordCommand,
  operation: 'apply' | 'preview'
): ToolDefinition {
  if (!preparation.addTransaction) {
    throw new Error(`add-transaction tool is required to ${operation} a record command.`)
  }
  return preparation.addTransaction
}

function buildRecordToolInput(
  addTransaction: ToolDefinition,
  preparation: PreparedRecordCommand,
  dryRun: boolean
): Record<string, unknown> {
  return compactRecordArgs({
    ...parseToolInput(addTransaction.schema, { ...preparation.transactionArgs, dryRun }),
    allowDuplicate: preparation.allowDuplicate ? true : undefined,
  })
}

function formatAppliedRecordResult(
  parsed: ParsedRecordEntry,
  preparation: PreparedRecordCommand,
  duplicateCheck: TransactionDuplicateCheck | null,
  result: unknown
): Record<string, unknown> {
  const normalized = normalizeResult(result) as Record<string, unknown>
  const duplicateOverride = recordDuplicateOverride(
    duplicateCheck,
    preparation.allowDuplicate,
    normalized
  )

  return {
    ...normalized,
    applied: !isFailureResult(normalized),
    parsed,
    ...recordParseMetadata(parsed),
    ...(duplicateOverride ? { duplicateOverride } : {}),
  }
}

function recordDuplicateOverride(
  duplicateCheck: TransactionDuplicateCheck | null,
  allowDuplicate: boolean,
  result: Record<string, unknown>
): Record<string, unknown> | null {
  if (!duplicateCheck?.match || !allowDuplicate || isFailureResult(result)) return null

  return {
    allowed: true,
    reason: 'allow_duplicate',
    duplicate: duplicateCheck.match,
    duplicateCheck,
  }
}

function compactRecordArgs(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined))
}

function findRecordDuplicateCheck(
  previewResult: Record<string, unknown>,
  transactionArgs: Record<string, unknown>
): TransactionDuplicateCheck | null {
  const transactionPreview = getRecordPreviewTransaction(previewResult)
  const accountId =
    stringField(transactionPreview, 'accountId') ?? stringField(transactionArgs, 'accountId')
  const date = stringField(transactionPreview, 'date') ?? stringField(transactionArgs, 'date')
  const description =
    stringField(transactionPreview, 'description') ?? stringField(transactionArgs, 'description')
  const type = stringField(transactionPreview, 'type') ?? stringField(transactionArgs, 'type')
  const amount = numberField(transactionPreview, 'amount') ?? numberField(transactionArgs, 'amount')
  const status = stringField(transactionPreview, 'status') ?? stringField(transactionArgs, 'status')
  const transferToAccountId =
    stringField(transactionPreview, 'transferToAccountId') ??
    stringField(transactionArgs, 'transferToAccountId')

  if (!accountId || !date || !description || amount === null) return null
  if (type !== 'expense' && type !== 'income' && type !== 'transfer') return null

  return findTransactionDuplicate({
    accountId,
    date,
    amountCentavos: toCentavos(amount),
    type,
    status: status === 'pending' || status === 'cleared' ? status : 'posted',
    transferToAccountId,
    description,
  })
}

function getRecordPreviewTransaction(result: Record<string, unknown>): Record<string, unknown> {
  if (result.wouldCreate && typeof result.wouldCreate === 'object') {
    return result.wouldCreate as Record<string, unknown>
  }
  if (result.transaction && typeof result.transaction === 'object') {
    return result.transaction as Record<string, unknown>
  }
  return {}
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

function numberField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function getRecordPreviewCurrency(result: Record<string, unknown>): string | null {
  const candidate =
    result.wouldCreate && typeof result.wouldCreate === 'object'
      ? (result.wouldCreate as Record<string, unknown>).currency
      : result.transaction && typeof result.transaction === 'object'
        ? (result.transaction as Record<string, unknown>).currency
        : null

  if (typeof candidate !== 'string') return null
  const currency = candidate.trim().toUpperCase()
  return currency === '' ? null : currency
}

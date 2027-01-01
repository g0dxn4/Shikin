/* eslint-disable @typescript-eslint/no-explicit-any */
import { z } from 'zod'
import { query, execute, transaction } from '../database.js'
import { generateId } from '../ulid.js'
import { toCentavos, fromCentavos } from '../money.js'
import { readNote, writeNote, appendNote, noteExists, listNotes } from '../notebook.js'
import { isSafeNotebookPathInput } from '../notebook-path.js'
import dayjs from 'dayjs'
import { MAX_TRANSACTION_AMOUNT, isRealCalendarDate } from '@shikin/finance-core'
// Installs the Zod 3 default validation messages every tool schema publishes.
import '../tool-input.js'

export {
  z,
  query,
  execute,
  transaction,
  generateId,
  toCentavos,
  fromCentavos,
  readNote,
  writeNote,
  appendNote,
  noteExists,
  listNotes,
  dayjs,
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ToolEffects = {
  readOnly?: boolean
  idempotent?: boolean
  writesTo?: string[]
  /**
   * True when the tool can irreversibly delete or overwrite data, or removes records (even
   * when `undo` can restore them). Maps to MCP `destructiveHint`. It does not imply a preview
   * gate: gated deletes use `applyGateFields`/`resolveApplyGate`, while some destructive tools
   * (for example `write-notebook`, `finance-profile`) write directly.
   */
  destructive?: boolean
}

export interface ToolDefinition {
  name: string
  description: string
  schema: z.ZodObject<any>
  execute: (input: any) => Promise<any>
  cliUnavailableMessage?: string
  mcpUnavailableMessage?: string
  /** Optional declared effects. Absence means unaudited, not side-effect free. */
  effects?: ToolEffects
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
export function assertSingleRowUpdated(result: { rowsAffected: number }, message: string) {
  if (result.rowsAffected !== 1) {
    throw new Error(message)
  }
}

// ---------------------------------------------------------------------------
// Apply gate: preview by default, apply only on explicit request
// ---------------------------------------------------------------------------

export const APPLY_GATE_DRY_RUN_DESCRIPTION =
  'Preview flag: true previews without writing. It never applies; use apply:true to apply.'
export const APPLY_GATE_CONFLICT_MESSAGE = 'Use either apply:true or dryRun:true, not both.'
export const APPLY_GATE_REQUIRED_MESSAGE =
  'dryRun:false does not apply changes. Omit dryRun to preview, or pass apply:true (--apply on the command line) to apply.'

/** Gate options shared by every preview-by-default delete. */
export const DELETE_APPLY_GATE = {
  conflictReason: 'delete_apply_conflict',
}

/**
 * Zod fields for a tool that previews by default. Spread into the tool schema:
 * `z.object({ id, ...applyGateFields('deletion') })`.
 *
 * - `apply`: optional boolean, no default. Described as
 *   `Apply the <subject>. Omit to preview it without writing changes.` unless overridden.
 * - `dryRun`: optional boolean, NO default. `true` previews; it can never apply.
 *
 * Pass `descriptions` only to keep an already published schema byte-identical
 * (as `restore-database` does) or when `dryRun` also previews non-gated actions of a
 * multi-action tool.
 */
export function applyGateFields(
  subject: string,
  descriptions: { apply?: string; dryRun?: string } = {}
) {
  return {
    apply: z
      .boolean()
      .optional()
      .describe(
        descriptions.apply ?? `Apply the ${subject}. Omit to preview it without writing changes.`
      ),
    dryRun: z
      .boolean()
      .optional()
      .describe(descriptions.dryRun ?? APPLY_GATE_DRY_RUN_DESCRIPTION),
  }
}

export type ApplyGateConflict = { success: false; reason: string; message: string }
export type ApplyGateResolution = { success: true; apply: boolean }

/**
 * Decide whether a gated tool applies or previews. Only an explicit `apply:true` applies.
 * Truth table:
 *
 * | apply     | dryRun    | result                                  |
 * |-----------|-----------|-----------------------------------------|
 * | true      | true      | conflict failure                        |
 * | true      | not true  | apply                                   |
 * | false     | any       | preview                                 |
 * | undefined | false     | `apply_required` failure (nothing runs) |
 * | undefined | not false | preview                                 |
 *
 * Failures: `{ success: false, reason, message }` with the tool's `conflictReason` for the
 * conflict and `apply_required` for `dryRun:false`; return them unchanged
 * (`if (!gate.success) return gate`). Validate the gate before reading data.
 * Deletes pass `DELETE_APPLY_GATE`; other gated actions name their own reason.
 *
 * On preview, return `{ success: true, ...applyGatePreview(summary, action), wouldDelete, ... }`
 * so every gated tool shares one preview shape. Preview payloads must not claim the action
 * happened: use would-be fields (`wouldDelete`) and non-past `action` values (`would_delete`).
 */
export function resolveApplyGate(
  input: { apply?: boolean; dryRun?: boolean },
  options: { conflictReason: string }
): ApplyGateResolution | ApplyGateConflict {
  if (input.apply === true && input.dryRun === true) {
    return { success: false, reason: options.conflictReason, message: APPLY_GATE_CONFLICT_MESSAGE }
  }
  if (input.apply !== undefined) return { success: true, apply: input.apply }
  if (input.dryRun === false) {
    return { success: false, reason: 'apply_required', message: APPLY_GATE_REQUIRED_MESSAGE }
  }
  return { success: true, apply: false }
}

/**
 * Shared preview fields for gated tools: `dryRun: true`, `requiresApply: true`, and a message
 * ending `Re-run with apply:true (--apply on the command line) to <action>.` Keep the tool's
 * existing `wouldDelete`-style payload beside it. Example:
 * `applyGatePreview('Dry run: budget b1 would be deleted; no changes were written.', 'delete it')`.
 */
export function applyGatePreview(summary: string, action: string) {
  return {
    dryRun: true as const,
    requiresApply: true as const,
    message: `${summary} Re-run with apply:true (--apply on the command line) to ${action}.`,
  }
}

/** Date-only ISO values parse at UTC midnight even when local midnight is skipped. */
export function calendarDayDistance(left: string, right: string): number | null {
  if (!isRealCalendarDate(left) || !isRealCalendarDate(right)) return null
  return Math.abs(Date.parse(left) - Date.parse(right)) / 86_400_000
}

export function nextDateForDay(day: number): dayjs.Dayjs {
  const today = dayjs()
  const thisMonth = today.date(Math.min(day, today.daysInMonth()))
  if (thisMonth.isAfter(today) || thisMonth.isSame(today, 'day')) {
    return thisMonth
  }
  const nextMonth = today.add(1, 'month')
  return nextMonth.date(Math.min(day, nextMonth.daysInMonth()))
}

export function advanceDate(current: string, frequency: string): string {
  const d = dayjs(current)
  switch (frequency) {
    case 'daily':
      return d.add(1, 'day').format('YYYY-MM-DD')
    case 'weekly':
      return d.add(1, 'week').format('YYYY-MM-DD')
    case 'biweekly':
      return d.add(2, 'week').format('YYYY-MM-DD')
    case 'monthly':
      return d.add(1, 'month').format('YYYY-MM-DD')
    case 'quarterly':
      return d.add(3, 'month').format('YYYY-MM-DD')
    case 'yearly':
      return d.add(1, 'year').format('YYYY-MM-DD')
    default:
      return d.add(1, 'month').format('YYYY-MM-DD')
  }
}

const MAX_ABSOLUTE_AMOUNT = MAX_TRANSACTION_AMOUNT
const ISO_DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/
const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/
const ASSET_CODE_PATTERN = /^[A-Z0-9]{2,10}$/
const ACCOUNT_ALIASES_SETTING_KEY = 'account_aliases'
const ACCOUNT_ALIAS_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
// Zod 3 `datetime({ offset: true })`: real calendar date, optional seconds, `Z` or ±HH[:]MM.
const ISO_DATETIME_WITH_OFFSET_PATTERN =
  /^((\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\d|3[01])|(0[469]|11)-(0[1-9]|[12]\d|30)|(02)-(0[1-9]|1\d|2[0-8])))T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|([+-]\d{2}:?\d{2}))$/
export const FINANCE_PROFILE_SETTING_KEY = 'finance_profile'

// Persisted keys are opaque. Reject blank input without redirecting a lookup to a different row.
export function boundedIdentifier(label: string, description: string, maxLength: number) {
  return z
    .string()
    .min(1, `${label} is required`)
    .max(maxLength, `${label} must be ${maxLength} characters or fewer`)
    .refine((id) => !!id.trim(), `${label} is required`)
    .describe(description)
}

export function boundedText(label: string, description: string, maxLength = 255) {
  return z
    .string()
    .trim()
    .min(1, `${label} is required`)
    .max(maxLength, `${label} must be ${maxLength} characters or fewer`)
    .describe(description)
}

export function isoDate(description: string) {
  return z
    .string()
    .trim()
    .regex(ISO_DATE_PATTERN, 'Date must be in YYYY-MM-DD format')
    .refine(isRealCalendarDate, 'Date must be a real calendar date')
    .describe(description)
}

/** ISO timestamp check that accepts exactly what tool inputs have always accepted. */
export function isoDateTimeWithOffset() {
  return z.stringFormat('datetime', ISO_DATETIME_WITH_OFFSET_PATTERN)
}

export function currencyCode(description: string) {
  return z
    .string()
    .trim()
    .toUpperCase()
    .regex(CURRENCY_CODE_PATTERN, 'Currency code must be a 3-letter ISO code')
    .describe(description)
}

export function notebookPathSchema(description: string, options?: { allowEmpty?: boolean }) {
  return z
    .string()
    .trim()
    .refine(
      (value) => isSafeNotebookPathInput(value, options),
      'Path must stay within the notebook'
    )
    .describe(description)
}

export function assetCode(description: string) {
  return z
    .string()
    .trim()
    .toUpperCase()
    .regex(ASSET_CODE_PATTERN, 'Code must be 2-10 uppercase letters or digits')
    .describe(description)
}

export function moneyAmount(
  description: string,
  { min = -MAX_ABSOLUTE_AMOUNT, max = MAX_ABSOLUTE_AMOUNT }: { min?: number; max?: number } = {}
): z.ZodNumber {
  return z.number().finite().min(min).max(max).describe(description)
}

export function positiveMoneyAmount(description: string, max = MAX_ABSOLUTE_AMOUNT): z.ZodNumber {
  return z.number().finite().positive().max(max).describe(description)
}

export function nonNegativeMoneyAmount(
  description: string,
  max = MAX_ABSOLUTE_AMOUNT
): z.ZodNumber {
  return moneyAmount(description, { min: 0, max })
}

export function safeJsonParse<T>(value: string | null | undefined, fallback: T): T {
  if (typeof value !== 'string' || value.trim() === '') return fallback

  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

export function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'null'
  } catch (error) {
    throw new Error(
      `Could not serialize value as JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    )
  }
}

function normalizeSettingKey(key: string): string {
  const normalized = key.trim()
  if (!normalized) {
    throw new Error('Setting key is required.')
  }
  return normalized
}

export function getJsonSetting<T>(key: string, fallback: T): T {
  const settingKey = normalizeSettingKey(key)
  const row = query<{ value: string }>('SELECT value FROM settings WHERE key = $1 LIMIT 1', [
    settingKey,
  ])[0]

  return safeJsonParse(row?.value, fallback)
}

export function setJsonSetting(key: string, value: unknown): void {
  const settingKey = normalizeSettingKey(key)
  execute(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ($1, $2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    [settingKey, safeJsonStringify(value)]
  )
}

type AuditLogInput = {
  entity: string
  entityId?: string | null
  action: string
  before?: unknown
  after?: unknown
  source?: string | null
  note?: string | null
  createdAt?: string
}

function requireNonEmptyText(value: string, label: string): string {
  const normalized = value.trim()
  if (!normalized) {
    throw new Error(`${label} is required.`)
  }
  return normalized
}

function optionalText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim()
  return normalized || null
}

export function writeAuditLog(input: AuditLogInput): { id: string; createdAt: string } {
  const id = generateId()
  const createdAt = input.createdAt ?? dayjs().toISOString()

  execute(
    `INSERT INTO audit_log (id, entity, entity_id, action, before_json, after_json, source, note, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      requireNonEmptyText(input.entity, 'Audit entity'),
      input.entityId?.trim() ? input.entityId : null,
      requireNonEmptyText(input.action, 'Audit action'),
      input.before === undefined ? null : safeJsonStringify(input.before),
      input.after === undefined ? null : safeJsonStringify(input.after),
      optionalText(input.source),
      optionalText(input.note),
      createdAt,
    ]
  )

  return { id, createdAt }
}

export function normalizeAccountAlias(value: string): string {
  return value.trim().toLowerCase()
}

export function validateAccountAlias(value: string): boolean {
  return ACCOUNT_ALIAS_PATTERN.test(normalizeAccountAlias(value))
}

export function getAccountAliases(): Record<string, string> {
  const parsed = getJsonSetting<unknown>(ACCOUNT_ALIASES_SETTING_KEY, {})
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}

  return Object.fromEntries(
    Object.entries(parsed as Record<string, unknown>).filter(
      ([alias, accountId]) => validateAccountAlias(alias) && typeof accountId === 'string'
    )
  ) as Record<string, string>
}

export function setAccountAlias(accountId: string, alias: string) {
  const normalizedAlias = normalizeAccountAlias(alias)
  if (!validateAccountAlias(normalizedAlias)) {
    return {
      success: false as const,
      message:
        'Alias must start with a letter or number and use only lowercase letters, numbers, dots, underscores, or hyphens.',
    }
  }

  const aliases = getAccountAliases()
  const existingAccountId = aliases[normalizedAlias]
  if (existingAccountId && existingAccountId !== accountId) {
    return {
      success: false as const,
      reason: 'alias_conflict' as const,
      message: `Alias "${normalizedAlias}" already points to account ${existingAccountId}. Remove or choose a different alias before reassigning it.`,
    }
  }

  aliases[normalizedAlias] = accountId
  setJsonSetting(ACCOUNT_ALIASES_SETTING_KEY, aliases)

  return { success: true as const, alias: normalizedAlias, accountId }
}

export function removeAccountAliasesForAccount(accountId: string): string[] {
  const aliases = getAccountAliases()
  const removedAliases = Object.entries(aliases)
    .filter(([, aliasedAccountId]) => aliasedAccountId === accountId)
    .map(([alias]) => alias)
    .sort()

  if (removedAliases.length === 0) return []

  for (const alias of removedAliases) {
    delete aliases[alias]
  }
  setJsonSetting(ACCOUNT_ALIASES_SETTING_KEY, aliases)

  return removedAliases
}

type ResolvedAccountRow = {
  id: string
  name?: string
  currency: string
  is_archived: number
  account_mode?: 'transactional' | 'snapshot_only' | null
}

export function isAccountWriteEligible(account: { is_archived: unknown }): boolean {
  return account.is_archived === 0
}

function resolvedAccount(row: ResolvedAccountRow) {
  return {
    success: true as const,
    id: row.id,
    currency: row.currency,
    accountMode: row.account_mode ?? ('transactional' as const),
  }
}

function archivedAccountFailure(account: string) {
  return {
    success: false as const,
    message: `Account ${account} is archived. Unarchive it before using it for new writes.`,
  }
}

function findAccountById(id: string) {
  return query<ResolvedAccountRow>(
    'SELECT id, currency, is_archived, account_mode FROM accounts WHERE id = $1 LIMIT 1',
    [id]
  )?.[0]
}

function resolveAccountRow(row: ResolvedAccountRow, reference: string) {
  return isAccountWriteEligible(row) ? resolvedAccount(row) : archivedAccountFailure(reference)
}

function resolveAccountAlias(account: string) {
  const normalizedAlias = normalizeAccountAlias(account)
  const aliases = getAccountAliases()
  const aliasedAccountId = aliases[normalizedAlias]
  if (!aliasedAccountId) return null

  const row = findAccountById(aliasedAccountId)
  if (!row) {
    return {
      success: false as const,
      message: `Account alias "${normalizedAlias}" points to missing account ${aliasedAccountId}.`,
    }
  }

  return resolveAccountRow(row, `alias "${normalizedAlias}"`)
}

function resolveAccountReference(account: string) {
  const byId = findAccountById(account)
  if (byId) return resolveAccountRow(byId, account)

  const aliasMatch = resolveAccountAlias(account)
  if (aliasMatch) return aliasMatch

  const activeAccounts =
    query<ResolvedAccountRow>(
      `SELECT id, currency, is_archived, account_mode FROM accounts
       WHERE LOWER(name) = LOWER($1) AND is_archived = 0 LIMIT 2`,
      [account]
    ) ?? []

  if (activeAccounts.length === 1) {
    return resolvedAccount(activeAccounts[0])
  }

  if (activeAccounts.length > 1) {
    return {
      success: false as const,
      message: `Account "${account}" matches multiple accounts. Use accountId or define a unique alias.`,
    }
  }

  const archived = query<{ id: string }>(
    'SELECT id FROM accounts WHERE LOWER(name) = LOWER($1) AND is_archived IS NOT 0 LIMIT 1',
    [account]
  )?.[0]
  if (archived) return archivedAccountFailure(`"${account}"`)

  return {
    success: false as const,
    message: `Account alias, ID, or name "${account}" not found.`,
  }
}

export function resolveAccountId(accountId?: string, account?: string) {
  if (accountId) {
    const row = findAccountById(accountId)
    if (!row) return { success: false as const, message: `Account ${accountId} not found.` }
    return resolveAccountRow(row, accountId)
  }

  if (account) {
    return resolveAccountReference(account)
  }

  const accounts =
    query<ResolvedAccountRow>(
      'SELECT id, name, currency, is_archived, account_mode FROM accounts WHERE is_archived = 0 ORDER BY name ASC, id ASC LIMIT 2'
    ) ?? []

  if (accounts.length === 0) {
    return {
      success: false as const,
      message: 'No accounts found. Please create an account first.',
    }
  }

  if (accounts.length > 1) {
    return {
      success: false as const,
      message:
        'Multiple accounts found. Provide accountId explicitly so Shikin does not guess the wrong account.',
    }
  }

  return resolvedAccount(accounts[0])
}

export function recurringRulesHasCurrencyColumn() {
  return query<{ name: string }>('PRAGMA table_info(recurring_rules)').some(
    (column) => column.name === 'currency'
  )
}

export function crossCurrencyMoveMessage(
  kind: 'transaction' | 'recurring rule',
  from: string,
  to: string
) {
  return `Cannot move this ${kind} from ${from} to ${to}. Cross-currency moves are not supported because they would change amount semantics without FX conversion.`
}

export function unknownRecurringRuleCurrencyFailure(rule: {
  id: string
  description?: string | null
}) {
  const label = rule.description
    ? `Recurring rule "${rule.description}"`
    : `Recurring rule ${rule.id}`
  return {
    success: false as const,
    reason: 'unknown_rule_currency',
    message: `${label} has no stored currency. Repair or recreate the rule before moving or materializing it.`,
  }
}

export function unknownTransactionCurrencyFailure(tx: { id: string; description?: string | null }) {
  const label = tx.description ? `Transaction "${tx.description}"` : `Transaction ${tx.id}`
  return {
    success: false as const,
    reason: 'unknown_transaction_currency',
    message: `${label} has no stored currency. Repair or recreate the transaction before editing it.`,
  }
}

export function normalizeCurrencyCode(value: string | null | undefined) {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

export function invalidAccountCurrencyMessage(accountId: string) {
  return `Account ${accountId} has no valid stored currency. Repair the account currency before creating or updating recurring rules.`
}

export function unsupportedRecurringTransferFailure() {
  return {
    success: false as const,
    reason: 'unsupported_recurring_transfer',
    message:
      'Recurring transfers are not supported yet. Create separate recurring income/expense rules until destination-account support is fully implemented.',
  }
}

export function getDistinctCurrencies(rows: Array<{ currency: string }>): string[] {
  return [...new Set(rows.map((row) => row.currency).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b)
  )
}

export const UNCATEGORIZED = 'Uncategorized'
export const DELETED_CATEGORY = 'Deleted category'
/** Fixed aliases `t` (transaction or allocation) and `c` (LEFT JOIN categories). A category id with
 *  no category row is its own "Deleted category" line, never folded into Uncategorized. */
export const CATEGORY_LABEL_SQL = `CASE WHEN t.category_id IS NULL THEN '${UNCATEGORIZED}' ELSE COALESCE(c.name, '${DELETED_CATEGORY}') END`

export function getCategoryIdentity(categoryId: string | null, categoryName: string) {
  return {
    category:
      categoryId === null
        ? UNCATEGORIZED
        : categoryName === 'Uncategorized'
          ? 'Uncategorized (category)'
          : categoryName,
    categoryKey: categoryId ?? '__uncategorized__',
  }
}

export function missingCurrencyRepairFailure(toolLabel: string) {
  return {
    success: false as const,
    reason: 'repair_needed_missing_currency',
    message: `${toolLabel} encountered rows with missing currency. Repair or recreate the affected data before using this summary.`,
  }
}

export function hasMissingCurrency(rows: Array<{ currency: string | null | undefined }>) {
  return rows.some((row) => !row.currency)
}

export const CATEGORY_DIRECTION_MISMATCH =
  'Category direction must match the transaction direction.'

export function resolveCategoryId(
  category?: string,
  direction?: 'expense' | 'income' | 'transfer'
) {
  if (!category) {
    return { success: true as const, id: null, name: null }
  }

  const wrongDirection = { success: false as const, message: CATEGORY_DIRECTION_MISMATCH }
  const byId = query<{ id: string; name: string; type: string }>(
    'SELECT id, name, type FROM categories WHERE id = $1',
    [category]
  )?.[0]
  if (byId) {
    return direction && byId.type !== direction
      ? wrongDirection
      : { success: true as const, id: byId.id, name: byId.name }
  }

  const eligible = direction ? ' AND type = $2' : ''
  const exactParams = direction ? [category, direction] : [category]

  const exactMatches =
    query<{ id: string; name: string }>(
      `SELECT id, name FROM categories WHERE LOWER(name) = LOWER($1)${eligible} LIMIT 2`,
      exactParams
    ) ?? []

  if (exactMatches.length === 1) {
    return {
      success: true as const,
      id: exactMatches[0].id,
      name: exactMatches[0].name,
    }
  }

  if (exactMatches.length > 1) {
    return {
      success: false as const,
      message: `Category "${category}" is ambiguous. Use a more specific existing category name.`,
    }
  }

  if (
    direction &&
    query('SELECT id FROM categories WHERE LOWER(name) = LOWER($1) LIMIT 1', [category])?.length
  ) {
    return wrongDirection
  }

  const partial = `%${category}%`

  const partialMatches =
    query<{ id: string; name: string }>(
      `SELECT id, name FROM categories WHERE LOWER(name) LIKE LOWER($1)${eligible} ORDER BY name ASC LIMIT 3`,
      direction ? [partial, direction] : [partial]
    ) ?? []

  if (partialMatches.length === 1) {
    return {
      success: true as const,
      id: partialMatches[0].id,
      name: partialMatches[0].name,
    }
  }

  if (partialMatches.length > 1) {
    return {
      success: false as const,
      message: `Category "${category}" matches multiple categories (${partialMatches
        .map((match) => match.name)
        .join(', ')}). Use a more specific existing category name.`,
    }
  }

  if (
    direction &&
    query('SELECT id FROM categories WHERE LOWER(name) LIKE LOWER($1) LIMIT 1', [partial])?.length
  ) {
    return wrongDirection
  }

  return {
    success: false as const,
    message: `Category "${category}" not found. Use list-categories to pick an existing category name.`,
  }
}

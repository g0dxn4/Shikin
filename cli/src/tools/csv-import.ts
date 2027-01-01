import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { parseDecimalCentavos } from '@shikin/finance-core'
import {
  z,
  query,
  fromCentavos,
  boundedIdentifier,
  boundedText,
  resolveAccountId,
  normalizeCurrencyCode,
  type ToolDefinition,
} from './shared.js'
import { addTransactionInputSchema, prepareAddTransaction } from '../transaction-mutations.js'
import { safeParseToolInput } from '../tool-input.js'
import {
  executeAtomicImport,
  type AtomicImportOptions,
  type AtomicImportRow,
} from '../import-transactions.js'
import type { ImportReviewDecision } from '@shikin/finance-core/imports'
import { findTransactionDuplicate, type TransactionDuplicateMatch } from '../duplicate-detection.js'

type CsvRow = {
  lineNumber: number
  fields: string[]
}

type ParsedCsv = {
  rows: CsvRow[]
  errors: Array<{ lineNumber: number; message: string }>
}

type ImportTransactionInput = {
  amount: number
  type: 'expense' | 'income'
  description: string
  date: string
  accountId: string
  category?: string
  notes?: string
  status?: 'pending' | 'posted' | 'cleared'
  source?: string
  note?: string
  ledgerTreatment?: 'normal' | 'staged_no_balance_impact'
  reportingTreatment?: 'normal' | 'exclude_from_cashflow'
  stagingBatchId?: string
  dryRun: boolean
}

type ImportDuplicateMatch =
  | { kind: 'duplicate'; id: string; matchType: 'external_id'; externalId: string }
  | {
      kind: 'exact_duplicate' | 'potential_duplicate'
      id: string
      match: TransactionDuplicateMatch
    }
  | null

type CsvDecimalSeparator = NonNullable<AtomicImportOptions['decimalSeparator']>

type ImportTransactionsExecutionInput = {
  file: string
  accountId?: string
  account?: string
  decimalSeparator?: CsvDecimalSeparator
  apply: boolean
  dryRun: boolean
  allowDuplicate: boolean
  source: string
  ledgerTreatment: 'normal' | 'staged_no_balance_impact'
  reportingTreatment: 'normal' | 'exclude_from_cashflow'
  stagingBatchId?: string
  previewToken?: string
  decisions?: ImportReviewDecision[]
}

type ResolvedImportAccount = {
  id: string
  currency: string
}

type ImportValidationIssue = {
  row: number | null
  lineNumber: number | null
  messages: string[]
}

type ImportRowOutput = Record<string, unknown>

type CsvImportPlan = {
  dataRows: CsvRow[]
  headers: string[]
  columnDiagnostics: {
    ignoredColumns: string[]
    headerCellCount?: number
    unnamedIgnoredColumnCount?: number
  }
  errors: ImportValidationIssue[]
  previewRows: ImportRowOutput[]
  atomicRows: AtomicImportRow[]
}

type CsvImportPlanResult =
  | { kind: 'empty' }
  | {
      kind: 'plan'
      plan: CsvImportPlan
    }

type ImportRowPlan = {
  row: ImportRowOutput
  error?: ImportValidationIssue
  atomicRow?: AtomicImportRow
}

const MAX_CSV_FILE_BYTES = 20 * 1024 * 1024
const CSV_COLUMN_NAME = /^[\p{L}\p{N} _\-.()#%&]{1,64}$/u

const REQUIRED_IMPORT_COLUMNS = ['date', 'description', 'amount'] as const

const OPTIONAL_IMPORT_COLUMNS = [
  'type',
  'category',
  'notes',
  'status',
  'currency',
  'source',
  'note',
  'externalid',
] as const

const SUPPORTED_IMPORT_COLUMNS = new Set<string>([
  ...REQUIRED_IMPORT_COLUMNS,
  ...OPTIONAL_IMPORT_COLUMNS,
])

// Validate user-entered fields without normalizing the already-resolved database key.
const csvTransactionInputSchema = addTransactionInputSchema.omit({ accountId: true })

function parseCsv(text: string): ParsedCsv {
  const rows: CsvRow[] = []
  const errors: Array<{ lineNumber: number; message: string }> = []
  let field = ''
  let fields: string[] = []
  let inQuotes = false
  let lineNumber = 1
  let rowStartLine = 1
  const source = text.replace(/^\uFEFF/, '')

  const pushField = () => {
    fields.push(field)
    field = ''
  }
  const pushRow = () => {
    pushField()
    if (!(fields.length === 1 && fields[0].trim() === '')) {
      rows.push({ lineNumber: rowStartLine, fields })
    }
    fields = []
    rowStartLine = lineNumber + 1
  }

  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (char === '"') {
      if (inQuotes && source[index + 1] === '"') {
        field += '"'
        index++
      } else {
        inQuotes = !inQuotes
      }
      continue
    }

    if (char === ',' && !inQuotes) {
      pushField()
      continue
    }

    if ((char === '\n' || char === '\r') && !inQuotes) {
      pushRow()
      if (char === '\r' && source[index + 1] === '\n') index++
      lineNumber++
      rowStartLine = lineNumber
      continue
    }

    if (char === '\n') lineNumber++
    field += char
  }

  if (inQuotes) errors.push({ lineNumber: rowStartLine, message: 'Unclosed quoted CSV field.' })
  if (field.length > 0 || fields.length > 0) pushRow()

  return { rows, errors }
}

function normalizeHeader(value: string): string {
  return value
    .trim()
    .replace(/^\uFEFF/, '')
    .toLowerCase()
}

const MONEY_CELL_PATTERN =
  /^(?<open>\()?\s*(?<leadingSign>[+-])?\s*(?<prefix>[$€£¥])?\s*(?<innerSign>[+-])?\s*(?<digits>[\d.,]+)(?:\s*(?<suffix>[$€£¥]))?\s*(?<close>\))?$/
const CSV_AMOUNT_PATTERNS = {
  '.': /^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/,
  ',': /^(?:(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d*)?|,\d+)$/,
}

function amountCellParts(value: string) {
  const parts = MONEY_CELL_PATTERN.exec(value.trim())?.groups
  return parts && Boolean(parts.open) === Boolean(parts.close) ? parts : undefined
}

function hasConflictingSigns({ open, leadingSign, innerSign }: Record<string, string>) {
  return (open && (leadingSign || innerSign)) || (leadingSign && innerSign)
}

function inferDecimalSeparator(
  rows: readonly CsvRow[],
  amountColumn: number
): { separator?: CsvDecimalSeparator; conflict?: ImportValidationIssue } {
  let separator: CsvDecimalSeparator | undefined
  let sourceLine = 0
  for (const [index, row] of rows.entries()) {
    const value = row.fields[amountColumn]
    if (!value || !/[.,]/.test(value)) continue
    const parts = amountCellParts(value)
    if (!parts || hasConflictingSigns(parts) || (parts.prefix && parts.suffix)) continue
    const point = CSV_AMOUNT_PATTERNS['.'].test(parts.digits)
    const comma = CSV_AMOUNT_PATTERNS[','].test(parts.digits)
    if (point === comma) continue
    const candidate = point ? '.' : ','
    if (separator === undefined) {
      separator = candidate
      sourceLine = row.lineNumber
    } else if (separator !== candidate) {
      return {
        conflict: {
          row: index + 2,
          lineNumber: row.lineNumber,
          messages: [
            `Line ${row.lineNumber} uses a different decimal separator than line ${sourceLine}. Use one decimal separator throughout the file, then import again.`,
          ],
        },
      }
    }
  }
  return { separator }
}

function parseMoneyCell(
  value: string,
  accountCurrency: string,
  accountCurrencySymbol: string | undefined,
  decimalSeparator: CsvDecimalSeparator | undefined,
  lineNumber: number
): { centavos: number } | { error: string } {
  const parts = amountCellParts(value)
  if (!parts) return { error: 'Invalid amount.' }
  if (hasConflictingSigns(parts)) {
    return { error: 'Amount must not contain more than one sign.' }
  }
  const { open, leadingSign, prefix, innerSign, digits, suffix } = parts
  if (prefix && suffix) return { error: 'Amount must not contain more than one currency symbol.' }
  const symbol = prefix ?? suffix
  if (symbol && symbol !== accountCurrencySymbol) {
    const denomination = symbol === '€' ? ' (EUR)' : symbol === '£' ? ' (GBP)' : ''
    return {
      error: `Amount currency symbol ${symbol}${denomination} does not match account currency ${accountCurrency}.`,
    }
  }

  const separator = decimalSeparator ?? '.'
  if (!CSV_AMOUNT_PATTERNS[separator].test(digits)) return { error: 'Invalid amount.' }
  if (!decimalSeparator && /[.,]/.test(digits)) {
    if (!CSV_AMOUNT_PATTERNS[','].test(digits)) return { error: 'Invalid amount.' }
    return {
      error: `Line ${lineNumber}: "${value.trim()}" could use its separator for thousands or decimals. Set decimalSeparator to "." or ",".`,
    }
  }
  const sign = open ? '-' : (leadingSign ?? innerSign ?? '')
  const normalized =
    separator === '.' ? digits.replace(/,/g, '') : digits.replace(/\./g, '').replace(',', '.')
  const result = parseDecimalCentavos(sign + normalized)
  if (result.ok) return { centavos: result.centavos }
  switch (result.reason) {
    case 'invalid_decimal':
      return { error: 'Invalid amount.' }
    case 'excess_precision':
      return { error: 'Amount must have at most two decimal places.' }
    case 'unsafe_centavos':
      return { error: 'Amount is outside the safe centavo range.' }
  }
}

function normalizeOptionalCell(value: string | undefined): string | undefined {
  const normalized = value?.trim()
  return normalized ? normalized : undefined
}

function buildImportRowInput({
  row,
  headers,
  accountCurrencySymbol,
  accountCurrency,
  decimalSeparator,
  defaultSource,
  ledgerTreatment,
  reportingTreatment,
  stagingBatchId,
}: {
  row: CsvRow
  headers: string[]
  accountCurrencySymbol: string | undefined
  accountCurrency: string
  decimalSeparator?: CsvDecimalSeparator
  defaultSource: string
  ledgerTreatment: 'normal' | 'staged_no_balance_impact'
  reportingTreatment: 'normal' | 'exclude_from_cashflow'
  stagingBatchId?: string
}):
  | {
      success: true
      input: Omit<ImportTransactionInput, 'accountId'>
      amountCentavos: number
      externalId: string | null
    }
  | { success: false; errors: string[] } {
  const errors: string[] = []
  const values = Object.fromEntries(
    headers.map((header, index) => [header, row.fields[index] ?? ''])
  )

  for (const requiredColumn of REQUIRED_IMPORT_COLUMNS) {
    if (!values[requiredColumn]?.trim())
      errors.push(`Missing required column value: ${requiredColumn}.`)
  }
  if (row.fields.length > headers.length) {
    errors.push(`Row has ${row.fields.length} cells but header has ${headers.length}.`)
  }

  const money = parseMoneyCell(
    values.amount ?? '',
    accountCurrency,
    accountCurrencySymbol,
    decimalSeparator,
    row.lineNumber
  )
  const amount = 'centavos' in money ? money.centavos : null
  if ('error' in money) errors.push(money.error)
  if (amount === 0) errors.push('amount must be non-zero.')

  const rawType = normalizeOptionalCell(values.type)?.toLowerCase()
  let type: 'expense' | 'income' | null = null
  if (rawType) {
    if (rawType === 'expense' || rawType === 'income') {
      type = rawType
    } else {
      errors.push('type must be expense or income when provided.')
    }
  } else if (amount !== null) {
    type = amount < 0 ? 'expense' : 'income'
  }

  const rawStatus = normalizeOptionalCell(values.status)?.toLowerCase()
  const status = rawStatus as 'pending' | 'posted' | 'cleared' | undefined
  if (rawStatus && !['pending', 'posted', 'cleared'].includes(rawStatus)) {
    errors.push('status must be pending, posted, or cleared when provided.')
  }

  const rowCurrency = normalizeOptionalCell(values.currency)
  if (
    rowCurrency &&
    normalizeCurrencyCode(rowCurrency) !== normalizeCurrencyCode(accountCurrency)
  ) {
    errors.push(`currency ${rowCurrency} does not match account currency ${accountCurrency}.`)
  }

  if (errors.length > 0 || amount === null || type === null) return { success: false, errors }

  const externalId =
    values.externalid === undefined || values.externalid.length === 0 ? null : values.externalid
  const noteParts = [normalizeOptionalCell(values.note)].filter((value): value is string =>
    Boolean(value)
  )
  const amountCentavos = Math.abs(amount)
  const input: Omit<ImportTransactionInput, 'accountId'> = {
    amount: fromCentavos(amountCentavos),
    type,
    description: values.description.trim(),
    date: values.date.trim(),
    dryRun: true,
    ledgerTreatment,
    reportingTreatment,
  }
  if (stagingBatchId) input.stagingBatchId = stagingBatchId
  const category = normalizeOptionalCell(values.category)
  const notes = normalizeOptionalCell(values.notes)
  const source = normalizeOptionalCell(values.source) ?? defaultSource
  const note = noteParts.join('; ')

  if (category) input.category = category
  if (notes) input.notes = notes
  if (status) input.status = status
  if (source) input.source = source
  if (note) input.note = note

  return { success: true, input, amountCentavos, externalId }
}

function extractExternalIds(note: string | null | undefined): string[] {
  if (!note) return []

  return note
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('externalId='))
    .map((part) => part.slice('externalId='.length).trim())
    .filter(Boolean)
}

function findDuplicateImportTransaction(
  input: ImportTransactionInput,
  externalId: string | null,
  amountCentavos: number
): ImportDuplicateMatch {
  if (externalId) {
    const rows =
      query<{ id: string; note: string | null }>(
        `SELECT id, note FROM transactions
         WHERE account_id = $1
           AND instr(COALESCE(note, ''), $2) > 0
         ORDER BY date DESC, created_at DESC, id DESC`,
        [input.accountId, 'externalId=']
      ) ?? []
    const exactExternalIdMatch = rows.find((row) =>
      extractExternalIds(row.note).includes(externalId)
    )
    if (exactExternalIdMatch) {
      return {
        kind: 'duplicate',
        id: exactExternalIdMatch.id,
        matchType: 'external_id',
        externalId,
      }
    }
  }

  const duplicateCheck = findTransactionDuplicate({
    accountId: input.accountId,
    date: input.date,
    amountCentavos,
    type: input.type,
    status: input.status,
    description: input.description,
    source: input.source,
    note: input.note,
  })
  return duplicateCheck.match
    ? {
        kind: duplicateCheck.match.kind,
        id: duplicateCheck.match.existingTransactionId,
        match: duplicateCheck.match,
      }
    : null
}

function importInputForOutput(input: ImportTransactionInput): Record<string, unknown> {
  const output: Record<string, unknown> = { ...input }
  delete output.dryRun
  delete output.allowDuplicate
  return output
}

function importDuplicateDetails(duplicate: ImportDuplicateMatch): Record<string, unknown> | null {
  if (!duplicate) return null
  if (duplicate.kind === 'duplicate') {
    return {
      kind: duplicate.kind,
      matchType: duplicate.matchType,
      externalId: duplicate.externalId,
      existingTransactionId: duplicate.id,
    }
  }

  return {
    kind: duplicate.kind,
    existingTransactionId: duplicate.id,
    match: duplicate.match,
  }
}

function importDuplicateOverride(duplicate: ImportDuplicateMatch): Record<string, unknown> | null {
  const details = importDuplicateDetails(duplicate)
  if (!details) return null
  return {
    allowed: true,
    reason: 'allow_duplicate',
    duplicate: details,
  }
}

function potentialDuplicateFields(duplicate: ImportDuplicateMatch): Record<string, unknown> {
  if (duplicate?.kind !== 'potential_duplicate') return {}
  return {
    reason: 'potential_duplicate',
    potentialDuplicate: {
      existingTransactionId: duplicate.id,
      match: duplicate.match,
    },
    message:
      'Potential matching transaction exists; row is not skipped automatically unless an externalId duplicate is found.',
  }
}

function validateImportTransactionsRequest({
  apply,
  dryRun,
  ledgerTreatment,
  stagingBatchId,
}: Pick<
  ImportTransactionsExecutionInput,
  'apply' | 'dryRun' | 'ledgerTreatment' | 'stagingBatchId'
>) {
  if (apply && dryRun) {
    return {
      success: false as const,
      reason: 'import_flag_conflict',
      message: 'Use either apply or dryRun, not both.',
    }
  }

  if (ledgerTreatment === 'staged_no_balance_impact' && !stagingBatchId) {
    return {
      success: false as const,
      reason: 'staging_batch_required',
      message: 'stagingBatchId is required when importing staged statement history.',
    }
  }

  return null
}

function importSupportedColumns() {
  return {
    required: [...REQUIRED_IMPORT_COLUMNS],
    optional: ['type', 'category', 'notes', 'status', 'currency', 'source', 'note', 'externalId'],
  }
}

function importAccountOutput(account: ResolvedImportAccount) {
  return { id: account.id, currency: account.currency }
}

async function readCsvImportFile(
  file: string
): Promise<{ success: true; text: string } | { success: false; result: Record<string, unknown> }> {
  try {
    // A FIFO must not block open before we can check the file type.
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) throw new Error('CSV import requires a regular file.')
      if (stat.size > MAX_CSV_FILE_BYTES) throw new Error('CSV file exceeds the 20 MB size limit.')

      const buffer = Buffer.allocUnsafe(64 * 1024)
      // Keep a leading BOM in the import digest; the CSV parser already handles it.
      const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      let text = ''
      let totalBytes = 0
      while (true) {
        const length = Math.min(buffer.length, MAX_CSV_FILE_BYTES + 1 - totalBytes)
        const { bytesRead } = await handle.read(buffer, 0, length, null)
        if (bytesRead === 0) break
        totalBytes += bytesRead
        if (totalBytes > MAX_CSV_FILE_BYTES) {
          throw new Error('CSV file exceeds the 20 MB size limit.')
        }
        text += decoder.decode(buffer.subarray(0, bytesRead), { stream: true })
      }
      return { success: true, text: text + decoder.decode() }
    } finally {
      await handle.close()
    }
  } catch (error) {
    return {
      success: false,
      result: {
        success: false,
        reason: 'csv_file_read_failed',
        file,
        message: `Could not read CSV file "${file}".`,
        error: error instanceof Error ? error.message : String(error),
      },
    }
  }
}

function createCsvImportPlan(text: string): CsvImportPlanResult {
  const parsedCsv = parseCsv(text)
  if (parsedCsv.rows.length === 0) return { kind: 'empty' }

  const [headerRow, ...dataRows] = parsedCsv.rows
  const headers = headerRow.fields.map(normalizeHeader)
  const seenHeaders = new Set<string>()
  const duplicateHeaders = new Set<string>()
  for (const header of headers) {
    if (seenHeaders.has(header)) duplicateHeaders.add(header)
    else seenHeaders.add(header)
  }
  const missingRequired = REQUIRED_IMPORT_COLUMNS.filter((column) => !seenHeaders.has(column))
  const errors: ImportValidationIssue[] = parsedCsv.errors.map((error) => ({
    row: null,
    lineNumber: error.lineNumber,
    messages: [error.message],
  }))

  const ignoredColumns: string[] = []
  const columnDiagnostics: CsvImportPlan['columnDiagnostics'] = { ignoredColumns }
  if (missingRequired.length > 0) {
    columnDiagnostics.headerCellCount = headers.length
    errors.push({
      row: null,
      lineNumber: headerRow.lineNumber,
      messages: [`Missing required CSV columns: ${missingRequired.join(', ')}.`],
    })
  } else {
    // Only a transaction header may contribute names to the public diagnostics.
    const displayableDuplicates = new Set<string>()
    let unnamedIgnoredColumnCount = 0
    for (const [index, header] of headers.entries()) {
      const ignored = !SUPPORTED_IMPORT_COLUMNS.has(header)
      const duplicated = duplicateHeaders.has(header)
      if (!ignored && !duplicated) continue
      const displayable =
        CSV_COLUMN_NAME.test(headerRow.fields[index]) && CSV_COLUMN_NAME.test(header)
      if (ignored) {
        if (displayable) ignoredColumns.push(header)
        else unnamedIgnoredColumnCount++
      }
      if (duplicated && displayable) displayableDuplicates.add(header)
    }
    if (unnamedIgnoredColumnCount > 0) {
      columnDiagnostics.unnamedIgnoredColumnCount = unnamedIgnoredColumnCount
    }
    if (duplicateHeaders.size > 0) {
      const names = [...duplicateHeaders].filter((header) => displayableDuplicates.has(header))
      const unnamedDuplicateCount = duplicateHeaders.size - names.length
      const messages: string[] = []
      if (names.length > 0) messages.push(`Duplicate CSV columns: ${names.join(', ')}.`)
      if (unnamedDuplicateCount > 0) {
        messages.push(`Duplicate CSV columns with names not shown: ${unnamedDuplicateCount}.`)
      }
      errors.push({ row: null, lineNumber: headerRow.lineNumber, messages })
    }
  }

  return {
    kind: 'plan',
    plan: {
      dataRows,
      headers,
      columnDiagnostics,
      errors,
      previewRows: [],
      atomicRows: [],
    },
  }
}

async function planCsvImportRow({
  row,
  rowNumber,
  headers,
  account,
  accountCurrencySymbol,
  decimalSeparator,
  defaultSource,
  ledgerTreatment,
  reportingTreatment,
  stagingBatchId,
  allowDuplicate,
}: {
  row: CsvRow
  rowNumber: number
  headers: string[]
  account: ResolvedImportAccount
  accountCurrencySymbol: string | undefined
  decimalSeparator?: CsvDecimalSeparator
  defaultSource: string
  ledgerTreatment: 'normal' | 'staged_no_balance_impact'
  reportingTreatment: 'normal' | 'exclude_from_cashflow'
  stagingBatchId?: string
  allowDuplicate: boolean
}): Promise<ImportRowPlan> {
  const built = buildImportRowInput({
    row,
    headers,
    accountCurrencySymbol,
    accountCurrency: account.currency,
    decimalSeparator,
    defaultSource,
    ledgerTreatment,
    reportingTreatment,
    stagingBatchId,
  })
  if (!built.success) {
    const error = { row: rowNumber, lineNumber: row.lineNumber, messages: built.errors }
    return {
      error,
      row: {
        row: rowNumber,
        lineNumber: row.lineNumber,
        status: 'invalid',
        errors: built.errors,
      },
    }
  }

  const parsedInput = safeParseToolInput(csvTransactionInputSchema, built.input)
  if (!parsedInput.success) {
    const messages = parsedInput.error.issues.map((issue) => issue.message)
    const error = { row: rowNumber, lineNumber: row.lineNumber, messages }
    return {
      error,
      row: {
        row: rowNumber,
        lineNumber: row.lineNumber,
        status: 'invalid',
        errors: messages,
      },
    }
  }

  const accountId = account.id
  const validatedInput = { ...parsedInput.data, accountId } as ImportTransactionInput
  const duplicate = findDuplicateImportTransaction(
    validatedInput,
    built.externalId,
    built.amountCentavos
  )
  if (duplicate && !allowDuplicate) {
    return {
      row: {
        row: rowNumber,
        lineNumber: row.lineNumber,
        status: 'skipped',
        reason: duplicate.kind === 'duplicate' ? 'duplicate' : duplicate.kind,
        externalId: built.externalId,
        existingTransactionId: duplicate.id,
        duplicate: importDuplicateDetails(duplicate),
        input: importInputForOutput(validatedInput),
        message:
          duplicate.kind === 'duplicate' || duplicate.kind === 'exact_duplicate'
            ? 'Matching transaction already exists; row would be skipped.'
            : 'Potential matching transaction exists; row would be skipped unless allowDuplicate is true.',
      },
    }
  }

  const prepared = prepareAddTransaction(
    { ...parsedInput.data, accountId, dryRun: true, allowDuplicate },
    built.amountCentavos
  )
  if (!prepared.success) {
    const messages = [String(prepared.message ?? 'Row failed validation.')]
    const error = { row: rowNumber, lineNumber: row.lineNumber, messages }
    return {
      error,
      row: {
        row: rowNumber,
        lineNumber: row.lineNumber,
        status: 'invalid',
        errors: messages,
      },
    }
  }

  return {
    atomicRow: {
      row: rowNumber,
      lineNumber: row.lineNumber,
      externalId: built.externalId,
      input: {
        accountId,
        amountCentavos: prepared.amountCentavos,
        type: validatedInput.type,
        description: validatedInput.description,
        category: validatedInput.category,
        date: validatedInput.date,
        notes: validatedInput.notes,
        status: validatedInput.status,
        source: validatedInput.source,
        note: validatedInput.note,
        ledgerTreatment: validatedInput.ledgerTreatment,
        reportingTreatment: validatedInput.reportingTreatment,
        stagingBatchId: validatedInput.stagingBatchId,
      },
    },
    row: {
      row: rowNumber,
      lineNumber: row.lineNumber,
      status: 'valid',
      externalId: built.externalId,
      input: importInputForOutput(validatedInput),
      ...(allowDuplicate && duplicate
        ? {
            reason: 'duplicate_override',
            duplicateOverride: importDuplicateOverride(duplicate),
          }
        : potentialDuplicateFields(duplicate)),
      preview: prepared.preview,
    },
  }
}

async function planCsvImportRows({
  dataRows,
  headers,
  account,
  decimalSeparator,
  defaultSource,
  ledgerTreatment,
  reportingTreatment,
  stagingBatchId,
  allowDuplicate,
}: {
  dataRows: CsvRow[]
  headers: string[]
  account: ResolvedImportAccount
  decimalSeparator?: CsvDecimalSeparator
  defaultSource: string
  ledgerTreatment: 'normal' | 'staged_no_balance_impact'
  reportingTreatment: 'normal' | 'exclude_from_cashflow'
  stagingBatchId?: string
  allowDuplicate: boolean
}): Promise<{
  previewRows: ImportRowOutput[]
  atomicRows: AtomicImportRow[]
  errors: ImportValidationIssue[]
}> {
  const previewRows: ImportRowOutput[] = []
  const errors: ImportValidationIssue[] = []
  const atomicRows: AtomicImportRow[] = []
  const currency = normalizeCurrencyCode(account.currency)
  const accountCurrencySymbol = /^[A-Z]{3}$/.test(currency)
    ? new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency,
        currencyDisplay: 'narrowSymbol',
      })
        .formatToParts(0)
        .find((part) => part.type === 'currency')?.value
    : undefined

  for (const [index, row] of dataRows.entries()) {
    const plannedRow = await planCsvImportRow({
      row,
      rowNumber: index + 2,
      headers,
      accountCurrencySymbol,
      account,
      decimalSeparator,
      defaultSource,
      ledgerTreatment,
      reportingTreatment,
      stagingBatchId,
      allowDuplicate,
    })
    previewRows.push(plannedRow.row)
    if (plannedRow.atomicRow) atomicRows.push(plannedRow.atomicRow)
    if (plannedRow.error) errors.push(plannedRow.error)
  }

  return { previewRows, atomicRows, errors }
}

async function planCsvImport({
  text,
  account,
  decimalSeparator,
  defaultSource,
  ledgerTreatment,
  reportingTreatment,
  stagingBatchId,
  allowDuplicate,
}: {
  text: string
  account: ResolvedImportAccount
  decimalSeparator?: CsvDecimalSeparator
  defaultSource: string
  ledgerTreatment: 'normal' | 'staged_no_balance_impact'
  reportingTreatment: 'normal' | 'exclude_from_cashflow'
  stagingBatchId?: string
  allowDuplicate: boolean
}): Promise<CsvImportPlanResult> {
  const planResult = createCsvImportPlan(text)
  if (planResult.kind === 'empty' || planResult.plan.errors.length > 0) return planResult

  if (decimalSeparator === undefined) {
    const { separator, conflict } = inferDecimalSeparator(
      planResult.plan.dataRows,
      planResult.plan.headers.indexOf('amount')
    )
    if (conflict) {
      planResult.plan.errors.push(conflict)
      return planResult
    }
    decimalSeparator = separator
  }

  const plannedRows = await planCsvImportRows({
    dataRows: planResult.plan.dataRows,
    headers: planResult.plan.headers,
    account,
    decimalSeparator,
    defaultSource,
    ledgerTreatment,
    reportingTreatment,
    stagingBatchId,
    allowDuplicate,
  })
  planResult.plan.previewRows.push(...plannedRows.previewRows)
  planResult.plan.atomicRows.push(...plannedRows.atomicRows)
  planResult.plan.errors.push(...plannedRows.errors)
  return planResult
}

function previewImportSummary(plan: CsvImportPlan) {
  return {
    totalRows: plan.dataRows.length,
    validRows: plan.previewRows.filter((row) => row.status === 'valid').length,
    invalidRows: plan.errors.filter((error) => error.row !== null).length,
    skippedRows: plan.previewRows.filter((row) => row.status === 'skipped').length,
    importedRows: 0,
  }
}

function formatCsvValidationFailure({
  previewOnly,
  apply,
  file,
  account,
  plan,
}: {
  previewOnly: boolean
  apply: boolean
  file: string
  account: ResolvedImportAccount
  plan: CsvImportPlan
}) {
  return {
    success: false,
    reason: 'csv_validation_failed',
    dryRun: previewOnly,
    applyRequested: Boolean(apply),
    file,
    account: importAccountOutput(account),
    supportedColumns: importSupportedColumns(),
    ...plan.columnDiagnostics,
    summary: previewImportSummary(plan),
    rows: plan.previewRows,
    errors: plan.errors,
    message: `CSV import has ${plan.errors.length} validation error(s). No rows were imported.`,
  }
}

export const importTransactions: ToolDefinition = {
  name: 'import-transactions',
  description:
    'Preview or apply an import from a regular UTF-8 CSV file up to 20 MB. Required columns: date, description, amount. Optional: type, category, notes, status, currency, source, note, externalId.',
  schema: z.object({
    file: boundedText(
      'CSV file',
      'Path to a regular UTF-8 CSV file up to 20 MB with a header row',
      4096
    ),
    accountId: boundedIdentifier('Account ID', 'Account ID to import transactions into', 128).optional(),
    account: boundedIdentifier(
      'Account reference',
      'Account alias, exact account ID, or exact account name to import transactions into',
      128
    ).optional(),
    decimalSeparator: z
      .enum(['.', ','])
      .optional()
      .describe('Decimal separator for the entire CSV. Omit to infer it from the amount column.'),
    apply: z.boolean().optional().default(false).describe('Apply the import. Omit for preview.'),
    dryRun: z.boolean().optional().default(false).describe('Force preview mode without writes'),
    allowDuplicate: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        'Legacy compatibility flag. It never bypasses identity conflicts or candidate review.'
      ),
    previewToken: boundedText(
      'Preview token',
      'Token returned by a preview of this exact file, options, decisions, and database revision',
      128
    ).optional(),
    decisions: z
      .array(
        z.object({
          candidateIdentityKey: boundedText(
            'Candidate identity key',
            'Preview candidate identity',
            128
          ),
          candidateContentFingerprint: boundedText(
            'Candidate content fingerprint',
            'Preview candidate financial content',
            128
          ),
          existingTransactionId: boundedIdentifier(
            'Existing transaction ID',
            'Candidate existing transaction',
            128
          ),
          existingEvidenceFingerprint: boundedText(
            'Existing evidence fingerprint',
            'Bound existing evidence',
            128
          ),
          decision: z.enum(['distinct', 'keep_existing']),
        })
      )
      .optional()
      .default([]),
    source: boundedText('Source', 'Default source label for imported rows', 120)
      .optional()
      .default('csv-import'),
    ledgerTreatment: z
      .enum(['normal', 'staged_no_balance_impact'])
      .optional()
      .default('normal')
      .describe('Import incomplete history as staged rows without changing balances'),
    reportingTreatment: z
      .enum(['normal', 'exclude_from_cashflow'])
      .optional()
      .default('normal')
      .describe('Default reporting treatment for imported rows'),
    stagingBatchId: boundedText(
      'Staging batch ID',
      'Required when importing staged_no_balance_impact history',
      128
    ).optional(),
  }),
  effects: {
    writesTo: [
      'accounts',
      'transactions',
      'duplicate_review_decisions',
      'audit_log',
      'app_data_state',
    ],
  },
  execute: async (input: ImportTransactionsExecutionInput) => {
    const {
      file,
      accountId,
      account,
      decimalSeparator,
      apply,
      dryRun,
      allowDuplicate,
      source,
      ledgerTreatment,
      reportingTreatment,
      stagingBatchId,
      previewToken,
      decisions,
    } = input
    const requestFailure = validateImportTransactionsRequest({
      apply,
      dryRun,
      ledgerTreatment,
      stagingBatchId,
    })
    if (requestFailure) return requestFailure

    const resolvedAccount = resolveAccountId(accountId, account)
    if (!resolvedAccount.success) return resolvedAccount

    const fileContents = await readCsvImportFile(file)
    if (!fileContents.success) return fileContents.result

    const planResult = await planCsvImport({
      text: fileContents.text,
      account: resolvedAccount,
      decimalSeparator,
      defaultSource: source,
      ledgerTreatment,
      reportingTreatment,
      stagingBatchId,
      allowDuplicate: true,
    })
    if (planResult.kind === 'empty') {
      return {
        success: false,
        reason: 'csv_empty',
        message: 'CSV file is empty or has no header row.',
      }
    }

    const { plan } = planResult
    const previewOnly = !apply || dryRun
    if (plan.errors.length > 0) {
      return formatCsvValidationFailure({
        previewOnly,
        apply,
        file,
        account: resolvedAccount,
        plan,
      })
    }
    try {
      const atomicResult = executeAtomicImport({
        rawContent: fileContents.text,
        rows: plan.atomicRows,
        options: {
          accountId: resolvedAccount.id,
          accountCurrency: resolvedAccount.currency,
          decimalSeparator,
          sourceNamespace: source,
          ledgerTreatment,
          reportingTreatment,
          stagingBatchId,
        },
        decisions,
        previewToken,
        apply: !previewOnly,
      })
      return {
        ...atomicResult,
        dryRun: previewOnly,
        applyRequired: previewOnly && !atomicResult.applyBlocked,
        file,
        account: importAccountOutput(resolvedAccount),
        supportedColumns: importSupportedColumns(),
        ...plan.columnDiagnostics,
        ...(allowDuplicate
          ? {
              warning:
                'allowDuplicate is legacy-only and did not bypass conflicts. Submit candidate-specific decisions from requiredDecisions and preview again.',
            }
          : {}),
      }
    } catch (error) {
      return {
        success: false,
        reason: previewToken ? 'import_preview_stale_or_apply_failed' : 'csv_apply_failed',
        mode: previewToken ? 'reviewed_atomic' : 'unreviewed_atomic',
        file,
        account: importAccountOutput(resolvedAccount),
        message: error instanceof Error ? error.message : String(error),
      }
    }
  },
}

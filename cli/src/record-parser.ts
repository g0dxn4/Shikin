import { parseDecimalCentavos } from '@shikin/finance-core'
import { FX_CURRENCIES } from '@shikin/finance-core/fx'
import dayjs from 'dayjs'
import { fromCentavos } from './money.js'

type RecordTransactionType = 'expense' | 'income'

type TextSpan = {
  start: number
  end: number
}

type RecordParseWarning = {
  type: string
  message: string
}

type RecordAmountCandidate = TextSpan & {
  amount: number
  currency: string | null
  token: string
  selected: boolean
}

type RecordTypeCandidate = {
  type: RecordTransactionType
  term: string
  selected: boolean
}

type RecordDateCandidate = TextSpan & {
  date: string | null
  source: string
  kind: 'relative' | 'iso' | 'month_day' | 'date_range' | 'default_today' | 'invalid'
  selected: boolean
  rangeEndDate?: string
}

type RecordTextCandidate = TextSpan & {
  value: string
  selected: boolean
}

export type ParsedRecordEntry = {
  raw: string
  amount: number | null
  currency: string | null
  type: RecordTransactionType
  description: string | null
  category: string | null
  account: string | null
  date: string | null
  confidence: number
  confidenceLabel: 'low' | 'medium' | 'high'
  parseWarnings: RecordParseWarning[]
  ambiguityReasons: string[]
  candidates: {
    amounts: RecordAmountCandidate[]
    types: RecordTypeCandidate[]
    dates: RecordDateCandidate[]
    categories: RecordTextCandidate[]
    accounts: RecordTextCandidate[]
  }
  explicit: {
    amount: boolean
    type: boolean
    date: boolean
    category: boolean
    account: boolean
  }
}

// Consume the whole number-like token, even when its grouping or precision is invalid.
const RECORD_AMOUNT_PATTERN = /[+-]?(?:\d+|[.,]+\d+)(?:[.,]+\d+)*(?:e[+-]?\d+(?:[.,]+\d+)*)?/gi
const RECORD_CURRENCIES = new Set<string>(FX_CURRENCIES)
const ISO_CURRENCIES = new Set(Intl.supportedValuesOf('currency'))
const CURRENCY_BEFORE_AMOUNT = /(?<![\p{L}\p{N}_])[a-z]{3}\s*/iuy
const CURRENCY_AFTER_AMOUNT = /(\s*)(?:([a-z]{3})(?![\p{L}\p{N}_]))?/iuy
const CATEGORY_TERM = /(?:category|categor(?:í|i\u0301?)a)/u.source
const ACCOUNT_TERM = /(?:account|cuenta)/u.source
const TOMORROW_TERM = /(?:tomorrow|ma(?:ñ|n\u0303?)ana)/u.source
const RELATIVE_DATE_TERM = `(?:today|hoy|yesterday|ayer|${TOMORROW_TERM})`
const CATEGORY_PATTERN = new RegExp(
  String.raw`\b${CATEGORY_TERM}\s+(.+?)(?=\s+(?:${ACCOUNT_TERM}|${RELATIVE_DATE_TERM}|${CATEGORY_TERM})\b|$)`,
  'giu'
)
const ACCOUNT_PATTERN = new RegExp(
  String.raw`\b${ACCOUNT_TERM}\s+(.+?)(?=\s+(?:${CATEGORY_TERM}|${RELATIVE_DATE_TERM})\b|$)`,
  'giu'
)

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  septiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12,
}

type RecordAmountScan = {
  amountCandidates: RecordAmountCandidate[]
  invalidAmount: boolean
  currencyConflict: boolean
}

type RecordParseCandidates = RecordAmountScan & {
  typeCandidates: RecordTypeCandidate[]
  dateCandidates: RecordDateCandidate[]
  explicitDateCandidates: RecordDateCandidate[]
  categoryCandidates: RecordTextCandidate[]
  accountCandidates: RecordTextCandidate[]
}

type RecordCandidateSelection = {
  selectedAmount: RecordAmountCandidate | null
  selectedType: RecordTransactionType
  selectedDate: RecordDateCandidate
  selectedCategory: RecordTextCandidate | null
  selectedAccount: RecordTextCandidate | null
  parseWarnings: RecordParseWarning[]
  ambiguityReasons: string[]
  description: string | null
  confidence: number
}

export function parseRecordEntry(entry: string): ParsedRecordEntry {
  const candidates = collectRecordParseCandidates(entry)
  const selection = selectRecordParseCandidates(entry, candidates)

  return {
    raw: entry,
    amount: selection.selectedAmount?.amount ?? null,
    currency: selection.selectedAmount?.currency ?? null,
    type: selection.selectedType,
    description: selection.description,
    category: selection.selectedCategory?.value ?? null,
    account: selection.selectedAccount?.value ?? null,
    date: selection.selectedDate.date,
    confidence: selection.confidence,
    confidenceLabel: recordConfidenceLabel(selection.confidence),
    parseWarnings: selection.parseWarnings,
    ambiguityReasons: selection.ambiguityReasons,
    candidates: formatRecordCandidates(candidates, selection),
    explicit: {
      amount: selection.selectedAmount !== null,
      type: hasSingleRecordType(candidates.typeCandidates),
      date: selection.selectedDate.kind !== 'default_today',
      category: selection.selectedCategory !== null,
      account: selection.selectedAccount !== null,
    },
  }
}

function collectRecordParseCandidates(entry: string): RecordParseCandidates {
  const urlSpans = findUrlSpans(entry)
  const explicitDateCandidates = findRecordDateCandidates(entry).filter(
    (candidate) => !urlSpans.some((url) => spansOverlap(candidate, url))
  )
  const dateCandidates =
    explicitDateCandidates.length > 0 ? explicitDateCandidates : [defaultRecordDateCandidate()]
  return {
    dateCandidates,
    explicitDateCandidates,
    ...findRecordAmountCandidates(entry, [...urlSpans, ...explicitDateCandidates]),
    typeCandidates: findRecordTypeCandidates(entry),
    categoryCandidates: findRecordTextCandidates(entry, CATEGORY_PATTERN),
    accountCandidates: findRecordTextCandidates(entry, ACCOUNT_PATTERN),
  }
}

function selectRecordParseCandidates(
  entry: string,
  candidates: RecordParseCandidates
): RecordCandidateSelection {
  const selectedAmount = candidates.amountCandidates[0] ?? null
  const selectedType = chooseRecordType(candidates.typeCandidates)
  const selectedDate = candidates.dateCandidates[0]
  const selectedCategory = candidates.categoryCandidates[0] ?? null
  const selectedAccount = candidates.accountCandidates[0] ?? null
  const parseWarnings = buildRecordParseWarnings(candidates)
  const description = buildRecordDescription(entry, [
    ...(selectedAmount ? [selectedAmount] : []),
    ...(selectedCategory ? [selectedCategory] : []),
    ...(selectedAccount ? [selectedAccount] : []),
    ...candidates.explicitDateCandidates,
  ])

  return {
    selectedAmount,
    selectedType,
    selectedDate,
    selectedCategory,
    selectedAccount,
    parseWarnings,
    ambiguityReasons: buildRecordAmbiguityReasons(parseWarnings),
    description,
    confidence: calculateRecordParseConfidence({
      amount: selectedAmount?.amount ?? null,
      currency: selectedAmount?.currency ?? null,
      description,
      typeCandidates: candidates.typeCandidates,
      selectedCategory,
      selectedAccount,
      selectedDate,
      parseWarnings,
    }),
  }
}

function recordConfidenceLabel(confidence: number): 'low' | 'medium' | 'high' {
  return confidence >= 0.8 ? 'high' : confidence >= 0.6 ? 'medium' : 'low'
}

function formatRecordCandidates(
  candidates: RecordParseCandidates,
  selection: RecordCandidateSelection
): ParsedRecordEntry['candidates'] {
  const hasSingleType = hasSingleRecordType(candidates.typeCandidates)
  return {
    amounts: candidates.amountCandidates.map((candidate, index) => ({
      ...candidate,
      selected: index === 0,
    })),
    types: candidates.typeCandidates.map((candidate) => ({
      ...candidate,
      selected: candidate.type === selection.selectedType && hasSingleType,
    })),
    dates: candidates.dateCandidates.map((candidate, index) => ({
      ...candidate,
      selected: index === 0,
    })),
    categories: candidates.categoryCandidates.map((candidate, index) => ({
      ...candidate,
      selected: index === 0,
    })),
    accounts: candidates.accountCandidates.map((candidate, index) => ({
      ...candidate,
      selected: index === 0,
    })),
  }
}

function findRecordAmountCandidates(entry: string, excludedSpans: TextSpan[]): RecordAmountScan {
  const amountCandidates: RecordAmountCandidate[] = []
  let invalidAmount = false
  let currencyConflict = false
  for (const match of entry.matchAll(RECORD_AMOUNT_PATTERN)) {
    const token = match[0]
    const start = match.index
    const end = start + token.length
    if (excludedSpans.some((excluded) => spansOverlap({ start, end }, excluded))) continue

    const before = currencyBeforeAmount(entry, start)
    const prefix = recordCurrencyCode(before?.[0].slice(0, 3))
    if (!prefix && /[\p{L}\p{N}_/.-]/u.test(entry[start - 1] ?? '')) continue

    CURRENCY_AFTER_AMOUNT.lastIndex = end
    const after = CURRENCY_AFTER_AMOUNT.exec(entry)!
    const suffix = recordCurrencyCode(after[2])
    const spaces = after[1].length
    if (!suffix && spaces === 0 && /[\p{L}\p{N}_]/u.test(entry[end] ?? '')) continue

    const amount = parseAmountToken(token)
    if (amount === null) {
      invalidAmount = true
      continue
    }

    if (prefix && suffix && prefix !== suffix) currencyConflict = true
    amountCandidates.push({
      start: prefix && before ? before.index : start,
      end: end + (suffix ? after[0].length : /\w/.test(entry[end + spaces] ?? '') ? spaces : 0),
      amount,
      currency: prefix ?? suffix,
      token,
      selected: false,
    })
  }

  return { amountCandidates, invalidAmount, currencyConflict }
}

function currencyBeforeAmount(entry: string, start: number): RegExpExecArray | null {
  let currencyEnd = start
  while (currencyEnd > 0 && /\s/.test(entry[currencyEnd - 1])) currencyEnd--
  if (currencyEnd < 3) return null
  CURRENCY_BEFORE_AMOUNT.lastIndex = currencyEnd - 3
  return CURRENCY_BEFORE_AMOUNT.exec(entry)
}

function recordCurrencyCode(token: string | undefined): string | null {
  if (!token) return null
  const code = token.toUpperCase()
  // Case-fold the app's currencies; preserve other explicit uppercase ISO codes
  // without treating ordinary words such as "try" or "all" as denominations.
  return RECORD_CURRENCIES.has(code) || ISO_CURRENCIES.has(token) ? code : null
}

function findRecordTypeCandidates(entry: string): RecordTypeCandidate[] {
  const normalized = normalizeRecordText(entry)
  const patterns: Array<{ type: RecordTransactionType; term: string; pattern: RegExp }> = [
    { type: 'income', term: 'pago de anticipo', pattern: /\bpago\s+de\s+anticipo\b/ },
    { type: 'income', term: 'me pagaron', pattern: /\bme\s+pagaron\b/ },
    {
      type: 'income',
      term: 'income',
      pattern:
        /\b(income|salary|paycheck|deposit|deposited|earned|received|ingreso|ingrese|deposite|anticipo)\b/,
    },
    {
      type: 'expense',
      term: 'expense',
      pattern: /\b(expense|spent|paid|bought|purchase|charge|charged|pague|compre|gaste)\b/,
    },
  ]

  return patterns.flatMap(({ type, term, pattern }) =>
    Array.from(normalized.matchAll(new RegExp(pattern, 'g'))).map((match) => ({
      type,
      term: match[0] || term,
      selected: false,
    }))
  )
}

function chooseRecordType(candidates: RecordTypeCandidate[]): RecordTransactionType {
  const uniqueTypes = uniqueRecordTypes(candidates)
  return uniqueTypes.length === 1 ? uniqueTypes[0] : 'expense'
}

function hasSingleRecordType(candidates: RecordTypeCandidate[]): boolean {
  return uniqueRecordTypes(candidates).length === 1
}

function uniqueRecordTypes(candidates: RecordTypeCandidate[]): RecordTransactionType[] {
  return Array.from(new Set(candidates.map((candidate) => candidate.type)))
}

function findRecordDateCandidates(entry: string): RecordDateCandidate[] {
  return uniqueRecordDateCandidates([
    ...findRelativeRecordDateCandidates(entry),
    ...findIsoRecordDateCandidates(entry),
    ...findEnglishRecordDateCandidates(entry),
    ...findSpanishRecordDateCandidates(entry),
  ])
}

function uniqueRecordDateCandidates(candidates: RecordDateCandidate[]): RecordDateCandidate[] {
  return candidates.reduce<RecordDateCandidate[]>((unique, candidate) => {
    if (!unique.some((existing) => spansOverlap(existing, candidate))) {
      unique.push(candidate)
    }
    return unique
  }, [])
}

function findRelativeRecordDateCandidates(entry: string): RecordDateCandidate[] {
  const relativeDates: Array<{ pattern: RegExp; offsetDays: number }> = [
    { pattern: /\b(today|hoy)\b/gi, offsetDays: 0 },
    { pattern: /\b(yesterday|ayer)\b/gi, offsetDays: -1 },
    { pattern: new RegExp(String.raw`\b${TOMORROW_TERM}\b`, 'giu'), offsetDays: 1 },
  ]

  return relativeDates.flatMap(({ pattern, offsetDays }) =>
    Array.from(entry.matchAll(pattern)).map((match) => ({
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      date: relativeIsoDate(offsetDays),
      source: match[0],
      kind: 'relative' as const,
      selected: false,
    }))
  )
}

function findIsoRecordDateCandidates(entry: string): RecordDateCandidate[] {
  return Array.from(entry.matchAll(/\b(\d{4})-(\d+)-(\d+)\b/g), (match) => {
    const [, year, month, day] = match
    const date =
      month.length <= 2 && day.length <= 2
        ? normalizeRecordDate(Number(year), Number(month), Number(day))
        : null
    return {
      start: match.index,
      end: match.index + match[0].length,
      date,
      source: match[0],
      kind: date ? 'iso' : 'invalid',
      selected: false,
    }
  })
}

function findEnglishRecordDateCandidates(entry: string): RecordDateCandidate[] {
  return findMonthDayRecordDateCandidates(
    entry,
    /\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\s+(\d{1,2})(?:\s*[-]\s*(\d{1,2}))?\b/gi,
    (match) => ({ monthName: match[1], startDay: match[2], endDay: match[3] })
  )
}

function findSpanishRecordDateCandidates(entry: string): RecordDateCandidate[] {
  return findMonthDayRecordDateCandidates(
    entry,
    /\b(\d{1,2})(?:\s*(?:al|-)\s*(\d{1,2}))?\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/gi,
    (match) => ({ monthName: match[3], startDay: match[1], endDay: match[2] })
  )
}

function findMonthDayRecordDateCandidates(
  entry: string,
  pattern: RegExp,
  getParts: (match: RegExpMatchArray) => {
    monthName: string
    startDay: string
    endDay: string | undefined
  }
): RecordDateCandidate[] {
  const year = dayjs().year()
  return Array.from(entry.matchAll(pattern), (match) => {
    const { monthName, startDay, endDay } = getParts(match)
    const month = MONTHS[monthName.toLowerCase()]
    const startDate = normalizeRecordDate(year, month, Number(startDay))
    const rangeEndDate = endDay ? normalizeRecordDate(year, month, Number(endDay)) : null
    const valid = startDate !== null && (!endDay || rangeEndDate !== null)
    return {
      start: match.index,
      end: match.index + match[0].length,
      date: valid ? startDate : null,
      source: match[0],
      kind: !valid ? 'invalid' : rangeEndDate ? 'date_range' : 'month_day',
      ...(valid && rangeEndDate ? { rangeEndDate } : {}),
      selected: false,
    }
  })
}

function defaultRecordDateCandidate(): RecordDateCandidate {
  return {
    start: 0,
    end: 0,
    date: relativeIsoDate(0),
    source: 'default',
    kind: 'default_today',
    selected: false,
  }
}

function findRecordTextCandidates(entry: string, pattern: RegExp): RecordTextCandidate[] {
  return Array.from(entry.matchAll(pattern))
    .map((match) => {
      const value = match[1]?.trim()
      if (!value) return null
      return {
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
        value,
        selected: false,
      }
    })
    .filter((candidate): candidate is RecordTextCandidate => candidate !== null)
}

function buildRecordParseWarnings(input: RecordParseCandidates): RecordParseWarning[] {
  const warnings: RecordParseWarning[] = []

  if (input.invalidAmount) {
    warnings.push({
      type: 'amount_invalid',
      message: 'Use a valid amount with consistent grouping and at most two decimal places.',
    })
  } else if (input.amountCandidates.length === 0) {
    warnings.push({ type: 'amount_missing', message: 'No explicit transaction amount was found.' })
  } else if (input.amountCandidates.length > 1) {
    warnings.push({
      type: 'multiple_amounts',
      message: 'Multiple possible amounts were found; the first amount was selected.',
    })
  }

  if (input.currencyConflict) {
    warnings.push({
      type: 'currency_conflict',
      message: 'The currency codes before and after the amount do not match.',
    })
  }

  const typeCount = uniqueRecordTypes(input.typeCandidates).length
  if (typeCount === 0) {
    warnings.push({
      type: 'type_defaulted_to_expense',
      message: 'No explicit income or expense intent was found; expense was selected by default.',
    })
  } else if (typeCount > 1) {
    warnings.push({
      type: 'multiple_types',
      message: 'Both income and expense intent were detected; expense was selected by default.',
    })
  }

  if (input.explicitDateCandidates.some((candidate) => candidate.kind === 'invalid')) {
    warnings.push({
      type: 'date_invalid',
      message: 'An explicit date is not a valid calendar date.',
    })
  }
  const dateRanges = input.explicitDateCandidates.filter(
    (candidate) => candidate.kind === 'date_range'
  )
  if (dateRanges.length > 0) {
    warnings.push({
      type: 'date_range_ambiguous',
      message: 'A date range was found; the first date in the range was selected.',
    })
  }
  if (input.explicitDateCandidates.length > 1) {
    warnings.push({
      type: 'multiple_dates',
      message: 'Multiple possible dates were found; the first date was selected.',
    })
  }
  if (input.explicitDateCandidates.length === 0) {
    warnings.push({
      type: 'date_defaulted_to_today',
      message: 'No explicit date was found; today was selected by default.',
    })
  }

  return warnings
}

function buildRecordAmbiguityReasons(warnings: RecordParseWarning[]): string[] {
  return warnings
    .map((warning) => warning.type)
    .filter((type) =>
      [
        'amount_missing',
        'multiple_amounts',
        'multiple_types',
        'date_range_ambiguous',
        'multiple_dates',
      ].includes(type)
    )
}

function calculateRecordParseConfidence(input: {
  amount: number | null
  currency: string | null
  description: string | null
  typeCandidates: RecordTypeCandidate[]
  selectedCategory: RecordTextCandidate | null
  selectedAccount: RecordTextCandidate | null
  selectedDate: RecordDateCandidate
  parseWarnings: RecordParseWarning[]
}): number {
  let score = 0
  if (input.amount !== null) score += 0.35
  if (input.description) score += 0.2
  if (hasSingleRecordType(input.typeCandidates)) score += 0.15
  else if (input.typeCandidates.length === 0) score += 0.05
  if (input.selectedDate.kind !== 'default_today') score += 0.1
  else score += 0.05
  if (input.selectedCategory) score += 0.05
  if (input.selectedAccount) score += 0.05
  if (input.currency) score += 0.05
  if (input.parseWarnings.some((warning) => warning.type === 'multiple_amounts')) score -= 0.15
  if (input.parseWarnings.some((warning) => warning.type === 'multiple_types')) score -= 0.15
  if (input.parseWarnings.some((warning) => warning.type === 'date_range_ambiguous')) score -= 0.1
  if (input.parseWarnings.some((warning) => warning.type === 'amount_missing')) score -= 0.35
  if (!input.description) score -= 0.15

  return Math.max(0, Math.min(1, Number(score.toFixed(2))))
}

function buildRecordDescription(entry: string, spans: TextSpan[]): string | null {
  const description = removeRecordSpans(entry, spans).replace(/\s+/g, ' ').trim()
  return description || null
}

function removeRecordSpans(value: string, spans: TextSpan[]): string {
  return spans
    .filter((span) => span.end > span.start)
    .sort((left, right) => right.start - left.start)
    .reduce((result, span) => `${result.slice(0, span.start)} ${result.slice(span.end)}`, value)
}

function findUrlSpans(entry: string): TextSpan[] {
  return Array.from(entry.matchAll(/\b(?:https?:\/\/|www\.)\S+/gi)).map((match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }))
}

function spansOverlap(left: TextSpan, right: TextSpan): boolean {
  return left.start < right.end && right.start < left.end
}

function normalizeRecordText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function normalizeRecordDate(year: number, month: number, day: number): string | null {
  const date = dayjs(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`)
  if (
    !date.isValid() ||
    date.year() !== year ||
    date.month() + 1 !== month ||
    date.date() !== day
  ) {
    return null
  }
  return date.format('YYYY-MM-DD')
}

function relativeIsoDate(offsetDays: number): string {
  return dayjs().add(offsetDays, 'day').format('YYYY-MM-DD')
}

function parseAmountToken(token: string): number | null {
  const commaGrouped = /^([+-]?\d{1,3}(?:,\d{3})+)(\.\d+)?$/.exec(token)
  const dotGrouped = commaGrouped ? null : /^([+-]?\d{1,3}(?:\.\d{3})+)(,\d+)?$/.exec(token)
  const normalized = commaGrouped
    ? commaGrouped[1].replaceAll(',', '') + (commaGrouped[2] ?? '')
    : dotGrouped
      ? dotGrouped[1].replaceAll('.', '') + (dotGrouped[2] ?? '').replace(',', '.')
      : token.replace(',', '.')
  const parsed = parseDecimalCentavos(normalized)
  return parsed.ok ? fromCentavos(parsed.centavos) : null
}

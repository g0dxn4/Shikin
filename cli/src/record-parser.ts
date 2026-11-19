import dayjs from 'dayjs'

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
  date: string
  source: string
  kind: 'relative' | 'iso' | 'month_day' | 'date_range' | 'default_today'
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
  date: string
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

const RECORD_AMOUNT_PATTERN =
  /(-?(?:\d{1,3}(?:[,.]\d{3})+(?:[,.]\d{1,2})?|\d+(?:[,.]\d{1,2})?))\s*([A-Z]{3})?\b/g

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

type RecordParseCandidates = {
  amountCandidates: RecordAmountCandidate[]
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
  const dateCandidates = findRecordDateCandidates(entry)
  const explicitDateCandidates = dateCandidates.filter(
    (candidate) => candidate.kind !== 'default_today'
  )

  return {
    dateCandidates,
    explicitDateCandidates,
    amountCandidates: findRecordAmountCandidates(entry, [
      ...findUrlSpans(entry),
      ...explicitDateCandidates,
    ]),
    typeCandidates: findRecordTypeCandidates(entry),
    categoryCandidates: findRecordTextCandidates(
      entry,
      /\b(?:category|categoria)\s+(.+?)(?=\s+(?:account|cuenta|today|yesterday|tomorrow|hoy|ayer|manana|category|categoria)\b|$)/gi
    ),
    accountCandidates: findRecordTextCandidates(
      entry,
      /\b(?:account|cuenta)\s+(.+?)(?=\s+(?:category|categoria|today|yesterday|tomorrow|hoy|ayer|manana)\b|$)/gi
    ),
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
  const parseWarnings = buildRecordParseWarnings({
    amountCandidates: candidates.amountCandidates,
    typeCandidates: candidates.typeCandidates,
    explicitDateCandidates: candidates.explicitDateCandidates,
    selectedAmount,
  })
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

function findRecordAmountCandidates(
  entry: string,
  excludedSpans: TextSpan[]
): RecordAmountCandidate[] {
  return Array.from(entry.matchAll(RECORD_AMOUNT_PATTERN))
    .map((match): RecordAmountCandidate | null => {
      const token = match[1]
      const amount = parseAmountToken(token)
      if (amount === null) return null

      const start = match.index ?? 0
      const end = (match.index ?? 0) + match[0].length
      const span = { start, end }
      const previous = start > 0 ? entry[start - 1] : ''
      if (previous && /[\w/.-]/.test(previous)) return null
      if (excludedSpans.some((excluded) => spansOverlap(span, excluded))) return null

      return {
        ...span,
        amount,
        currency: match[2] ? match[2].toUpperCase() : null,
        token,
        selected: false,
      }
    })
    .filter((candidate): candidate is RecordAmountCandidate => candidate !== null)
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
  const candidates = uniqueRecordDateCandidates([
    ...findRelativeRecordDateCandidates(entry),
    ...findIsoRecordDateCandidates(entry),
    ...findEnglishRecordDateCandidates(entry),
    ...findSpanishRecordDateCandidates(entry),
  ])

  return candidates.length > 0 ? candidates : [defaultRecordDateCandidate()]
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
    { pattern: /\b(tomorrow|manana)\b/gi, offsetDays: 1 },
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
  return Array.from(entry.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)).flatMap((match) => {
    const date = normalizeRecordDate(Number(match[1]), Number(match[2]), Number(match[3]))
    if (!date) return []

    return [
      {
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
        date,
        source: match[0],
        kind: 'iso' as const,
        selected: false,
      },
    ]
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
  return Array.from(entry.matchAll(pattern)).flatMap((match) => {
    const { monthName, startDay, endDay } = getParts(match)
    const month = MONTHS[monthName.toLowerCase()]
    const startDate = normalizeRecordDate(dayjs().year(), month, Number(startDay))
    if (!startDate) return []

    const rangeEndDate = endDay ? normalizeRecordDate(dayjs().year(), month, Number(endDay)) : null
    return [
      {
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
        date: startDate,
        source: match[0],
        kind: rangeEndDate ? 'date_range' : 'month_day',
        ...(rangeEndDate ? { rangeEndDate } : {}),
        selected: false,
      },
    ]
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

function buildRecordParseWarnings(input: {
  amountCandidates: RecordAmountCandidate[]
  typeCandidates: RecordTypeCandidate[]
  explicitDateCandidates: RecordDateCandidate[]
  selectedAmount: RecordAmountCandidate | null
}): RecordParseWarning[] {
  const warnings: RecordParseWarning[] = []

  if (!input.selectedAmount) {
    warnings.push({ type: 'amount_missing', message: 'No explicit transaction amount was found.' })
  } else if (input.amountCandidates.length > 1) {
    warnings.push({
      type: 'multiple_amounts',
      message: 'Multiple possible amounts were found; the first amount was selected.',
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
  const description = removeRecordSpans(entry, spans)
    .replace(/\b(?:today|yesterday|tomorrow|hoy|ayer|manana)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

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

function parseAmountToken(value: string): number | null {
  const token = value.trim()
  const lastComma = token.lastIndexOf(',')
  const lastDot = token.lastIndexOf('.')
  const decimalSeparator = lastComma > lastDot ? ',' : lastDot > lastComma ? '.' : null
  let normalized = token

  if (lastComma !== -1 && lastDot !== -1 && decimalSeparator) {
    const thousandsSeparator = decimalSeparator === ',' ? '.' : ','
    normalized = token.split(thousandsSeparator).join('').replace(decimalSeparator, '.')
  } else if (decimalSeparator) {
    const separatorIndex = decimalSeparator === ',' ? lastComma : lastDot
    const decimals = token.length - separatorIndex - 1
    const looksLikeThousands = decimals === 3 && /^-?\d{1,3}([,.]\d{3})+$/.test(token)
    normalized = looksLikeThousands
      ? token.split(decimalSeparator).join('')
      : token.replace(decimalSeparator, '.')
  }

  const amount = Number(normalized)
  return Number.isFinite(amount) ? amount : null
}

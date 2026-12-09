import { z } from 'zod'

/**
 * Validation seam for CLI and MCP tool input.
 *
 * Tool schemas run on Zod 4, but the issues that reach the CLI `issues` array, the MCP
 * `validation_error` envelope, CSV-import row messages and plugin manifest diagnostics keep the
 * Zod 3 wire format Shikin has always published: Zod 3 issue codes, field names, field order and
 * default English messages. Importing this module installs the Zod 3 default messages globally
 * (Zod 4 only consults them when a schema did not supply its own message);
 * `parseToolInput`/`safeParseToolInput` additionally reshape every issue into the Zod 3 form.
 */

type ToolInputIssue = {
  code: string
  path: Array<string | number>
  message: string
  [field: string]: unknown
}

type IssueSource = {
  readonly code?: string
  readonly input?: unknown
  readonly [field: string]: unknown
}

type LegacyFields = {
  fields: Record<string, unknown>
  /** Zod 3 placed `message` before `path` when the issue data carried its own message slot. */
  messageBeforePath: boolean
}

type NumberCheckDef = {
  check?: string
  value?: unknown
  inclusive?: boolean
  error?: (issue: Record<string, unknown>) => unknown
}

z.config({ customError: (issue) => legacyMessage(issue) })

/** Removes optional/nullable/default wrappers and transforms, returning the schema that validates the value. */
export function unwrapSchema(schema: z.ZodType): z.ZodType {
  let current = schema
  for (;;) {
    if (
      current instanceof z.ZodOptional ||
      current instanceof z.ZodNullable ||
      current instanceof z.ZodDefault ||
      current instanceof z.ZodPrefault
    ) {
      current = current.unwrap() as z.ZodType
    } else if (current instanceof z.ZodPipe && current.out instanceof z.ZodTransform) {
      current = current.in as z.ZodType
    } else {
      return current
    }
  }
}

/**
 * The description a schema carried under Zod 3, which copied a schema's description onto the
 * optional/nullable/default/transform wrappers built around it. Zod 4 wrappers only carry
 * descriptions set on themselves.
 */
export function schemaDescription(schema: z.ZodType): string | undefined {
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault ||
    schema instanceof z.ZodPrefault
  ) {
    return schema.description ?? schemaDescription(schema.unwrap() as z.ZodType)
  }
  if (schema instanceof z.ZodPipe && schema.out instanceof z.ZodTransform) {
    return schema.description ?? schemaDescription(schema.in as z.ZodType)
  }
  return schema.description
}

export function safeParseToolInput<T extends z.ZodType>(
  schema: T,
  input: unknown
): z.ZodSafeParseResult<z.output<T>> {
  const result = schema.safeParse(input, { reportInput: true })
  if (result.success) return result
  return {
    success: false,
    error: new z.ZodError(toLegacyIssues(schema, result.error.issues) as never),
  } as z.ZodSafeParseResult<z.output<T>>
}

export function parseToolInput<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input, { reportInput: true })
  if (result.success) return result.data
  throw new z.ZodRealError(toLegacyIssues(schema, result.error.issues) as never)
}

type UnknownKeys = {
  path: Array<string | number>
  keys: string[]
  shape: Record<string, z.ZodType>
}

/**
 * `parseToolInput` for MCP and CLI tool calls: Zod strips unknown keys by default, which turns a
 * misplaced filter into a silently broader answer. Every object the schema does not declare as
 * open reports its extra keys as `unrecognized_keys`, with a hint naming the field that was
 * probably meant. `unknownKeyHint` is appended for top-level keys with no close match.
 */
export function parseStrictToolInput<T extends z.ZodType>(
  schema: T,
  input: unknown,
  { unknownKeyHint }: { unknownKeyHint?: string } = {}
): z.output<T> {
  const found: UnknownKeys[] = []
  collectUnknownKeys(schema, input, [], found)
  const result = schema.safeParse(input, { reportInput: true })
  if (result.success && found.length === 0) return result.data

  const unknown = found.map((entry) => unknownKeysIssue(schema, entry, unknownKeyHint))
  const reported = new Set(unknown.map((issue) => JSON.stringify(issue.path)))
  // Zod reports extra keys of `.strict()` objects itself; keep only the hinted copy.
  const parsed = result.success ? [] : toLegacyIssues(schema, result.error.issues)
  throw new z.ZodRealError([
    ...unknown,
    ...parsed.filter(
      (issue) => !(issue.code === 'unrecognized_keys' && reported.has(JSON.stringify(issue.path)))
    ),
  ] as never)
}

function collectUnknownKeys(
  schema: z.ZodType,
  input: unknown,
  path: Array<string | number>,
  found: UnknownKeys[]
): void {
  const leaf = unwrapSchema(schema)
  if (leaf instanceof z.ZodObject) {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return
    const shape = leaf.shape as Record<string, z.ZodType>
    const { catchall } = leaf.def
    if (!catchall || catchall instanceof z.ZodNever) {
      const keys = Object.keys(input).filter((key) => !Object.hasOwn(shape, key))
      if (keys.length > 0) found.push({ path, keys, shape })
    }
    for (const [key, field] of Object.entries(shape)) {
      if (!Object.hasOwn(input, key)) continue
      const value = (input as Record<string, unknown>)[key]
      if (value !== undefined) collectUnknownKeys(field, value, [...path, key], found)
    }
  } else if (leaf instanceof z.ZodArray) {
    if (Array.isArray(input)) {
      input.forEach((item, index) =>
        collectUnknownKeys(leaf.element as z.ZodType, item, [...path, index], found)
      )
    }
  } else if (leaf instanceof z.ZodRecord) {
    if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
      for (const [key, value] of Object.entries(input)) {
        collectUnknownKeys(leaf.valueType as z.ZodType, value, [...path, key], found)
      }
    }
  }
}

function unknownKeysIssue(
  root: z.ZodType,
  { path, keys, shape }: UnknownKeys,
  unknownKeyHint: string | undefined
): ToolInputIssue {
  const deepPaths = listFieldPaths(root, '', 0)
  const hints = keys.map((key) => {
    const suggestion = suggestField(key, shape, path, deepPaths)
    if (suggestion) return `'${suggestion}' instead of '${key}'`
    return undefined
  })
  const suggestions = hints.filter((hint) => hint !== undefined)
  let message = `Unrecognized key(s) in object: ${joinValues(keys, ', ')}`
  if (suggestions.length > 0) message += `. Did you mean ${suggestions.join(', ')}?`
  else if (path.length === 0 && unknownKeyHint) message += `. ${unknownKeyHint}`
  return { code: 'unrecognized_keys', keys, path, message }
}

function suggestField(
  key: string,
  shape: Record<string, z.ZodType>,
  path: ReadonlyArray<string | number>,
  deepPaths: ReadonlyArray<{ label: string; key: string }>
): string | undefined {
  const wanted = normalizeFieldName(key)
  const prefix = fieldLabel(path)
  const sibling = Object.keys(shape).find((candidate) => {
    const normalized = normalizeFieldName(candidate)
    const tolerance = wanted.length >= 6 ? 2 : wanted.length >= 4 ? 1 : 0
    return editDistance(wanted, normalized) <= tolerance
  })
  if (sibling) return `${prefix}${sibling}`
  return deepPaths.find((candidate) => normalizeFieldName(candidate.key) === wanted)?.label
}

/** Case, punctuation and plural-insensitive field name: `categoryId` matches `categoryIds`. */
function normalizeFieldName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/s$/, '')
}

/** A tool input path as clients write it: `scope.categoryIds`, `splits[].amountCentavos`. */
function fieldLabel(path: ReadonlyArray<string | number>): string {
  if (path.length === 0) return ''
  const label = path.map((part) => (typeof part === 'number' ? '[]' : `.${part}`)).join('')
  return `${label.replace(/^\./, '')}.`
}

function listFieldPaths(
  schema: z.ZodType,
  prefix: string,
  depth: number
): Array<{ label: string; key: string }> {
  const leaf = unwrapSchema(schema)
  if (!(leaf instanceof z.ZodObject) || depth > 3) return []
  const paths: Array<{ label: string; key: string }> = []
  const nested: Array<{ field: z.ZodType; prefix: string }> = []
  for (const [key, field] of Object.entries(leaf.shape as Record<string, z.ZodType>)) {
    paths.push({ label: `${prefix}${key}`, key })
    const inner = unwrapSchema(field)
    nested.push(
      inner instanceof z.ZodArray
        ? { field: inner.element as z.ZodType, prefix: `${prefix}${key}[].` }
        : { field: inner, prefix: `${prefix}${key}.` }
    )
  }
  for (const entry of nested) paths.push(...listFieldPaths(entry.field, entry.prefix, depth + 1))
  return paths
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }
    previous = row
  }
  return previous[b.length]
}

function toLegacyIssues(root: z.ZodType, issues: readonly z.core.$ZodIssue[]): ToolInputIssue[] {
  const legacy: ToolInputIssue[] = []
  const typeFailures = new Set<string>()

  for (const issue of issues) {
    const path = issue.path as Array<string | number>
    const pathKey = JSON.stringify(path)
    // Zod 4 still runs length checks on any value with a `.length` after its type check failed;
    // Zod 3 stopped validating a value at its first type failure.
    if (typeFailures.has(pathKey)) continue
    if (issue.code === 'invalid_type' || issue.code === 'invalid_value') typeFailures.add(pathKey)

    // Zod 3 had no safe-integer bound; it only reported the field's own limits. Zod 4 reports its
    // implicit `.int()` bound with origin `int`; an explicit `.max(Number.MAX_SAFE_INTEGER)` is a
    // field limit with origin `number` and stays.
    const safeIntegerBound =
      (issue.code === 'too_big' &&
        issue.origin === 'int' &&
        issue.maximum === Number.MAX_SAFE_INTEGER) ||
      (issue.code === 'too_small' &&
        issue.origin === 'int' &&
        issue.minimum === Number.MIN_SAFE_INTEGER)
    const sameFieldIssue = issues.some(
      (other) => other !== issue && JSON.stringify(other.path) === pathKey
    )
    if (safeIntegerBound && sameFieldIssue) continue

    const leaf = schemaAtPath(root, path)
    if (leaf instanceof z.ZodNumber && typeof issue.input === 'number') {
      const replayed = replayAbortedNumberChecks(issue, leaf, issue.input, path)
      if (replayed) {
        legacy.push(...replayed)
        continue
      }
    }

    legacy.push(withPath(legacyFields({ ...issue }, leaf), issue.message, path))
  }

  // Zod 3 checked an array's length before its elements; Zod 4 checks it afterwards.
  for (let index = 0; index < legacy.length; index++) {
    const issue = legacy[index]
    if ((issue.code !== 'too_small' && issue.code !== 'too_big') || issue.type !== 'array') continue
    const firstElementIssue = legacy.findIndex(
      (other) =>
        other.path.length > issue.path.length &&
        issue.path.every((key, position) => other.path[position] === key)
    )
    if (firstElementIssue !== -1 && firstElementIssue < index) {
      legacy.splice(index, 1)
      legacy.splice(firstElementIssue, 0, issue)
    }
  }

  return legacy
}

/**
 * Zod 4 stops at the first non-integer or non-finite number; Zod 3 kept evaluating the remaining
 * number checks and reported every failure. Replay those checks so the issue list stays complete.
 */
function replayAbortedNumberChecks(
  issue: z.core.$ZodIssue,
  leaf: z.ZodNumber,
  input: number,
  path: Array<string | number>
): ToolInputIssue[] | null {
  // Number checks expose their definition only through the untyped check internals.
  const checks = (leaf.def.checks ?? []).map((check) => check._zod.def as NumberCheckDef)
  const integerCheck = checks.findIndex((check) => check.check === 'number_format')

  let replayFrom: number
  let issues: ToolInputIssue[]
  if (issue.code === 'invalid_type' && isNonFiniteNumber(input)) {
    replayFrom = 0
    issues =
      integerCheck >= 0 ? [] : [withPath(legacyFields({ ...issue }, leaf), issue.message, path)]
  } else if (issue.code === 'invalid_type' && issue.expected === 'int') {
    replayFrom = integerCheck
    issues = []
  } else {
    return null
  }

  for (const check of checks.slice(replayFrom)) {
    const fields = failedNumberCheck(check, input)
    if (!fields) continue
    const custom: unknown = check.error?.({ ...fields, input, path })
    let message = legacyDefaultMessage(fields)
    if (typeof custom === 'string') message = custom
    else if (custom && typeof custom === 'object' && 'message' in custom) {
      if (typeof custom.message === 'string') message = custom.message
    }
    issues.push(withPath({ fields, messageBeforePath: true }, message, path))
  }

  return issues
}

function failedNumberCheck(check: NumberCheckDef, input: number): Record<string, unknown> | null {
  switch (check.check) {
    case 'number_format':
      return Number.isInteger(input)
        ? null
        : { code: 'invalid_type', expected: 'integer', received: 'float' }
    case 'greater_than': {
      const minimum = check.value as number
      const ok = check.inclusive ? input >= minimum : input > minimum
      return ok
        ? null
        : { code: 'too_small', minimum, type: 'number', inclusive: check.inclusive, exact: false }
    }
    case 'less_than': {
      const maximum = check.value as number
      const ok = check.inclusive ? input <= maximum : input < maximum
      return ok
        ? null
        : { code: 'too_big', maximum, type: 'number', inclusive: check.inclusive, exact: false }
    }
    default:
      return null
  }
}

function withPath(
  { fields, messageBeforePath }: LegacyFields,
  message: string,
  path: Array<string | number>
): ToolInputIssue {
  return (
    messageBeforePath ? { ...fields, message, path } : { ...fields, path, message }
  ) as ToolInputIssue
}

function legacyMessage(issue: IssueSource): string {
  return legacyDefaultMessage(
    legacyFields(issue, issue.inst instanceof z.ZodType ? issue.inst : undefined).fields
  )
}

/** Maps a Zod 4 issue (raw or finalized) to the Zod 3 issue fields, excluding `path` and `message`. */
function legacyFields(issue: IssueSource, leaf: z.ZodType | undefined): LegacyFields {
  const input = issue.input
  switch (issue.code) {
    case 'invalid_type': {
      if (issue.expected === 'int') {
        return {
          fields: { code: 'invalid_type', expected: 'integer', received: 'float' },
          messageBeforePath: true,
        }
      }
      if (issue.expected === 'number' && isNonFiniteNumber(input)) {
        return { fields: { code: 'not_finite' }, messageBeforePath: true }
      }
      const expected = issue.expected === 'record' ? 'object' : issue.expected
      return {
        fields: { code: 'invalid_type', expected, received: parsedType(input) },
        messageBeforePath: false,
      }
    }
    case 'invalid_value': {
      const values = Array.isArray(issue.values) ? issue.values : []
      if (leaf instanceof z.ZodLiteral) {
        return {
          fields: { received: input, code: 'invalid_literal', expected: values[0] },
          messageBeforePath: false,
        }
      }
      if (typeof input === 'string') {
        return {
          fields: { received: input, code: 'invalid_enum_value', options: [...values] },
          messageBeforePath: false,
        }
      }
      return {
        fields: { expected: joinValues(values), received: parsedType(input), code: 'invalid_type' },
        messageBeforePath: false,
      }
    }
    case 'too_small':
    case 'too_big': {
      const limitKey = issue.code === 'too_small' ? 'minimum' : 'maximum'
      return {
        fields: {
          code: issue.code,
          [limitKey]: issue[limitKey],
          // Zod 4 reports its safe-integer bound with origin `int`; Zod 3 only knew `number`.
          type: issue.origin === 'int' ? 'number' : issue.origin,
          inclusive: issue.inclusive,
          exact: false,
        },
        messageBeforePath: true,
      }
    }
    case 'invalid_format':
      return issue.format === 'regex'
        ? { fields: { validation: 'regex', code: 'invalid_string' }, messageBeforePath: true }
        : {
            fields: { code: 'invalid_string', validation: issue.format },
            messageBeforePath: true,
          }
    case 'unrecognized_keys':
      return { fields: { code: 'unrecognized_keys', keys: issue.keys }, messageBeforePath: false }
    default:
      return { fields: { ...publicFields(issue) }, messageBeforePath: true }
  }
}

/** Zod 3 `errorMap` default English messages for the issue codes tool input can produce. */
function legacyDefaultMessage(fields: Record<string, unknown>): string {
  switch (fields.code) {
    case 'invalid_type':
      return fields.received === 'undefined'
        ? 'Required'
        : `Expected ${String(fields.expected)}, received ${String(fields.received)}`
    case 'invalid_literal':
      return `Invalid literal value, expected ${JSON.stringify(fields.expected)}`
    case 'unrecognized_keys':
      return `Unrecognized key(s) in object: ${joinValues(Array.isArray(fields.keys) ? fields.keys : [], ', ')}`
    case 'invalid_enum_value':
      return `Invalid enum value. Expected ${joinValues(Array.isArray(fields.options) ? fields.options : [])}, received '${String(fields.received)}'`
    case 'invalid_string':
      return fields.validation === 'regex' ? 'Invalid' : `Invalid ${String(fields.validation)}`
    case 'too_small':
      return tooSmallMessage(fields)
    case 'too_big':
      return tooBigMessage(fields)
    case 'not_finite':
      return 'Number must be finite'
    default:
      return 'Invalid input'
  }
}

function tooSmallMessage({ type, inclusive, minimum }: Record<string, unknown>): string {
  const limit = String(minimum)
  if (type === 'array')
    return `Array must contain ${inclusive ? 'at least' : 'more than'} ${limit} element(s)`
  if (type === 'string')
    return `String must contain ${inclusive ? 'at least' : 'over'} ${limit} character(s)`
  if (type === 'number')
    return `Number must be ${inclusive ? 'greater than or equal to ' : 'greater than '}${limit}`
  return 'Invalid input'
}

function tooBigMessage({ type, inclusive, maximum }: Record<string, unknown>): string {
  const limit = String(maximum)
  if (type === 'array')
    return `Array must contain ${inclusive ? 'at most' : 'less than'} ${limit} element(s)`
  if (type === 'string')
    return `String must contain ${inclusive ? 'at most' : 'under'} ${limit} character(s)`
  if (type === 'number')
    return `Number must be ${inclusive ? 'less than or equal to' : 'less than'} ${limit}`
  return 'Invalid input'
}

function publicFields(issue: IssueSource): Record<string, unknown> {
  const {
    path: _path,
    message: _message,
    input: _input,
    inst: _inst,
    continue: _continue,
    ...rest
  } = issue
  return rest
}

function schemaAtPath(
  root: z.ZodType,
  path: ReadonlyArray<string | number>
): z.ZodType | undefined {
  let current: z.ZodType | undefined = unwrapSchema(root)
  for (const key of path) {
    if (current instanceof z.ZodObject) current = current.shape[key] as z.ZodType | undefined
    else if (current instanceof z.ZodArray) current = current.element as z.ZodType
    else if (current instanceof z.ZodRecord) current = current.valueType as z.ZodType
    else return undefined
    if (!current) return undefined
    current = unwrapSchema(current)
  }
  return current
}

function isNonFiniteNumber(value: unknown): boolean {
  return typeof value === 'number' && !Number.isFinite(value) && !Number.isNaN(value)
}

function joinValues(values: readonly unknown[], separator = ' | '): string {
  return values.map((value) => (typeof value === 'string' ? `'${value}'` : value)).join(separator)
}

/** Zod 3 `getParsedType`, used for the `received` field. */
function parsedType(value: unknown): string {
  switch (typeof value) {
    case 'number':
      return Number.isNaN(value) ? 'nan' : 'number'
    case 'object':
      if (Array.isArray(value)) return 'array'
      if (value === null) return 'null'
      return 'object'
    default:
      return typeof value
  }
}

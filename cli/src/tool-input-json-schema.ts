import { z } from 'zod'
import { schemaDescription } from './tool-input.js'

/**
 * Tool input JSON Schema exactly as MCP clients have always received it from Shikin.
 *
 * Tools are registered with the MCP SDK as raw shapes, and the SDK lists each one as a plain
 * (unknown-key-stripping) object built from that shape. Under Zod 3 it serialized that object with
 * zod-to-json-schema 3.x: shared field schemas reused through `$ref`, objects closed with
 * `additionalProperties: false`, wrapper descriptions inherited from the wrapped schema, and
 * check-free nullable primitives as type arrays. Parameterless tools always went through the
 * SDK's Zod 4 Mini empty object instead. Zod 4's own converter emits different documents, so this
 * module reproduces the established ones from the Zod 4 schemas. It supports exactly the schema
 * kinds tool inputs use and throws on anything else, so a new kind fails loudly in tests.
 */

export type JsonSchema = Record<string, unknown>

type Refs = {
  currentPath: string[]
  /** Path of the object property being emitted; an optional property is listed without `anyOf`. */
  propertyPath: string[] | undefined
  /** First emission path of every schema instance; later uses become `$ref`s. */
  seen: Map<z.ZodType, string[]>
}

/** The fields tool-input checks carry; Zod exposes check definitions only as untyped internals. */
type CheckDef = {
  check: string
  format?: string
  pattern?: RegExp
  minimum?: number
  maximum?: number
  length?: number
  value?: number
  inclusive?: boolean
}

const DRAFT_07 = 'http://json-schema.org/draft-07/schema#'

export function toolInputJsonSchema(shape: Record<string, z.ZodType>): JsonSchema {
  if (Object.keys(shape).length === 0) return { type: 'object', properties: {}, $schema: DRAFT_07 }
  const root = parseShape(shape, undefined, {
    currentPath: ['#'],
    propertyPath: undefined,
    seen: new Map(),
  })
  root.$schema = DRAFT_07
  return root
}

function parseDef(schema: z.ZodType, refs: Refs): JsonSchema | undefined {
  const seenPath = refs.seen.get(schema)
  if (seenPath) return { $ref: seenPath.join('/') }
  refs.seen.set(schema, refs.currentPath)

  const json = parseType(schema, refs)
  const description = schemaDescription(schema)
  if (json && description) json.description = description
  return json
}

function parseType(schema: z.ZodType, refs: Refs): JsonSchema | undefined {
  if (schema instanceof z.ZodObject) {
    return parseShape(schema.shape, schema.def.catchall as z.ZodType | undefined, refs)
  }
  if (schema instanceof z.ZodString) return parseString(schema)
  if (schema instanceof z.ZodNumber) return parseNumber(schema)
  if (schema instanceof z.ZodBoolean) return { type: 'boolean' }
  if (schema instanceof z.ZodEnum) return { type: 'string', enum: [...schema.options] }
  if (schema instanceof z.ZodLiteral) {
    const value: unknown = schema.value
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return { type: typeof value, const: value }
    }
  }
  if (schema instanceof z.ZodArray) return parseArray(schema, refs)
  if (schema instanceof z.ZodRecord && checksOf(schema.keyType).length === 0) {
    return {
      type: 'object',
      additionalProperties:
        parseDef(schema.valueType as z.ZodType, {
          ...refs,
          currentPath: [...refs.currentPath, 'additionalProperties'],
        }) ?? true,
    }
  }
  if (schema instanceof z.ZodUnknown || schema instanceof z.ZodAny) return {}
  if (schema instanceof z.ZodOptional) return parseOptional(schema, refs)
  if (schema instanceof z.ZodNullable) return parseNullable(schema, refs)
  if (schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault) {
    return { ...parseDef(schema.unwrap() as z.ZodType, refs), default: schema.def.defaultValue }
  }
  if (schema instanceof z.ZodPipe && schema.out instanceof z.ZodTransform) {
    return parseDef(schema.in as z.ZodType, refs)
  }
  throw new Error(`Unsupported tool input schema type: ${schema.type}`)
}

function parseShape(
  shape: Record<string, z.core.$ZodType>,
  catchall: z.ZodType | undefined,
  refs: Refs
): JsonSchema {
  const properties: Record<string, JsonSchema> = {}
  const result: JsonSchema = { type: 'object', properties }
  const required: string[] = []

  for (const [name, property] of Object.entries(shape)) {
    const propertyPath = [...refs.currentPath, 'properties', name]
    const parsed = parseDef(property as z.ZodType, {
      ...refs,
      currentPath: propertyPath,
      propertyPath,
    })
    if (!parsed) continue
    properties[name] = parsed
    if (!isOptional(property as z.ZodType)) required.push(name)
  }

  if (required.length) result.required = required

  // No catchall is Zod's default strip mode; `.strict()` sets `never`, `.passthrough()` `unknown`.
  if (!catchall || catchall instanceof z.ZodNever) result.additionalProperties = false
  else if (catchall instanceof z.ZodUnknown) result.additionalProperties = true
  else {
    result.additionalProperties = parseDef(catchall, {
      ...refs,
      currentPath: [...refs.currentPath, 'additionalProperties'],
    })
  }

  return result
}

function isOptional(schema: z.ZodType): boolean {
  try {
    return schema.isOptional()
  } catch {
    return true
  }
}

function parseString(schema: z.ZodString): JsonSchema {
  const result: JsonSchema = { type: 'string' }

  for (const check of checksOf(schema)) {
    switch (check.check) {
      case 'min_length':
        result.minLength = Math.max(Number(result.minLength ?? check.minimum), Number(check.minimum))
        break
      case 'max_length':
        result.maxLength = Math.min(Number(result.maxLength ?? check.maximum), Number(check.maximum))
        break
      case 'length_equals':
        result.minLength = Math.max(Number(result.minLength ?? check.length), Number(check.length))
        result.maxLength = Math.min(Number(result.maxLength ?? check.length), Number(check.length))
        break
      case 'string_format':
        if (check.format === 'regex' && check.pattern) addPattern(result, check.pattern.source)
        else if (check.format === 'datetime') addFormat(result, 'date-time')
        else throw new Error(`Unsupported tool input string format: ${String(check.format)}`)
        break
      case 'overwrite':
      case 'custom':
        break
      default:
        throw new Error(`Unsupported tool input string check: ${check.check}`)
    }
  }

  return result
}

function addFormat(schema: JsonSchema, format: string): void {
  const anyOf = Array.isArray(schema.anyOf) ? schema.anyOf : undefined
  if (!schema.format && !anyOf?.some((entry: JsonSchema) => entry.format)) {
    schema.format = format
    return
  }
  const entries = anyOf ?? []
  if (schema.format) {
    entries.push({ format: schema.format })
    delete schema.format
  }
  entries.push({ format })
  schema.anyOf = entries
}

function addPattern(schema: JsonSchema, pattern: string): void {
  const allOf = Array.isArray(schema.allOf) ? schema.allOf : undefined
  if (!schema.pattern && !allOf?.some((entry: JsonSchema) => entry.pattern)) {
    schema.pattern = pattern
    return
  }
  const entries = allOf ?? []
  if (schema.pattern) {
    entries.push({ pattern: schema.pattern })
    delete schema.pattern
  }
  entries.push({ pattern })
  schema.allOf = entries
}

function parseNumber(schema: z.ZodNumber): JsonSchema {
  const result: JsonSchema = { type: 'number' }

  for (const check of checksOf(schema)) {
    switch (check.check) {
      case 'number_format':
        result.type = 'integer'
        break
      case 'greater_than':
        result[check.inclusive ? 'minimum' : 'exclusiveMinimum'] = check.value
        break
      case 'less_than':
        result[check.inclusive ? 'maximum' : 'exclusiveMaximum'] = check.value
        break
      case 'multiple_of':
        result.multipleOf = check.value
        break
      case 'custom':
        break
      default:
        throw new Error(`Unsupported tool input number check: ${check.check}`)
    }
  }

  return result
}

function parseArray(schema: z.ZodArray, refs: Refs): JsonSchema {
  const result: JsonSchema = { type: 'array' }
  if (!(schema.element instanceof z.ZodAny)) {
    result.items = parseDef(schema.element as z.ZodType, {
      ...refs,
      currentPath: [...refs.currentPath, 'items'],
    })
  }

  // Zod 3 kept one value per bound (the last call wins) and emitted min, max, then exact length.
  let minItems: number | undefined
  let maxItems: number | undefined
  let exactItems: number | undefined
  for (const check of checksOf(schema)) {
    if (check.check === 'min_length') minItems = check.minimum
    else if (check.check === 'max_length') maxItems = check.maximum
    else if (check.check === 'length_equals') exactItems = check.length
    else if (check.check !== 'custom') {
      throw new Error(`Unsupported tool input array check: ${check.check}`)
    }
  }
  if (minItems !== undefined) result.minItems = minItems
  if (maxItems !== undefined) result.maxItems = maxItems
  if (exactItems !== undefined) {
    result.minItems = exactItems
    result.maxItems = exactItems
  }

  return result
}

function parseOptional(schema: z.ZodOptional, refs: Refs): JsonSchema | undefined {
  const inner = schema.unwrap() as z.ZodType
  if (refs.propertyPath && refs.currentPath.join('/') === refs.propertyPath.join('/')) {
    return parseDef(inner, refs)
  }
  const innerSchema = parseDef(inner, { ...refs, currentPath: [...refs.currentPath, 'anyOf', '1'] })
  return innerSchema ? { anyOf: [{ not: {} }, innerSchema] } : {}
}

function parseNullable(schema: z.ZodNullable, refs: Refs): JsonSchema | undefined {
  const inner = schema.unwrap() as z.ZodType
  const primitive =
    inner instanceof z.ZodString
      ? 'string'
      : inner instanceof z.ZodNumber
        ? 'number'
        : inner instanceof z.ZodBoolean
          ? 'boolean'
          : inner instanceof z.ZodNull
            ? 'null'
            : undefined
  if (primitive && checksOf(inner).length === 0) return { type: [primitive, 'null'] }

  const base = parseDef(inner, { ...refs, currentPath: [...refs.currentPath, 'anyOf', '0'] })
  return base && { anyOf: [base, { type: 'null' }] }
}

function checksOf(schema: z.core.$ZodType): CheckDef[] {
  return (schema._zod.def.checks ?? []).map((check) => check._zod.def as CheckDef)
}

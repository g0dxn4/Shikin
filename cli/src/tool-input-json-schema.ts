import { z } from 'zod'
import { schemaDescription } from './tool-input.js'

/**
 * Tool input JSON Schema exactly as MCP clients have always received it from Shikin.
 *
 * Tools are registered with the MCP SDK as a loose object so every argument reaches Shikin's own
 * strict validation (`parseStrictToolInput`), and `tools/list` serves the documents below instead
 * of the SDK's. Under Zod 3 the SDK serialized each tool's raw shape with zod-to-json-schema 3.x:
 * shared field schemas reused through `$ref`, objects closed with `additionalProperties: false`,
 * wrapper descriptions inherited from the wrapped schema, and check-free nullable primitives as
 * type arrays. Zod 4's own converter emits different documents, so this module reproduces the
 * established ones from the Zod 4 schemas. A parameterless tool is closed too, because unknown
 * keys are rejected for it as well. It supports exactly the schema
 * kinds tool inputs use and throws, naming the tool and field, on anything else; the `tools/list`
 * fixture test in `public-contract.test.ts` lists every built-in tool, so a new kind fails there.
 */

export type JsonSchema = Record<string, unknown>

type Refs = {
  tool: string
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
  value?: number
  inclusive?: boolean
}

const DRAFT_07 = 'http://json-schema.org/draft-07/schema#'

export function toolInputJsonSchema(tool: string, shape: Record<string, z.ZodType>): JsonSchema {
  if (Object.keys(shape).length === 0) {
    return { $schema: DRAFT_07, type: 'object', properties: {}, additionalProperties: false }
  }
  const root = parseShape(shape, undefined, {
    tool,
    currentPath: ['#'],
    propertyPath: undefined,
    seen: new Map(),
  })
  root.$schema = DRAFT_07
  return root
}

function parseDef(schema: z.ZodType, refs: Refs): JsonSchema {
  const seenPath = refs.seen.get(schema)
  if (seenPath) return { $ref: seenPath.join('/') }
  refs.seen.set(schema, refs.currentPath)

  const json = parseType(schema, refs)
  const description = schemaDescription(schema)
  if (description) json.description = description
  return json
}

function parseType(schema: z.ZodType, refs: Refs): JsonSchema {
  if (schema instanceof z.ZodObject) {
    return parseShape(schema.shape, schema.def.catchall as z.ZodType | undefined, refs)
  }
  if (schema instanceof z.ZodString) return parseString(schema, refs)
  if (schema instanceof z.ZodNumber) return parseNumber(schema, refs)
  if (schema instanceof z.ZodBoolean) return { type: 'boolean' }
  if (schema instanceof z.ZodEnum) return { type: 'string', enum: [...schema.options] }
  if (schema instanceof z.ZodLiteral) {
    const value: unknown = schema.value
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return { type: typeof value, const: value }
    }
  }
  if (schema instanceof z.ZodArray) return parseArray(schema, refs)
  if (schema instanceof z.ZodUnknown) return {}
  if (schema instanceof z.ZodOptional) return parseOptional(schema, refs)
  if (schema instanceof z.ZodNullable) return parseNullable(schema, refs)
  if (schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault) {
    return { ...parseDef(schema.unwrap() as z.ZodType, refs), default: schema.def.defaultValue }
  }
  if (schema instanceof z.ZodPipe && schema.out instanceof z.ZodTransform) {
    return parseDef(schema.in as z.ZodType, refs)
  }
  return unsupported(refs, `schema type ${schema.type}`)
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
    properties[name] = parseDef(property as z.ZodType, {
      ...refs,
      currentPath: propertyPath,
      propertyPath,
    })
    if (!(property as z.ZodType).isOptional()) required.push(name)
  }

  if (required.length) result.required = required

  // No catchall is Zod's default strip mode; `.strict()` sets `never`, `.passthrough()` `unknown`.
  if (!catchall || catchall instanceof z.ZodNever) result.additionalProperties = false
  else if (catchall instanceof z.ZodUnknown) result.additionalProperties = true
  else unsupported(refs, `object catchall ${catchall.type}`)

  return result
}

function parseString(schema: z.ZodString, refs: Refs): JsonSchema {
  const result: JsonSchema = { type: 'string' }

  for (const check of checksOf(schema)) {
    switch (check.check) {
      case 'min_length':
        result.minLength = Math.max(
          Number(result.minLength ?? check.minimum),
          Number(check.minimum)
        )
        break
      case 'max_length':
        result.maxLength = Math.min(
          Number(result.maxLength ?? check.maximum),
          Number(check.maximum)
        )
        break
      case 'string_format':
        if (check.format === 'regex' && check.pattern && result.pattern === undefined) {
          result.pattern = check.pattern.source
        } else if (check.format === 'datetime' && result.format === undefined) {
          result.format = 'date-time'
        } else {
          unsupported(refs, `string format ${String(check.format)} in this combination`)
        }
        break
      case 'overwrite':
      case 'custom':
        break
      default:
        unsupported(refs, `string check ${check.check}`)
    }
  }

  return result
}

function parseNumber(schema: z.ZodNumber, refs: Refs): JsonSchema {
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
      default:
        unsupported(refs, `number check ${check.check}`)
    }
  }

  return result
}

function parseArray(schema: z.ZodArray, refs: Refs): JsonSchema {
  const result: JsonSchema = {
    type: 'array',
    items: parseDef(schema.element as z.ZodType, {
      ...refs,
      currentPath: [...refs.currentPath, 'items'],
    }),
  }

  // Zod 3 kept one value per bound (the last call wins) and emitted the minimum before the maximum.
  let minItems: number | undefined
  let maxItems: number | undefined
  for (const check of checksOf(schema)) {
    if (check.check === 'min_length') minItems = check.minimum
    else if (check.check === 'max_length') maxItems = check.maximum
    else unsupported(refs, `array check ${check.check}`)
  }
  if (minItems !== undefined) result.minItems = minItems
  if (maxItems !== undefined) result.maxItems = maxItems

  return result
}

function parseOptional(schema: z.ZodOptional, refs: Refs): JsonSchema {
  const inner = schema.unwrap() as z.ZodType
  if (refs.propertyPath && refs.currentPath.join('/') === refs.propertyPath.join('/')) {
    return parseDef(inner, refs)
  }
  const innerSchema = parseDef(inner, { ...refs, currentPath: [...refs.currentPath, 'anyOf', '1'] })
  return { anyOf: [{ not: {} }, innerSchema] }
}

function parseNullable(schema: z.ZodNullable, refs: Refs): JsonSchema {
  const inner = schema.unwrap() as z.ZodType
  const primitive =
    inner instanceof z.ZodString
      ? 'string'
      : inner instanceof z.ZodNumber
        ? 'number'
        : inner instanceof z.ZodBoolean
          ? 'boolean'
          : undefined
  if (primitive && checksOf(inner).length === 0) return { type: [primitive, 'null'] }

  const base = parseDef(inner, { ...refs, currentPath: [...refs.currentPath, 'anyOf', '0'] })
  return { anyOf: [base, { type: 'null' }] }
}

function checksOf(schema: z.core.$ZodType): CheckDef[] {
  return (schema._zod.def.checks ?? []).map((check) => check._zod.def as CheckDef)
}

/** The tool input field a JSON Schema path describes, as `splits[].amountCentavos`. */
function fieldName(path: readonly string[]): string {
  let name = ''
  for (let index = 1; index < path.length; index++) {
    if (path[index] === 'properties') name += `${name ? '.' : ''}${path[++index]}`
    else if (path[index] === 'items') name += '[]'
  }
  return name || '(input)'
}

function unsupported(refs: Refs, kind: string): never {
  throw new Error(
    `Tool ${refs.tool} field ${fieldName(refs.currentPath)} uses unsupported ${kind}; ` +
      'MCP tools/list cannot describe it'
  )
}

/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Command } from 'commander'
import { z } from 'zod'
import { addOutputOptions, OUTPUT_OPTION_KEYS } from './cli-output.js'
import { schemaDescription, unwrapSchema } from './tool-input.js'

type ToolOption = {
  flag: string
  description: string
  required: boolean
  isArray: boolean
  isBoolean: boolean
  isStructured: boolean
  defaultValue?: unknown
}

type DescribedOption = ToolOption & {
  name: string
  type: string
  enumValues?: string[]
}

export function describeToolOptions(schema: z.ZodObject<any>): DescribedOption[] {
  const optionByFlag = new Map(zodToOptions(schema).map((option) => [option.flag, option]))

  return Object.entries(schema.shape).map(([name, zodType]) => {
    const flag = camelToKebab(name)
    const option = optionByFlag.get(flag)
    const inner = unwrapSchema(zodType as z.ZodType)
    const enumValues = getEnumValues(inner)
    const describedFlag =
      option?.isBoolean && option.defaultValue === true ? `no-${flag}` : (option?.flag ?? flag)

    return {
      ...(option ?? {
        flag,
        description: '',
        required: true,
        isArray: false,
        isBoolean: false,
        isStructured: false,
      }),
      flag: describedFlag,
      name,
      type: describeZodType(inner),
      ...(enumValues ? { enumValues } : {}),
    }
  })
}

function describeZodType(schema: z.ZodType): string {
  const inner = unwrapSchema(schema)

  if (inner instanceof z.ZodEnum) return 'enum'
  if (inner instanceof z.ZodNumber) return 'number'
  if (inner instanceof z.ZodBoolean) return 'boolean'
  if (inner instanceof z.ZodString) return 'string'
  if (inner instanceof z.ZodArray) return `array<${describeZodType(inner.element as z.ZodType)}>`
  if (inner instanceof z.ZodObject) return 'object'

  return 'unknown'
}

function getEnumValues(schema: z.ZodType): string[] | undefined {
  const inner = unwrapSchema(schema)
  if (!(inner instanceof z.ZodEnum)) return undefined

  const options = (inner as any).options
  return Array.isArray(options) ? [...options] : undefined
}

function kebabToCamel(value: string): string {
  return value.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

function camelToKebab(value: string): string {
  return value.replace(/([A-Z])/g, '-$1').toLowerCase()
}

// Convert a Zod schema to commander options
export function zodToOptions(schema: z.ZodObject<any>): ToolOption[] {
  const shape = schema.shape
  const options: ToolOption[] = []

  for (const [key, zodType] of Object.entries(shape)) {
    const { required, defaultValue } = getOptionWrapperMetadata(zodType as z.ZodType)
    const inner = unwrapSchema(zodType as z.ZodType)
    let isArray = false
    let isBoolean = false
    let isStructured = false

    // Check type
    if (inner instanceof z.ZodBoolean) {
      isBoolean = true
    } else if (inner instanceof z.ZodArray) {
      isArray = true
      isStructured = true
    } else if (inner instanceof z.ZodObject) {
      isStructured = true
    }

    const flag = camelToKebab(key)
    const rawDesc = inner.description || schemaDescription(zodType as z.ZodType) || ''
    const desc = isStructured
      ? `${rawDesc}${rawDesc ? ' ' : ''}Pass as JSON (example: '[{"key":"value"}]').`
      : rawDesc

    options.push({
      flag,
      description: desc,
      required,
      isArray,
      isBoolean,
      isStructured,
      defaultValue,
    })
  }

  return options
}

export function registerToolOptions(command: Command, schema: z.ZodObject<any>): void {
  addOutputOptions(command)
  for (const option of zodToOptions(schema)) {
    if (OUTPUT_OPTION_KEYS.has(kebabToCamel(option.flag))) continue
    command.option(getToolOptionFlag(option), option.description, option.defaultValue as string)
  }
}

function getToolOptionFlag(option: ToolOption): string {
  if (!option.isBoolean) return `--${option.flag} ${option.isStructured ? '<json>' : '<value>'}`
  if (option.defaultValue === true) return `--no-${option.flag}`
  return option.defaultValue === undefined ? `--${option.flag} [value]` : `--${option.flag}`
}

function getOptionWrapperMetadata(schema: z.ZodType): {
  required: boolean
  defaultValue?: unknown
} {
  let current = schema
  let required = true
  let defaultValue: unknown = undefined

  while (
    current instanceof z.ZodOptional ||
    current instanceof z.ZodDefault ||
    current instanceof z.ZodPrefault ||
    current instanceof z.ZodNullable
  ) {
    if (current instanceof z.ZodDefault || current instanceof z.ZodPrefault) {
      defaultValue = current.def.defaultValue
      required = false
    } else if (current instanceof z.ZodOptional) {
      required = false
    }

    current = current.unwrap() as z.ZodType
  }

  return { required, defaultValue }
}

// Coerce string CLI inputs to proper types based on Zod schema
export function coerceInput(
  opts: Record<string, unknown>,
  schema: z.ZodObject<any>
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  const shape = schema.shape

  for (const [key, value] of Object.entries(opts)) {
    // Commander uses camelCase for options
    if (value === undefined) continue

    const zodType = shape[key] as z.ZodType | undefined
    if (OUTPUT_OPTION_KEYS.has(key) && !zodType) continue
    if (!zodType) continue

    result[key] = coerceValue(value, zodType, key)
  }

  return result
}

function coerceValue(value: unknown, schema: z.ZodType, optionName = 'value'): unknown {
  const zodType = unwrapSchema(schema)

  if (zodType instanceof z.ZodNumber) {
    if (typeof value === 'string') {
      const trimmed = value.trim()
      return trimmed === '' ? trimmed : Number(trimmed)
    }
    return value
  }

  if (zodType instanceof z.ZodBoolean) {
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      if (normalized === 'true') return true
      if (normalized === 'false') return false
    }
    return value
  }

  if (zodType instanceof z.ZodString) {
    return value
  }

  if (zodType instanceof z.ZodArray) {
    const structuredValue = parseStructuredValue(value, optionName)
    if (!Array.isArray(structuredValue)) return structuredValue
    return structuredValue.map((item) =>
      coerceValue(item, zodType.element as z.ZodType, optionName)
    )
  }

  if (zodType instanceof z.ZodObject) {
    const structuredValue = parseStructuredValue(value, optionName)
    if (!structuredValue || typeof structuredValue !== 'object' || Array.isArray(structuredValue)) {
      return structuredValue
    }

    const objectShape = zodType.shape
    return Object.fromEntries(
      Object.entries(structuredValue).map(([key, nestedValue]) => [
        key,
        objectShape[key]
          ? coerceValue(nestedValue, objectShape[key] as z.ZodType, `${optionName}.${key}`)
          : nestedValue,
      ])
    )
  }

  return value
}

function parseStructuredValue(value: unknown, optionName: string): unknown {
  if (typeof value !== 'string') return value

  const trimmed = value.trim()
  const looksLikeJson =
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}'))

  if (!looksLikeJson) return value

  try {
    return JSON.parse(trimmed)
  } catch {
    throw new Error(
      `Invalid JSON for --${camelToKebab(optionName)}. Provide valid JSON for structured options.`
    )
  }
}

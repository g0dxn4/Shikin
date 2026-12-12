/* eslint-disable no-console */
import type { Command } from 'commander'
import { z } from 'zod'

export function isFailureResult(value: unknown): value is Record<string, unknown> & { success: false } {
  return (
    typeof value === 'object' && value !== null && 'success' in value && value.success === false
  )
}

type OutputOptions = {
  json?: boolean
  pretty?: boolean
  quiet?: boolean
  redacted?: boolean
}

export type CommandOptionDescriptor = {
  name: string
  flag: string
  type: string
  required: false
  defaultValue?: number
  enumValues?: string[]
  description: string
  helpDescription?: string
  valueName?: string
  commanderDefault?: string
}

const OUTPUT_OPTIONS: CommandOptionDescriptor[] = [
  {
    name: 'json',
    flag: 'json',
    type: 'boolean',
    required: false,
    description: 'Print compact JSON output',
  },
  {
    name: 'pretty',
    flag: 'pretty',
    type: 'boolean',
    required: false,
    description: 'Print pretty JSON output',
    helpDescription: 'Print pretty JSON output (default)',
  },
  {
    name: 'quiet',
    flag: 'quiet',
    type: 'boolean',
    required: false,
    description: 'Suppress successful output',
    helpDescription: 'Suppress successful output; failures still print JSON',
  },
  {
    name: 'redacted',
    flag: 'redacted',
    type: 'boolean',
    required: false,
    description: 'Redact sensitive output fields',
    helpDescription: 'Redact future sensitive fields from output',
  },
]

export const OUTPUT_OPTION_KEYS = new Set(OUTPUT_OPTIONS.map((option) => option.name))
const SENSITIVE_KEY_PATTERN =
  /(?:account[_-]?number|routing[_-]?number|card[_-]?number|iban|swift|secret|token|password|private[_-]?key|payer|project[_-]?reference|invoice[_-]?reference|notes?|description|source|account[_-]?name)/i

// Expose only recognized budget provenance, not arbitrary data under a source key.
const publicBudgetLimitSource = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('current'),
    supersededOn: z.null(),
    provenance: z.literal('recorded'),
  }),
  z.object({
    kind: z.literal('revision'),
    supersededOn: z.iso.date(),
    provenance: z.enum(['recorded', 'upgrade_baseline']),
  }),
])

export function addOutputOptions(cmd: Command, options: { includeRedacted?: boolean } = {}): Command {
  for (const option of OUTPUT_OPTIONS) {
    if (options.includeRedacted === false && option.name === 'redacted') continue
    cmd.option(`--${option.flag}`, option.helpDescription ?? option.description)
  }
  return cmd
}

export function getOutputOptions(opts: Record<string, unknown>): OutputOptions {
  return {
    json: Boolean(opts.json),
    pretty: Boolean(opts.pretty),
    quiet: Boolean(opts.quiet),
    redacted: Boolean(opts.redacted),
  }
}

export function normalizeResult(result: unknown): unknown {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    return { success: true, result }
  }

  const record = result as Record<string, unknown>
  const normalized: Record<string, unknown> =
    'success' in record ? { ...record } : { success: true, ...record }

  if (normalized.success === false && typeof normalized.code !== 'string') {
    normalized.code = getFailureCode(normalized)
  }

  if (
    normalized.success === false &&
    typeof normalized.hint !== 'string' &&
    typeof normalized.message === 'string'
  ) {
    const hint = inferHint(normalized.message)
    if (hint) normalized.hint = hint
  }

  return normalized
}

function getFailureCode(result: Record<string, unknown>): string {
  for (const key of ['reason', 'errorType', 'error']) {
    const value = result[key]
    if (typeof value === 'string' && value.trim()) {
      return toErrorCode(value)
    }
  }
  return 'COMMAND_FAILED'
}

function toErrorCode(value: string): string {
  return value
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase()
}

function inferHint(message: string): string | null {
  const lower = message.toLowerCase()
  if (lower.includes('account') && lower.includes('not found')) {
    return 'Run shikin list-accounts to find a valid account, or set an alias with shikin set-account-alias.'
  }
  if (lower.includes('category') && lower.includes('not found')) {
    return 'Run shikin suggest-category --description "..." or shikin manage-category-rules --action list.'
  }
  if (lower.includes('multiple accounts')) {
    return 'Pass --account-id or --account explicitly, or set an account alias with shikin set-account-alias.'
  }
  return null
}

export function writeOutput(result: unknown, options: OutputOptions): void {
  const normalized = normalizeResult(result)
  if (options.quiet && !isFailureResult(normalized)) {
    return
  }

  const output = options.redacted ? redactSensitiveFields(normalized) : normalized
  const indent = options.json && !options.pretty ? undefined : 2
  console.log(JSON.stringify(output, null, indent))
}

function redactSensitiveFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSensitiveFields)
  if (typeof value !== 'object' || value === null) return value

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, nestedValue]) => {
      if (key === 'limitSource')
        return [key, publicBudgetLimitSource.safeParse(nestedValue).data ?? '[REDACTED]']
      return [key, SENSITIVE_KEY_PATTERN.test(key) ? '[REDACTED]' : redactSensitiveFields(nestedValue)]
    })
  )
}

export function errorResult(
  code: string,
  message: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  const result: Record<string, unknown> = {
    success: false,
    code,
    message,
    ...extra,
  }
  const hint = inferHint(message)
  if (hint && typeof result.hint !== 'string') result.hint = hint
  return result
}

export function errorFromUnknown(err: unknown): Record<string, unknown> {
  if (err instanceof z.ZodError) {
    return errorResult('VALIDATION_ERROR', 'Validation error', { issues: err.issues })
  }

  return errorResult('COMMAND_ERROR', err instanceof Error ? err.message : String(err))
}

export function describeCommandOption(option: CommandOptionDescriptor) {
  const {
    helpDescription: _helpDescription,
    valueName: _valueName,
    commanderDefault: _commanderDefault,
    ...catalogOption
  } = option
  return catalogOption
}

export function describeOutputOptions(options: { includeRedacted?: boolean } = {}) {
  return OUTPUT_OPTIONS.filter(
    (option) => options.includeRedacted !== false || option.name !== 'redacted'
  ).map(describeCommandOption)
}

import { errorFromUnknown, errorResult, OUTPUT_OPTION_KEYS } from './cli-output.js'
import {
  coerceInput,
  describeToolOptions,
  kebabToCamel,
  type DescribedOption,
} from './cli-options.js'
import { getToolAliases } from './command-catalog.js'
import { safeParseToolInput } from './tool-input.js'
import type { ToolDefinition } from './tools.js'

type ParsedValidateOption = {
  name: string
  value: unknown
  consumesNext: boolean
}

function parseValidateArgs(args: string[], tool: ToolDefinition): Record<string, unknown> {
  const options = describeToolOptions(tool.schema)
  const optionByFlag = new Map(options.map((option) => [option.flag, option]))
  const input: Record<string, unknown> = {}

  for (let index = 0; index < args.length; index++) {
    const token = args[index]
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected positional argument "${token}". Use --option value pairs.`)
    }

    const parsedOption = parseValidateOption(token, args[index + 1], optionByFlag, tool.name)
    if (!parsedOption) continue

    input[parsedOption.name] = parsedOption.value
    if (parsedOption.consumesNext) index++
  }

  return input
}

function parseValidateOption(
  token: string,
  next: string | undefined,
  optionByFlag: Map<string, DescribedOption>,
  toolName: string
): ParsedValidateOption | null {
  const inlineValueIndex = token.indexOf('=')
  const rawFlag = token.slice(2, inlineValueIndex === -1 ? undefined : inlineValueIndex)
  const inlineValue = inlineValueIndex === -1 ? undefined : token.slice(inlineValueIndex + 1)
  const negated = rawFlag.startsWith('no-')
  const baseFlag = negated ? rawFlag.slice(3) : rawFlag
  const option = optionByFlag.get(rawFlag)

  if (OUTPUT_OPTION_KEYS.has(kebabToCamel(baseFlag)) && !option) return null
  if (!option) throw new Error(`Unknown option --${rawFlag} for ${toolName}.`)

  const optionFlag = option.flag.startsWith('no-') ? option.flag.slice(3) : option.flag
  if (negated && !option.isBoolean) {
    throw new Error(`--no-${optionFlag} is only valid for boolean options.`)
  }

  return option.isBoolean
    ? parseValidateBooleanOption(option, inlineValue, next, negated)
    : parseValidateValueOption(option, inlineValue, next, optionFlag)
}

function parseValidateBooleanOption(
  option: DescribedOption,
  inlineValue: string | undefined,
  next: string | undefined,
  negated: boolean
): ParsedValidateOption {
  if (negated) return { name: option.name, value: false, consumesNext: false }
  if (inlineValue !== undefined)
    return { name: option.name, value: inlineValue, consumesNext: false }
  if (option.defaultValue === undefined && isBooleanOptionValue(next)) {
    return { name: option.name, value: next, consumesNext: true }
  }
  return { name: option.name, value: true, consumesNext: false }
}

function isBooleanOptionValue(value: string | undefined): value is string {
  return (
    typeof value === 'string' &&
    !value.startsWith('--') &&
    ['true', 'false'].includes(value.trim().toLowerCase())
  )
}

function parseValidateValueOption(
  option: DescribedOption,
  inlineValue: string | undefined,
  next: string | undefined,
  optionFlag: string
): ParsedValidateOption {
  if (inlineValue !== undefined) {
    return { name: option.name, value: inlineValue, consumesNext: false }
  }
  if (next === undefined || next.startsWith('--')) {
    throw new Error(`Missing value for --${optionFlag}.`)
  }
  return { name: option.name, value: next, consumesNext: true }
}

export function validateToolInput(commandName: string, args: string[], toolDefinitions: ToolDefinition[]) {
  const tool = toolDefinitions.find(
    (candidate) => candidate.name === commandName || getToolAliases(candidate).includes(commandName)
  )

  if (!tool) {
    return errorResult('UNKNOWN_COMMAND', `Command ${commandName} was not found.`, {
      hint: 'Run shikin tools --pretty to list available commands.',
    })
  }

  try {
    const rawInput = parseValidateArgs(args, tool)
    const coercedInput = coerceInput(rawInput, tool.schema)
    const parsed = safeParseToolInput(tool.schema, coercedInput)

    if (!parsed.success) {
      return errorResult('VALIDATION_ERROR', 'Validation error', { issues: parsed.error.issues })
    }

    return {
      success: true,
      command: tool.name,
      validationScope: 'schema',
      input: parsed.data,
      message: `${tool.name} input is schema-valid. No domain checks ran and no changes were made.`,
    }
  } catch (err) {
    return errorFromUnknown(err)
  }
}

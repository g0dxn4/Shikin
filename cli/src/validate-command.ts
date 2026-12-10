import { Command } from 'commander'
import { addOutputOptions, errorFromUnknown, errorResult } from './cli-output.js'
import { coerceInput, registerToolOptions } from './cli-options.js'
import { getToolAliases } from './command-catalog.js'
import { parseStrictToolInput } from './tool-input.js'
import type { ToolDefinition } from './tools.js'

export function validateToolInput(
  commandName: string,
  args: string[],
  toolDefinitions: ToolDefinition[]
) {
  const tool = toolDefinitions.find(
    (candidate) => candidate.name === commandName || getToolAliases(candidate).includes(commandName)
  )
  const parser = new Command(tool?.name ?? commandName)
    .helpOption(false)
    .exitOverride()
    .configureOutput({ writeErr: () => {} })

  if (!tool) {
    addOutputOptions(parser)
    parser.parseOptions(args)
    return {
      result: errorResult('UNKNOWN_COMMAND', `Command ${commandName} was not found.`, {
        hint: 'Run shikin tools --pretty to list available commands.',
      }),
      targetOptions: parser.opts(),
    }
  }

  registerToolOptions(parser, tool.schema)
  try {
    parser.parse(args, { from: 'user' })
    const targetOptions = parser.opts()
    const coercedInput = coerceInput(targetOptions, tool.schema)

    return {
      result: {
        success: true,
        command: tool.name,
        validationScope: 'schema',
        input: parseStrictToolInput(tool.schema, coercedInput),
        message: `${tool.name} input is schema-valid. No domain checks ran and no changes were made.`,
      },
      targetOptions,
    }
  } catch (err) {
    return { result: errorFromUnknown(err), targetOptions: parser.opts() }
  }
}

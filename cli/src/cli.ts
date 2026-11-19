#!/usr/bin/env node
import { pathToFileURL } from 'node:url'
import { Command } from 'commander'
import { APPLICATION_VERSION } from './version.js'
import { tools, type ToolDefinition } from './tools.js'
import { close } from './database.js'
import { startWebHost } from './web-host.js'
import { parseToolInput } from './tool-input.js'
import { parseRecordEntry } from './record-parser.js'
import {
  addOutputOptions,
  errorFromUnknown,
  errorResult,
  getOutputOptions,
  isFailureResult,
  normalizeResult,
  OUTPUT_OPTION_KEYS,
  writeOutput,
} from './cli-output.js'
import { executeRecordCommand } from './record-command.js'
import { coerceInput, kebabToCamel, zodToOptions } from './cli-options.js'
import { BUILT_IN_COMMANDS, getCommandCatalog, getToolAliases } from './command-catalog.js'
import { validateToolInput } from './validate-command.js'
import { getDiagnoseSummary } from './diagnose-command.js'

export { EXPECTED_MIGRATIONS } from './diagnose-command.js'
export { COMMAND_CATALOG_VERSION } from './contracts.js'
export { coerceInput, zodToOptions } from './cli-options.js'
export { CLI_FOUNDATION_MIGRATION, CLI_SCHEMA_VERSION } from './command-catalog.js'

export function createProgram(toolDefinitions: ToolDefinition[] = tools): Command {
  const program = new Command()
    .name('shikin')
    .description('Shikin — control your finances from the command line')
    .version(APPLICATION_VERSION)

  registerBuiltInCommands(program, toolDefinitions)
  registerToolCommands(program, toolDefinitions)

  return program
}

function registerBuiltInCommands(program: Command, toolDefinitions: ToolDefinition[]): void {
  for (const descriptor of BUILT_IN_COMMANDS) {
    const command = program.command(descriptor.name).description(descriptor.description)
    for (const alias of descriptor.aliases) command.alias(alias)
    for (const argument of descriptor.arguments) {
      const name = `${argument.name}${argument.variadic ? '...' : ''}`
      command.argument(argument.required ? `<${name}>` : `[${name}]`, argument.helpDescription)
    }
    for (const option of descriptor.options) {
      command.option(
        `--${option.flag}${option.valueName ? ` <${option.valueName}>` : ''}`,
        option.helpDescription ?? option.description,
        option.commanderDefault
      )
    }
    if (descriptor.outputOptions !== 'none') {
      addOutputOptions(command, { includeRedacted: descriptor.outputOptions !== 'validate' })
    }

    switch (descriptor.name) {
      case 'diagnose':
        command.action((options: Record<string, unknown>) =>
          runDiagnoseCommand(options, toolDefinitions)
        )
        break
      case 'tools':
        command.action((options: Record<string, unknown>) =>
          runToolsCommand(options, toolDefinitions)
        )
        break
      case 'validate':
        command
          .allowUnknownOption(true)
          .allowExcessArguments(true)
          .action((commandName: string, args: string[] = [], options: Record<string, unknown>) => {
            runValidateCommand(commandName, args, options, toolDefinitions)
          })
        break
      case 'web':
        command.action(async (options: { port?: string }) => {
          await startWebHost(options.port)
        })
        break
      case 'record':
        command.action((entryParts: string[], options: Record<string, unknown>) =>
          runRecordCommand(entryParts, options, toolDefinitions)
        )
        break
    }
  }
}

function runDiagnoseCommand(
  options: Record<string, unknown>,
  toolDefinitions: ToolDefinition[]
): void {
  const outputOptions = getOutputOptions(options)
  try {
    writeOutput(getDiagnoseSummary(toolDefinitions, Boolean(options.deep)), outputOptions)
  } catch (err) {
    writeOutput(
      errorResult('DIAGNOSE_FAILED', err instanceof Error ? err.message : String(err)),
      outputOptions
    )
    process.exitCode = 1
  } finally {
    close()
  }
}

function runToolsCommand(
  options: Record<string, unknown>,
  toolDefinitions: ToolDefinition[]
): void {
  writeOutput(getCommandCatalog(toolDefinitions), getOutputOptions(options))
  close()
}

function runValidateCommand(
  commandName: string,
  args: string[],
  options: Record<string, unknown>,
  toolDefinitions: ToolDefinition[]
): void {
  const outputOptions = getOutputOptions(options)
  const result = validateToolInput(commandName, args, toolDefinitions)
  writeOutput(result, outputOptions)
  if (isFailureResult(normalizeResult(result))) process.exitCode = 1
  close()
}

async function runRecordCommand(
  entryParts: string[],
  options: Record<string, unknown>,
  toolDefinitions: ToolDefinition[]
): Promise<void> {
  const outputOptions = getOutputOptions(options)
  const parsed = parseRecordEntry(entryParts.join(' '))

  try {
    const result = await executeRecordCommand(parsed, options, toolDefinitions)
    writeOutput(result, outputOptions)
    if (isFailureResult(normalizeResult(result))) process.exitCode = 1
  } catch (err) {
    writeOutput(errorFromUnknown(err), outputOptions)
    process.exitCode = 1
  } finally {
    close()
  }
}

function registerToolCommands(program: Command, toolDefinitions: ToolDefinition[]): void {
  for (const tool of toolDefinitions) registerToolCommand(program, tool)
}

function registerToolCommand(program: Command, tool: ToolDefinition): void {
  const cmd = program.command(tool.name).description(tool.description)
  addOutputOptions(cmd)

  for (const alias of getToolAliases(tool)) cmd.alias(alias)
  registerToolOptions(cmd, tool)
  cmd.action((opts: Record<string, unknown>) => runToolCommand(tool, opts))
}

function registerToolOptions(cmd: Command, tool: ToolDefinition): void {
  const schemaShape = tool.schema.shape
  if (!schemaShape || Object.keys(schemaShape).length === 0) return

  for (const option of zodToOptions(tool.schema)) {
    if (OUTPUT_OPTION_KEYS.has(kebabToCamel(option.flag))) continue
    cmd.option(getToolOptionFlag(option), option.description, option.defaultValue as string)
  }
}

function getToolOptionFlag(option: ReturnType<typeof zodToOptions>[number]): string {
  if (!option.isBoolean) return `--${option.flag} ${option.isStructured ? '<json>' : '<value>'}`
  if (option.defaultValue === true) return `--no-${option.flag}`
  return option.defaultValue === undefined ? `--${option.flag} [value]` : `--${option.flag}`
}

async function runToolCommand(tool: ToolDefinition, opts: Record<string, unknown>): Promise<void> {
  const outputOptions = getOutputOptions(opts)
  try {
    if (tool.cliUnavailableMessage) {
      writeOutput(
        errorResult('UNAVAILABLE_ERROR', tool.cliUnavailableMessage, {
          error: tool.cliUnavailableMessage,
          errorType: 'unavailable_error',
        }),
        outputOptions
      )
      process.exitCode = 1
      return
    }

    const input = coerceInput(opts, tool.schema)
    const parsed = parseToolInput(tool.schema, input)
    const result = await tool.execute(parsed)

    writeOutput(result, outputOptions)

    if (isFailureResult(normalizeResult(result))) {
      process.exitCode = 1
    }
  } catch (err) {
    writeOutput(errorFromUnknown(err), outputOptions)
    process.exitCode = 1
  } finally {
    close()
  }
}

const program = createProgram()

if (isDirectExecution()) {
  void program.parseAsync().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    close()
    process.exitCode = 1
  })
}

function isDirectExecution(): boolean {
  const entry = process.argv[1]
  return entry ? import.meta.url === pathToFileURL(entry).href : false
}

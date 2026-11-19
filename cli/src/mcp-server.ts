#!/usr/bin/env node
import { pathToFileURL } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ListToolsRequestSchema, type ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import { APPLICATION_VERSION } from './version.js'
import { z } from 'zod'
import { tools, type ToolDefinition } from './tools.js'
import { query, close } from './database.js'
import { fromCentavos } from './money.js'
import { getAccountAliases } from './tools/shared.js'
import { parseToolInput } from './tool-input.js'
import { toolInputJsonSchema } from './tool-input-json-schema.js'

type McpToolResult = {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

type McpErrorType = 'validation_error' | 'execution_error' | 'unavailable_error'

type McpValidationIssue = {
  code: string
  field?: string
  path: string[]
  message: string
}

type McpErrorEnvelope = {
  success: false
  message: string
  error: string
  errorType: McpErrorType
  issues?: McpValidationIssue[]
} & Record<string, unknown>

let activeRequestCount = 0
let shutdownStarted = false

function toMcpTextResult(payload: unknown, isError = false): McpToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

function shouldLogMcpRequests(): boolean {
  return process.env.SHIKIN_MCP_LOG === '1' || process.env.SHIKIN_MCP_LOG === 'true'
}

function logMcpEvent(event: string, details: Record<string, unknown>): void {
  if (!shouldLogMcpRequests()) {
    return
  }

  console.error(
    JSON.stringify({
      scope: 'shikin-mcp',
      event,
      timestamp: new Date().toISOString(),
      ...details,
    })
  )
}

function beginRequest(): void {
  activeRequestCount += 1
}

function endRequest(): void {
  activeRequestCount = Math.max(0, activeRequestCount - 1)
}

async function waitForInFlightRequests(timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs

  while (activeRequestCount > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function shutdownProcess(code: number, error?: unknown): Promise<never> {
  if (shutdownStarted) {
    process.exit(code)
  }

  shutdownStarted = true

  if (error) {
    console.error('MCP server error:', error)
  }

  await waitForInFlightRequests()
  close()
  process.exit(code)
}

function createResourceResponse(uri: URL, payload: unknown) {
  return {
    contents: [
      {
        uri: uri.href,
        mimeType: 'application/json',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  }
}

function createMcpResourceHandler(
  resourceName: string,
  resolver: () => unknown
): (uri: URL) => Promise<ReturnType<typeof createResourceResponse>> {
  return async (uri: URL) => {
    const startedAt = Date.now()
    beginRequest()

    try {
      const payload = await resolver()
      logMcpEvent('resource_completed', {
        resource: resourceName,
        durationMs: Date.now() - startedAt,
        success: true,
      })
      return createResourceResponse(uri, payload)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logMcpEvent('resource_completed', {
        resource: resourceName,
        durationMs: Date.now() - startedAt,
        success: false,
        error: message,
      })
      return createResourceResponse(
        uri,
        toMcpErrorEnvelope(message, 'execution_error', { resource: resourceName })
      )
    } finally {
      endRequest()
    }
  }
}

function formatIssueField(path: readonly PropertyKey[]): string | undefined {
  if (path.length === 0) return undefined
  return path.map(String).join('.')
}

function isFailureResult(value: unknown): value is Record<string, unknown> & { success: false } {
  return (
    typeof value === 'object' && value !== null && 'success' in value && value.success === false
  )
}

function normalizeMcpToolResult(result: unknown): Record<string, unknown> {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    return { success: true, result }
  }

  if ('success' in result) {
    return result as Record<string, unknown>
  }

  return { success: true, ...(result as Record<string, unknown>) }
}

function toMcpErrorEnvelope(
  message: string,
  errorType: McpErrorType,
  extra: Record<string, unknown> = {}
): McpErrorEnvelope {
  return {
    success: false,
    message,
    error: message,
    errorType,
    ...extra,
  }
}

function toValidationIssues(error: z.ZodError): McpValidationIssue[] {
  return error.issues.map((issue) => ({
    code: issue.code,
    field: formatIssueField(issue.path),
    path: issue.path.map(String),
    message: issue.message,
  }))
}

function toUnavailableResult(message: string): McpToolResult {
  return toMcpTextResult(toMcpErrorEnvelope(message, 'unavailable_error'), true)
}

function toFailureResult(result: Record<string, unknown>): McpToolResult {
  const message =
    typeof result.message === 'string'
      ? result.message
      : typeof result.error === 'string'
        ? result.error
        : 'Tool execution failed.'
  const errorDetail =
    typeof result.error === 'string' && result.error !== message ? result.error : undefined

  return toMcpTextResult(
    {
      ...result,
      ...toMcpErrorEnvelope(message, 'execution_error'),
      ...(errorDetail ? { errorDetail } : {}),
    },
    true
  )
}

export function formatMcpToolError(err: unknown): McpToolResult {
  const payload: McpErrorEnvelope =
    err instanceof z.ZodError
      ? toMcpErrorEnvelope('Tool input validation failed.', 'validation_error', {
          issues: toValidationIssues(err),
        })
      : toMcpErrorEnvelope(err instanceof Error ? err.message : String(err), 'execution_error')

  return toMcpTextResult(payload, true)
}

export function createMcpToolHandler(tool: ToolDefinition) {
  return async (input: Record<string, unknown>): Promise<McpToolResult> => {
    const startedAt = Date.now()
    beginRequest()

    if (tool.mcpUnavailableMessage) {
      const result = toUnavailableResult(tool.mcpUnavailableMessage)
      logMcpEvent('tool_completed', {
        tool: tool.name,
        durationMs: Date.now() - startedAt,
        success: false,
        errorType: 'unavailable_error',
      })
      endRequest()
      return result
    }

    try {
      const { _meta, ...toolInput } = input
      const parsed = parseToolInput(tool.schema, toolInput)
      const result = await tool.execute(parsed)
      if (isFailureResult(result)) {
        const failureResult = toFailureResult(result)
        logMcpEvent('tool_completed', {
          tool: tool.name,
          durationMs: Date.now() - startedAt,
          success: false,
          errorType: 'execution_error',
        })
        return failureResult
      }
      logMcpEvent('tool_completed', {
        tool: tool.name,
        durationMs: Date.now() - startedAt,
        success: true,
      })
      return toMcpTextResult(normalizeMcpToolResult(result))
    } catch (err) {
      logMcpEvent('tool_completed', {
        tool: tool.name,
        durationMs: Date.now() - startedAt,
        success: false,
        errorType: err instanceof z.ZodError ? 'validation_error' : 'execution_error',
        error: err instanceof Error ? err.message : String(err),
      })
      return formatMcpToolError(err)
    } finally {
      endRequest()
    }
  }
}

function toMcpToolAnnotations(effects: ToolDefinition['effects']) {
  if (!effects) return undefined

  const annotations: ToolAnnotations = {}
  if (effects.destructive === true) annotations.destructiveHint = true
  if (effects.writesTo?.length || effects.destructive === true) {
    annotations.readOnlyHint = false
  } else if (typeof effects.readOnly === 'boolean') {
    annotations.readOnlyHint = effects.readOnly
  }
  if (typeof effects.idempotent === 'boolean') annotations.idempotentHint = effects.idempotent

  return Object.keys(annotations).length > 0 ? annotations : undefined
}

export function registerMcpTools(
  server: Pick<McpServer, 'tool'>,
  toolDefinitions: ToolDefinition[] = tools
): void {
  for (const tool of toolDefinitions) {
    const handler = createMcpToolHandler(tool)
    const annotations = toMcpToolAnnotations(tool.effects)
    if (annotations) {
      server.tool(tool.name, tool.description, tool.schema.shape, annotations, handler)
    } else {
      server.tool(tool.name, tool.description, tool.schema.shape, handler)
    }
  }
}

/**
 * Replaces the SDK's `tools/list` handler so clients keep receiving Shikin's established tool
 * input JSON Schemas (see tool-input-json-schema.ts). Entries mirror the SDK's own listing for
 * tools registered through `server.tool()`, including its default `execution` field.
 */
function serveMcpToolList(server: McpServer, toolDefinitions: ToolDefinition[]): void {
  let listedTools: Array<Record<string, unknown>> | undefined
  server.server.setRequestHandler(ListToolsRequestSchema, () => {
    listedTools ??= toolDefinitions.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: toolInputJsonSchema(tool.name, tool.schema.shape),
      annotations: toMcpToolAnnotations(tool.effects),
      execution: { taskSupport: 'forbidden' },
    }))
    return { tools: listedTools }
  })
}

export function registerMcpResources(server: Pick<McpServer, 'resource'>): void {
  server.resource(
    'accounts',
    'shikin://accounts',
    createMcpResourceHandler('accounts', () => {
      const accounts = query<Record<string, unknown>>(
        `SELECT id, name, type, currency, balance, account_mode AS accountMode
         FROM accounts WHERE is_archived = 0 ORDER BY name`
      )
      const aliasesByAccount = Object.entries(getAccountAliases()).reduce<Record<string, string[]>>(
        (acc, [alias, accountId]) => {
          acc[accountId] = [...(acc[accountId] ?? []), alias]
          return acc
        },
        {}
      )

      return accounts.map((account) => ({
        ...account,
        aliases: aliasesByAccount[account.id as string] ?? [],
        balance: fromCentavos(account.balance as number),
      }))
    })
  )

  server.resource(
    'categories',
    'shikin://categories',
    createMcpResourceHandler('categories', () =>
      query<Record<string, unknown>>(
        'SELECT id, name, type, color FROM categories ORDER BY type, name'
      )
    )
  )

  server.resource(
    'recent-transactions',
    'shikin://recent-transactions',
    createMcpResourceHandler('recent-transactions', () => {
      const transactions = query<Record<string, unknown>>(
        `SELECT t.id, t.description, t.type, t.amount, t.currency, t.date, t.notes, t.status, t.source, t.note,
                t.is_placeholder as isPlaceholder, t.placeholder_status as placeholderStatus,
                t.resolved_at as resolvedAt, t.resolved_by_transaction_id as resolvedByTransactionId,
                t.placeholder_reason as placeholderReason,
                t.placeholder_parent_transaction_id as placeholderParentTransactionId,
                t.recurring_rule_id as recurringRuleId, t.transfer_to_account_id as transferToAccountId,
                t.ledger_treatment AS ledgerTreatment,
                t.reporting_treatment AS reportingTreatment,
                t.transaction_kind AS transactionKind,
                t.staging_batch_id AS stagingBatchId,
                t.reconciliation_id AS reconciliationId,
                t.matched_transaction_id AS matchedTransactionId,
                COALESCE(c.name, 'Uncategorized') as category, a.name as account,
                a.account_mode AS accountMode, ta.name as transferToAccount,
                ar.reconciliation_date AS reconciliationDate,
                ar.statement_start_date AS statementStartDate,
                ar.statement_end_date AS statementEndDate
         FROM transactions t
         LEFT JOIN categories c ON t.category_id = c.id
         LEFT JOIN accounts a ON t.account_id = a.id
         LEFT JOIN accounts ta ON t.transfer_to_account_id = ta.id
         LEFT JOIN account_reconciliations ar ON t.reconciliation_id = ar.id
         WHERE COALESCE(t.is_archived, 0) = 0
         ORDER BY t.date DESC, t.created_at DESC
         LIMIT 20`
      )
      return transactions.map((transaction) => ({
        ...transaction,
        amount: fromCentavos(transaction.amount as number),
      }))
    })
  )
}

export function createMcpServer(toolDefinitions: ToolDefinition[] = tools): McpServer {
  const server = new McpServer({
    name: 'shikin',
    version: APPLICATION_VERSION,
  })

  registerMcpTools(server, toolDefinitions)
  if (toolDefinitions.length > 0) serveMcpToolList(server, toolDefinitions)
  registerMcpResources(server)

  return server
}

async function main() {
  const server = createMcpServer()
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

function isDirectExecution(importMetaUrl: string): boolean {
  const entryPoint = process.argv[1]
  if (!entryPoint) return false
  return pathToFileURL(entryPoint).href === importMetaUrl
}

if (isDirectExecution(import.meta.url)) {
  main().catch((err) => {
    void shutdownProcess(1, err)
  })

  process.on('SIGINT', () => {
    void shutdownProcess(0)
  })

  process.on('SIGTERM', () => {
    void shutdownProcess(0)
  })
}

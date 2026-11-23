export const MCP_TOOL_GROUPS = {
  core: {
    description: 'Everyday tools',
    tools: [
      'add-transaction',
      'update-transaction',
      'delete-transaction',
      'query-transactions',
      'get-spending-summary',
      'list-accounts',
      'list-categories',
      'get-balance-overview',
      'get-credit-card-status',
      'record-card-payment',
      'upsert-budget',
      'get-budget-status',
      'get-upcoming-bills',
      'list-subscriptions',
      'suggest-category',
      'import-transactions',
      'undo',
      'finance-sanity-check',
      'automation-context',
      'get-spending-recap',
    ],
  },
  transactions: {
    description:
      'Split an entry, tags, placeholders, link a transfer pair, audited corrections (dividir, etiquetas, transferencias)',
    tools: [
      'correct-transaction-metadata',
      'match-transfer-transactions',
      'unmatch-transfer-transactions',
      'tag-transaction',
      'untag-transaction',
      'list-tags',
      'create-placeholder-transaction',
      'list-placeholder-transactions',
      'resolve-placeholder-transaction',
      'split-placeholder-transaction',
      'split-transaction',
    ],
  },
  accounts: {
    description:
      'Create, edit, alias or delete accounts; record an observed balance (cuentas, saldo)',
    tools: [
      'create-account',
      'upsert-account',
      'update-account',
      'set-account-alias',
      'balance-snapshot',
      'delete-account',
    ],
  },
  reconciliation: {
    description:
      'Reconcile against a statement, statement history and coverage, staged rows, import identity (conciliar, estado de cuenta)',
    tools: [
      'bind-transaction-import-identity',
      'reconcile',
      'finalize-staged-statement-history',
      'settle-staged-transactions',
      'set-source-coverage',
      'list-source-coverage',
      'supersede-reconciliation-bridge',
    ],
  },
  cards: {
    description:
      'Card statements, cycle and due dates, link payments to statements (tarjeta, corte)',
    tools: [
      'link-card-statement-payment',
      'unlink-card-statement-payment',
      'list-card-statement-payment-links',
      'credit-card-cycle-explain',
      'create-credit-card-statement',
      'update-credit-card-statement',
      'list-credit-card-statements',
      'delete-credit-card-statement',
    ],
  },
  budgets: {
    description:
      'Create or delete budgets; envelope buckets, allocate income (presupuestos, sobres)',
    tools: [
      'create-budget',
      'delete-budget',
      'create-bucket',
      'list-buckets',
      'allocate-income',
      'update-bucket',
      'delete-bucket',
      'reverse-bucket-allocation',
      'correct-bucket-allocation',
    ],
  },
  goals: {
    description: 'Savings goals and debt payoff (metas de ahorro, deudas)',
    tools: ['create-goal', 'update-goal', 'get-goal-status', 'get-debt-payoff-plan'],
  },
  bills: {
    description:
      'Create, edit or delete subscriptions and recurring rules; expected vs paid (suscripciones, pagos recurrentes)',
    tools: [
      'create-subscription',
      'create-subscription-from-transaction',
      'update-subscription',
      'delete-subscription',
      'get-subscription-spending',
      'manage-recurring-transaction',
      'materialize-recurring',
      'get-recurring-expected-vs-paid',
    ],
  },
  categories: {
    description: 'Auto-categorisation rules and the suggestion queue (reglas, categorías)',
    tools: [
      'manage-category-rules',
      'review-suggestions',
      'approve-suggestion',
      'reject-suggestion',
    ],
  },
  'net-spending': {
    description:
      'Classify received refunds and reimbursements as offsets to spending, not new income; loan principal and custom types (reembolsos, gasto neto)',
    tools: [
      'set-transaction-consumption',
      'clear-transaction-consumption',
      'list-classification-types',
      'create-classification-type',
      'revise-classification-type',
      'archive-classification-type',
      'preview-consumption-classifications',
      'apply-consumption-classifications',
    ],
  },
  reports: {
    description:
      'Trends, unusual charges, forecast, health score, net worth, saved recaps, tips (tendencias, patrimonio)',
    tools: [
      'analyze-spending-trends',
      'get-net-worth',
      'get-spending-anomalies',
      'get-forecasted-cash-flow',
      'get-financial-health-score',
      'save-spending-recap',
      'get-education-tip',
    ],
  },
  investments: {
    description: 'Holdings, prices, portfolio reviews (inversiones, CETES)',
    tools: ['manage-investment', 'list-investments', 'generate-portfolio-review'],
  },
  notebook: {
    description: 'Markdown notes (notas)',
    tools: ['write-notebook', 'read-notebook', 'list-notebook'],
  },
  receivables: {
    description: 'Track money people owe you and match their payments (cuentas por cobrar, cobros)',
    tools: ['manage-receivable', 'list-receivables', 'match-receivable', 'unmatch-receivable'],
  },
  currency: {
    description: 'Main currency, manual exchange rates, convert (moneda, tipo de cambio)',
    tools: [
      'convert-currency',
      'get-currency-settings',
      'set-main-currency',
      'list-exchange-rates',
      'set-exchange-rate',
    ],
  },
  admin: {
    description:
      'Backup, restore, export, change history, finance profile, setup, diagnostics (respaldo, historial)',
    tools: [
      'backup-database',
      'restore-database',
      'finance-profile',
      'export-data',
      'audit-list',
      'audit-show',
      'setup-status',
      'get-runtime-diagnostics',
    ],
  },
  plugins: {
    description:
      'List or turn off plugins; tools from enabled plugins. Turning a plugin on is done by a person in a terminal',
    tools: ['list-plugins', 'enable-plugin', 'disable-plugin'],
  },
}

type ToolGroup = keyof typeof MCP_TOOL_GROUPS
export type McpToolsets = 'all' | Set<ToolGroup>

const groups = Object.keys(MCP_TOOL_GROUPS) as ToolGroup[]
export const OPENABLE_MCP_GROUPS = groups.filter((group) => group !== 'core')
const groupByTool: Partial<Record<string, ToolGroup>> = Object.create(null)
for (const group of groups) {
  for (const name of MCP_TOOL_GROUPS[group].tools) groupByTool[name] = group
}

export function getMcpToolGroup(name: string): ToolGroup {
  return groupByTool[name] ?? 'plugins'
}

export function parseMcpToolsets(preset?: string): McpToolsets {
  if (!preset?.trim()) return new Set(['core'])
  const names = preset
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  if (names.length === 1 && names[0] === 'all') return 'all'
  const valid = `Valid names: ${groups.join(', ')}, all.`
  if (names.includes('all')) throw new Error(`SHIKIN_MCP_TOOLSETS: all must stand alone. ${valid}`)

  const opened = new Set<ToolGroup>(['core'])
  for (const name of names) {
    if (!Object.hasOwn(MCP_TOOL_GROUPS, name)) {
      throw new Error(`SHIKIN_MCP_TOOLSETS: unknown tool group ${JSON.stringify(name)}. ${valid}`)
    }
    opened.add(name as ToolGroup)
  }
  return opened
}

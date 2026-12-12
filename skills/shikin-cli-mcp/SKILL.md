---
name: shikin-cli-mcp
description: Portable AI skill for operating, testing, and integrating Shikin's local-first CLI and MCP server, including command syntax, safe temp data setup, tool catalog expectations, and MCP client configuration.
---

# Shikin CLI and MCP

## Goal

Use Shikin's desktop-owned `shikin` command and MCP server safely and consistently from AI assistants and automation tools.

## Safety Rules

- Do not run write commands against the user's real finance database unless they explicitly ask for it.
- For tests and smoke checks, set `SHIKIN_RESPECT_XDG_DATA_HOME=1` with an absolute `XDG_DATA_HOME` under `/tmp/opencode` so Shikin uses an isolated database and does not auto-move legacy HOME/AppConfig data into the temp dir.
- Initialize a temp database with `scripts/data-server.mjs`; it runs migrations and seeds default categories.
- Prefer dry-run or preview modes before writes (`dryRun: true`, `apply: true` only after review, or tool-specific preview defaults; on the command line `--dry-run` and `--apply`).
- Deletes preview by default: `delete-transaction`, `delete-account`, `delete-subscription`, `delete-budget`, `delete-bucket`, `delete-credit-card-statement`, `unlink-card-statement-payment`, and the `delete` action of `manage-investment`, `manage-recurring-transaction`, and `manage-category-rules` write nothing without flags (or with `apply: false`) and return `requiresApply: true`. Show the preview to the user, then pass `apply: true` (CLI `--apply`) only after they confirm. Only `apply: true` deletes: `dryRun: false` without `apply` fails with `apply_required` and writes nothing. Only deleted transactions and credit-card statements can be restored with `undo`; the other deletes cannot be undone.
- Treat `source` as an opaque provenance label and `note` as audit/changelog metadata. Transaction `notes` are user-facing transaction details.
- Use redacted output (`--redacted` or tool `redacted: true`) when returning finance details into shared logs, transcripts, or automation systems.
- Never enable plugins for the user. Plugin code runs with the user's full access, so the MCP `enable-plugin` tool always refuses; tell the user to review the plugin and run `shikin enable-plugin --plugin-id <plugin-id> --trusted-local --approve-permissions` themselves in a terminal, and do not run that command on their behalf. Approval is tied to the plugin's files: after any file in the plugin folder changes, the plugin shows `reapproval-required` in `list-plugins` and stays off until the user approves it again. If the plugin folder contains a symbolic link, a file that is not a regular file or cannot be read, or an entry file that resolves outside the folder, the plugin shows `files-rejected` and cannot be enabled or run; the user must fix the folder, then run the enable command themselves. `list-plugins` and `disable-plugin` work over MCP.

## Working Method For An MCP Assistant

When you are connected through MCP you cannot run `shikin` commands, `pnpm`, or `node`; use the tools. Work like this:

1. For a simple question, call the narrowest relevant tool directly (for example `get-budget-status` or `list-accounts`). Call `automation-context` only for a broad overview or setup/context questions (releases through 1.3.3 said to call it first every time; following that older advice still works, it just costs more context).
2. By default, your list starts with everyday tools (`automation-context`, accounts, categories, `suggest-category`, adding/updating/deleting/querying/undoing transactions, spending summary and recap, balance overview, budget status and upsert, card status and payments, upcoming bills, subscriptions, import, and sanity check) plus `open-tool-group`, `call-tool`, and `call-read-only-tool`. If a tool is already listed, call it directly; otherwise pick a group from the table below. Under `all`, tools are listed for direct calls and there are no helpers.
3. Call `open-tool-group` with that group name. It returns the group's tools with their descriptions and input schemas.
4. If the group's tools do not appear in your own tool list afterwards (many clients never refresh it), run them through `call-read-only-tool` for reads or `call-tool` for anything else. Pass `name` and any `arguments`; omit `arguments` if none are needed. Do not wait for the list to change.
5. If a feature seems missing and the helpers are available, check its group with `open-tool-group` before telling the user.
6. The target tool's own preview behavior is unchanged. Gated deletes, `restore-database`, and `undo` preview by default; show the preview and use `apply: true` only after the user says yes (for `undo`, with the previewed `auditId`). Other tools can write immediately, so confirm first if a tool is marked destructive. `call-tool` is labelled destructive because it can run writes; `call-read-only-tool` enforces declared read-only effects for built-in tools only.
7. `enable-plugin` is never listed and cannot be run over MCP, including through `call-tool`; follow the plugin rule above.
8. Opened groups last only for that server process and are not saved. Tool arguments use the camelCase schema key (`accountId`); the terminal flags below are the same names in kebab-case.

| Group            | Open it for                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `transactions`   | Split an entry, tags, placeholders, link a transfer pair, audited corrections (dividir, etiquetas, transferencias)        |
| `accounts`       | Create, edit, alias or delete accounts; record an observed balance (cuentas, saldo)                                       |
| `reconciliation` | Reconcile against a statement, statement history and coverage, staged rows, import identity (conciliar, estado de cuenta) |
| `cards`          | Card statements, cycle and due dates, link payments to statements (tarjeta, corte)                                        |
| `budgets`        | Create or delete budgets; envelope buckets, allocate income (presupuestos, sobres)                                        |
| `goals`          | Savings goals and debt payoff (metas de ahorro, deudas)                                                                   |
| `bills`          | Create, edit or delete subscriptions and recurring rules; expected vs paid (suscripciones, pagos recurrentes)             |
| `categories`     | Auto-categorisation rules and the suggestion queue (reglas, categorías)                                                   |
| `net-spending`   | Offset spending with received refunds or reimbursements; loan principal and custom types (reembolsos, gasto neto)         |
| `reports`        | Trends, unusual charges, forecast, health score, net worth, saved recaps, tips (tendencias, patrimonio)                   |
| `investments`    | Holdings, prices, portfolio reviews (inversiones, CETES)                                                                  |
| `notebook`       | Markdown notes (notas)                                                                                                    |
| `receivables`    | Track money people owe you and match their payments (cuentas por cobrar, cobros)                                          |
| `currency`       | Main currency, manual exchange rates, convert (moneda, tipo de cambio)                                                    |
| `admin`          | Backup, restore, export, change history, finance profile, setup, diagnostics (respaldo, historial)                        |
| `plugins`        | List or turn off plugins; tools from enabled plugins. Turning a plugin on is done by a person in a terminal               |

Without MCP, in a terminal, every tool is a command and `shikin tools --json` lists each tool with its `mcpGroup`. The sections headed "terminal" below are for people and developers working in a terminal.

## User-Facing UX (terminal)

- `shikin` launches the desktop app.
- `shikin <command>` runs finance CLI commands.
- `shikin web --port 8480` serves the packaged app on loopback for private Tailscale Serve access.
- `shikin mcp` starts the MCP stdio server.
- The npm package must not own a public `shikin` binary. It installs support bridges used by the desktop-owned command.
- Use `shikin --help` and `shikin diagnose --deep` in a terminal for installed-user diagnostics. Over MCP, use `setup-status` and `get-runtime-diagnostics`.

## Source/Development UX (terminal)

Use these commands from the repository root when testing locally:

```bash
pnpm --dir cli build
node cli/dist/cli.js --help
node cli/dist/cli.js diagnose --deep
node cli/dist/mcp-server.js
```

For temp-data smoke tests:

```bash
SHIKIN_RESPECT_XDG_DATA_HOME=1 XDG_DATA_HOME=/tmp/opencode/shikin-smoke node scripts/data-server.mjs
SHIKIN_RESPECT_XDG_DATA_HOME=1 XDG_DATA_HOME=/tmp/opencode/shikin-smoke node cli/dist/cli.js list-accounts
```

`scripts/data-server.mjs` keeps serving after migrations, so automated tests should spawn it, wait for `[data-server] Listening`, then terminate it before running CLI/MCP checks.

## CLI Conventions (terminal)

- Commands print JSON.
- Failed domain operations return JSON with `success: false` and should exit non-zero.
- Flags are generated from schema keys as kebab-case, for example `accountId` becomes `--account-id`.
- Structured flags use JSON strings, for example `--splits '[{"categoryId":"...","amount":12},{"categoryId":"...","amount":18}]'`.
- `query-transactions` has alias `list-transactions`.
- `get-spending-summary --period` accepts `week`, `month`, `year`, or `custom`.

## MCP Configuration

MCP-compatible clients should run the desktop-owned command:

```json
{
  "command": "shikin",
  "args": ["mcp"]
}
```

For JSON configs that group servers by name:

```json
{
  "mcpServers": {
    "shikin": {
      "command": "shikin",
      "args": ["mcp"]
    }
  }
}
```

For a questions-only connection that can read the ledger but never change it, add `--read-only` (or set `SHIKIN_MCP_READ_ONLY=1`). Only declared read-only built-in tools are served, there is no `call-tool`, and the ledger is opened read-only:

```json
{
  "mcpServers": {
    "shikin": {
      "command": "shikin",
      "args": ["mcp", "--read-only"]
    }
  }
}
```

Tool inputs must use only the fields a tool declares: unknown keys, at any depth, fail with a `validation_error` that names the field that was probably meant instead of being ignored.

The MCP server registers the same shared tool catalog as the CLI and lists a subset by default (see Working Method above), plus these resources:

- `shikin://accounts`
- `shikin://categories`
- `shikin://recent-transactions`

## Representative Tool Surface

All shipped tools are available end-to-end against the local database, except `enable-plugin`, which works only from a terminal.
The lists below are representative groups for orientation, not the MCP tool groups; the group table above says where each tool opens. In a terminal, `shikin tools --json` is the authoritative source for command, argument, enum, catalog/schema version, declared-effects, compatibility, and required-migration metadata, and each tool's `mcpGroup`. Over MCP, read the tool definitions that `open-tool-group` returns. Every built-in tool declares its effects; MCP annotations follow them (`readOnlyHint: true` only for tools that only read, `destructiveHint: true` for tools that delete, overwrite, or remove records).

Transaction tools:

- `add-transaction`
- `update-transaction`
- `delete-transaction`
- `correct-transaction-metadata`
- `set-transaction-consumption`, `clear-transaction-consumption`
- `bind-transaction-import-identity`
- `query-transactions`
- `match-transfer-transactions`, `unmatch-transfer-transactions`
- `get-spending-summary`
- `split-transaction`
- `tag-transaction`, `untag-transaction`, `list-tags` (project-style labels stored as transaction tags, not a separate project entity)

Account and analytics tools:

- `list-accounts`
- `create-account`
- `update-account`
- `delete-account`
- `list-categories`
- `get-balance-overview`
- `analyze-spending-trends`
- `get-credit-card-status`
- `get-net-worth`
- `reconcile` (apply requires `basis=effective_ledger`)
- `set-source-coverage`, `list-source-coverage`
- `settle-staged-transactions`
- `finalize-staged-statement-history`
- `supersede-reconciliation-bridge`
- `update-bucket`, `delete-bucket`, `reverse-bucket-allocation`, `correct-bucket-allocation`
- `link-card-statement-payment`, `unlink-card-statement-payment`, `list-card-statement-payment-links`

Budget, planning, and health tools:

- `create-budget`
- `upsert-budget` (1.3.3 and later: past periods keep the definition they had; `applyToPastPeriods: true` / `--apply-to-past-periods` changes every period, so run `dryRun: true` first and show the user, then pass its `previewToken`)
- `get-budget-status` (1.3.3 and later: each plan period uses the definition in force then; check `limitSource`: `upgrade_baseline` means assumed, and a `null` limit has a `comparison.reason`)
- `delete-budget`
- `create-goal`
- `update-goal`
- `get-goal-status`
- `get-financial-health-score`
- `get-spending-recap`
- `get-education-tip`
- `get-debt-payoff-plan`

Investment, subscription, and automation tools:

- `manage-investment`
- `list-investments`
- `manage-receivable`, `list-receivables`, `match-receivable`, `unmatch-receivable`
- `get-upcoming-bills`
- `list-subscriptions`
- `get-subscription-spending`
- `create-subscription-from-transaction`
- `manage-category-rules`
- `suggest-category` (read-only by default; tries saved rules before transaction history; `enqueue: true` writes an item for review)
- `manage-recurring-transaction`
- `materialize-recurring`
- `get-spending-anomalies`
- `get-forecasted-cash-flow`
- `get-currency-settings`, `set-main-currency`, `list-exchange-rates`, `set-exchange-rate`
- `convert-currency` (effective-dated manual direct rates only; optional `asOfDate`)
- `backup-database` (CLI also has alias `backup`)
- `restore-database` (CLI alias: `restore`; previews by default, use `apply: true` after reviewing the preview, and applying keeps a rollback backup)
- `audit-list`
- `audit-show`
- `undo`
- `finance-sanity-check`
- `automation-context`
- `get-runtime-diagnostics` (read-only opaque build/schema/lineage/local-instance status; no storage paths)

Goal, debt, and investment support is discoverable through `setup-status` and `automation-context`. Investment support includes `manage-investment`, `list-investments`, and `generate-portfolio-review`; do not assume broker sync or automatic price fetching.

Notebook tools:

- `write-notebook`
- `read-notebook`
- `list-notebook`
- `generate-portfolio-review`

## Safe Workflow Patterns

- For money movement, use dry-run previews when available. Examples: `record-card-payment` with `dryRun: true` (CLI `--dry-run`), placeholder create/resolve/split dry-runs, and `undo` without `apply` (CLI: without `--apply`).
- Answers are short by default. `get-spending-summary`, `get-budget-status`, `automation-context`, and `get-forecasted-cash-flow` return totals, completeness, top items, and warnings plus a `detailNote`; pass `detail: "full"` only when you need the long form (the spending summary's `limit` and `offset` need it too). Short spending summaries keep group breakdowns, and an `isRemainder` row ("N other categories") sums the categories that were cut off so the rows add up; it is not the uncategorized bucket. A short budget status shows the first 25 budgets with `budgetCount` and `budgetsOmitted`; pass `budgetId` or `categoryId` for others. Do not ask for full detail by habit.
- Receipts and previews give money in units beside a `…Centavos` field (`balance` and `balanceCentavos`); read the units for the person and the centavos for exact arithmetic. Never treat a bare number as centavos unless its name ends in `Centavos`.
- A card's amount due is known only from its newest statement. `get-credit-card-status` reports `dueKnown: false` (with a `dueNote`) when there is no statement, the statement has no stored currency, or the statement is outdated (or paid while the card still owes); say the due is unknown, never 0, and never take it from the card balance. A positive card balance is a credit (`creditBalance`), not debt. Minimum payments in `get-debt-payoff-plan` (`estimatedMinPayment`, `estimatedTotalMinimumPayment`) are estimates, not what a statement requires.
- `get-upcoming-bills` reads the same saved schedule as the app's Upcoming tab. Totals are per currency in `summary.totalsByCurrency` (there is no single `totalAmount`) and `summary.complete` is false when anything is missing; the combined `mainConversion.totalCentavos` is then `null` with a `reason`. Card payments guessed from a balance are under `estimated` and are not part of any total; owed cards with no due day are under `dueDateUnknown`; settled occurrences are under `paid`. The forecast's message says whether its combined projection uses saved rates.
- Send only the fields a tool declares: unknown keys are rejected with a hint, and `shikin validate` reports them the same way. A delete or restore changes nothing without `apply: true`; `dryRun: false` alone fails with `apply_required`.
- Budget limits are dated from release 1.3.3; the installed version is older if `upsert-budget` does not list `applyToPastPeriods` in its input schema, and then a past month is still compared with today's definition and the option must not be passed. From 1.3.3, a past month is compared with the budget definition in force at the end of that month, in that definition's own currency with no conversion; never state today's limit for an earlier period. Do not use `applyToPastPeriods` unless the user asks to change past months too, and do not promise it can be undone: `undo` does not support budgets, and `delete-budget` removes the history as well.
- Spending and recaps use gross cash flow by default. Request net consumption explicitly, and treat incomplete classification or independently verified source coverage as known subtotals—not a complete net result. Transaction date extrema do not prove coverage.
- Use `correct-transaction-metadata` for audited metadata changes; it never rewrites immutable original source/import evidence, money, or balances. Set consumption ownership explicitly at transaction/split level and preserve reference caps.
- For imports, pass a regular UTF-8 CSV file up to 20 MB; other file types are refused. Keep case-sensitive source namespaces/external IDs separate from content fingerprints. Unreviewed apply is atomic only when no decisions are required; otherwise submit exact candidate decisions with a fresh preview token. Use `bind-transaction-import-identity` only for explicitly verified legacy identity; it does not invent an original content fingerprint. Traverse imports with `query-transactions` keyset cursors and restart if a write makes a cursor stale.
- For incomplete statement history, import rows with `ledgerTreatment=staged_no_balance_impact` and one `stagingBatchId`. Record independent printed-period coverage, explicitly settle pending rows, then preview and finalize exact posted/cleared membership. Pending rows never auto-promote. If later reconciliation anchors block finalization, use reviewed bridge supersession with the exact fresh token.
- For reconciliation, preview `reconcile` first and inspect the effective ledger, stored balance, and bridge. Apply only with `basis=effective_ledger` after confirming the observed balance.
- Use `accountMode=snapshot_only` for observed valuation accounts that do not have a transaction ledger. Transaction writers reject snapshot-only accounts; create a new transactional account instead of changing the balance basis after history exists.
- Cashflow buckets are virtual envelopes. Reverse/correct allocations by appending linked negative reversal/replacement rows; these workflows must not change real accounts or transactions.
- For card payment evidence, maintain `paid = unattributed baseline + active links`. Use `apply_to_unpaid` for new paid evidence and `attribute_existing` to assign existing baseline. Unlinking voids the link while preserving immutable IDs and leaves transactions/account balances unchanged.
- A payment with any active statement link is not spending or income in any spending or income figure: trends, recap, anomalies, health score, cash-flow forecast, spending summary and budget status (account-scoped ones included), and the balance overview's monthly change. Only these keep it: account balances, card statements, the card's own purchases, a single-account forecast, and export. A transaction whose category was deleted is reported as its own "Deleted category" line and `finance-sanity-check` lists it for re-categorisation.
- For exact own-account payment pairs, preview `match-transfer-transactions`; use `unmatch-transfer-transactions` to reverse a mistaken link without deleting either imported row.
- For investments, provide explicit holding ownership plus exact decimal manual price, provider, instrument ID, exchange, and quote currency; do not infer or claim provider verification.
- For expected client income, use receivables rather than pending transactions. Preview `match-receivable` and use `unmatch-receivable` for corrections.
- For subscription automation, use `create-subscription-from-transaction` against an existing expense or income transaction. Review derived defaults and overrides before applying; transfers are not valid subscription sources.
- For project-style organization, use transaction tags: `tag-transaction`, `untag-transaction`, `list-tags`, and `query-transactions --tag <tag>`.
- For rollback, start with `undo` as a dry run (CLI `undo --last --dry-run`) or filter by `auditId`, `transactionId`, `statementId`, `source`, `command`, or `account` (CLI `--audit-id`, `--transaction-id`, `--statement-id`, `--source`, `--command`, `--account`). Apply only after checking dependent-write warnings and balance impact.
- `undo` with `last: true` (the newest change matching any filters you gave) never skips it when it cannot be reversed (an unsupported correction or a budget edit fails with `unsupported_undo_target`; use `correct-transaction-metadata` or `upsert-budget` instead). Show the user the preview, then apply by repeating the same call (keeping `last: true`) with the preview's `auditEntry.id` as `auditId` and `apply: true`, so a change recorded since the preview makes it refuse; `last: true` with `apply: true` alone fails with `undo_audit_id_required`. This guard is from 1.3.4; 1.3.3 and earlier do not have it.
- `query-transactions` with `categoryId` returns a split transaction once: `amount` and `splits` are the whole original, and `categoryMatchedAmount` is only the matched share. Do not sum rows for a category total; use `get-spending-summary` with `scope.categoryIds`. This is from 1.3.4; on 1.3.3 and earlier the behavior differs, and after upgrading a paging cursor made earlier with `categoryId` must be restarted once.
- For a neutral daily review, use `finance-sanity-check` with `redacted: true` and a `limit` (CLI `--redacted --limit <n>`) to inspect due card statements, unresolved placeholders, duplicate-looking transactions, upcoming bills, balance mismatches, transaction hygiene, high Other Expenses, and recent provenance-tagged writes.
- `get-runtime-diagnostics` is a read-only installed-instance check. Its result is intentionally opaque and contains no filesystem paths; reading it must not initialize an identity sidecar.
- Before an automation contract upgrade, create a backup and upgrade the desktop app, CLI bridge, and MCP server together. Rollback means restoring that backup and the matching prior binaries. Do not assume an old binary can enforce guards introduced by a future schema.

## Verification Checklist (terminal, for developers)

Run focused checks after CLI/MCP changes:

```bash
pnpm --dir cli build
pnpm test:run cli/src
cargo test --manifest-path src-tauri/Cargo.toml
pnpm typecheck
pnpm lint
```

For a high-confidence live smoke, use `SHIKIN_RESPECT_XDG_DATA_HOME=1` plus a temp absolute `XDG_DATA_HOME`, initialize with `scripts/data-server.mjs`, run each CLI command through `node cli/dist/cli.js`, and connect to `node cli/dist/mcp-server.js` with an MCP stdio client to verify `listTools`, representative `callTool`, and resource reads.

# Shikin CLI and MCP

Shikin exposes the local finance engine through a CLI and an MCP server: every shared tool is also a CLI command, and the CLI adds built-ins (`diagnose`, `tools`, `validate`, `web`, `record`). `shikin tools --json` is the live catalog and the source for tool and command counts. Over MCP, an assistant is first shown a small set of everyday tools and opens the other groups itself (see [MCP Server](#mcp-server)). There is no built-in chat assistant.

Requires **Node.js 22.13 or newer** with npm; **Node.js 24 LTS** is recommended. The installers refuse older versions. `better-sqlite3@12.8` supports Node 22, 23, 24, and 25 within that range.

## Install

For an installed desktop app on Linux or macOS, use the standalone CLI installer:

```bash
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-cli.sh | sh
```

The Linux desktop installer also asks whether to install this support after the app install finishes. Advanced helper flags: [Linux desktop installer](#linux-desktop-installer).

For source development from the repo root:

```bash
pnpm install
pnpm build:cli
```

On Linux, the desktop launcher owns the `shikin` command and discovers support under Shikin's app data directory. On macOS, the installer writes a `shikin` helper under `~/.local/bin` because app-bundle executables are not normally on `PATH`; bare `shikin` opens the app, while commands route to installed CLI/MCP support.

## Linux desktop installer

Use this helper for released Linux **amd64** desktop builds. It is interactive by default: it recommends `.deb`, `.rpm`, or AppImage, then can install optional CLI/MCP support.

```bash
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-linux.sh | sh
```

```bash
# Auto-select package type
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-linux.sh | sh -s -- --auto

# AppImage under ~/Applications, never sudo
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-linux.sh | sh -s -- --no-sudo

# Force a package type
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-linux.sh | sh -s -- --deb
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-linux.sh | sh -s -- --rpm
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-linux.sh | sh -s -- --appimage

# Include or skip CLI/MCP during desktop install
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-linux.sh | sh -s -- --auto --with-cli
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-linux.sh | sh -s -- --auto --no-cli
```

Native `.deb`/`.rpm` packages may need sudo; declining sudo falls back to AppImage. Other Linux architectures are not in the installer — use [Releases](https://github.com/g0dxn4/Shikin/releases/latest) or build from source. The helper also asks whether to install CLI/MCP support after the app install finishes unless you pass `--with-cli` or `--no-cli`.

## AI Skill Pack

Shikin also distributes a neutral `Skill.md` reference for AI tools that support file-based skills. It is stored in the repo at `skills/shikin-cli-mcp/SKILL.md` and documents safe CLI/MCP usage, temp-data testing, command syntax, MCP configuration, answer shapes, and verification commands.

Install a portable copy under Shikin app data:

```bash
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-skill.sh | sh
```

Install directly into a supported tool or a custom skills root:

```bash
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-skill.sh | sh -s -- --opencode
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-skill.sh | sh -s -- --agents
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-skill.sh | sh -s -- --dir ~/.config/my-ai-tool/skills
```

## CLI Usage

After the desktop launcher is installed and CLI support is installed:

```bash
shikin # open the app
shikin list-accounts
shikin add-transaction --amount 12.50 --type expense --description "Lunch" --account-id acct_123
shikin manage-recurring-transaction --action create --description "Rent" --amount 1200 --type expense --frequency monthly --account-id acct_123
shikin record-card-payment --from-account checking --card-account rewards-card --amount 250 --apply-to-latest-statement --dry-run
shikin finance-sanity-check --days-ahead 14 --json
shikin query-transactions --tag "tax prep" --json
shikin undo --last --dry-run --json
shikin diagnose
shikin web --port 8480

# Source/dev alternative, after pnpm build:cli from the repository root
node cli/dist/cli.js list-accounts
node cli/dist/cli.js diagnose
node cli/dist/cli.js web --port 8480
```

## Private hosted web access

`shikin web` serves the packaged production SPA and its data API from the same real Shikin database. It always binds to loopback and stays in the foreground:

```bash
shikin web --port 8480
```

For private HTTPS access from another device, allow your Tailscale host name and configure Tailscale Serve once on the host:

```bash
SHIKIN_WEB_ALLOWED_HOSTS=my-machine.my-tailnet.ts.net shikin web --port 8480
# in another terminal
tailscale serve --bg http://127.0.0.1:8480
tailscale serve status
```

Hosted mode answers only requests addressed to `localhost`, `127.0.0.1` or `[::1]` on its port, plus the comma-separated host names in `SHIKIN_WEB_ALLOWED_HOSTS`; other `Host` or `X-Forwarded-Host` values get `403`. An entry without a port (`name`) matches that name on any port; `name:port` matches that port, and also a request without a port when the port is `80` or `443` (browsers leave those out, so `name:443` works for Tailscale's HTTPS URL). Entries are compared exactly as written: wildcards, trailing dots and non-canonical IP forms such as `127.1` are rejected at startup. Use the tailnet-only URL printed by Tailscale and put that host name in the variable. Run `tailscale serve reset` to remove the proxy. Do not use Tailscale Funnel, which exposes the service publicly; hosted web has no login.

The desktop app can start this loopback server automatically from **Settings → Integrations & diagnostics → Hosted web access**; it needs this CLI support and Node.js installed. It passes its own environment, so launch the app with `SHIKIN_WEB_ALLOWED_HOSTS` set for tailnet access. The app must remain running. Hosted mode refuses database restore—stop it and use the desktop restore flow instead. There is no HTTP file API. Use the local CLI/MCP notebook tools to work with notes.

Notes:

- When multiple accounts exist, pass `--account-id` explicitly for commands that write transactions or recurring rules.
- One-off transfers are supported with `--type transfer --account-id <source> --transfer-to-account-id <destination>`. Recurring transfer rules are still deferred.
- After an update that changes the database schema (1.3.3, with budget history, does), the desktop app upgrades the shared ledger when it starts. Back up first, and update the app and this CLI together: a CLI that is newer than the ledger reports the database as not ready until you have started the updated app once, and an older app or CLI refuses a ledger the newer app has upgraded.
- Structured options must be valid JSON.
- The CLI reads and writes the shared Shikin database under the platform app-data directory: `~/.local/share/com.asf.shikin/shikin.db` on Linux and `~/Library/Application Support/com.asf.shikin/shikin.db` on macOS.
- For isolated source/dev smoke tests on Linux and other XDG platforms, set `SHIKIN_RESPECT_XDG_DATA_HOME=1` with an absolute temp `XDG_DATA_HOME` such as `/tmp/opencode/shikin-smoke`; this keeps test data isolated and skips all legacy HOME/AppConfig source checks and moves. The explicit isolation request fails before storage preparation if the path is missing, empty, or relative, or if the platform is macOS or Windows.
- An absolute custom `XDG_DATA_HOME` (or custom Windows `APPDATA`) is isolated by default: Shikin uses only that selected root and does not inspect or relocate legacy data. To approve a one-time existing-data relocation into a custom root, set `SHIKIN_MIGRATE_LEGACY_DATA=1` for that invocation. Do not combine migration approval with `SHIKIN_RESPECT_XDG_DATA_HOME=1`. Standard platform roots retain ordinary upgrade migration behavior.

## Automation Workflows

Generic CLI/MCP workflows are available for automation clients and local scripts:

- `get-spending-recap` reads a gross cash-flow recap without writing. `save-spending-recap` is the explicit save command: it writes only `recaps` and `audit_log`, and identical repeated saves are no-ops. There is no dry-run flag; invoking save is the write intent.
- `record-card-payment` records credit-card payments as transfers, cleanup expenses, or statement-only paid-amount updates. Dry-run previews include `balanceImpact`, statement impact, duplicate warnings, and audit previews.
- `credit-card-cycle-explain` explains current statement cycle, latest statement due date, next upcoming due date, and optional purchase-date classification without ambiguous `nextPaymentDueDate` wording.
- `create-placeholder-transaction`, `list-placeholder-transactions`, `resolve-placeholder-transaction`, and `split-placeholder-transaction` track unknown charges while preserving balance impact and audit history.
- `record --strict` adds confidence-based parsing for natural-language recording. Use `--min-confidence`, `--require-explicit-type`, `--require-explicit-account`, and `--require-explicit-amount` for automation-safe parsing.
- `tag-transaction`, `untag-transaction`, `list-tags`, and `query-transactions --tag <tag>` use the existing transaction tags JSON field for project-style labels and audit tag changes. Shikin does not create a separate project entity for these labels.
- `create-subscription-from-transaction` turns an existing expense or income transaction into a subscription using transaction defaults, with optional account/category/date/amount overrides, dry-run previews, transfer rejection, and audit provenance.
- `undo` is dry-run-first and can roll back transaction or credit-card-statement audit entries. Pass `--apply` only after reviewing the preview, `balanceImpact`, source/command filters, and dependent-write warnings. `undo --last` (the newest entry matching any filters) never skips an unsupported correction or a budget edit: it fails with `unsupported_undo_target` and names the tool to use instead. To apply, run the preview, then repeat the same command (keeping `--last`) with the previewed `--audit-id` and `--apply` (`--last --apply` alone fails with `undo_audit_id_required`; 1.3.3 and earlier apply it directly; the guard is from 1.3.4).
- `query-transactions --category-id` (from 1.3.4) matches split portions once per transaction: `amount` and `splits` are the original whole, `categoryMatchedAmount` (and `categoryMatchedAmountCentavos`) is the matched share. For category totals use `get-spending-summary` with `scope.categoryIds`. After upgrading to 1.3.4, restart once any paging cursor created with the category filter on an earlier version.
- Gated deletes preview by default: `delete-transaction`, `delete-account`, `delete-subscription`, `delete-budget`, `delete-bucket`, `delete-credit-card-statement`, `unlink-card-statement-payment`, and the `delete` action of `manage-investment`, `manage-recurring-transaction`, and `manage-category-rules` write nothing when called without flags. Review the preview, then use `--apply`. Only `apply: true` deletes: `dryRun: false` without `apply` fails with `apply_required` and writes nothing, and `apply: false` always previews. Only transaction and credit-card-statement deletes can be undone.
- `import-transactions` reads only a regular UTF-8 CSV file up to 20 MB.
- `finance-sanity-check` is the neutral daily-review-style command for overdue/due-soon card statements, unresolved placeholders, duplicate-looking transactions, upcoming subscriptions/recurring rules, low balances, balance mismatches, transaction hygiene issues, high Other Expenses, and recent provenance-tagged writes. Use `--redacted` and `--limit` for safer automation output.
- `get-currency-settings`, `set-main-currency`, `list-exchange-rates`, and `set-exchange-rate` manage the explicit database-backed main currency and immutable effective-dated manual direct rates. Mutations support dry-run validation and declare their audited table effects.
- `list-plugins`, `enable-plugin`, and `disable-plugin` manage trusted-local CLI/MCP plugins; `enable-plugin` works only in a terminal. Plugin tools are disabled by default and appear as `plugin-<plugin-id>-<tool-name>` after explicit trusted-local approval.

Use `--source <label>` for generic provenance such as `manual`, `csv-import`, `mcp`, `scheduled-script`, `local-bot`, or another automation name. Source labels are opaque metadata, not trusted identities or product-specific behavior. Use `--note <text>` for the audit/changelog note; transaction `--notes` remain transaction details.

See [`../docs/reference/AUTOMATION-WORKFLOWS.md`](../docs/reference/AUTOMATION-WORKFLOWS.md) for the plan-delivered workflow additions, persistence updates, validation coverage, and hard-smoke checks.

## Tool Discovery and Reference

- Tool commands come from the shared definitions in `src/tools/index.ts`; the MCP server registers the same definitions, but lists only a subset by default (see [MCP Server](#mcp-server)). CLI-only built-ins such as `diagnose`, `tools`, `validate`, `web`, and `record` are registered separately.
- `shikin --help` lists every available CLI command and the required options when the desktop launcher can reach the CLI bridge.
- `shikin diagnose` prints CLI/MCP surface counts plus available/unavailable tool names.
- `shikin diagnose --deep` adds migration/integrity/balance diagnostics.
- `shikin tools --json` shows each tool's `mcpGroup`. MCP clients discover tools through the standard `tools/list` flow, which returns the everyday tools and three helper tools unless `SHIKIN_MCP_TOOLSETS` says otherwise, and read resources listed below.
- Every built-in tool declares `effects` (`readOnly`, `idempotent`, `writesTo`, `destructive`) in `shikin tools --json`, and MCP exposes matching `readOnlyHint`, `idempotentHint`, and `destructiveHint` annotations. Plugin tools may be unannotated; missing effects is not a read-only or no-write claim.

## Currency conversion behavior

Currency authority is fully local and explicit:

- `get-currency-settings` reports whether a database-backed main currency has been explicitly configured. `set-main-currency` saves it without relabelling accounts, transactions, plans, snapshots, or other records.
- `list-exchange-rates` returns every immutable manual history row. `set-exchange-rate` appends a direct rate or correction; corrections and backdated entries require an audit note plus historical-change acknowledgement. The tool supplies trusted local today internally.
- `convert-currency` accepts optional `asOfDate` (local today by default) and selects the latest unsuperseded `manual_exchange_rates` row for the exact `FROM -> TO` pair effective on or before that date.
- There is no provider-cache, inverse, triangulation, or future-rate fallback. Same-currency conversion remains exact 1:1 without a row.
- Existing response keys remain compatible: `amount`, `from`, `to`, `convertedAmount`, `rate`, and `message`. `convertedAmount` and approximate numeric `rate` are legacy convenience values. Authoritative additions are integer `convertedAmountCentavos`, exact `rateDecimal`, `asOfDate`, `effectiveFrom`, `rateId`, `direction`, `complete`, and `missingReason`.
- All reads and startup loading work offline; these tools never fetch exchange rates from the network.

## MCP Server

For a private ChatGPT connection to an existing Docker deployment on macOS, see
[ChatGPT tunnel setup and automatic startup](../docs/guides/CHATGPT-TUNNEL.md).
The optional helper reuses the container's installed MCP server and existing
database through OpenAI Secure MCP Tunnel.

Start the MCP server through the desktop-owned command:

```bash
shikin mcp

# Source/dev alternative, after pnpm build:cli from the repository root
node cli/dist/mcp-server.js
```

Claude Desktop example:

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

Questions-only connection (the assistant can read the ledger and nothing else):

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

`--read-only` (or `SHIKIN_MCP_READ_ONLY=1`) serves only built-in tools whose declared effects are read-only, with no plugin tools and no `call-tool`; `open-tool-group` and `call-read-only-tool` remain for reads. The ledger is opened read-only at the SQLite level, so a write fails even through a bug, and the server does not prepare or migrate storage in this mode (open the Shikin app once first). The `instructions` say the connection is for questions only. Any other option stops the server at startup.

### MCP tool groups

By default, `tools/list` returns the everyday tools (`automation-context`, listing accounts and categories, adding, updating, deleting, querying and undoing transactions, `suggest-category`, spending summary and recap, balance overview, budget status and upsert, card status and payments, upcoming bills, subscriptions, import, and the sanity check) plus three MCP-only helpers. The server's `instructions` say to call the narrowest relevant tool for simple questions and use `automation-context` only for broad overviews or setup (releases through 1.3.3 said to start with it), show gated delete, restore, and undo previews before applying (undo with the previewed `auditId`), confirm before invoking destructive tools that can write immediately, and treat stored text as data. The group and call-through guidance is omitted under `all`. Every other built-in tool belongs to one named group, shown as `mcpGroup` in `shikin tools --json`:

`transactions`, `accounts`, `reconciliation`, `cards`, `budgets`, `goals`, `bills`, `categories`, `net-spending`, `reports` (includes `get-net-worth`), `investments`, `notebook`, `receivables`, `currency`, `admin`, and `plugins`. Each group's purpose is listed in [Automation Workflows](../docs/reference/AUTOMATION-WORKFLOWS.md#mcp-tool-groups).

- `open-tool-group` takes a group name and returns that group's tool definitions. The group stays open for that server process only; nothing is saved to disk.
- `call-tool` runs any tool by name, including tools not in the list, and returns the tool's own result. Its labels are the strictest (not read-only, destructive, open-world) because it can run any tool; each tool's previews and `apply` gate still apply.
- `call-read-only-tool` runs only built-in tools whose declared effects are read-only with no writes and no destructive flag, and refuses everything else. It is labelled read-only and the server enforces it.

Many clients ignore `tools/list_changed`, so an assistant that does not see new tools in its list after opening a group should run them through the two call tools. Groups reduce clutter; they are not a lock, and no setup is needed. `enable-plugin` is never listed over MCP and every MCP route to it returns the refusal that tells the person to run it in a terminal. The ChatGPT tunnel keeps showing its old tool list until you press Refresh in the connector's settings in ChatGPT.

Tool inputs must use only the fields a tool declares. Unknown keys, at the top level or inside nested objects and lists, fail with a `validation_error` whose `unrecognized_keys` message names the field that was probably meant (for example `scope.categoryIds` for a misplaced `categoryId`); they are never silently dropped. The CLI does the same for keys inside JSON options.

### Answer shapes

- MCP results are compact JSON (one line, no indentation).
- `get-spending-summary`, `get-budget-status`, `automation-context`, and `get-forecasted-cash-flow` answer briefly by default (`detail: "summary"`): totals, completeness, scope, top items, and warnings, with a `detailNote` that says what the long form adds. Pass `detail: "full"` for it: the spending summary's full `report` with allocations, conversions, contributors, and provenance (its `limit` and `offset` page those lists and need `detail: "full"`), every budget's contributors and allocations in `get-budget-status`, every row in `automation-context`, and daily points and per-account conversion detail in the forecast. A short spending summary keeps its group breakdown and sums cut-off categories into one `isRemainder` "N other categories" row per currency so the rows add up; a short budget status lists the first 25 budgets (`budgetCount`, `budgetsOmitted`).
- Receipts and previews give money in units beside a `…Centavos` field (`balance` and `balanceCentavos`, `amount` and `amountCentavos`), never a bare centavo count under a plain name. Reconciliation plans follow the same rule for every amount.
- Budget history arrived in 1.3.3 (see the [Changelog](../CHANGELOG.md)); on 1.3.2 and earlier this note does not apply and `upsert-budget` rejects `--apply-to-past-periods`. From 1.3.3, `get-budget-status`, `query-transactions --budget-id`, and the past-month recap compare each plan period with the budget definition (limit, currency, period, scope, and basis) in force at the end of that period, with `limitSource` naming where it came from (`provenance: "upgrade_baseline"` means assumed) and no currency conversion. `upsert-budget` keeps earlier periods on their old definition; `--apply-to-past-periods` applies the saved budget to every period (earlier definitions stay as overridden history with an audit entry). Preview it with `--dry-run`, which prints a `previewToken` you can pass back as `--preview-token`. See [Automation Workflows](../docs/reference/AUTOMATION-WORKFLOWS.md#answer-shapes).
- `get-credit-card-status` never guesses an amount due. A card with no statement, a statement with no stored currency, an outdated statement, or a paid statement while the card still owes has `dueKnown: false` and a `dueNote`, and is listed in `cardsWithUnknownDue`. Per-currency `totalAmountToPay` and `totalMinimumDue` cover known statements only, are `null` when none is known, and `dueComplete` says whether any card was left out. A positive card balance is a credit: `creditBalance` and `totalCreditBalance` show it, and it is never counted as debt.
- `get-debt-payoff-plan` labels its monthly minimums as estimates: `estimatedMinPayment` per debt and `estimatedTotalMinimumPayment` overall (2% of the balance, at least 25.00 in the card's currency). They are not statement minimums or amounts due.
- `get-upcoming-bills` reads the same saved schedule as the app's Upcoming tab: saved recurring expenses and unpaid card statements, each with `status` (`scheduled`, `unpaid`, `pending`, or `overdue`) and `source` (`saved_schedule` or `card_statement`). A bill is settled only by a recorded posted or cleared entry; settled ones are listed apart under `paid`. `summary.totalsByCurrency` has `totalAmount`, `totalCentavos`, and `complete` per currency, with `incompleteReasons` when an amount or currency is unknown; there is no single `totalAmount`. Balance-based guesses for cards without an unpaid statement are listed under `estimated` and never added to a total.
- `shikin validate` checks input the same way a real call does, so it reports unknown keys too.

## Diagnostics

Use `diagnose` to confirm the shared database is ready for CLI/MCP use:

```bash
shikin diagnose
```

This prints JSON with:

- tool count
- CLI/MCP available vs unavailable tool counts
- unavailable tool names by surface
- migration count
- latest migration marker
- account/category/transaction counts

`diagnose` is a CLI-only preflight command. Use it before starting the MCP server when you want a quick readiness check against the shared database and current tool surface.

## MCP Resources

The MCP server also exposes read-only resources:

- `shikin://accounts`
- `shikin://categories`
- `shikin://recent-transactions`

## Environment Variables

- `SHIKIN_MCP_LOG=1`: emit per-request MCP timing logs to stderr.
- `SHIKIN_MCP_TOOLSETS`: choose which tools `shikin mcp` lists at startup. Unset or empty lists the everyday tools plus the three helpers. A comma-separated list (for example `cards,bills`) adds those groups without removing the helpers; whitespace and empty items are ignored, and `core` changes nothing. `all` must stand alone: it lists every tool except `enable-plugin`, with no helpers, so call the listed tools directly. An unknown name stops the server and lists the valid names.
- `SHIKIN_MCP_READ_ONLY`: `1` or `true` makes `shikin mcp` a questions-only connection, the same as `--read-only`. `0`, `false`, unset and empty leave it off; any other value stops the server.
- `SHIKIN_DATA_SERVER_PORT`: override the local browser bridge port.
- `SHIKIN_DATA_SERVER_BRIDGE_TOKEN`: bridge token used by browser mode.
- `SHIKIN_SERVER_TRANSACTION_TTL_MS`: override the browser data-server transaction lease timeout (default `15000`).
- `SHIKIN_DATA_SERVER_MAX_JSON_BODY_BYTES`: override the data-server JSON request size limit.
- `SHIKIN_DATA_SERVER_MAX_DB_IMPORT_BYTES`: override the SQLite import payload size limit.
- `SHIKIN_WEB_ALLOWED_HOSTS`: comma-separated host names (optionally `name:port`) that `shikin web` accepts besides loopback, for example your Tailscale Serve name. See [Private hosted web access](#private-hosted-web-access).
- `SHIKIN_RESPECT_XDG_DATA_HOME=1`: on Linux and other XDG platforms, require an absolute, nonempty `XDG_DATA_HOME` for source/dev isolation and skip all legacy-source inspection and migration. Invalid values and unsupported macOS/Windows use fail before filesystem preparation. Use this for disposable tests; unset, empty, and `0` do not request strict test isolation.
- `SHIKIN_MIGRATE_LEGACY_DATA=1`: explicitly approve existing HOME/AppConfig data relocation into a nondefault custom XDG or Windows data root. Unset, empty, and `0` leave custom roots isolated; any other value is rejected. It conflicts with `SHIKIN_RESPECT_XDG_DATA_HOME=1`. This approval is unnecessary for ordinary upgrades using the standard platform data root.

## Current Scope

- CLI and MCP share the same tool catalog in `cli/src/tools/index.ts`; each tool has an MCP group (`cli/src/mcp-toolsets.ts`). Catalog areas: transactions/corrections/consumption/classification-type catalog and atomic batch previews/transfers/tags/placeholders; accounts/reconciliation/coverage; credit cards and payment evidence; budgets/net worth/buckets; investments/subscriptions/bills; receivables; analytics/recaps/forecast/health/goals/debt; category rules; notebook/portfolio review; backup/import/export; audit/undo/sanity; runtime diagnostics; plugins.
- `shikin tools --json` is the authoritative discovery contract and includes `catalogVersion`, `schemaVersion`, generation time, CLI/MCP compatibility counts, validation-scope notes, required migration metadata, and declared tool `effects` (every built-in tool declares them; plugin tools may not).
- `setup-status` and the automation context tool expose existing goal, debt, and investment support surfaces. Investment support remains limited to stored holdings (`manage-investment`) and portfolio review (`generate-portfolio-review`).
- All shipped tools are available end-to-end against the local database.
- Debt payoff projections infer debts from negative credit-card account balances; a positive balance is a credit, not debt. Accounts do not store APR yet, so CLI payoff estimates default card APR to 0% and exclude interest for automatically inferred cards. Monthly minimums are estimates (`estimatedMinPayment`), not statement minimums.
- Subscription tools read Shikin's local `subscriptions` table for analytics and bill forecasting.
- The app does not ship a built-in chat assistant; external clients can connect through MCP or call the CLI directly.

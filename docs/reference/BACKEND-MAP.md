# Backend Mapping (Historical Hardening Notes)

This is a practical backend map for the current repo layout. It is a documentation-only artifact that started as hardening-planning material and still contains historical milestone references.

## 1) Key backend entry points

- **Desktop app runtime**
  - `src/main.tsx` → app shell and routing.
  - `src-tauri/src/main.rs` → starts `shikin_lib::run_entrypoint(...)`.
  - `src-tauri/src/lib.rs` wires the shell, tray, plugins and command handlers. Its sibling `cli_bridge.rs` launches CLI/MCP processes; `web_server.rs` manages the hosted server; `database_transactions.rs` owns native transaction commands. The filesystem plugin retains app-data access for database snapshots in `database_snapshot.rs`; the opener plugin and explicit mkdir, directory-listing and app-cache grants are gone.
  - `src-tauri/src/app_data_migration.rs` prepares app-data storage and moves legacy SQLite files. This is separate from desktop schema migration, which runs in `src/lib/tauri-database-schema.ts`.
- **Browser mode runtime**
  - `pnpm dev` executes `scripts/dev.mjs`, which builds `@shikin/finance-core` then starts `scripts/data-server.mjs` and Vite in one process group.
  - Browser database and settings calls use `src/lib/database.ts` and `src/lib/storage.ts`.
- **CLI mode**
  - `cli/src/cli.ts` wires Commander to the built-ins and the shared tools exported by `cli/src/tools/index.ts`. `cli/src/command-catalog.ts` describes both sets of commands.
- Current shared tool surface: `shikin tools --json` is the live catalog; `cli/src/fixtures/public-automation-inventory.json` holds the versioned inventory. The CLI also has `diagnose`, `tools`, `validate`, `web` and `record`.
- Catalog groups: transactions/corrections/consumption/transfers/tags/placeholders; accounts/categories/reconciliation/source coverage/staged history; credit cards, statements, and payment evidence; budgets, net worth, and cashflow buckets; investments, subscriptions, and bills; receivables; analytics, recaps, forecast, health, goals, and debt; category rules; notebook and portfolio review; backup/restore/import/export; audit, undo, sanity check, and automation context; read-only runtime diagnostics; trusted-local plugins.
- MVP limitation decisions: one-off transfer writes are supported in the app and CLI/MCP, but recurring transfer rules remain deferred; debt payoff uses inferred credit-card balances with APR fixed at 0% because account APR is not stored; browser subscription management is deferred while local subscription rows still feed forecasts and CLI/MCP analytics.
- **MCP mode**
  - `cli/src/mcp-server.ts` registers the same `tools` and bootstraps MCP over stdio.
  - `shikin mcp --read-only` (or `SHIKIN_MCP_READ_ONLY=1`) serves only tools whose declared effects are read-only, with no `call-tool`, and opens the ledger read-only.
  - Tool input is checked strictly: unknown keys at any depth fail with a `validation_error` naming the likely field (`cli/src/tool-input.ts`). Results are sent as compact JSON.
  - Gated deletes and `restore-database` write only with `apply: true`; `dryRun: false` alone fails with `apply_required`.

## 1a) Local HTTP listeners

- **`scripts/data-server.mjs`**
  - HTTP listener: `createServer(...).listen(1480, '127.0.0.1')` (loopback only).
  - Access is guarded by local bridge auth: origin must be `http://localhost:1420` and `X-Shikin-Bridge` must match `SHIKIN_DATA_SERVER_BRIDGE_TOKEN`.
  - The API serves database, settings, recurring materialization and runtime diagnostics. There is no HTTP file API; the former `/api/fs/*` routes return `404`.
  - Hosted mode (`shikin web`) has no bridge token; every request must name a loopback host on the server port or a host in `SHIKIN_WEB_ALLOWED_HOSTS`, and API requests with an `Origin` must match that host.

## 2) CLI flow

1. `cli/src/cli.ts` creates the Commander program and registers actions:
   - `cli-options.ts` converts Zod schemas into command options (`zodToOptions`) and coerces string inputs (`coerceInput`).
   - `command-catalog.ts` supplies the `tools --json` catalog, including catalog/schema versions, CLI/MCP compatibility counts, validation scope and required migration metadata. `cli-output.ts` formats results and errors.
   - `validate-command.ts` validates tool invocations; `diagnose-command.ts` checks readiness. `record-parser.ts` parses natural-language entries, and `record-command.ts` handles preview and apply.
   - Executes `tool.execute(...)` and prints JSON response.
   - Calls `close()` from `cli/src/database.ts` in finally.

2. `cli/src/tools/index.ts` and `cli/src/tools/*`:
   - Defines and composes the shared CLI/MCP tool catalog.
   - Each tool is self-contained: schema + business SQL + return payload.
   - `add-transaction`, `update-transaction`, `delete-transaction`, and `query-transactions` are transfer-aware. Recurring transfer rules remain deferred because recurring rule materialization does not yet carry destination-account support.

3. `cli/src/database.ts` (CLI-only data layer):
   - Uses `better-sqlite3` against `~/.local/share/com.asf.shikin/shikin.db`.
   - Converts positional placeholders `$1`/`$2` → `?` for better-sqlite3.
   - Exposes `query`, `execute`, `close` (no HTTP/network surface).

## 3) MCP flow

- `cli/src/mcp-server.ts` creates an SDK `McpServer` with the release version and client instructions.
- Registers the shared tools with the SDK by name and description. Available tools use `tool.schema.shape` and the shared handler, which validates and wraps the result of `tool.execute`. `enable-plugin` is registered with an empty schema so every call gets the refusal before execution; tools with an MCP-unavailable message are never listed.
- Groups from `cli/src/mcp-toolsets.ts` filter `tools/list`, not direct calls. `SHIKIN_MCP_TOOLSETS` sets the starting list. The MCP-only `open-tool-group`, `call-tool` and `call-read-only-tool` are registered only when the preset is not `all`.
- Registers MCP resources for quick reads:
  - `accounts` → `shikin://accounts` (`query('SELECT ... FROM accounts')`)
  - `categories` → `shikin://categories`
  - `recent-transactions` → `shikin://recent-transactions` (ordered + limited)
- Connects via `StdioServerTransport`; SIGINT calls `close()`.

## 4) Database and storage layers

- **Dual runtime abstraction (`src/lib/database.ts`)**
  - `isTauri` branch (`src/lib/runtime.ts`): dynamic import of `@tauri-apps/plugin-sql`, `Database.load('sqlite:shikin.db')`.
  - Browser branch (`DATA_SERVER_URL = http://localhost:1480`): POST to `/api/db/query`, `/api/db/execute`, and `/api/db/transaction`.
  - Export/import APIs:
    - `exportDatabaseSnapshot()` (`/api/db/export` in browser; read a staged snapshot in Tauri)
    - `importDatabaseSnapshot()` (`/api/db/import` in browser development; desktop stages and restores a snapshot). Hosted web refuses restore.
  - `withTransaction()` keeps multi-step reads and writes on the same connection.
  - Browser recurring materialization remains a dedicated endpoint wrapper: `materializeRecurringTransactionsBrowser()` → `/api/recurring/materialize`.

- **Migration ownership (runtime reality)**
  - Desktop startup (`src/lib/database.ts`) calls `runTauriMigrations` in `src/lib/tauri-database-schema.ts`; the Rust SQL plugin is registered without a schema migration list.
  - Browser/Tauri JS migration runner (`src/lib/database.ts`): app-side additive migrations through the current CLI-required schema, including placeholder transaction metadata.
  - Migration `009` is intentionally absent from the JS sequence in `src/lib/database.ts`.
  - `cli/src/database.ts` performs no schema migration.

- **CLI DB (`cli/src/database.ts`)**
  - Local SQLite path: `~/.local/share/com.asf.shikin/shikin.db`.
  - `journal_mode = WAL`, FK constraints enabled.
  - No schema migrations in this file (relies on DB/file lifecycle and app scripts to ensure structure).

- **Browser bridge DB (`scripts/data-server.mjs`)**
  - Direct `better-sqlite3` DB at `~/.local/share/com.asf.shikin/shikin.db`.
  - Own migration runner (`_migrations` table) for browser-mode shared storage initialization and bridge compatibility.
  - Endpoints used by app:
    - `POST /api/db/query`
    - `POST /api/db/execute`
    - `POST /api/db/transaction`
    - `GET /api/db/export`
    - `POST /api/db/import`
  - Server-side browser transactions use a short lease (`SHIKIN_SERVER_TRANSACTION_TTL_MS`, default `15000`) and auto-rollback on expiry.
  - Transaction finalization is status-bearing: callers should treat `status` as authoritative (`committed`, `rolled_back`, `expired_rolled_back`).

- **Settings store abstraction**
  - App: `src/lib/storage.ts`
    - Tauri path: `@tauri-apps/plugin-store`
    - Browser: calls data-server key endpoints (`/api/store[/<key>]`).
  - Browser concrete settings persistence: `scripts/data-server.mjs` `settings.json` at `~/.local/share/com.asf.shikin/settings.json`.

## 5) Notebook storage

Notebook files are local to CLI/MCP: `cli/src/notebook.ts` reads and writes notes under the app data `notebook/` directory. Neither the desktop UI nor the HTTP bridge exposes a notebook filesystem.

## 6) Shared schema / types

- Canonical TypeScript domain model is in:
  - `src/types/common.ts`
  - `src/types/database.ts`
- Runtime money conversion helpers: `src/lib/money.ts`.
- Full DB schema documented in `docs/reference/DATABASE.md` (tables + migrations assumptions).
- Cross-layer note: CLI keeps runtime-specific SQL adapters but consumes the shared `@shikin/finance-core` contracts for ledger, reporting, currency, recurrence, and statement-identity semantics.

## 7) Backend tests / gaps

- Most app store tests mock `@/lib/database`, while statement import also has real SQLite rollback coverage.
- CLI integration suites execute CRUD, balance, restore, and analytics paths against temporary SQLite databases.
- MCP tests verify the shared tool catalog, the default and `all` tool lists, and representative server behavior.
- Data-server HTTP tests cover database, transactions, recurring materialization, settings, snapshots, auth, request sizes and rejection of removed filesystem routes.
- E2E covers user-facing UI flows (`e2e/*.spec.ts`).

## 8) Outbound integrations

- **Updater manifest**: `src-tauri/tauri.conf.json` → `plugins.updater.endpoints` (`https://github.com/g0dxn4/Shikin/releases/latest/download/latest.json`).
- **Exchange rates:** dated FX uses manual pairs in the ledger.
- **Prices:** `src/lib/price-service.ts` uses Alpha Vantage, CoinGecko and Finnhub.
- Desktop and hosted CSP `connect-src`: `'self'`, `https://www.alphavantage.co`, `https://api.coingecko.com`, `https://finnhub.io`, `https://github.com`, `https://objects.githubusercontent.com`. The GitHub hosts support updates.

## 9) Major hardening hotspots already identified

1. **Local server trust boundary (data-server)**
   - `scripts/data-server.mjs` binds loopback-only (`127.0.0.1:1480`) and enforces origin + per-run bridge token checks on every request.
   - Browser development uses an isolated temporary database by default; accessing real app data requires explicit `SHIKIN_BROWSER_USE_REAL_DATA=1` opt-in.

2. **CLI/bridge error handling**
   - Browser settings reads/writes report bridge errors.
   - `cli/src/tools/index.ts` composes the canonical automation catalog from `cli/src/tools/*`; keep CLI, MCP, and docs in sync when adding or removing tools.

3. **Schema/API drift risk**

- Tauri and browser share `src/lib/database.ts` abstractions, while CLI + data-server carry independent migration/init and path assumptions (`~/.local/share/com.asf.shikin`).

4. **MCP/CLI DB layer consistency**
   - Both CLI and MCP intentionally share the `cli/src/tools/index.ts` catalog, but operational behavior can diverge because storage path and migration lifecycle differ between CLI process and app data-server path.

## 10) Milestone 6 checkpoint notes

This doc is the mapping baseline; the local bridge hardening items below are already implemented, with verification work still useful for future regression.

### Historical Immediate (P0/P1) fixes to scope

1. **Constrain `scripts/data-server.mjs` to caller-local trust only**
   - File(s): `scripts/data-server.mjs`
   - Implemented in code: explicit loopback bind + origin check + required shared bridge token.

2. **Filesystem exposure**: earlier milestones confined notebook paths; the HTTP file handlers have since been removed entirely.

3. **Stop silent storage failure in browser store path**
   - File(s): `src/lib/storage.ts`
   - Convert failure handling in `createBrowserStore()` from swallowed reads/writes to surfaced errors so callers can react.

4. **Make migration/state assumptions explicit across CLI/MCP/app bridges**
   - File(s): `cli/src/database.ts`, `scripts/data-server.mjs`, `src/lib/database.ts`, `src-tauri/src/lib.rs`
   - Define and enforce migration table expectations, DB path, and version checks at startup.

### Remaining validation opportunity

- Desktop snapshot export and restore still need a native-runtime smoke test when changing filesystem grants.

### Historical acceptance criteria for Milestone 2

- No unauthenticated destructive write path without explicit local authorization.
- No notebook/settings traversal bypass via relative path tricks.
- No silent failures for local settings reads/writes in browser mode.
- Any path or migration drift between CLI/MCP and app runtime is documented and enforced.

---

Status: historical planning artifact, kept as a backend reference map.

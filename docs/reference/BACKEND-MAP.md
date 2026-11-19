# Backend Mapping (Historical Hardening Notes)

This is a practical backend map for the current repo layout. It is a documentation-only artifact that started as hardening-planning material and still contains historical milestone references.

## 1) Key backend entry points

- **Desktop app runtime**
  - `src/main.tsx` → app shell and routing.
  - `src-tauri/src/main.rs` → starts `shikin_lib::run_entrypoint(...)`.
  - `src-tauri/src/lib.rs` → Rust bootstrap, desktop/CLI/MCP entrypoint routing, and plugin registration (`sql`, `store`, `fs`, `updater`).
  - `src-tauri/migrations/001_core_tables.sql`, `003_credit_cards.sql` and migration list in `src-tauri/src/lib.rs`.
- **Browser mode runtime**
  - `pnpm dev` executes `scripts/dev.mjs`, which builds `@shikin/finance-core` then starts `scripts/data-server.mjs` and Vite in one process group.
  - Browser runtime DB/storage calls are funneled through `src/lib/database.ts`, `src/lib/storage.ts`, and `src/lib/virtual-fs.ts`.
- **CLI mode**
  - `cli/src/cli.ts` registers every command from the shared catalog exported by `cli/src/tools/index.ts` and runs via Commander.
- Current shared tool surface: **112 shared CLI/MCP tools** (from `cli/src/tools/index.ts`) and **117 CLI commands** including CLI-only built-ins (`diagnose`, `tools`, `validate`, `web`, `record`), all available end-to-end against local data. Live inventory: `cli/src/fixtures/public-automation-inventory.json` and `shikin tools --json`.
- Catalog groups: transactions/corrections/consumption/transfers/tags/placeholders; accounts/categories/reconciliation/source coverage/staged history; credit cards, statements, and payment evidence; budgets, net worth, and cashflow buckets; investments, subscriptions, and bills; receivables; analytics, recaps, forecast, health, goals, and debt; category rules; notebook and portfolio review; backup/restore/import/export; audit, undo, sanity check, and automation context; read-only runtime diagnostics; trusted-local plugins.
- MVP limitation decisions: one-off transfer writes are supported in the app and CLI/MCP, but recurring transfer rules remain deferred; debt payoff uses inferred credit-card balances with APR fixed at 0% because account APR is not stored; browser subscription management is deferred while local subscription rows still feed forecasts and CLI/MCP analytics.
- **MCP mode**
  - `cli/src/mcp-server.ts` registers the same `tools` and bootstraps MCP over stdio.

## 1a) Local HTTP listeners

- **`scripts/data-server.mjs`**
  - HTTP listener: `createServer(...).listen(1480, '127.0.0.1')` (loopback only).
  - Access is guarded by local bridge auth: origin must be `http://localhost:1420` and `X-Shikin-Bridge` must match `SHIKIN_DATA_SERVER_BRIDGE_TOKEN`.
  - Public endpoints: `/api/db/*`, `/api/store/*`, and `/api/fs/*`. `/api/fs/*` paths are confined to `notebook/` under app data (no symlinks); anything else gets `403`.
  - Hosted mode (`shikin web`) has no bridge token; every request must name a loopback host on the server port or a host in `SHIKIN_WEB_ALLOWED_HOSTS`, and API requests with an `Origin` must match that host.

## 2) CLI flow

1. `cli/src/cli.ts`:
   - Creates a `commander` program and iterates `tools` from `cli/src/tools/index.ts`.
   - Converts tool `zod` schemas into command options (`zodToOptions`).
   - Exposes `tools --json` as the authoritative command catalog with catalog/schema versions, CLI/MCP compatibility counts, validation scope, and required migration metadata.
   - Coerces string inputs to numbers/booleans (`coerceInput`).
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

- `cli/src/mcp-server.ts` creates `McpServer({ name: 'shikin', version: '<release>' })`.
- Registers **all 112** shared tool definitions from `tools` with:
  - tool name
  - description
  - `tool.schema.shape`
  - `tool.execute` wrapped in MCP response.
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
    - `exportDatabaseSnapshot()` (`/api/db/export` in browser; direct fs read in Tauri)
    - `importDatabaseSnapshot()` (`/api/db/import` in browser; direct fs write in Tauri)
  - `withTransaction()` is the browser-safe multi-step transaction path; `runInTransaction()` is Tauri-only.
  - Browser recurring materialization remains a dedicated endpoint wrapper: `materializeRecurringTransactionsBrowser()` → `/api/recurring/materialize`.

- **Migration ownership (runtime reality)**
  - Tauri Rust registration (`src-tauri/src/lib.rs`): core packaged SQL migrations.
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

- **App abstraction (`src/lib/virtual-fs.ts`)**
  - Dual mode: Tauri plugin FS vs browser data-server FS endpoints.
  - Used by `src/lib/notebook.ts`.
- **App notebook (`src/lib/notebook.ts`)**
  - `NOTEBOOK_DIR = notebook` under app data path.
  - Initializes directories: `weekly-reviews`, `holdings`, `signals`, `education`.
  - CRUD helpers: `initNotebook`, `readNote`, `writeNote`, `appendNote`, `listNotes`, `deleteNote`.
- **CLI notebook (`cli/src/notebook.ts`)**
  - Direct fs under `~/.local/share/com.asf.shikin/notebook`.
  - Same API shape (`readNote`, `writeNote`, `appendNote`, `noteExists`, `listNotes`, `deleteNote`).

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
- MCP tests verify the shared **112-tool** catalog and representative server behavior.
- Data-server HTTP contract and security suites cover database, transaction, recurring, store, filesystem, snapshot import/export, auth, and request-size behavior.
- E2E covers user-facing UI flows (`e2e/*.spec.ts`).

## 8) Outbound integrations

- **Updater manifest**: `src-tauri/tauri.conf.json` → `plugins.updater.endpoints` (`https://github.com/g0dxn4/Shikin/releases/latest/download/latest.json`).
- **Exchange rates**: none. Dated FX uses manual pairs stored in the ledger; the legacy `exchange-rate-service.ts` (frankfurter.app) was removed as unreachable.
- **Prices**: `src/lib/price-service.ts` → Alpha Vantage + CoinGecko APIs.
- **News**: `src/lib/news-service.ts` → Finnhub + NewsAPI for browser-side price/intelligence surfaces that request it.

## 9) Major hardening hotspots already identified

1. **Local server trust boundary (data-server)**
   - `scripts/data-server.mjs` binds loopback-only (`127.0.0.1:1480`) and enforces origin + per-run bridge token checks on every request.
   - Browser development uses an isolated temporary database by default; accessing real app data requires explicit `SHIKIN_BROWSER_USE_REAL_DATA=1` opt-in.

2. **Path confinement in FS endpoints**
   - `safePath` in `scripts/data-server.mjs` now uses `path.relative`/`resolve` to prevent traversal across the data root boundary.

3. **CLI/bridge error handling gaps**
   - Browser `src/lib/storage.ts` `createBrowserStore()` swallows get/set failures (reads return `null`, writes silently drop).
   - `cli/src/tools/index.ts` composes the canonical automation catalog from `cli/src/tools/*`; keep CLI, MCP, and docs in sync when adding or removing tools.

4. **Schema/API drift risk**

- Tauri and browser share `src/lib/database.ts` abstractions, while CLI + data-server carry independent migration/init and path assumptions (`~/.local/share/com.asf.shikin`).

5. **MCP/CLI DB layer consistency**
   - Both CLI and MCP intentionally share the `cli/src/tools/index.ts` catalog, but operational behavior can diverge because storage path and migration lifecycle differ between CLI process and app data-server path.

## 10) Milestone 6 checkpoint notes

This doc is the mapping baseline; the local bridge hardening items below are already implemented, with verification work still useful for future regression.

### Historical Immediate (P0/P1) fixes to scope

1. **Constrain `scripts/data-server.mjs` to caller-local trust only**
   - File(s): `scripts/data-server.mjs`
   - Implemented in code: explicit loopback bind + origin check + required shared bridge token.

2. **Fix filesystem traversal checks in data-server handlers**
   - File(s): `scripts/data-server.mjs`
   - Implemented in code: `safePath` now uses `path.relative`/`resolve` for confinement checks.

3. **Stop silent storage failure in browser store path**
   - File(s): `src/lib/storage.ts`
   - Convert failure handling in `createBrowserStore()` from swallowed reads/writes to surfaced errors so callers can react.

4. **Make migration/state assumptions explicit across CLI/MCP/app bridges**
   - File(s): `cli/src/database.ts`, `scripts/data-server.mjs`, `src/lib/database.ts`, `src-tauri/src/lib.rs`
   - Define and enforce migration table expectations, DB path, and version checks at startup.

### Remaining validation opportunity

- A notebook persistence matrix across Tauri, browser, and CLI note backends would add coverage for cross-runtime directory shape and file operations.

### Historical acceptance criteria for Milestone 2

- No unauthenticated destructive write path without explicit local authorization.
- No notebook/settings traversal bypass via relative path tricks.
- No silent failures for local settings reads/writes in browser mode.
- Any path or migration drift between CLI/MCP and app runtime is documented and enforced.

---

Status: historical planning artifact, kept as a backend reference map.

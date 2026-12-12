# Contributing

Thank you for your interest in contributing to Shikin. This document covers the development environment setup, code conventions, testing, and the pull request process.

---

## Prerequisites

Before you begin, make sure you have these tools installed:

| Tool      | Version  | Install                                     |
| --------- | -------- | ------------------------------------------- |
| Node.js   | 24 LTS   | [nodejs.org](https://nodejs.org/)           |
| pnpm      | 11.1.1   | pinned in root `packageManager`             |
| Rust      | Optional | Needed for Tauri desktop development/builds |
| Tauri CLI | Optional | Needed for Tauri desktop development/builds |

Source setup is best tested on **Node.js 24 LTS** and **pnpm 11.1.1**. Optional CLI/MCP requires Node.js 22.13 or newer with npm (the minimum for the pinned pnpm); Node 24 LTS is recommended. The installers refuse older versions, so do not treat Node 18 or 20 as supported there. A Linux desktop install without the CLI does not need Node.

The primary workflow is browser-first for day-to-day UI work, but Tauri desktop builds are current and supported. Install the Tauri system dependencies when you need to work on `src-tauri/` or produce desktop binaries.

---

## Development Setup

```bash
# 1. Clone the repository
git clone https://github.com/g0dxn4/Shikin.git
cd Shikin

# 2. Install dependencies
pnpm install

# 3. Start the development environment
pnpm dev
```

`pnpm dev` runs `scripts/dev.mjs`, which:

- Builds `@shikin/finance-core` first so the app and e2e have the compiled package
- Starts the browser data-server on `http://127.0.0.1:1480`
- Starts Vite on `http://localhost:1420` (HMR)

The same `pnpm dev` run generates and injects a per-run bridge token into `SHIKIN_DATA_SERVER_BRIDGE_TOKEN` and `VITE_DATA_SERVER_BRIDGE_TOKEN`.

## Branching Strategy

- Current development, CI, and GitHub Releases use `main`.
- Create topic branches from `main`.
- Open pull requests against `main`.
- Released versions are the install targets; do not treat `main` as a blanket stable install.

Example flow:

```bash
git checkout main
git pull origin main
git checkout -b feature/transaction-import-fix
```

### Tauri Desktop Development

If you need to test the desktop shell locally:

```bash
pnpm legacy:tauri:dev
```

`pnpm legacy:tauri:dev` runs `tauri dev` for desktop-shell testing. Core browser-first development does not require this mode.

### Rust Backend Development

The Rust code lives in `src-tauri/`. Changes to Rust files trigger an automatic rebuild when `pnpm legacy:tauri:dev` is running.

To build the Rust backend independently:

```bash
cd src-tauri
cargo build
```

---

## Project Structure

```
src/
├── components/
│   ├── layout/           # AppShell, Sidebar, BottomNav, global dialogs
│   └── ui/               # shadcn/ui primitives (button, dialog, etc.)
├── i18n/                 # Internationalization
│   └── locales/          # en/ and es/ JSON translation files
├── lib/                  # Shared utilities
│   ├── database.ts       # SQLite query/execute wrappers
│   ├── money.ts          # Centavo conversion helpers
│   ├── ulid.ts           # ID generation
│   ├── constants.ts      # App constants
│   └── utils.ts          # cn() helper for Tailwind
├── pages/                # Routed and auxiliary page components
├── stores/               # Zustand state stores
├── styles/               # Global CSS (Tailwind v4)
├── types/                # TypeScript type definitions
├── App.tsx               # Root component with routing
└── main.tsx              # Entry point

cli/
├── src/
│   ├── cli.ts            # Commander CLI entry point
│   ├── mcp-server.ts     # MCP server entry point
│   ├── tools/            # Shared CLI/MCP tool catalog
│   └── database.ts       # better-sqlite3 data access
```

---

## Code Conventions

### TypeScript

- **Strict mode** -- `tsconfig.json` uses strict settings. Do not add `any` types; use `unknown` and narrow.
- **Type imports** -- Use `import type` for type-only imports. The ESLint rule `@typescript-eslint/consistent-type-imports` enforces this:
  ```typescript
  import type { Transaction } from '@/types/database'
  ```
- **Path aliases** -- Use `@/` for imports from `src/`:
  ```typescript
  import { query } from '@/lib/database'
  ```

### React

- **Functional components only** -- No class components.
- **Named exports for pages and layout components** -- Default exports are used only for the root `App` component and lazy-loaded pages.
- **Hooks rules** -- The `react-hooks` ESLint plugin enforces the Rules of Hooks.
- **Lazy loading** -- Pages are lazy-loaded with `React.lazy()`:
  ```typescript
  const Dashboard = lazy(() => import('@/pages/dashboard').then((m) => ({ default: m.Dashboard })))
  ```

### Styling

- **Tailwind CSS v4** -- All styling uses Tailwind utility classes. No CSS-in-JS or CSS modules.
- **shadcn/ui** -- UI primitives come from shadcn/ui (installed in `src/components/ui/`). Add new components with:
  ```bash
  pnpm dlx shadcn@latest add <component-name>
  ```
- **Custom classes** -- Custom utility classes (e.g., `glass-sidebar`, `glass-card`, `gradient-text`) are defined in `src/styles/globals.css`.
- **`cn()` helper** -- Use `cn()` from `@/lib/utils` to merge Tailwind classes:
  ```typescript
  className={cn('base-class', isActive && 'active-class')}
  ```
- **Prettier + Tailwind plugin** -- The `prettier-plugin-tailwindcss` plugin automatically sorts Tailwind classes.

### State Management

- **Zustand** -- Global state uses Zustand stores in `src/stores/`.
- **Keep stores small** -- Each store should manage a single concern.
- **No derived state in stores** -- Compute derived values in components or custom hooks.

### Database

- **Money as integers** -- All monetary amounts are stored as centavos (INTEGER). Use `toCentavos()` and `fromCentavos()` from `@/lib/money.ts`.
- **IDs as ULIDs** -- Generate IDs with `generateId()` from `@/lib/ulid.ts`.
- **Parameterized queries** -- Always use `$1`, `$2`, etc. for bind parameters. Never interpolate values into SQL strings.

  ```typescript
  // Good
  await query('SELECT * FROM transactions WHERE account_id = $1', [accountId])

  // Bad -- SQL injection risk
  await query(`SELECT * FROM transactions WHERE account_id = '${accountId}'`)
  ```

### File Naming

| Type       | Convention                            | Example                                         |
| ---------- | ------------------------------------- | ----------------------------------------------- |
| Components | kebab-case `.tsx`                     | `app-shell.tsx`, `loading-spinner.tsx`          |
| Pages      | kebab-case `.tsx`                     | `transactions.tsx`, `settings.tsx`              |
| Utilities  | kebab-case `.ts`                      | `database.ts`, `money.ts`                       |
| Stores     | kebab-case with `-store` suffix       | `ui-store.ts`, `account-store.ts`               |
| Types      | kebab-case `.ts`                      | `database.ts`, `common.ts`                      |
| CLI Tools  | kebab-case `.ts`                      | `add-transaction.ts`, `get-spending-summary.ts` |
| Tests      | same name with `.test.ts(x)`          | `money.test.ts`, `agent.test.ts`                |
| Migrations | numbered prefix `NNN_description.sql` | `001_core_tables.sql`                           |

---

## Formatting and Linting

### Prettier

Configuration is in `package.json` (defaults) with the Tailwind plugin. Format all files:

```bash
pnpm format
```

Check formatting without modifying files:

```bash
pnpm format:check
```

### ESLint

Configuration is in `eslint.config.js`. Key rules:

| Rule                                         | Setting                      | Purpose                                            |
| -------------------------------------------- | ---------------------------- | -------------------------------------------------- |
| `no-console`                                 | warn (allow `warn`, `error`) | Prevent accidental console.log                     |
| `eqeqeq`                                     | error                        | Always use `===`                                   |
| `prefer-const`                               | warn                         | Use `const` when variable is not reassigned        |
| `@typescript-eslint/no-unused-vars`          | warn                         | Catch unused variables (prefix with `_` to ignore) |
| `@typescript-eslint/consistent-type-imports` | warn                         | Enforce `import type`                              |
| `react-refresh/only-export-components`       | warn                         | Ensure HMR works correctly                         |

Run the linter:

```bash
pnpm lint
```

Auto-fix issues:

```bash
pnpm lint:fix
```

### Type Checking

```bash
pnpm typecheck
```

### Run All Checks

```bash
pnpm check
```

CI runs the same `pnpm check`: lint, typecheck, formatting, then `pnpm check:structure`.

### Structure guard

Run `pnpm check:structure` locally; use `pnpm exec fallow list --boundaries` to inspect the zones in `.fallowrc.json`. Fallow checks cycles, forbidden imports, unused files/exports/types and stale suppression comments. The second pass (`--production --unused-files`) drops test roots: a module used only by a unit test is not shipped code. Lazy `import()` routes are followed without adding page globs as entry points. Fallow 2.60 ignores type-only edges when looking for cycles, so `scripts/structure-guard.mjs` also checks source imports with TypeScript resolution.

Finance-core cannot depend on the frontend, CLI or bridge. The frontend and CLI cannot import one another's runtime code. The CLI web host may import the bridge runtime/security modules. SQLite tests share the CLI migration fixture; the named CLI parity and bridge tests compare real implementations across layers. These are test seams, not permissions for new runtime imports.

Keep SQL in data services. The `ui-adapter-users` list **only shrinks**: the account-history hook and the dashboard comparison hook still call `query`; Settings may import only snapshot export/import. The pure account-history builder may construct the hook's SQL, not execute it. `scripts/structure-guard.test.mjs` checks the frozen list, rejects stale entries and checks UI syntax for direct SQL. When moving a reader into a service, remove its exception in the same change.

Known limits:

- Boundaries check direct imports: a component importing a `src/lib` re-export of the adapter is not flagged by that rule.
- Hooks under `src/hooks` may import the adapter.
- The production pass flags test-only files, not individual exports used only by tests.
- The SQL text check recognizes uppercase keywords; lowercase SQL keywords are not detected.

For other intentional findings, prefer an exact entry path or file/symbol rule in `.fallowrc.json`. Record its caller and reason here; do not hide a whole directory or add a page merely to silence a finding.

| Exception                                                                                                            | Why it is live                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/{data-server,dev,e2e-dev,release-preflight,copy-web-to-cli,structure-guard}.mjs`                            | Development launcher, package commands, CLI prebuild or structure check invoke these directly. Fallow skips the CLI prebuild's parent-directory path; the root config names the same file.                                                                            |
| CLI `backend-foundation-test-schema`, `financial-semantics-test-schema`, `tools/cashflow-buckets.sqlite-test-helper` | SQLite test fixtures, deliberately not runtime entry points. Production excludes their callers, so only unused-file reports for these paths are ignored.                                                                                                              |
| `getDatabaseBackupDirectory`; `REQUIRED_MIGRATIONS`                                                                  | Backup path and migration contract read through a dynamically imported database module in `database.test.ts`.                                                                                                                                                         |
| `@modelcontextprotocol/sdk`, `@shikin/finance-core`                                                                  | Real MCP subpath and workspace imports that Fallow reports as unused dependencies.                                                                                                                                                                                    |
| Duplicate export names                                                                                               | Fallow 2.60 does not apply per-file overrides to duplicate groups. The duplicate-name rule is off: six CLI/bridge storage exports, two runtime-identity exports and the two CLI `dayjs` re-export sites intentionally share names. Unused-export checking remains on. |

Quality gates are `pnpm check`, `pnpm test:run`, and GitHub Actions. Git hooks are not used.

## CI

GitHub Actions workflow lives at `.github/workflows/ci.yml` and runs on pushes to `main` and pull requests.

It executes:

- `pnpm release:preflight`
- `pnpm check`
- `pnpm test:run`: on `main`, in full in UTC (with the project's XDG isolation flags), `Pacific/Kiritimati` and `Pacific/Pago_Pago`. On pull requests, in full in UTC; the two Pacific zones run a subset (all shared-core and CLI tests plus the relevant app areas), or the full suite when the change cannot be classified
- `pnpm build:cli`, which also builds the web app, so there is no separate `pnpm build` step
- Playwright e2e tests as two isolated jobs, `e2e (desktop)` and `e2e (mobile)`, each with its own checkout, one worker and its own report artifact
- `cargo check --locked --all-targets` and `cargo test --locked` in `src-tauri` (Ubuntu 24.04, Rust 1.88.0). These use Tauri's development URL, not the release build's embedded `dist/`.

A first `CI scope` job classifies each change. If the only differences are modifications to `README.md` or additions, edits or removals of the named README screenshots (`budgets-light`, `heatmap-dark`, `home-es-mobile`, `overview-light`, `transactions-dark` in `docs/images/`), CI skips the full jobs and runs the local README reference check. On a pull request that is enough. On `main`, the shortcut applies only when the preceding commit has a successful full CI run, so a README commit cannot cancel an untested earlier run; otherwise full CI runs. Any other path, an unusual file mode or a diff it cannot confirm runs full CI.

The release workflow always runs `pnpm release:preflight` for the tag and keeps the signing and asset checks. It skips its repeat `pnpm check`, `pnpm test:run` and `pnpm build:cli` only when GitHub shows exactly one complete, successful `main` push CI run for the tagged commit with all seven required jobs (`checks`, `e2e (desktop)`, `e2e (mobile)`, `rust`, and the three `unit-tz` zones) successful. A missing, partial, forced, README-only or unverifiable run runs the full checks.

### Dependency advisories

`.github/workflows/advisories.yml` runs daily on the default branch, on manual dispatch, and on PRs changing the lockfiles, advisory gate, its fixtures, workflow or allowlist. It is separate from normal PR CI. From the repository root:

The live gate needs Node.js 22.13 or newer for the pinned pnpm version; `node scripts/advisory-gate.mjs --self-check` prints the rules version without contacting any advisory source.

```bash
cargo install cargo-audit --version 0.22.0 --locked --no-default-features
node scripts/advisory-gate.mjs          # Add --json for machine-readable findings and failures
pnpm exec vitest run scripts/advisory-gate.test.mjs  # Offline policy fixtures
```

The gate audits the shared pnpm lockfile (app, CLI and finance-core), then checks each RustSec package **and version** against the normal Cargo dependency trees of the four release targets. This measures inclusion, not runtime exploitability. It compares the tool's rating with every GHSA alias and takes the highest. RustSec warnings with scores or GHSA aliases are included. An unreviewed high/critical shipped finding or an unscored vulnerability in any scope fails. Dev-only and lock-only scored findings remain visible. A missing report, malformed response or rate limit fails the job. Every `cargo`, `pnpm` and GitHub call runs without colour so output stays parseable.

Each GHSA alias is looked up on GitHub's global advisory endpoint, then, on a 404, on the repository advisory endpoint of the repository the RustSec entry links to (some published advisories, such as the `url` crate's, exist only there). Both endpoints are public: `GH_TOKEN`/`GITHUB_TOKEN` is sent when set, and a 403 (a workflow token without advisory permission) is retried once without it. Any other status, an anonymous 403 or a 404 on every endpoint fails the job with the endpoint and GitHub's message; a confirmed withdrawal only removes GitHub's severity, never an independent RustSec finding. Supply the token via your environment, never via a committed file.

Prefer fixing the dependency. To accept or renew an exception, inspect the full run and the linked advisories; verify the locked version and release graphs. In `.github/advisory-allowlist.json`, enter the exact `id`, all `aliases`, `package`, `version`, and `scope` printed by `--json`, the reviewed `acceptedSeverity`, and a one-line `reason`. Set `reviewed` to the UTC review date and `expires` 90 days later; the entry is invalid on that date. Re-run the gate before review. Delete stale entries rather than renewing them. Version, alias or scope changes and severity increases (including loss of a known score) require fresh review. Use `--allowlist /path/to/empty-array.json` to inspect the unaccepted baseline without editing the checked-in file.

---

## Testing

Tests use **Vitest** with **Testing Library** for component tests and **jsdom** as the test environment.

### Running Tests

```bash
# Watch mode (re-runs on file changes)
pnpm test

# Run once
pnpm test:run

# Run with coverage
pnpm test:coverage
```

Reproduce the extra CI unit runs locally:

```bash
TZ=Pacific/Kiritimati pnpm test:run
TZ=Pacific/Pago_Pago pnpm test:run
(
  xdg=$(mktemp -d)
  trap 'rm -rf -- "$xdg"' EXIT
  TZ=UTC XDG_DATA_HOME="$xdg" SHIKIN_RESPECT_XDG_DATA_HOME=1 SHIKIN_MIGRATE_LEGACY_DATA=0 pnpm test:run
)
```

`src/test/hermetic-env.ts` runs before other Vitest setup or test imports. It clears inherited `SHIKIN_*`, XDG/Windows storage roots and Vite bridge overrides, gives each test file its own temporary `HOME`, and removes it after the tests. It checks the temporary root (including its resolved symlink target) and refuses a test home overlapping a protected ledger derived from the OS account or the incoming storage environment. Child processes inherit the scrubbed environment; set intentional overrides only after setup and point them at scratch directories. Never opt into real browser data to run tests.

Vitest creates its own temporary directories under the inherited `TMPDIR` before setup runs. If `TMPDIR` points inside a Shikin data folder, the guard stops the run before any test resolves or opens a real ledger, but empty directories can remain there. Keep `TMPDIR` outside all Shikin data folders.

### Test File Location

Tests live next to the code they test in `__tests__/` directories:

```
src/lib/
├── __tests__/
│   ├── money.test.ts
│   └── database.test.ts
├── money.ts
└── database.ts
```

### Writing Tests

```typescript
import { describe, it, expect } from 'vitest'
import { toCentavos, fromCentavos, formatMoney } from '../money'

describe('toCentavos', () => {
  it('converts dollars to centavos', () => {
    expect(toCentavos(12.5)).toBe(1250)
  })

  it('rounds to nearest centavo', () => {
    expect(toCentavos(12.555)).toBe(1256)
  })
})
```

### Frontend form hardening checks

For this milestone, prefer the established form accessibility + validation pattern:

- `react-hook-form` with `zodResolver`
- Explicit `Label` + `htmlFor`/`id` association for each field
- Validation feedback with:
  - `aria-invalid={!!errors.field}`
  - `aria-describedby="<field>-error"`
  - `<p id="..." role="alert">` for inline field errors
- Disable submit action while async writes are in progress and show `...` during submit

Useful examples to mirror:

- `src/components/accounts/account-form.tsx`
- `src/components/transactions/transaction-form.tsx`
- `src/components/investments/investment-form.tsx`
- `src/components/budgets/budget-form.tsx`

### Browser bridge behavior testing

Bridge hardening checks should cover both success and failure modes:

- `X-Shikin-Bridge` header propagation for browser DB/store calls
- descriptive errors when bridge is unreachable or returns non-OK
- database and settings endpoints, and `404` for retired file routes

Current focused test set:

- `src/lib/__tests__/bridge-headers.test.ts`
- `src/lib/__tests__/storage.test.ts`
- `cli/src/data-server-http-security.test.ts`

Run targeted checks with:

```bash
pnpm test:run src/lib/__tests__/bridge-headers.test.ts src/lib/__tests__/storage.test.ts cli/src/data-server-http-security.test.ts
```

### Mocking Tauri APIs

Since Tauri plugins are not available in the test environment, mock them:

```typescript
import { vi } from 'vitest'

vi.mock('@tauri-apps/plugin-sql', () => ({
  default: {
    load: vi.fn().mockResolvedValue({
      select: vi.fn().mockResolvedValue([]),
      execute: vi.fn().mockResolvedValue({ rowsAffected: 1, lastInsertId: 0 }),
    }),
  },
}))
```

---

## Internationalization (i18n)

Shikin supports English and Spanish. Translations live in `src/i18n/locales/`:

```
src/i18n/locales/
├── en/
│   ├── common.json     # Navigation, shared strings
│   ├── dashboard.json  # Dashboard page
│   ├── settings.json   # Settings page
└── es/
    ├── common.json
    ├── dashboard.json
    ├── settings.json
```

When adding new user-facing strings:

1. Add the key to the English JSON file.
2. Add the corresponding Spanish translation.
3. Use the `useTranslation` hook in components:
   ```typescript
   const { t } = useTranslation()
   // or for a specific namespace:
   const { t } = useTranslation('dashboard')
   ```

---

## Commit Conventions

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <short description>

[optional body]

[optional footer]
```

### Types

| Type       | Description                                             |
| ---------- | ------------------------------------------------------- |
| `feat`     | New feature                                             |
| `fix`      | Bug fix                                                 |
| `docs`     | Documentation only                                      |
| `style`    | Formatting, no code change                              |
| `refactor` | Code change that neither fixes a bug nor adds a feature |
| `perf`     | Performance improvement                                 |
| `test`     | Adding or fixing tests                                  |
| `build`    | Build system or dependency changes                      |
| `ci`       | CI configuration changes                                |
| `chore`    | Other changes that don't modify src or test files       |

### Scopes

| Scope   | Description                   |
| ------- | ----------------------------- |
| `ui`    | Components, layout, styling   |
| `db`    | Database, migrations, queries |
| `i18n`  | Translations                  |
| `store` | Zustand stores                |
| `tauri` | Rust backend, Tauri config    |

### Examples

```
fix(db): handle null category_id in spending query
refactor(ui): extract transaction list into separate component
test(cli): add unit tests for addTransaction tool
```

---

## Pull Request Process

1. **Create a branch** from `main`:

   ```bash
   git checkout main
   git pull origin main
   git checkout -b feat/account-balances-tool
   ```

2. **Make your changes** following the conventions above.

3. **Run all checks** before pushing:

   ```bash
   pnpm check
   pnpm test:run
   ```

4. **Push and open a pull request** against `main`.

5. **PR description** should include:
   - A summary of what changed and why.
   - Screenshots or recordings for UI changes.
   - Any migration notes if the database schema changed.

6. **Review** -- PRs require at least one approval before merging.

7. **Merge** -- Use squash merge to keep the commit history clean.

---

## Adding a New Page

Shikin has five places (Home, Transactions, Accounts, Budgets, Reports) plus Settings. Before adding a new page, check whether the feature fits as a tab or section inside one of them, as Goals (Budgets), Net worth and Heatmap (Reports) and Categories (Settings) do; a new top-level page changes the navigation.

1. Create the page component in `src/pages/` and export it by name.

2. Register it in the `ROUTE_PAGES` table in `src/lib/route-pages.tsx`, which loads the page lazily and preloads it:

   ```typescript
   '/example': routePage(() => import('@/pages/example').then((m) => m.ExamplePage)),
   ```

3. Add the route in `AppRoutes` in `src/App.tsx`, and add a redirect to the `REDIRECTS` table there if an old address should open it.

4. Add the place to `PRIMARY_PLACES` in `src/components/layout/navigation-model.ts`, which feeds both the sidebar and the phone menu:

   ```typescript
   { path: '/example', labelKey: 'nav.example', fallbackLabel: 'Example', icon: Star },
   ```

5. Add the translation keys in both `en/common.json` and `es/common.json`.

---

## Adding a New CLI or MCP Tool

Add new tools under `cli/src/tools/` and export them from `cli/src/tools/index.ts`, then wire any CLI- or MCP-specific behavior through `cli/src/cli.ts` and `cli/src/mcp-server.ts` as needed. Every new built-in tool also needs a group in `cli/src/mcp-toolsets.ts`; the MCP server lists only the everyday tools by default, and a structure test fails when a built-in tool has no group. Declare `effects` truthfully: the questions-only MCP mode (`shikin mcp --read-only`, or `SHIKIN_MCP_READ_ONLY=1`) serves only tools declared `readOnly: true` with no `writesTo`, and it opens the ledger read-only, so a read tool that writes will fail there. Tool inputs reject unknown keys, so declare every field the tool accepts. See `../reference/BACKEND-MAP.md` for the current backend entry points.

---

## Adding a Database Migration

See the migration guide in [DATABASE.md](../reference/DATABASE.md#migration-strategy).

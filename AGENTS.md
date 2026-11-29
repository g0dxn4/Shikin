# Shikin

Local-first personal finance. React 19, TypeScript, Tailwind 4, shadcn/ui, Zustand, Tauri v2.
CLI and MCP share the app SQLite ledger. There is no in-app chat.

## How this project is run

This project follows the **tandem** workflow. If the tandem skill is installed, load it and follow
it. If it is not, these rules are enough to continue safely. (A helper agent given one task by
another agent: skip this section and do only that task.)

This file is a pointer and a rulebook, kept separate from the project notes in `.tandem/`. It holds
nothing private, so it stays in Git even though the notes are Git-ignored. Never delete it or move
its content elsewhere.

**Setup choices.** The owner made these once (2026-11-17). Do not ask again and do not change them
without the owner's say-so.

| | |
| --- | --- |
| Tandem directory | `.tandem/` |
| Tandem tracking | local-only |
| Work branches | allowed |
| Development checkout | `/home/xn3/Projects/Personal/ASF/Shikin` |

*Local-only*: `.tandem/` is listed in `.gitignore`; the notes exist in the Development checkout
only, are not backed up by Git, and do not follow branches or other computers. The Development
checkout is the only place work happens and the only authoritative home of the notes; a clone,
copy, or other worktree is not it. *Work branches: allowed* means you may create and switch
branches for work the owner has approved. It does not cover releasing, pushing tags, or touching
real data.

1. Look before you touch. Read `.tandem/STATE.md` in the Development checkout without changing
   anything: no fetch, pull, branch switch, file write, or setup question just to answer "where
   are we". Never copy, recreate, or force-add (`git add -f`) the notes. If they are missing, that
   is a recovery question for the owner, not a new project: say what is missing and do not invent
   state or approvals.
2. Read the current milestone in `.tandem/ROADMAP.md`.
3. Work happens in goal-based sprints on a `sprint/NN-name` branch. Change nothing until the owner
   has asked for specific work. Look at uncommitted changes first; if any are not yours, ask the
   owner. Never stash, reset, force, or build on work you do not understand. Update a branch only
   by fast-forward, and stop if it has diverged.
4. A sprint ends with a plain-language report in `.tandem/sprints/` and status
   `awaiting-approval`. Never merge a sprint or start a new one until the owner has approved it in
   their own message.
5. The owner is not a programmer. Ask them about product decisions in plain language with options;
   decide technical matters yourself and log them in `.tandem/DECISIONS.md`.

Commits hold code and project setup only; never make a commit that changes nothing but notes.
`.tandem/ARCHITECTURE.md` holds the structure and the rules the code must keep.

## Live and real data

Every agent, helpers included: nothing you do reaches the released product or real data before the
owner's yes. Work against the practice setup below, in the Development checkout. The "Data safety"
and "Release" sections below give the detailed rules.

| | |
| --- | --- |
| Is this folder live? | No. The owner uses the installed app and the installed `shikin` CLI (`~/.local/bin/shikin`), not this folder |
| What publishes the product | Pushing a `v*` tag: GitHub Actions builds, signs, and publishes a release that installed apps auto-update to |
| What pushing a branch publishes | Nothing. Pushing `main` or a branch only runs CI. The repository is public, so pushed code is visible |
| Where real data lives | `~/.local/share/com.asf.shikin/` (`shikin.db` plus `notebook/`, `settings.json`); the installed app and installed CLI both write it |
| How to back it up | In the installed app: Settings, database backup. Or, with the app closed, copy the whole `com.asf.shikin` folder |
| Safe practice setup | `pnpm dev`, `pnpm test:run`, `pnpm build:cli`, and Playwright use temporary databases. Never run the installed `shikin`, a built desktop binary, or anything with `SHIKIN_BROWSER_USE_REAL_DATA=1` for development or QA |

| Purpose | Command |
| --- | --- |
| **Check (run after every task)** | `pnpm check` |
| Full check (once per sprint, before verifying) | `pnpm test:run`, then `pnpm exec playwright test` when the UI changed |

If these facts change (a new environment, a hosted deployment), ask the owner about isolation
again.

## Layout

- `src/main.tsx`, `src/App.tsx` — entry, routing, startup
- `src/pages`, `src/components`, `src/hooks`, `src/stores`
- `src/lib/database.ts`, `src/lib/scoped-report-read.ts` — browser/native adapters
- `packages/finance-core/src` — shared pure ledger, import, reconciliation, valuation, dated FX,
  consumption, classifications, scoped reporting; migration generators 021–024. Schema 024 is
  exported as `@shikin/finance-core/scoped-budgets-migration`
- `cli/src/` — `cli.ts` (Commander wiring), `command-catalog.ts`, `cli-options.ts`, `cli-output.ts`;
  `validate-command.ts`, `record-parser.ts`, `record-command.ts`, `diagnose-command.ts` implement
  the built-ins alongside `web-host.ts`. MCP and shared tools: `mcp-server.ts`, `tools/index.ts`;
  MCP tool groups: `cli/src/mcp-toolsets.ts`; every new built-in tool needs a group;
  ledger access: `database.ts`, `scoped-report-read.ts`
- `scripts/` — `dev.mjs`, `data-server.mjs`, `data-server-security.mjs`: orchestration and loopback
  bridge
- `src-tauri/src/` — `lib.rs` wires the shell, tray, plugins and commands; `cli_bridge.rs` starts
  CLI/MCP processes and `web_server.rs` manages the hosted server. `app_data_migration.rs` handles
  legacy database files; `database_transactions.rs` and `database_snapshot.rs` handle native
  ledger operations. `runtime_identity.rs` owns runtime identity and diagnostics
- `e2e/fixtures` and e2e helpers
- `docs/planning`, `docs/reference`
- `DESIGN.md`, `designs/shikin-data-forward/` (static layout reference)
- `skills/shikin-cli-mcp/SKILL.md` — portable skill; do not add `.claude/skills` copies

Shared pure core, thin adapters. CLI and frontend keep real SQLite parity.

Node 24 in CI. pnpm `11.1.1` via `packageManager`. Catalog:
`cli/src/fixtures/public-automation-inventory.json` and `cli/src/tools/index.ts`. Authoritative
runtime inventory is `shikin tools --json`; undeclared `effects` means unaudited, never implicitly
read-only. Keep volatile counts out of this guide; retain versioned inventory assertions in tests.

## Commands

Quality gates are `pnpm check`, `pnpm test:run`, and GitHub Actions. Git hooks are not used.
Install, hosted-web, and MCP client snippets live in README.md and CONTRIBUTING.md.

- `pnpm dev` — build `@shikin/finance-core`, isolated temp data, Vite `1420`, data-server `1480`
- `pnpm build`
- `pnpm build:tauri`
- `pnpm build:finance-core`
- `pnpm build:cli` — packaged deployment smoke, not a tsup-only compile
- `pnpm check` — lint, typecheck, format, then `pnpm check:structure` (dependency boundaries, cycles, UI SQL and dead code)
- `pnpm test:run` — build finance-core, then Vitest
- `pnpm test:finance-core`
- `pnpm analyze:fallow` — informational summary including duplication and complexity; `pnpm check:structure` is the CI gate
- `pnpm release:preflight`
- `pnpm exec playwright test` — there is no `test:e2e` script
- `node scripts/advisory-gate.mjs` — online dependency policy (`--json` for details); see CONTRIBUTING for cargo-audit setup and allowlist review

`pnpm start` / raw Vite is not a complete backend bootstrap.

## Data safety

- Browser `pnpm dev` uses an isolated temporary database. `SHIKIN_BROWSER_USE_REAL_DATA=1` is
  explicit opt-in only.
- Installed CLI uses real shared storage by default.
- Development and QA: ephemeral database via a fresh HOME/XDG and app overrides. On XDG platforms,
  `SHIKIN_RESPECT_XDG_DATA_HOME=1` requires an absolute `XDG_DATA_HOME`. Keep
  `SHIKIN_MIGRATE_LEGACY_DATA=0` (or unset) so custom roots stay isolated. Do not combine isolation
  with legacy migration.
- Never seed or reset the real ledger for QA, or stop unowned preview processes.
- Loopback origin, bridge token, host, and symlink protections in
  `scripts/data-server-security.mjs` must not be bypassed.

## Ledger invariants

- Money is integer centavos; convert only at boundaries.
- The SQLite `settings` row keyed `main_currency` is authoritative. No UI preference or USD fallback. Absence means
  unconfigured, not USD. Preserve stored amounts and currencies; legacy USD tags are evidence, not a
  product default.
- Dated FX is direct manual pairs only. Parent-first, all-split apportionment. No future, inverse,
  or triangulation fallback. Missing coverage or FX is incomplete, never `0`.
- Gross cash flow is the default. NET needs explicit pinned classifications and revisions, reference
  capacities, and independent coverage. Never infer refund/principal matches or automatically approve them.
- Import/source evidence is immutable. Corrections use a separate audit path.
- Staged rows are balance-neutral. Buckets are virtual. Card statement paid amount = unattributed baseline +
  active links. Investment ownership and quote identity are explicit.
- Scope: ANY within an inclusion dimension, AND across dimensions, exclusions win. No implicit
  descendants. Null is uncategorized.
- Budget upsert omissions preserve existing fields; explicit `scope: {}` clears scope filters.
  Preserve dangling category scope. Changing a budget currency requires amount re-entry.
- Do not add unlike currencies, overlapping plans, incompatible periods, or independent recurring
  estimates. Generic budget delete undo is unsupported.
- SQL uses `$1`, `$2` positional params (converted to `?` for better-sqlite3). Generate TEXT IDs
  with `ulidx`; preserve existing identifiers. Financial date windows use `YYYY-MM-DD`; timestamps
  use ISO 8601. Keep mutations atomic and preserve declared audit/dry-run guarantees.
- Schema changes must keep shared generators, adapters, bootstrap, native, readiness,
  backup/export/restore, and schema metadata aligned.
- Do not disable App bootstrap recurring/snapshots, or change DB queues, ownership, or TTL to hide
  mis-synchronized tests. Report reads do not materialize.

## UX

Source: `DESIGN.md`, with `designs/shikin-data-forward/` as the layout reference. Native light/dark plus
preserved custom themes. EN/ES. Usable at 320px; full numbers with local overflow. Accessible
keyboard, draft, and confirm flows. Shell owns the route heading; pages own local actions.

`@/` maps to `src/`. React Router v7 from `react-router`. Tailwind v4 is CSS-first `@theme`.

## Testing

- Vitest covers `src`, `cli/src`, `packages`, and `scripts`; browser specs live in `e2e`.
- Before imports, `src/test/hermetic-env.ts` scrubs storage/bridge overrides, rejects real ledger roots and allocates a disposable `HOME` per test file. Use temporary paths for explicit overrides.
- PR CI also tests UTC with XDG isolation, Pacific/Kiritimati, Pacific/Pago_Pago, and the locked Linux Rust targets (1.88.0).
- `vi.hoisted()`; `mockReset()` before `mockImplementation()` for database mocks.
- E2E setup seeds USD only when absent — a test baseline, not a product fallback.
- Use owned synthetic holdings (`e2e/fixtures/gain-layout-holding.ts`); clean up only owned fixture data.
- Intentional read surveys: `e2e/fixtures/route-read-settlement.ts`. Require a positive latest UI
  and a complete commit before hard navigation or teardown. Startup ready / `networkidle` / cached
  idle are not enough.
- CI sets `failOnFlakyTests` even with diagnostic retries. Do not mask defects with sleeps, timeout
  raises, or skips.
- Claim CI green only from the current SHA and run logs. Do not present historical test counts as
  current results or claim native/provider coverage without current verification.

## Release

An explicit maintainer request to make a release authorizes the normal release-specific commits,
tag pushes, and publication for that release. Agents may perform those steps without requesting
approval again. Otherwise, obtain authorization before tagging or publishing. Do not infer permission
for unrelated or destructive actions; ordinary coding and docs work does not authorize publication.

Workflow: tag `v*`; the tagged commit must be reachable from `origin/main`; checks plus signed
cross-platform builds; verify assets and checksummed CLI source before publish.

Keep these six in sync: root `package.json`, `cli/package.json`, `src-tauri/tauri.conf.json`,
`src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` (`shikin` only), `cli/src/version.ts`. Add a
CHANGELOG section; `scripts/release-notes.mjs` extracts it. Run `pnpm release:preflight` before
tagging. Tag the exact reviewed green SHA on `main`. Never retarget a pushed tag; a failed tag needs
a fresh patch on `main`.

Never commit keys, provider credentials, real data, or private artifacts. Reference GitHub signing
secret names only (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`); do not read
values.

## Contracts

- [Dated FX](docs/planning/DATED_FX.md)
- [Scoped budgets](docs/planning/SCOPED_BUDGETS.md)
- [Backend implementation contracts](docs/planning/BACKEND_IMPLEMENTATION_CONTRACTS.md)
- [Automation workflows](docs/reference/AUTOMATION-WORKFLOWS.md)

# Roadmap

This document outlines Shikin's development areas, organized into 10 epics. Each epic is a major feature area with a clear scope and its current status. Shipped changes are listed per release in the [Changelog](../../CHANGELOG.md).

Current baseline: Shikin is a local-first Tauri v2 desktop app with optional loopback web access. The desktop app, the `shikin` CLI, and the MCP server all use one SQLite ledger. Shared ledger rules live in `packages/finance-core`. The product has five places (Home, Transactions, Accounts, Budgets, Reports) plus Settings, and no built-in chat assistant.

---

## Status Legend

| Symbol      | Meaning                     |
| ----------- | --------------------------- |
| Done        | Completed and merged        |
| In Progress | Currently being worked on   |
| Planned     | Scoped and ready to start   |
| Future      | Designed but not yet scoped |
| Dropped     | Decided against or removed  |

---

## Epic 1: Project Scaffolding and Core Infrastructure

**Goal:** Establish the foundation: build system, database, component library, and development workflow.

| Task                                                          | Status | Notes                                                              |
| ------------------------------------------------------------- | ------ | ------------------------------------------------------------------ |
| React 19 + TypeScript + Vite project foundation               | Done   |                                                                    |
| Tailwind CSS v4 (CSS-first `@theme`) and shadcn/ui components | Done   | Native light and dark themes plus preserved custom themes          |
| ESLint, Prettier, and structure checks                        | Done   | `pnpm check` runs lint, typecheck, format, and `check:structure`   |
| Vitest and Testing Library                                    | Done   | Tests use isolated temporary databases                             |
| SQLite schema and migrations                                  | Done   | Migration generators live in `packages/finance-core`               |
| Shared finance core (`@shikin/finance-core`)                  | Done   | Pure ledger, FX, valuation, reporting, and import rules            |
| Database access layer for the app, CLI, and bridge            | Done   | Adapters stay thin; the core stays pure                            |
| Money as integer centavos, ULID ids                           | Done   |                                                                    |
| Zustand stores                                                | Done   |                                                                    |
| i18n in English and Spanish                                   | Done   |                                                                    |
| App shell with sidebar and phone navigation                   | Done   | Five places plus Settings; no "More" menu                          |
| Code splitting and route loading                              | Done   | Pages load lazily; the previous page stays until the next is ready |
| CI pipeline                                                   | Done   | GitHub Actions: checks, tests, e2e, advisory gate                  |
| Tauri v2 desktop shell with tray and updater                  | Done   |                                                                    |

**Dependencies:** None. This is the foundation.

---

## Epic 2: Transaction Management

**Goal:** Full management of transactions with filtering, search, and category management.

| Task                                         | Status  | Notes                                                                        |
| -------------------------------------------- | ------- | ---------------------------------------------------------------------------- |
| One transaction list with paging             | Done    | Search; filters for type, category, account, and period; 25, 50, or 100 rows |
| Transaction details side panel               | Done    | Earlier entries with the same name; edit in place                            |
| Create, edit, and delete with balance effect | Done    | Deleting reverses the balance; the assistant can undo                        |
| Categories and subcategories                 | Done    | Categories are a Settings section                                            |
| Split transactions                           | Done    |                                                                              |
| Upcoming tab and repeating rules             | Done    | Replaces the Bills and Bill calendar screens                                 |
| Statement import (OFX, QFX, QIF)             | Done    | From Transactions; CSV goes through the assistant                            |
| Export                                       | Done    | Settings database snapshot; `export-data` through CLI/MCP                    |
| Tags (add, remove, filter)                   | Done    | Through the assistant and CLI; shown in the details panel                    |
| Editing tags inside the app                  | Planned |                                                                              |
| Recurring transaction detection              | Future  | Pattern matching on similar transactions                                     |

**Dependencies:** Epic 1.

---

## Epic 3: Account Management

**Goal:** Multi-account support with balance tracking, transfers, and account-level views.

| Task                                       | Status | Notes                                                              |
| ------------------------------------------ | ------ | ------------------------------------------------------------------ |
| Accounts page with a side panel            | Done   | Balance history, facts, holdings, and latest transactions          |
| Create, edit, archive, and delete accounts | Done   |                                                                    |
| Credit cards and statements                | Done   | Statement cycle, payment links, unknown dues shown as unknown      |
| Transfers between accounts                 | Done   | One-off linked transfers; recurring transfer rules are not planned |
| Reconciliation and history maintenance     | Done   | Accounts → Maintain history                                        |
| Multi-currency accounts                    | Done   | Per-account currency; amounts are never added across currencies    |
| Net worth                                  | Done   | Reports → Net worth                                                |

**Dependencies:** Epic 1.

---

## Epic 4: Budget System

**Goal:** Create and track budgets by category with period-based spending monitoring.

| Task                             | Status | Notes                                                      |
| -------------------------------- | ------ | ---------------------------------------------------------- |
| Budgets page                     | Done   | Table with a "today" marker; side panel with month history |
| Create, edit, and delete budgets | Done   | App, CLI, and MCP follow one shared rule                   |
| Scoped budgets and reports       | Done   | Account, category, and tag inclusions and exclusions       |
| Savings goals                    | Done   | Goals tab on Budgets                                       |
| Budget alerts at 80% and 100%    | Future | Notifications                                              |
| Rollover budgets                 | Future | Carry unused amount to next period                         |
| Budget templates                 | Future | Quick-create common budget sets                            |

**Dependencies:** Epic 2.

---

## Epic 5: CLI and MCP Automation

**Goal:** Keep local finance operations scriptable through the shared CLI/MCP tool catalog without an in-app assistant.

| Task                                          | Status | Notes                                                                               |
| --------------------------------------------- | ------ | ----------------------------------------------------------------------------------- |
| Shared tool catalog                           | Done   | `shikin tools --json` is the live catalog; every built-in tool declares its effects |
| MCP server with tool groups                   | Done   | Everyday tools first; other groups opened on demand                                 |
| Deletes preview until `apply:true`            | Done   | `dryRun:false` alone no longer applies anything                                     |
| Questions-only connection                     | Done   | `shikin mcp --read-only`                                                            |
| Rejected unknown input keys                   | Done   | The error names the field that was probably meant                                   |
| Short answers by default                      | Done   | `detail:"full"` on spending summary, automation context, and forecast               |
| Card dues and upcoming bills read honest data | Done   | A missing statement is unknown, never 0; bills read the app's saved schedule        |
| Trusted-local plugin MVP                      | Done   | Enabled only by the person, in a terminal                                           |

**Limitations:** Recurring transfer rules are not supported; one-off linked transfers work.

**Dependencies:** Epic 1. Tools depend on their feature epics.

---

## Epic 6: Investment Portfolio Tracking

**Goal:** Track stock, ETF, crypto, and bond holdings with price fetching and performance analytics.

| Task                                                           | Status | Notes                                                                |
| -------------------------------------------------------------- | ------ | -------------------------------------------------------------------- |
| Holdings in the Accounts side panel                            | Done   | `/investments` opens Accounts; there is no separate Investments page |
| Holding create, edit, and delete                               | Done   | Ownership and quote identity are explicit                            |
| Prices from Alpha Vantage, CoinGecko, Finnhub, or manual entry | Done   | Optional; only identity-verified quotes are used                     |
| Portfolio value, cost basis, gain or loss                      | Done   | Per currency; no combined total without verified prices and FX       |
| Allocation view                                                | Done   |                                                                      |
| Portfolio review through the assistant                         | Done   | `generate-portfolio-review`                                          |
| Portfolio performance line chart                               | Future | Historical value over time                                           |
| Dividend tracking                                              | Future | Income from holdings                                                 |
| More price providers; Mexican market (BMV)                     | Future | `.MX` suffix tickers                                                 |
| Rebalancing suggestions                                        | Future | Rule-based allocation guidance                                       |

**Dependencies:** Epic 3.

---

## Epic 7: Reporting and Analytics

**Goal:** Financial reports with interactive charts.

| Task                                  | Status | Notes                                                                   |
| ------------------------------------- | ------ | ----------------------------------------------------------------------- |
| Home overview                         | Done   | Net worth, income, spent, saved, balance sheet, and Coming up           |
| Reports with tabs                     | Done   | Overview, Net worth, and Heatmap tabs                                   |
| Dated charts with explanations        | Done   | Currencies are never added; an incomplete figure says why instead of 0  |
| Spending recaps, trends, and forecast | Done   | Through the assistant (CLI/MCP); no screens for forecast or debt payoff |
| Custom date ranges                    | Done   |                                                                         |
| PDF report export                     | Future | Not built; there is no PDF export today                                 |
| Year-end financial summary            | Future | Annual report with key metrics                                          |

**Dependencies:** Epic 2, Epic 3.

---

## Epic 8: Subscription Management

**Goal:** Track recurring payments, predict upcoming bills, and monitor subscription costs.

| Task                                  | Status  | Notes                                                         |
| ------------------------------------- | ------- | ------------------------------------------------------------- |
| Subscription tools                    | Done    | List, spending, create from a transaction; through CLI/MCP    |
| Repeating rules and Upcoming schedule | Done    | The app and `get-upcoming-bills` read the same saved schedule |
| Subscription screen                   | Dropped | Subscriptions are managed through the assistant               |
| Subscription price change detection   | Future  | Alert when amount differs from expected                       |
| Subscription cost trends              | Future  | Monthly cost over time chart                                  |

**Dependencies:** Epic 1.

---

## Epic 9: Extension System

**Goal:** A plugin architecture allowing community developers to extend Shikin.

| Task                                      | Status  | Notes                                                   |
| ----------------------------------------- | ------- | ------------------------------------------------------- |
| Extension manifest format specification   | Done    | Documented in EXTENSIONS.md                             |
| Trusted-local CLI/MCP plugins             | Done    | Disabled by default; a person enables one in a terminal |
| Extensions screen in the app              | Dropped | The screen is removed; plugins are managed from the CLI |
| Hooks, dashboard widgets, settings panels | Future  | Planned in the design; not implemented                  |
| Extension marketplace (community catalog) | Future  | Browse and install from a registry                      |

**Dependencies:** Most core features (Epics 1-8) should be stable first.

---

## Epic 10: Polish, Performance, and Release

**Goal:** Production-quality UX, performance, accessibility, and release distribution.

| Task                                   | Status  | Notes                                                           |
| -------------------------------------- | ------- | --------------------------------------------------------------- |
| Loading states                         | Done    | Content stays on screen while it refreshes; failed reads say so |
| New logo and native appearance         | Done    | Ring-only logo in light themes, dark tile in dark themes        |
| Automated e2e tests (Playwright)       | Done    | Desktop and phone widths                                        |
| Linux packaging (.deb, .rpm, AppImage) | Done    | Built by the GitHub Actions release workflow                    |
| Auto-update                            | Done    | Tauri updater; checks GitHub Releases                           |
| Usable at 320px                        | Done    |                                                                 |
| Keyboard shortcuts                     | Planned | Global shortcuts for common actions                             |
| Onboarding flow (first-run wizard)     | Planned | Create first account and set currency                           |
| macOS notarization                     | Planned | Code signing for distribution                                   |
| Windows code signing                   | Planned | Certificate for installer                                       |
| Crash reporting (opt-in)               | Future  | Local error logs                                                |
| User documentation / help pages        | Future  | In-app help or external docs site                               |

**Dependencies:** All previous epics.

---

## Releases

Version history and release notes are in the [Changelog](../../CHANGELOG.md). The release process is in the [release checklist](../guides/RELEASE-CHECKLIST.md).

---

## How to Contribute to the Roadmap

If you want to pick up a task:

1. Check the [Issues](https://github.com/g0dxn4/Shikin/issues) page for tasks tagged with the epic label.
2. Comment on the issue to claim it.
3. Follow the [Contributing Guide](../guides/CONTRIBUTING.md) for development workflow.

To propose new features or changes to the roadmap, open a Discussion or Issue with the `roadmap` label.

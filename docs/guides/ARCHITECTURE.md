# Architecture

> Historical note: this document describes an earlier browser-first architecture with `sql.js` + IndexedDB.
> The state, service, Dashboard and design-system sections below describe that earlier design and mention features since removed (health score, achievements and streaks, anomaly alerts, PDF export, forced dark mode). Only the page table is kept current.
> For the current implementation, start with `docs/reference/BACKEND-MAP.md` and `docs/reference/FRONTEND-MAP.md`.

This document describes Shikin's browser-first architecture: runtime layers, data flow, state boundaries, and major modules.

---

## High-Level Overview

Shikin runs as a React SPA in the browser. Data remains local by combining:

- **SQLite in memory (`sql.js`)** for relational querying.
- **IndexedDB** for persistent database snapshots.
- **`localStorage`** for app settings, preferences, achievements, and health score history.

```mermaid
graph TB
    UI[React UI] --> ZS[Zustand Stores]
    ZS --> DBAPI[query / execute]
    ZS --> SVC[Service/Lib Files]
    SVC --> DBAPI
    DBAPI --> SQLJS[(sql.js SQLite)]
    SQLJS --> IDB[(IndexedDB persistence)]
    ZS --> LS[(localStorage settings)]
```

---

## Runtime Layers

### Layer 1: UI and Routing

- `src/App.tsx` sets up routing, app shell, and lazy-loaded pages.
- `src/components/layout/` provides shared frame components (sidebar and bottom nav).
- `src/pages/` hosts 6 routed page files; Goals, Net worth, Heatmap and Categories are tabs or sections inside them:

| Route           | Page         | Description                                                              |
| --------------- | ------------ | ------------------------------------------------------------------------ |
| `/`             | Dashboard    | Home overview: net worth, income, spent, saved, balance sheet, coming up |
| `/transactions` | Transactions | Tabbed list (transactions + upcoming), import                            |
| `/accounts`     | Accounts     | Accounts with credit card tracking; holdings in each account's side pane |
| `/budgets`      | Budgets      | Budget creation and progress; Goals tab (`?tab=goals`) for savings goals |
| `/reports`      | Reports      | Overview, Net worth and Heatmap tabs (`?tab=`); no PDF export            |
| `/settings`     | Settings     | Currency, data, integrations; Categories section (`?section=categories`) |

Old addresses redirect: `/goals`, `/net-worth`, `/spending-heatmap`, `/categories`, `/spending-insights`, `/forecast`, `/debt-payoff`, `/receivables`, `/investments`, `/extensions`, `/insights`, `/bills` and `/bill-calendar` (see `REDIRECTS` in `src/App.tsx`). Forecast, debt payoff, spending insights, receivables and extensions no longer have screens.

### Layer 2: State and Domain Logic

Zustand stores under `src/stores/` isolate feature state (historical list; see `docs/reference/FRONTEND-MAP.md` for the current stores):

| Store                  | Purpose                                           |
| ---------------------- | ------------------------------------------------- |
| `transaction-store`    | Transaction CRUD, split tracking, auto-categorize |
| `account-store`        | Account CRUD, balance management                  |
| `budget-store`         | Budget tracking with period calculations          |
| `category-store`       | Category management                               |
| `goal-store`           | Savings goals with progress computation           |
| `investment-store`     | Holding CRUD, latest prices, refresh failures     |
| `recurring-store`      | Recurring rules, materialization on startup       |
| `debt-store`           | Debt payoff calculations                          |
| `forecast-store`       | Cash flow forecast generation                     |
| `anomaly-store`        | Anomaly scanning and dismissals                   |
| `health-store`         | Financial health score with localStorage history  |
| `recap-store`          | Spending recap generation and history             |
| `categorization-store` | Auto-categorization rule management               |
| `currency-store`       | Exchange rates, preferred currency                |
| `achievement-store`    | Streaks and badge tracking                        |
| `report-store`         | Report generation and PDF/CSV export              |
| `ui-store`             | Panel/dialog state, layout toggles                |

### Layer 3: Services and Utilities

Service files under `src/lib/` provide domain logic (historical list):

| Service                   | Purpose                                               |
| ------------------------- | ----------------------------------------------------- |
| `database.ts`             | sql.js init, 10 migrations, query/execute, IndexedDB  |
| `anomaly-service.ts`      | 5 anomaly detection algorithms                        |
| `forecast-service.ts`     | Cash flow projection with confidence intervals        |
| `health-score-service.ts` | 5-dimension composite health score                    |
| `recap-service.ts`        | Weekly/monthly natural language summaries             |
| `debt-service.ts`         | Snowball/avalanche payoff calculations                |
| `education-service.ts`    | 15 financial education tips across 5 topics           |
| `auto-categorize.ts`      | 3-tier category suggestion (exact/partial/historical) |
| `split-service.ts`        | Transaction split management                          |
| `statement-parser.ts`     | OFX/QFX/QIF bank statement parsing                    |
| `statement-import.ts`     | Statement import with duplicate detection             |
| `report-service.ts`       | Monthly/annual report aggregation                     |
| `pdf-generator.ts`        | Dark-themed PDF generation via jsPDF                  |
| `achievement-service.ts`  | 8 achievements + streak tracking                      |
| `price-service.ts`        | Alpha Vantage (stocks) + CoinGecko (crypto)           |
| `notebook.ts`             | Markdown note filesystem operations                   |
| `news-service.ts`         | Finnhub + NewsAPI financial news                      |
| `money.ts`                | toCentavos/fromCentavos/formatMoney                   |

### Layer 4: Local Persistence

- `src/lib/database.ts` initializes `sql.js`, applies 10 migrations, and persists snapshots to IndexedDB.
- `src/lib/storage.ts` provides an async store interface backed by `localStorage`.
- `src/lib/virtual-fs.ts` offers browser-safe filesystem compatibility.

## Database Lifecycle

1. Load SQL.js wasm runtime.
2. Restore previous DB snapshot from IndexedDB if available.
3. Run schema migrations (`001_core_tables` through `010_transaction_splits`).
4. Serve all queries through `query<T>()` and `execute()`.
5. Persist to IndexedDB after write operations.
6. On startup, materialize recurring transactions.

---

## Dashboard Architecture

The dashboard (at the time) aggregated data from several stores and displayed:

1. **Metric Cards**: Total balance, monthly income/expenses, savings rate
2. **Charts**: 6-month spending trend (AreaChart), category breakdown (PieChart)
3. **Alerts**: Anomaly detection results (5 detection types)
4. **Cash Flow Forecast**: 30/60/90 day projected balance chart
5. **Financial Health Score**: SVG gauge with sub-score breakdown
6. **Spending Recap**: Weekly natural language summary with highlight chips
7. **Goals Preview**: Top 3 savings goals with SVG progress rings
8. **Streaks**: Current logging streak badge
9. **Achievements**: Newly unlocked badge notifications
10. **Education Tip**: Daily rotating financial concept
11. **Accounts Preview**: Top 3 account balances
12. **Quick Actions**: Add transaction

---

## Security and Privacy Model

- All financial records are stored locally in IndexedDB-backed SQLite snapshots.
- Optional market-data API keys stay local in browser storage and are only used for direct provider requests.
- No mandatory backend service is required for core product functionality.
- Exchange rates are dated manual pairs stored locally; there is no exchange-rate network fetch.

---

## Design System (ASF)

| Element    | Value                              |
| ---------- | ---------------------------------- |
| Background | `#020202`                          |
| Surface    | `#0a0a0a`                          |
| Accent     | `#bf5af2`                          |
| Headings   | Space Grotesk                      |
| Body       | Outfit                             |
| Mono       | Space Mono                         |
| Buttons    | 0px radius (brutalist)             |
| Badges     | 9999px radius (pill)               |
| Cards      | 12px radius, glass morphism        |
| Glass      | rgba(10,10,10,0.6) + blur(12px)    |
| Mode       | Forced dark (no light/dark toggle) |

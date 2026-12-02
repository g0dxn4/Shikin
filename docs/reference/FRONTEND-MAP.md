# Frontend Map

Practical map of the current React frontend for hardening and follow-up work.

## 1) Entry points and route/page map

### Runtime entry points

- `src/main.tsx`: applies theme, mounts `<App />`.
- `src/App.tsx`: router setup, lazy page loading, startup side effects.
- `src/components/layout/app-shell.tsx`: shared shell (`Sidebar`, `BottomNav`, global dialogs).

### Startup side effects (`src/App.tsx`)

- `initPriceScheduler()` / `stopPriceScheduler()`
- `useRecurringStore().materializeTransactions()`
- `useCurrencyStore().loadRates()` (currency settings and manual exchange rates)
- `useAccountStore().fetch()` → `snapshotBalances()`
- `useNetWorthStore().refresh()`
- `getAvailableUpdate()` (Tauri path)

### Routed pages (current)

| Route                | Page component / target                    |
| -------------------- | ------------------------------------------ |
| `/`                  | `src/pages/dashboard.tsx`                  |
| `/transactions`      | `src/pages/transactions.tsx`               |
| `/accounts`          | `src/pages/accounts.tsx`                   |
| `/investments`       | `src/pages/investments.tsx`                |
| `/budgets`           | `src/pages/budgets.tsx`                    |
| `/reports`           | `src/pages/reports.tsx`                    |
| `/settings`          | `src/pages/settings.tsx`                   |
| `/insights`          | Redirect to `/reports`                     |
| `/bills`             | Redirect to `/transactions?tab=upcoming`   |
| `/bill-calendar`     | Redirect to `/transactions?tab=upcoming`   |
| `/goals`             | Redirect to `/budgets?tab=goals`           |
| `/net-worth`         | Redirect to `/reports?tab=net-worth`       |
| `/spending-heatmap`  | Redirect to `/reports?tab=heatmap`         |
| `/categories`        | Redirect to `/settings?section=categories` |
| `/spending-insights` | Redirect to `/reports`                     |
| `/forecast`          | Redirect to `/`                            |
| `/debt-payoff`       | Redirect to `/budgets`                     |
| `/receivables`       | Redirect to `/accounts`                    |
| `/extensions`        | Redirect to `/settings`                    |

Navigation is five places (Home, Transactions, Accounts, Budgets, Reports) plus Settings, defined in `src/components/layout/navigation-model.ts`; there is no "More pages" menu. Investments is reached from Accounts and Home and keeps Accounts as the current place. Redirects live in the `REDIRECTS` table in `src/App.tsx`; an unknown path goes to `/`.

### Tabs and sections inside places

- **Budgets** (`src/pages/budgets.tsx`): Budgets and Goals tabs, held in `?tab=goals` (bare `/budgets` is the Budgets tab). The Goals tab renders `src/components/goals/goals-view.tsx`; `GoalDialog` stays shell-mounted.
- **Reports** (`src/pages/reports.tsx`): Overview, Net worth and Heatmap tabs, held in `?tab=` (`src/components/reports/reports-tab-location.ts`; Overview owns the bare address, an unknown tab is rewritten). Net worth renders `src/components/net-worth/net-worth-view.tsx`; Heatmap renders `src/components/reports/heatmap-view.tsx`.
- **Settings** (`src/pages/settings.tsx`): sections `general`, `money`, `categories`, `data`, `integrations`, held in `?section=`. Category management is `src/components/settings/categories-section.tsx`.
- Forecast, debt payoff, spending insights, receivables and extensions have no screen; their data stays reachable through the CLI and MCP tools only.

### Direct page-to-data access (bypassing stores)

| Page                     | Direct calls                                                                                 |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| `src/pages/settings.tsx` | `lib/storage` (`load`) + `lib/database` (`exportDatabaseSnapshot`, `importDatabaseSnapshot`) |

### Transactions workspace

- `src/pages/transactions.tsx` owns the All and Upcoming tabs. The address is the single owner of the tab, filters, sort, page, and selected record; `src/lib/transaction-list-location.ts` parses and writes it.
- All: `transaction-filters.tsx` (search, filters, typed date bounds), `transaction-list.tsx` (totals, classification pointer, rows, pager), `transaction-detail.tsx` (the one inspector: a sheet below 1920 px, a docked `aside` from 1920 px). Data comes from `src/hooks/use-transaction-page-query.ts` over `src/lib/transaction-query.ts` and `transaction-review-counts.ts`, refreshed through `transaction-query-events.ts`.
- Upcoming: `upcoming.tsx` pairs `upcoming-due.tsx` (Due schedule from `src/hooks/use-upcoming-schedule.ts` and `src/lib/upcoming-schedule.ts`) with `upcoming-rules.tsx` (Repeating rules and the on-demand monthly cost estimate). Home's "Coming up" (`dashboard/overview-upcoming.tsx`) links here.
- `/bills` and `/bill-calendar` are `Navigate replace` routes in `src/App.tsx`; the Bills and Bill calendar pages no longer exist.

## 2) Dialog/form pattern overview

- Dialog ownership split:
  - **Shell-mounted (`app-shell.tsx`, UI-store owned):** `AccountDialog`, `TransactionDialog`, `RecurringRuleDialog`, `BudgetDialog`, `GoalDialog`.
  - **Feature-local (page owned):** `InvestmentDialog` in `src/pages/investments.tsx`; `StatementImportDialog` and the selected-record dialogs (consumption classification, legacy import identity) in the Transactions workspace; `ConfirmDialog` lazily mounted in feature pages.
- Standard form stack:
  - `react-hook-form`
  - `zod` + `zodResolver`
  - async submit handlers with `isLoading`
  - `sonner` toast success/error feedback
- Edit/new mode is usually driven by `editing*Id` + `key={editingId || 'new'}` to reset form state between modes.

### Form accessibility and validation conventions currently used

- All interactive fields in these forms use explicit `Label` + `htmlFor`/`id` wiring.
- Validation errors are rendered in linked elements with accessibility attributes:
  - `aria-invalid={!!errors.*}` on failing field
  - `aria-describedby={...}` pointing at a stable error id
  - inline error text as `<p id="..." className="text-destructive text-xs" role="alert">...`
- Select fields also use valid trigger ids and expose `aria-invalid` where required.
- Dialog-level blockers are surfaced via `ErrorBanner` where available.

### Error/loading state conventions currently used

- **Form submit buttons:** pass `isLoading` down from dialogs/stores, set `disabled={isLoading}`, and render `...` while saving.
- **Mutations with side-effects:** wrap async calls in `try/finally`, keep delete/primary actions in loading state (for example `isDeleting`), and report results with `sonner` `toast.success` / `toast.error`.
- **Page fetch states:** list pages typically follow this tri-state pattern:
  - `isLoading` → skeleton placeholders
  - cached data + `fetchError` → `ErrorBanner` with optional retry
  - no cached data + `fetchError` → `ErrorState`
- **Empty states:** dedicated empty card/CTA when stores are resolved and empty.

## 3) Zustand store map

| Store file                | Scope                                                           |
| ------------------------- | --------------------------------------------------------------- |
| `ui-store.ts`             | Sidebar + dialog open/edit state                                |
| `account-store.ts`        | Accounts CRUD, balance history, daily snapshots                 |
| `transaction-store.ts`    | Transactions CRUD, split transactions, account balance mutation |
| `category-store.ts`       | Category list fetch                                             |
| `budget-store.ts`         | Budgets CRUD + period spend status                              |
| `goal-store.ts`           | Goals CRUD + progress/deadline math                             |
| `investment-store.ts`     | Investments CRUD, latest prices, portfolio summary/history      |
| `recurring-store.ts`      | Recurring rules CRUD + materialization into transactions        |
| `net-worth-store.ts`      | Net worth calc, snapshot, historical chart points               |
| `currency-store.ts`       | Preferred currency and dated manual exchange rates              |
| `categorization-store.ts` | Category suggestions + learned rules                            |

## 4) Browser bridge/data access usage from the frontend

- Runtime switch: `src/lib/runtime.ts`
  - `isTauri`
  - `DATA_SERVER_URL`
  - `X-Shikin-Bridge` header via `withDataServerHeaders()`
- DB abstraction: `src/lib/database.ts`
  - Browser endpoints: `/api/db/query`, `/api/db/execute`, `/api/db/transaction`, `/api/db/export`, `/api/db/import`
  - Stores and services use `query()`, `execute()` and `withTransaction()`.
- KV/settings abstraction: `src/lib/storage.ts`
  - Browser endpoints: `/api/store/*`
  - Used by currency settings, provider preferences and API keys.
  - The UI has no notebook or virtual filesystem. Notebook tools belong to CLI/MCP.

### Bridge/storage dependency inventory (where it is consumed)

- **Startup consumers (`App.tsx`):**
  - `initPriceScheduler()` (background DB/service path)
  - `materializeTransactions`, `loadRates`, `fetchAccounts/snapshotBalances`, `refreshNetWorth` (store-driven DB/storage usage)
- **Page consumers (direct):** Settings (snapshot import/export).
- **Store consumers:**
  - DB-backed: account, transaction, category, budget, goal, investment, recurring, net-worth.
  - Storage-backed: currency preferences.
- **Service/background consumers:**
  - DB: `auto-categorize`, `split-service`, `statement-import` and investment price publication.
  - Settings: `price-service` reads provider keys.

### Compact feature ownership/dependency map

| Feature                  | Page owner               | Primary state owner                                | Direct data path                              | Runtime boundary                                              |
| ------------------------ | ------------------------ | -------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------- |
| Accounts                 | `pages/accounts.tsx`     | `account-store`                                    | via store → `database`                        | Tauri SQL plugin / browser bridge `/api/db/*`                 |
| Transactions + Upcoming  | `pages/transactions.tsx` | `transaction-store`, `recurring-store`, `ui-store` | page and schedule readers in `lib/*` + stores | same as above                                                 |
| Investments + prices     | `pages/investments.tsx`  | `investment-store`                                 | `price-service`/`price-scheduler` + DB        | same as above + external price APIs                           |
| Settings (backup + keys) | `pages/settings.tsx`     | `currency-store` (+ local page state)              | **direct** `database` + `storage`             | Tauri plugin-store/fs or browser `/api/db/*` + `/api/store/*` |

Accounts no longer has a quick-pay action. Use the card's **Statements → Record payment** flow to review and link a payment. For a transfer without a statement, use Transactions.

## 5) High-risk frontend flows for later hardening

1. **Transaction + account balance integrity** (`transaction-store.ts`, `recurring-store.ts`)  
   Multi-step writes, transfer reversals, split handling, and dependent store refreshes.
2. **Startup side effects race/order** (`App.tsx`)  
   Multiple async jobs run at boot and touch shared state/data.
3. **DB import/export in Settings** (`settings.tsx`, `database.ts`)  
   Full snapshot overwrite + forced reload path.
4. **Bridge dependency handling** (`database.ts`, `storage.ts`)  
   Frontend behavior when local data server is unavailable/misconfigured.
5. **Recurring materialization idempotency** (`recurring-store.ts`)  
   Catch-up loops can create many writes; requires careful duplicate protection.

## 6) Test coverage overview

- **Frontend unit/integration (Vitest + Testing Library):**
  - Page tests: dashboard, settings, accounts, transactions, budgets, investments, reports.
  - Component tests: dialogs/forms (`account-*`, `transaction-*`, `confirm-dialog`), shell/sidebar, error boundary.
  - Store tests: broad coverage across major stores (`__tests__/*-store.test.ts`).
  - Lib tests: money, ULID, theme, splits, bridge headers, storage failure paths.
- **E2E (Playwright, `e2e/*.spec.ts`):**
  - navigation/layout/dashboard/settings/accounts/transactions/budgets/reports tabs/i18n/responsive.
- **Architecture:** `scripts/structure-guard.test.mjs` enforces the shrink-only list of direct UI database imports.

### Browser bridge regression coverage (frontend hardening workflow)

- Bridge contract and header tests currently validate:
  - token header propagation for `/api/db` and `/api/store` callers
  - query/export/import token paths in `database`
  - non-OK/error bubbling behavior in `storage`.
- See `src/lib/__tests__/bridge-headers.test.ts` and `src/lib/__tests__/storage.test.ts`.

## 7) Key file references

- App boot and routing: `src/main.tsx`, `src/App.tsx`, `src/components/layout/app-shell.tsx`
- Route pages: `src/pages/*.tsx`
- Dialog/form examples:
  - `src/components/accounts/account-dialog.tsx`
  - `src/components/accounts/account-form.tsx`
  - `src/components/transactions/transaction-dialog.tsx`
  - `src/components/transactions/transaction-form.tsx`
  - `src/components/shared/confirm-dialog.tsx`
- State layer: `src/stores/*.ts`
- Data access layer:
  - `src/lib/runtime.ts`
  - `src/lib/database.ts`
  - `src/lib/storage.ts`
- Bridge/header and storage behavior tests:
  - `src/lib/__tests__/bridge-headers.test.ts`
  - `src/lib/__tests__/storage.test.ts`

# Feature Ideas

Curated ideas for Shikin's future. Ranked by impact, feasibility, and alignment with the local-first philosophy. Shipped ideas are kept briefly so the history is clear; the [Roadmap](ROADMAP.md) tracks status by area.

---

## Shipped

- **Savings goals.** A Goals tab on Budgets; `create-goal`, `update-goal`, and `get-goal-status` through CLI/MCP.
- **Recurring transactions.** Repeating rules live in Transactions → Upcoming and materialize at startup; `manage-recurring-transaction` through CLI/MCP. The app and `get-upcoming-bills` read the same saved schedule.
- **Smart auto-categorization.** Saved patterns, partial words, and past transactions follow one rule in the app, CLI, and MCP (`suggest-category`, `manage-category-rules`, and a review queue).
- **Split transactions.** In the app and through `split-transaction`.
- **Multi-currency with dated rates.** Direct manual exchange-rate pairs you enter, with exact dated conversion (`convert-currency`). Automatic online rate fetching was decided against; see below.
- **OFX/QFX/QIF import.** Transactions → Import Statement; CSV goes through the assistant (`import-transactions`).
- **Spending recaps.** `get-spending-recap` and `save-spending-recap` through CLI/MCP.

Some shipped ideas exist only as assistant tools; their screens were removed:

- **Cash flow forecasting:** `get-forecasted-cash-flow` (short answer by default, `detail:"full"` for daily points).
- **Anomaly detection and alerts:** `get-spending-anomalies`.
- **Debt payoff planner:** `get-debt-payoff-plan`. Monthly minimums are labelled estimates, and card APR is inferred as 0% because accounts do not store it.
- **Financial health score:** `get-financial-health-score`.
- **Financial education:** `get-education-tip`.

---

## Priority: Medium

### Reports & PDF Export

Monthly/yearly PDF reports with spending breakdowns, income vs expenses, category trends, and net worth changes. Useful for tax prep and personal review. Not built; Reports has Overview, Net worth, and Heatmap tabs but no PDF export.

- Client-side PDF generation
- Templated reports: monthly summary, annual review, tax export
- CLI/MCP tool: `generateReport`

### Screens for assistant-only tools

Forecast, debt payoff, spending insights, and receivables have no screen. If any is wanted back, it should be a tab or section inside an existing place (Home, Transactions, Accounts, Budgets, Reports, Settings), not a new page.

### Budget alerts

Notify at 80% and 100% of a budget. Not built.

---

## Priority: Low (Nice to Have)

### Receipt Scanning / OCR

Camera-based receipt capture with amount, merchant, and date extraction. Browser camera API + Tesseract.js or cloud OCR.

### Shared / Household Finance

Partner access with shared budgets and split tracking. Significant architecture change for a local-first app — would need sync layer.

### Webhook / Automation Integration

Trigger external actions on financial events. Would require a plugin/extension system beyond the current trusted-local CLI/MCP plugins.

### Portfolio performance and dividends

Historical portfolio value over time, dividend income, and rebalancing suggestions for holdings.

---

## External References (To Review)

### Sure (we-promise/sure)

- **Repository:** https://github.com/we-promise/sure
- **What it is:** Open-source, self-hostable personal finance application; community-maintained fork of Maybe Finance.
- **Why save it:** Product/design reference for future Shikin research. Compare its dashboards, net-worth views, budgets, reporting, navigation, and optional AI/agent integrations against Shikin's existing implementation.
- **Decision:** Review the source project for inspiration before proposing any specific changes. This is **not** a planned feature or implementation commitment.
- **Constraints:** Keep Shikin's local-first desktop + SQLite approach and optional CLI/MCP workflows in mind. Sure uses **AGPL-3.0**, while Shikin uses **MIT**; do not reuse code without a license-compatibility review.
- **Added:** 2026-10-12

---

## Rejected / Out of Scope

### Bank Sync (Plaid)

Requires cloud infrastructure, paid API ($), and ongoing maintenance. Conflicts with local-first philosophy. Users can import statements instead.

### Crypto DeFi Tracking

Too niche and rapidly changing. Basic crypto price tracking via CoinGecko is sufficient.

### Automatic exchange-rate fetching

Replaced by dated manual rate pairs, so a figure never depends on an online rate you did not enter. The old live-rate service was removed.

### Streaks, achievements, and in-app education tips

Removed from the app; they were not core to the ledger. `get-education-tip` remains as an assistant tool.

---

_Last updated: 2026-12-09_
